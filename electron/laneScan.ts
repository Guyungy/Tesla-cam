import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { stillInput } from './evidenceExport.js';
import {
  assessFrame,
  chooseFrames,
  type FrameQuality,
} from './evidenceQuality.js';
import { detectLaneFrame, laneProvider } from './laneDetection.js';
import {
  analyzeSignal,
  sampleSignal,
  type SignalSample,
  traceSignal,
} from './laneSignal.js';
import { addSteering } from './laneSteering.js';
import { compareCandidates, priorityReview, trackAt } from './laneTrackAt.js';
import { findLaneCrossings, visibleVehicleTracks } from './laneTracking.js';
import type {
  LampRequest,
  LampTrace,
  LaneCandidate,
  LaneFrame,
  LaneRequest,
  LaneResult,
  QualityRequest,
  VehicleRequest,
  VehicleResult,
} from './laneTypes.js';
import {
  pathKey,
  sameSource,
  snapshotSource,
  type SourceSnapshot,
} from './safeTrash.js';

type Options = {
  ffmpeg: string;
  modelDirectory: string;
  cacheDirectory: string;
  registry: ReadonlyMap<string, SourceSnapshot>;
  signal: AbortSignal;
  progress?: (value: number) => void;
};

function validate(request: LaneRequest, registry: Options['registry']) {
  if (
    !Array.isArray(request?.segments) ||
    !request.segments.length ||
    request.segments.length > 16
  )
    throw new Error('请检查前摄分段');
  let duration = 0;
  const sources = request.segments.map((s) => {
    if (
      !s ||
      typeof s.path !== 'string' ||
      !/-front\.mp4$/i.test(s.path) ||
      !Number.isFinite(s.startSeconds) ||
      Math.abs(s.startSeconds - duration) > 0.001 ||
      !(s.duration > 0 && s.duration <= 180) ||
      !Number.isFinite(s.duration)
    )
      throw new Error('前摄分段时间无效');
    const known = registry.get(pathKey(s.path));
    if (!known || !sameSource(known, snapshotSource(s.path)))
      throw new Error('原片已改变，请重新导入');
    duration += s.duration;
    return known;
  });
  if (
    !Number.isFinite(request.savedSeconds) ||
    request.savedSeconds < 0 ||
    request.savedSeconds > duration + 0.001
  )
    throw new Error('手动保存时间不在录像内');
  return sources;
}

// Bound memory even on long saves: FFmpeg backpressure follows the detector.
async function framesIn(
  request: LaneRequest,
  options: Options,
  start: number,
  end: number,
  width: number,
  height: number,
  fps: number,
  consume: (rgb: Buffer, seconds: number) => Promise<void> | void,
  exactFrame = false,
) {
  const { signal, ffmpeg } = options;
  const buffer = Buffer.allocUnsafe(width * height * 3);
  for (const segment of request.segments) {
    signal.throwIfAborted();
    const from = Math.max(0, start - segment.startSeconds);
    const to = Math.min(segment.duration, end - segment.startSeconds);
    if (to - from < 0.5 / fps) continue;
    const proc = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        '-nostdin',
        '-xerror',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-threads',
        '4',
        '-ss',
        from.toFixed(6),
        '-t',
        (to - from).toFixed(6),
        '-i',
        segment.path,
        '-map',
        '0:v:0',
        '-an',
        '-filter_threads',
        '2',
        '-vf',
        'fps=' +
          fps +
          (exactFrame ? ':round=up' : '') +
          ':start_time=0,scale=' +
          width +
          ':' +
          height +
          ':flags=fast_bilinear',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { windowsHide: true, signal, timeout: 120000 },
    );
    let error = '';
    proc.stderr.on('data', (data) => {
      error = (error + data).slice(-320);
    });
    proc.on('error', (e) => {
      error = e.message;
    });
    const closed = new Promise<number | null>((resolve) =>
      proc.once('close', resolve),
    );
    let offset = 0,
      index = 0;
    try {
      for await (const chunk of proc.stdout) {
        signal.throwIfAborted();
        let cursor = 0;
        while (cursor < chunk.length) {
          const copied = chunk.copy(buffer, offset, cursor);
          offset += copied;
          cursor += copied;
          if (offset === buffer.length) {
            const t = from + index++ / fps;
            if (t < to) await consume(buffer, segment.startSeconds + t);
            offset = 0;
          }
        }
      }
      const code = await closed;
      signal.throwIfAborted();
      if (code !== 0 || offset || index + 1 < (to - from) * fps)
        throw new Error(
          '前摄解码不完整 ' + path.basename(segment.path) + ' ' + error,
        );
    } finally {
      if (proc.exitCode === null && !proc.killed) proc.kill();
    }
  }
}

