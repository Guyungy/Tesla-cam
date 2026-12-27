import { spawn } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { EvidenceExportRequest } from './evidenceTypes.js';

type Slice = EvidenceExportRequest['segments'][number];
const VIDEO = '01_变道过程.mp4';
const PHOTOS = ['02_变道前.png', '03_变道中.png', '04_变道后.png'];
const INFO = '事件信息.txt';
const STAMP = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/;

/** Parse the camera's wall clock without applying the PC's time zone or DST. */
function clock(stamp: string) {
  if (typeof stamp !== 'string' || !STAMP.test(stamp))
    throw new Error('时间格式无效');
  const iso = stamp.slice(0, 10) + 'T' + stamp.slice(11).replaceAll('-', ':');
  const ms = Date.parse(iso + 'Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== iso)
    throw new Error('日期无效');
  return ms / 1000;
}

/** Source authorization and the directory picker live in the main process. */
function validate(req: EvidenceExportRequest) {
  clock(req?.timestamp);
  const { segments, shots } = req;
  if (!Array.isArray(segments) || !segments.length || segments.length > 8)
    throw new Error('前摄片段数量无效');
  for (const text of [req.location, req.signalReview]) {
    if (typeof text !== 'string' || text.length > 512)
      throw new Error('事件信息无效');
  }
  let duration = 0;
  let previousClock = -Infinity;
  let previousEnd: number | undefined;
  for (const s of segments) {
    if (
      !s ||
      typeof s.path !== 'string' ||
      !path.isAbsolute(s.path) ||
      s.path.includes('\0') ||
      !/-front\.mp4$/i.test(s.path) ||
      !Number.isFinite(s.from) ||
      !Number.isFinite(s.to) ||
      s.from < 0 ||
      s.to <= s.from ||
      s.to > 600
    )
      throw new Error('仅支持有效的前摄录像片段');
    const start = clock(path.basename(s.path).replace(/-front\.mp4$/i, ''));
    // Tesla file names are rounded to whole seconds. Do not bridge missing
    // minutes, duplicated ranges or any discontinuity beyond that tolerance.
    const gap = previousEnd === undefined ? 0 : start - previousEnd;
    if (
      start <= previousClock ||
      (previousEnd !== undefined && s.from !== 0) ||
      gap < -1 ||
      gap > 1.5
    )
      throw new Error('前摄录像时间不连续，请调整导出范围');
    previousClock = start;
    previousEnd = start + s.to;
    duration += s.to - s.from;
  }
  if (duration < 5 - 1e-6 || duration > 60 + 1e-6)
    throw new Error('导出视频时长应为 5 至 60 秒');
  if (
    !Array.isArray(shots) ||
    shots.length !== 3 ||
    !shots.every((t) => Number.isFinite(t) && t >= 0 && t < duration) ||
    !(shots[0] < shots[1] && shots[1] < shots[2])
  )
    throw new Error('请在导出范围内依次选择变道前、中、后三帧');
  return duration;
}

function input(file: string, start: number, duration: number) {
  return [
    '-protocol_whitelist',
    'file',
    '-f',
    'mov',
    '-threads',
    '3',
    '-ss',
    start.toFixed(6),
    '-t',
    duration.toFixed(6),
    '-i',
    file,
  ];
}

function videoArgs(segments: Slice[]) {
  const filters = segments.map(
    (_, i) => `[${i}:v:0]setpts=PTS-STARTPTS[v${i}]`,
  );
  const pads = segments.map((_, i) => `[v${i}]`).join('');
  if (segments.length > 1)
    filters.push(`${pads}concat=n=${segments.length}:v=1:a=0[v]`);
  return [
    ...segments.flatMap((s) => input(s.path, s.from, s.to - s.from)),
    '-filter_complex',
    filters.join(';'),
    '-map',
    segments.length === 1 ? '[v0]' : '[v]',
    '-an',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    // Keep native resolution and timestamps. Tesla clips can have irregular
    // frame spacing, so a fixed fps would invent or drop frames.
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-fps_mode',
    'vfr',
    '-enc_time_base',
    '1:10000',
    '-bf',
    '0',
    '-threads',
    '6',
    '-movflags',
    '+faststart',
  ];
}

// Freeze the same source frame in the vehicle picker and in exported PNGs.
// HTML video shows the last PTS <= the playhead. A bare -ss often skips it.
export function stillInput(file: string, at: number) {
  // Seek from an exact centisecond on Tesla's 10 kHz clock.
  const from = Math.max(0, Math.floor((at - 0.16) * 100) / 100);
  const until = (at - from + 0.000001).toFixed(6);
  return [
    ...input(file, from, 0.25),
    '-map',
    '0:v:0',
    '-vf',
    `select='lte(t,${until})',trim=end_frame=24,reverse,setpts=PTS-STARTPTS`,
    '-frames:v',
    '1',
  ];
}

function photoArgs(segments: Slice[], offset: number) {
  for (const s of segments) {
    const length = s.to - s.from;
    if (offset + 1e-7 < length) {
      const at = s.from + Math.max(0, offset);
      return [...stillInput(s.path, at), '-threads', '2', '-update', '1'];
    }
    offset -= length;
  }
  throw new Error('截图时刻超出录像范围');
}

function encode(
  ffmpeg: string,
  cwd: string,
  file: string,
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const proc = spawn(
      ffmpeg,
      [
        '-hide_banner',
        '-nostdin',
        '-n',
        '-v',
        'error',
        '-xerror',
        '-abort_on',
        'empty_output_stream',
        '-progress',
        'pipe:1',
        ...args,
        file,
      ],
      { cwd, windowsHide: true, signal, timeout: 300_000 },
    );
    let progress = '';
    let error = '';
    proc.stdout.on('data', (data) => {
      progress = (progress + data).slice(-2048);
    });
    proc.stderr.on('data', (data) => {
      error = (error + data).slice(-1024);
    });
    // Wait for close (also on abort) before removing files on Windows.
    proc.once('error', (e) => {
      error = e.message;
    });
    proc.once('close', (code) => {
      if (signal.aborted) return reject(new Error('导出已取消'));
      if (code !== 0)
        return reject(
          new Error(
            `${file} 导出失败，请检查前摄录像和磁盘空间。 ${error.trim()}`,
          ),
        );
      const times = [...progress.matchAll(/out_time_us=(\d+)/g)];
      resolve(Number(times.at(-1)?.[1]) / 1e6);
    });
  });
}

