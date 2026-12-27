import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { LaneFrame, LaneRequest } from './laneTypes.js';
import { decodeSei } from './seiMessage.js';

type Reading = { seq: number; steeringAngleDeg: number; speedKmh: number };
const prefix = Buffer.from([0, 0, 1]);

// filter_units emits Annex B. Ignore unrelated SEI payloads, partial clips
// and gaps in frame numbering instead of guessing a turn from missing data.
export function steeringReadings(data: Buffer, duration: number) {
  const values: Reading[] = [];
  for (let i = data.indexOf(prefix); i >= 0; ) {
    const from = i + 3;
    i = data.indexOf(prefix, from);
    const end = i < 0 ? data.length : i - Number(data[i - 1] === 0);
    if (end - from > 512 || (data[from] & 31) !== 6 || data[from + 1] !== 5)
      continue;
    const msg = decodeSei(data.subarray(from, end));
    const seq = msg?.frameSeqNo,
      angle = msg?.steeringWheelAngle,
      speed = msg?.vehicleSpeedMps;
    if (
      seq === undefined ||
      !Number.isSafeInteger(seq) ||
      angle === undefined ||
      speed === undefined ||
      !(Math.abs(angle) <= 900 && speed >= 0 && speed < 100)
    )
      continue;
    values.push({ seq, steeringAngleDeg: angle, speedKmh: speed * 3.6 });
    if (values.length > 22000) return [];
  }
  if (values.length < 4) return [];
  const span = values[values.length - 1].seq - values[0].seq + 1;
  if (
    span / duration < 10 ||
    span / duration > 90 ||
    values.length < span * 0.75 ||
    values.some((p, i) => i > 0 && p.seq <= values[i - 1].seq)
  )
    return [];
  return values.map(({ seq, ...reading }) => ({
    seconds: ((seq - values[0].seq) * duration) / span,
    ...reading,
  }));
}

// Only read SEI from the segments being scanned, not every camera. No raw
// telemetry or GPS is written to the lane cache. Older cars may lack SEI.
export async function addSteering(
  request: LaneRequest,
  frames: LaneFrame[],
  ffmpeg: string,
  signal: AbortSignal,
) {
  let used = false;
  for (const s of request.segments) {
    const selected = frames.filter(
      (f) =>
        f.seconds >= s.startSeconds && f.seconds < s.startSeconds + s.duration,
    );
    if (!selected.length) continue;
    signal.throwIfAborted();
    try {
      const { stdout } = await promisify(execFile)(
        ffmpeg,
        [
          '-nostdin',
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-f',
          'mov',
          '-i',
          s.path,
          '-map',
          '0:v:0',
          '-c:v',
          'copy',
          '-bsf:v',
          'filter_units=pass_types=6',
          '-f',
          'data',
          'pipe:1',
        ],
        {
          signal,
          windowsHide: true,
          encoding: 'buffer',
          timeout: 12000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      const values = steeringReadings(stdout, s.duration);
      if (!values.length) continue;
      let i = 0;
      for (const f of selected) {
        const sec = f.seconds - s.startSeconds;
        while (
          i + 1 < values.length &&
          Math.abs(values[i + 1].seconds - sec) <
            Math.abs(values[i].seconds - sec)
        )
          i++;
        if (Math.abs(values[i].seconds - sec) > 0.12) continue;
        f.steeringAngleDeg = values[i].steeringAngleDeg;
        f.speedKmh = values[i].speedKmh;
        used = true;
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return used;
}
