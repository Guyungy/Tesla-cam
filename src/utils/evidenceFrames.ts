import { firstChild, iterBoxes, readMoovFromFile } from './detectCodec';
import type { EvidenceTimeline } from './evidenceTimeline';
import type { FileLike } from './types';

const cache = new WeakMap<FileLike, number[]>();
const MAX_SAMPLES = 100_000;
const EPSILON = 0.00001;

/** Expand the MP4 run-length encoded timing entries, bounding untrusted counts. */
function timingValues(view: DataView, box: { start: number; end: number }) {
  const { start, end } = box;
  if (end - start < 8) return;
  const signed = view.getUint8(start) === 1;
  const entries = view.getUint32(start + 4);
  if (entries > MAX_SAMPLES || start + 8 + entries * 8 > end) return;
  const values: number[] = [];
  for (let i = 0; i < entries; i++) {
    const p = start + 8 + i * 8;
    const count = view.getUint32(p);
    if (values.length + count > MAX_SAMPLES) return;
    const value = signed ? view.getInt32(p + 4) : view.getUint32(p + 4);
    for (let j = 0; j < count; j++) values.push(value);
  }
  return values;
}

/** Decode-time deltas plus optional composition offsets, in presentation order. */
function videoTimes(data: Uint8Array): number[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (const track of iterBoxes(data, view, 0, data.length)) {
    if (track.type !== 'trak') continue;
    const media = firstChild(data, view, track, 'mdia');
    if (!media) continue;
    const handler = firstChild(data, view, media, 'hdlr');
    // 'vide'
    if (
      !handler ||
      handler.end - handler.start < 12 ||
      view.getUint32(handler.start + 8) !== 0x76696465
    )
      continue;
    const header = firstChild(data, view, media, 'mdhd');
    if (!header || header.start >= header.end) continue;
    const scaleAt =
      header.start + (view.getUint8(header.start) === 1 ? 20 : 12);
    if (scaleAt + 4 > header.end) continue;
    const scale = view.getUint32(scaleAt);
    const info = firstChild(data, view, media, 'minf');
    const table = info && firstChild(data, view, info, 'stbl');
    if (!scale || !table) continue;
    const stts = firstChild(data, view, table, 'stts');
    const deltas = stts && timingValues(view, stts);
    if (!deltas?.length) continue;
    const ctts = firstChild(data, view, table, 'ctts');
    const shifts = ctts && timingValues(view, ctts);
    if (ctts && shifts?.length !== deltas.length) continue;

    let ticks = 0;
    const frames = deltas.map((delta, i) => {
      const pts = ticks + (shifts?.[i] ?? 0);
      ticks += delta;
      return pts;
    });
    if (shifts) frames.sort((a, b) => a - b);
    // Original Tesla clips have a single edit starting at the first frame.
    return frames.map((pts) => (pts - frames[0]) / scale);
  }
  return [];
}

async function sampleTimes(
  segment: EvidenceTimeline['segments'][number],
  signal: AbortSignal,
) {
  const { file, duration } = segment;
  signal.throwIfAborted();
  const hit = cache.get(file);
  if (hit) return hit;
  const metadata = await readMoovFromFile(file, signal);
  signal.throwIfAborted();
  // Tesla often stores a discard sample exactly at the segment end. Keeping
  // it would share a timestamp with the next file and trap backward stepping.
  const frames = metadata
    ? videoTimes(metadata).filter(
        (t, i, times) =>
          t < duration - EPSILON && (i === 0 || t > times[i - 1]),
      )
    : [];
  cache.set(file, frames);
  return frames;
}

/** Step from the frame visible at the playhead, including at file boundaries. */
export async function stepEvidenceFrame(
  timeline: EvidenceTimeline,
  seconds: number,
  direction: 1 | -1,
  signal: AbortSignal,
): Promise<number> {
  const { segments, duration } = timeline;
  if (!segments.length) return 0;
  const at = Math.min(duration, Math.max(0, seconds));
  let i = segments.length - 1;
  while (i > 0 && segments[i].startSeconds > at + EPSILON) i--;
  const segment = segments[i];
  const local = at - segment.startSeconds;
  const times = await sampleTimes(segment, signal);
  if (times.length) {
    const next = times.findIndex((time) => time > local + EPSILON);
    const current = (next === -1 ? times.length : next) - 1;
    const target = times[current + direction];
    if (target !== undefined) return segment.startSeconds + target;
    if (direction > 0)
      return (
        segments[i + 1]?.startSeconds ?? segment.startSeconds + times[current]
      );
  } else {
    // Unusual or fragmented MP4 without sample timing information.
    const target = local + direction / 36;
    if (target >= 0 && target < segment.duration)
      return segment.startSeconds + target;
    if (direction > 0) return segments[i + 1]?.startSeconds ?? at;
  }
  const previous = segments[i - 1];
  if (!previous) return 0;
  const before = await sampleTimes(previous, signal);
  const last = before.at(-1) ?? Math.max(0, previous.duration - 1 / 36);
  return previous.startSeconds + last;
}