function details(req: EvidenceExportRequest) {
  const line = (text: string) => text.replace(/\s+/gu, ' ').trim() || '未记录';
  const [date, time] = req.timestamp.split('_');
  return [
    `压线时刻  ${date} ${time.replaceAll('-', ':')}`,
    `手动保存时的参考位置  ${line(req.location)}（请核对压线时的实际地点）`,
    `转向灯人工复核  ${line(req.signalReview)}`,
    '',
    '截图位置（相对导出视频起点）',
    ...req.shots.map((t, i) => `${PHOTOS[i]}  ${t.toFixed(4)} 秒`),
    '',
    '前摄源文件及截取区间（相对各文件起点）',
    ...req.segments.map(
      (s) =>
        `${path.basename(s.path)}  ${s.from.toFixed(4)} 至 ${s.to.toFixed(4)} 秒`,
    ),
    '视频经裁剪转码，截图取自前摄原片。请保留原始录像以便核对。',
  ].join('\r\n');
}

export async function exportEvidence(
  ffmpeg: string,
  root: string,
  request: EvidenceExportRequest,
  signal: AbortSignal,
): Promise<string> {
  const duration = validate(request);
  signal.throwIfAborted();
  if (!path.isAbsolute(root)) throw new Error('请选择有效的导出目录');
  // Atomic directory reservation also handles repeated exports of the same mark.
  const dir = await mkdtemp(path.join(root, request.timestamp + '_'));
  try {
    const { segments, shots } = request;
    const lastPts = await encode(
      ffmpeg,
      dir,
      VIDEO,
      videoArgs(segments),
      signal,
    );
    // -bf 0 makes final muxer progress refer to the last displayed frame.
    if (!Number.isFinite(lastPts) || Math.abs(duration - lastPts) > 0.2)
      throw new Error('前摄视频导出时长不完整，请缩小范围并检查原片');
    for (const [i, t] of shots.entries()) {
      await encode(ffmpeg, dir, PHOTOS[i], photoArgs(segments, t), signal);
    }
    await writeFile(path.join(dir, INFO), details(request), {
      flag: 'wx',
      signal,
    });
    return dir;
  } catch (error) {
    // Never recursively delete a user-selected directory or unrelated files.
    for (const file of [VIDEO, ...PHOTOS, INFO])
      await unlink(path.join(dir, file)).catch(() => {});
    await rmdir(dir).catch(() => {});
    throw error;
  }
}