function reviewDuration(request: VehicleRequest) {
  const at = request.seconds;
  const duration = request.segments.reduce((sum, s) => sum + s.duration, 0);
  if (
    !Number.isFinite(at) ||
    at < 0 ||
    at >= duration ||
    at < request.savedSeconds - 60.001 ||
    at > request.savedSeconds + 10.001
  )
    throw new Error('选车时间超出前摄回放范围');
  return duration;
}

// Automatic and manually picked tracks both originate at 4 Hz within ±5s.
// Leave room for segment boundaries and the nearest detection at the ends.
function validateLampTrack({ track, seconds }: LampRequest, duration: number) {
  if (!Array.isArray(track) || track.length < 2 || track.length > 64)
    throw new Error('车辆轨迹长度无效');
  let previous = -Infinity;
  for (const p of track) {
    if (
      !p ||
      ![p.seconds, p.x, p.y, p.width, p.height, p.confidence].every(
        Number.isFinite,
      ) ||
      p.seconds <= previous ||
      p.seconds < 0 ||
      p.seconds > duration ||
      Math.abs(p.seconds - seconds) > 5.001 ||
      p.x < 0 ||
      p.y < 0 ||
      p.width <= 0 ||
      p.height <= 0 ||
      p.x + p.width > 1 ||
      p.y + p.height > 1 ||
      p.confidence < 0 ||
      p.confidence > 1
    )
      throw new Error('车辆轨迹数据无效');
    previous = p.seconds;
  }
  if (track[0].seconds > seconds + 0.15 || previous < seconds - 0.15)
    throw new Error('选车时刻不在车辆轨迹内');
}

/** Decode just the selected track on demand. No detector run or cache writes. */
export async function lampTrace(
  request: LampRequest,
  options: Options,
): Promise<LampTrace> {
  options.signal.throwIfAborted();
  const sources = validate(request, options.registry);
  const duration = reviewDuration(request);
  validateLampTrack(request, duration);
  const samples: SignalSample[] = [];
  await framesIn(
    request,
    options,
    Math.max(0, request.seconds - 4),
    Math.min(duration, request.seconds + 1.5),
    1280,
    830,
    10,
    (rgb, seconds) => {
      const box = trackAt(request.track, seconds);
      samples.push(
        sampleSignal(rgb, 1280, 830, seconds, box, box?.confidence ?? 0),
      );
    },
  );
  options.signal.throwIfAborted();
  for (const source of sources)
    if (!sameSource(source, snapshotSource(source.path)))
      throw new Error('前摄原片已变更，请重新导入');
  const direction =
    request.direction === 'left' || request.direction === 'right'
      ? request.direction
      : undefined;
  return traceSignal(samples, direction, request.seconds);
}

// Store scores, boxes and source times only. Exports always read full frames.
// Requests are bounded by the authorized timeline and the selected track.
export async function selectEvidenceFrames(
  request: QualityRequest,
  options: Options,
) {
  const { signal, registry, cacheDirectory } = options;
  signal.throwIfAborted();
  const sources = validate(request, registry);
  const duration = reviewDuration(request);
  validateLampTrack(request, duration);
  const { seconds: at, track, from, to } = request;
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    !(
      from >= 0 &&
      from <= at &&
      at < to &&
      to <= duration + 0.001 &&
      to - from <= 60.001
    )
  )
    throw new Error('选帧区间无效');
  const start = Math.max(0, from, at - 4, track[0].seconds);
  const end = Math.min(
    duration,
    to,
    at + 4,
    track[track.length - 1].seconds + 0.01,
  );
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        'shots-v2',
        sources.map((s) => [s.path, s.size, s.mtimeMs, s.ino, s.dev]),
        request.segments.map((s) => [s.startSeconds, s.duration]),
        start,
        end,
        at,
        track,
      ]),
    )
    .digest('hex');
  const cache = path.join(cacheDirectory, 'frames', key + '.json');
  try {
    const hit = JSON.parse(await readFile(cache, 'utf8'));
    const valid = (item: FrameQuality) =>
      Number.isFinite(item.seconds) &&
      item.seconds >= start &&
      item.seconds < end &&
      Number.isFinite(item.score);
    if (
      typeof hit.reason === 'string' &&
      (!hit.shots || (hit.shots.length === 3 && hit.shots.every(valid))) &&
      (!hit.plate ||
        (valid(hit.plate) &&
          hit.plate.plate?.width > 0 &&
          hit.plate.plate?.height > 0))
    )
      return hit as ReturnType<typeof chooseFrames>;
  } catch {
    /* Read a fresh set of frames on a miss. */
  }
  const frames: FrameQuality[] = [];
  await framesIn(
    request,
    options,
    start,
    end,
    1920,
    1244,
    8,
    (rgb, seconds) => {
      if (seconds >= start && seconds < end)
        frames.push(
          assessFrame(rgb, 1920, 1244, seconds, trackAt(track, seconds)),
        );
    },
    true,
  );
  signal.throwIfAborted();
  for (const source of sources)
    if (!sameSource(source, snapshotSource(source.path)))
      throw new Error('原片已更换，请重新导入');
  const result = chooseFrames(frames, at);
  try {
    await mkdir(path.dirname(cache), { recursive: true });
    await writeFile(cache, JSON.stringify(result), { signal });
  } catch {
    signal.throwIfAborted();
  }
  return result;
}

/** A bounded on-demand scan around the actual playback position. This also
 * works on a manual save with no reliable lane paint or automatic candidate. */
export async function vehiclesAtFrame(
  request: VehicleRequest,
  options: Options,
): Promise<VehicleResult> {
  const sources = validate(request, options.registry);
  const at = request.seconds;
  const duration = reviewDuration(request);
  const from = Math.max(0, at - 5),
    to = Math.min(duration, at + 5);
  const frames: LaneFrame[] = [];
  await framesIn(
    request,
    options,
    from,
    to,
    768,
    498,
    4,
    async (rgb, seconds) => {
      const detected = await detectLaneFrame(
        rgb,
        768,
        498,
        options.modelDirectory,
      );
      frames.push({ ...detected, seconds });
    },
  );
  options.signal.throwIfAborted();
  const tracks = visibleVehicleTracks(frames, at);
  const samples = tracks.map((): SignalSample[] => []);
  if (tracks.length) {
    await framesIn(
      request,
      options,
      Math.max(0, at - 4),
      Math.min(duration, at + 1.5),
      1280,
      830,
      10,
      (rgb, seconds) => {
        tracks.forEach((track, i) => {
          const box = trackAt(track, seconds);
          if (box)
            samples[i].push(
              sampleSignal(rgb, 1280, 830, seconds, box, box.confidence),
            );
        });
      },
    );
  }
  options.signal.throwIfAborted();
  let still: ArrayBuffer | undefined;
  if (request.needFrame) {
    // Immediately after a seek the player may not have the requested picture.
    // Read a single frame from the authorized local source instead of starting
    // another competing media element in the renderer.
    const segment = [...request.segments]
      .reverse()
      .find((s) => s.startSeconds <= at)!;
    const { stdout } = await promisify(execFile)(
      options.ffmpeg,
      [
        '-v',
        'error',
        '-nostdin',
        ...stillInput(segment.path, at - segment.startSeconds),
        '-c:v',
        'mjpeg',
        '-q:v',
        '2',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      {
        signal: options.signal,
        windowsHide: true,
        encoding: 'buffer',
        timeout: 12000,
        maxBuffer: 12 * 1024 * 1024,
      },
    );
    if (!stdout.length) throw new Error('未读取到前摄画面，请前移一帧重试。');
    still = Uint8Array.from(stdout).buffer;
  }
  for (const source of sources)
    if (!sameSource(source, snapshotSource(source.path)))
      throw new Error('前摄原片已变更，请重新导入');
  const vehicles = tracks.map((track, i) => {
    const box =
      trackAt(track, at) ??
      track.reduce((a, b) =>
        Math.abs(a.seconds - at) < Math.abs(b.seconds - at) ? a : b,
      );
    const window = {
      track,
      seconds: at,
      confidence: box.confidence,
      basis: 'motion' as const,
    };
    const left = analyzeSignal(samples[i], { ...window, direction: 'left' });
    const right = analyzeSignal(samples[i], { ...window, direction: 'right' });
    return {
      seconds: at,
      track,
      box,
      leftFlashes: left.flashes,
      rightFlashes: right.flashes,
      signal: {
        status: 'unclear' as const,
        reason: '自选车辆，需核对变道和灯光',
        visibleSeconds: left.visibleSeconds,
        flashes: Math.max(left.flashes, right.flashes),
      },
    };
  });
  return { ok: true, vehicles, still };
}

// Priority candidates get a ready-to-preview edit before appearing in the
// queue. Keep the draft separate from detection caches, even on a cache hit.
export async function scanLaneClip(
  request: LaneRequest,
  options: Options,
): Promise<LaneResult> {
  const result = await detectCrossings(request, options);
  if (!result.ok) return result;
  const duration = request.segments.reduce((sum, s) => sum + s.duration, 0);
  for (const car of result.candidates) {
    if (!priorityReview(car)) continue;
    options.signal.throwIfAborted();
    const from = Math.max(0, request.savedSeconds - 60, car.seconds - 8);
    const to = Math.min(duration, request.savedSeconds + 10, car.seconds + 5);
    try {
      const quality = await selectEvidenceFrames(
        { ...request, seconds: car.seconds, track: car.track, from, to },
        options,
      );
      car.draft = { from, to, quality };
    } catch {
      // The candidate still matters when the drive can't supply a preview.
      options.signal.throwIfAborted();
    }
  }
  return result;
}

async function detectCrossings(
  request: LaneRequest,
  options: Options,
): Promise<LaneResult> {
  const { signal, modelDirectory, cacheDirectory, progress } = options;
  const sources = validate(request, options.registry);
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        'lane-1.3.0-v1',
        sources.map((s) => [s.path, s.size, s.mtimeMs, s.ino, s.dev]),
        request.segments.map((s) => [s.startSeconds, s.duration]),
        request.savedSeconds,
      ]),
    )
    .digest('hex');
  const file = path.join(cacheDirectory, digest + '.json');
  signal.throwIfAborted();
  try {
    const record = JSON.parse(await readFile(file, 'utf8'));
    const cached: LaneCandidate[] = record.candidates;
    if (
      Array.isArray(cached) &&
      cached.every(
        (c) =>
          Array.isArray(c.track) &&
          c.track.length &&
          Number.isFinite(c.seconds) &&
          ['suspect', 'unclear', 'flashing'].includes(c.signal.status),
      )
    )
      return {
        ok: true,
        candidates: cached,
        cached: true,
        steering: record.steering === true,
        provider:
          record.provider === 'dml'
            ? 'dml'
            : record.provider === 'cpu'
              ? 'cpu'
              : undefined,
      };
  } catch {
    /* Missing or unreadable cache: compute from the original files. */
  }
  const frames: LaneFrame[] = [];
  const start = Math.max(0, request.savedSeconds - 34);
  const end = Math.min(
    request.segments.reduce((total, s) => total + s.duration, 0),
    request.savedSeconds + 4,
  );
  if (end - start < 2) throw new Error('前摄连续录像不足 2 秒');
  await framesIn(
    request,
    options,
    start,
    end,
    768,
    498,
    4,
    async (rgb, seconds) => {
      const detected = await detectLaneFrame(rgb, 768, 498, modelDirectory);
      frames.push({ ...detected, seconds });
      if (frames.length % 6 === 0)
        progress?.((0.8 * (seconds - start)) / (end - start));
    },
  );
  signal.throwIfAborted();
  const steering =
    frames.some((f) => f.vehicles.length > 0) &&
    (await addSteering(request, frames, options.ffmpeg, signal));
  const provider = laneProvider();
  const crossings = findLaneCrossings(frames).filter(
    (c) =>
      c.seconds >= request.savedSeconds - 30 &&
      c.seconds <= request.savedSeconds + 2,
  );
  const candidates: LaneCandidate[] = [];
  // Decode overlapping signal windows once for multiple vehicles.
  const samples = crossings.map((): SignalSample[] => []);
  const intervals: { from: number; to: number }[] = [];
  for (const c of [...crossings].sort((a, b) => a.seconds - b.seconds)) {
    const from = Math.max(start, c.seconds - 4),
      to = Math.min(end, c.seconds + 1.5);
    const last = intervals.at(-1);
    if (last && last.to >= from) last.to = to;
    else intervals.push({ from, to });
  }
  for (const [n, range] of intervals.entries()) {
    progress?.(0.8 + (0.2 * n) / intervals.length);
    await framesIn(
      request,
      options,
      range.from,
      range.to,
      1280,
      830,
      10,
      (rgb, seconds) => {
        crossings.forEach((crossing, index) => {
          if (
            seconds < crossing.seconds - 4 ||
            seconds > crossing.seconds + 1.5
          )
            return;
          const box = trackAt(crossing.track, seconds);
          if (box)
            samples[index].push(
              sampleSignal(rgb, 1280, 830, seconds, box, box.confidence),
            );
        });
      },
    );
  }
  for (const [index, crossing] of crossings.entries()) {
    const result = analyzeSignal(samples[index], crossing);
    // A lateral motion without a stable marking isn't sufficient to flag a non-signal.
    const decision =
      crossing.basis === 'motion' && result.status === 'suspect'
        ? {
            ...result,
            status: 'unclear' as const,
            reason: '标线不清，需确认是否变道',
          }
        : result;
    candidates.push({ ...crossing, signal: decision });
  }
  candidates.sort(compareCandidates);
  signal.throwIfAborted();
  for (const source of sources) {
    if (!sameSource(source, snapshotSource(source.path)))
      throw new Error('扫描期间原片已改变');
  }
  try {
    await mkdir(cacheDirectory, { recursive: true });
    await writeFile(file, JSON.stringify({ candidates, steering, provider }), {
      signal,
    });
  } catch {
    /* Caching is optional on read-only profiles. */
  }
  return { ok: true, candidates, cached: false, steering, provider };
}
