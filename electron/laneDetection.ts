import path from 'node:path';

import * as ort from 'onnxruntime-node';

import type { LaneLine, LaneVehicle } from './laneTypes.js';

const SIZE = 416;
const PLANE = SIZE * SIZE;
const labels = new Map([
  [2, 'car'],
  [5, 'bus'],
  [7, 'truck'],
]);
type Session = ort.InferenceSession;
type Frame = { rgb: Uint8Array; width: number; height: number };
type Region = { left: number; top: number; width: number; height: number };
type Provider = 'dml' | 'cpu';

let runningProvider: Provider | undefined;

/** Report a provider only after it has actually completed a model run. */
export function laneProvider() {
  return runningProvider;
}

// Keep the session warm across clips. The packaged Windows runtime can use
// DirectML; do not require a compatible graphics driver to review a save.
let active:
  | { model: string; session: Promise<Session>; provider: Provider }
  | undefined;

function preferredProvider(): Provider {
  if (
    process.platform === 'win32' &&
    ort.listSupportedBackends().some((b) => b.name === 'dml' && b.bundled)
  )
    return 'dml';
  return 'cpu';
}

function open(model: string, provider: Provider) {
  runningProvider = undefined;
  const gpu = provider === 'dml';
  const entry = {
    model,
    provider,
    session: ort.InferenceSession.create(model, {
      executionProviders: [provider],
      graphOptimizationLevel: 'all',
      executionMode: 'sequential',
      intraOpNumThreads: gpu ? 1 : 4,
      enableMemPattern: !gpu,
    }),
  };
  active = entry;
  return entry;
}

// Each concurrent scan owns its input and output buffers until decoding ends.
// YOLOX Tiny has 52² + 26² + 13² rows with 85 values per prediction.
function allocate() {
  return {
    input: new ort.Tensor('float32', new Float32Array(PLANE * 3), [
      1,
      3,
      SIZE,
      SIZE,
    ]),
    output: new ort.Tensor(
      'float32',
      new Float32Array(3549 * 85),
      [1, 3549, 85],
    ),
  };
}
type Scratch = ReturnType<typeof allocate>;
const pool: Scratch[] = [];

async function infer(model: string, buffers: Scratch): Promise<Float32Array> {
  const current =
    active?.model === model ? active : open(model, preferredProvider());
  try {
    const outputs = await (
      await current.session
    ).run({ images: buffers.input }, { output: buffers.output });
    if (active === current) runningProvider = current.provider;
    return outputs.output.data as Float32Array;
  } catch (err) {
    if (current.provider === 'cpu') {
      if (active === current) {
        runningProvider = undefined;
        active = undefined;
      }
      throw err;
    }
    // A bundled DirectML provider can still fail on a missing GPU/driver.
    if (active === current) open(model, 'cpu');
    return infer(model, buffers);
  }
}

/** YOLOX uses BGR, unscaled 0..255, with gray padding at the bottom/right. */
function prepare({ rgb, width }: Frame, region: Region, data: Float32Array) {
  const scale = Math.min(SIZE / region.width, SIZE / region.height);
  const w = Math.round(region.width * scale);
  const h = Math.round(region.height * scale);
  // Every resized row starts at x=0. Only padding needs to be initialized.
  for (let c = 0; c < 3; c++)
    data.fill(114, c * PLANE + h * SIZE, (c + 1) * PLANE);
  const xs = new Int32Array(w);
  const tx = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const u = Math.max(
      0,
      Math.min(region.width - 1, ((x + 0.5) * region.width) / w - 0.5),
    );
    xs[x] = (region.left + Math.floor(u)) * 3;
    tx[x] = u - Math.floor(u);
  }
  for (let y = 0; y < h; y++) {
    const v = Math.max(
      0,
      Math.min(region.height - 1, ((y + 0.5) * region.height) / h - 0.5),
    );
    const row = (region.top + Math.floor(v)) * width * 3;
    const below = row + (v === region.height - 1 ? 0 : width * 3);
    const dy = v - Math.floor(v);
    if (w < SIZE)
      for (let c = 0; c < 3; c++)
        data.fill(114, c * PLANE + y * SIZE + w, c * PLANE + (y + 1) * SIZE);
    for (let x = 0; x < w; x++) {
      const from = xs[x];
      const right = tx[x] ? from + 3 : from;
      for (let c = 0; c < 3; c++) {
        const a =
          rgb[row + from + c] * (1 - tx[x]) + rgb[row + right + c] * tx[x];
        const b =
          rgb[below + from + c] * (1 - tx[x]) + rgb[below + right + c] * tx[x];
        data[(2 - c) * PLANE + y * SIZE + x] = a + (b - a) * dy;
      }
    }
  }
  return { w, h };
}

function decode(
  out: Float32Array,
  frame: Frame,
  r: Region,
  w: number,
  h: number,
) {
  const found: LaneVehicle[] = [];
  let p = 0;
  for (const stride of [8, 16, 32]) {
    const count = SIZE / stride;
    for (let j = 0; j < count * count; j++, p += 85) {
      const obj = out[p + 4];
      if (obj < 0.15) continue;
      let confidence = 0.15;
      let label = '';
      for (const [id, name] of labels) {
        const value = obj * out[p + 5 + id];
        if (value > confidence) {
          confidence = value;
          label = name;
        }
      }
      if (!label) continue;
      const x = (out[p] + (j % count)) * stride;
      const y = (out[p + 1] + Math.floor(j / count)) * stride;
      const hw = Math.exp(out[p + 2]) * stride * 0.5;
      const hh = Math.exp(out[p + 3]) * stride * 0.5;
      // A clipped box at a detail crop's edge causes false sideways jumps.
      if (
        r.left &&
        (x - hw < 4 || x + hw > w - 4 || y - hh < 4 || y + hh > h - 4)
      )
        continue;
      const left = (r.left + (Math.max(0, x - hw) * r.width) / w) / frame.width;
      const top = (r.top + (Math.max(0, y - hh) * r.height) / h) / frame.height;
      const right =
        (r.left + (Math.min(w, x + hw) * r.width) / w) / frame.width;
      const bottom =
        (r.top + (Math.min(h, y + hh) * r.height) / h) / frame.height;
      if (
        bottom < 0.43 ||
        top > 0.82 ||
        right - left < 0.025 ||
        bottom - top < 0.028
      )
        continue;
      found.push({
        label,
        confidence,
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
      });
    }
  }
  return found;
}

function overlap(a: LaneVehicle, b: LaneVehicle) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return false;
  const inter = w * h;
  return inter > 0.45 * (a.width * a.height + b.width * b.height - inter);
}

type Ridge = { x: number; y: number };

// A painted stripe is brighter than the road on BOTH sides. Its apparent
// width grows with distance below the horizon. Ignore lights, vehicle panels
// and the dark windshield edge instead of treating every edge as lane paint.
function paintRows({ rgb, width, height }: Frame, vehicles: LaneVehicle[]) {
  const rows: Ridge[][] = [];
  const gray = new Uint8Array(width);
  const stride = Math.max(1, Math.round(height / 250));
  for (let y = Math.round(0.475 * height); y < 0.94 * height; y += stride) {
    const row: Ridge[] = [];
    rows.push(row);
    const spans = vehicles.filter(
      (v) => y / height >= v.y && y / height <= v.y + v.height + 0.003,
    );
    for (let x = 0, p = y * width * 3; x < width; x++, p += 3) {
      gray[x] = (rgb[p] * 77 + rgb[p + 1] * 150 + rgb[p + 2] * 29) >> 8;
    }
    const radius = Math.max(
      4,
      Math.round(2 + (y / height - 0.46) * width * 0.088),
    );
    let first = -1;
    for (let x = radius; x < width - radius; x++) {
      const level = gray[x];
      const contrast = level - Math.max(gray[x - radius], gray[x + radius]);
      const p = (y * width + x) * 3;
      const bright =
        contrast >= Math.max(8, level * 0.11) &&
        rgb[p + 1] >= rgb[p] * 0.68 &&
        rgb[p + 1] >= rgb[p + 2] * 0.62;
      if (bright) {
        if (first < 0) first = x;
        continue;
      }
      if (first < 0) continue;
      const length = x - first;
      const center = (x - 1 + first) / 2;
      first = -1;
      if (length < Math.max(1, radius * 0.24) || length > radius * 1.7)
        continue;
      if (
        spans.some(
          (v) =>
            center / width >= v.x - 0.006 &&
            center / width <= v.x + v.width + 0.006,
        )
      )
        continue;
      row.push({ x: center / width, y: y / height });
      // Dense fences, crosswalks and noisy pavement cannot reliably identify
      // individual dividers. Bound the slope votes on those rows.
      if (row.length > 24) {
        row.length = 0;
        break;
      }
    }
  }
  return rows;
}

// Fit short observed paint segments only. A slope vote over neighbouring rows
// rejects single-row reflections and horizontal stop lines. Keep point bounds
// at observed pixels: the tracker handles gaps and vehicle occlusions.
export function detectPaintLines(
  rgb: Uint8Array,
  width: number,
  height: number,
  vehicles: LaneVehicle[],
): LaneLine[] {
  const rows = paintRows({ rgb, width, height }, vehicles);
  const lines: LaneLine[] = [];
  const used = new Set<Ridge>();
  for (let i = 0; i < rows.length - 5; i++) {
    for (const base of rows[i]) {
      if (used.has(base)) continue;
      const votes = new Map<number, number>();
      let best = 0;
      let count = 0;
      for (let j = i + 3; j < Math.min(rows.length, i + 26); j++) {
        for (const pt of rows[j]) {
          if (used.has(pt)) continue;
          const slope = (pt.x - base.x) / (pt.y - base.y);
          if (
            Math.abs(slope) > 3.6 ||
            Math.abs(base.x + slope * (0.45 - base.y) - 0.5) > 0.19
          )
            continue;
          const bin = Math.round(slope * 12);
          for (let k = bin - 1; k <= bin + 1; k++) {
            const value = (votes.get(k) ?? 0) + 1;
            votes.set(k, value);
            if (value > count) {
              best = k;
              count = value;
            }
          }
        }
      }
      if (count < 4) continue;
      const matches = [base];
      let slope = best / 12;
      let num = 0;
      let den = 0;
      let misses = 0;
      for (let j = i + 1; j < rows.length && misses < 4; j++) {
        const tolerance = 0.0038 + (base.y - 0.475) * 0.015;
        let hit: Ridge | undefined;
        let bestError = tolerance;
        for (const point of rows[j]) {
          const err = Math.abs(base.x + slope * (point.y - base.y) - point.x);
          if (err < bestError && !used.has(point)) {
            bestError = err;
            hit = point;
          }
        }
        if (!hit) {
          misses++;
          continue;
        }
        const dy = hit.y - base.y;
        num += dy * (hit.x - base.x);
        den += dy * dy;
        if (matches.length >= 4) slope = num / den;
        matches.push(hit);
        misses = 0;
      }
      const tail = matches[matches.length - 1];
      if (
        matches.length < 7 ||
        tail.y - base.y < 0.023 ||
        tail.y < 0.52 ||
        Math.abs(base.x + slope * (0.45 - base.y) - 0.5) > 0.19
      )
        continue;
      lines.push([base, tail]);
      for (const p of matches) used.add(p);
      if (lines.length >= 16) return lines;
    }
  }
  return lines;
}

export async function detectLaneFrame(
  rgb: Uint8Array,
  width: number,
  height: number,
  modelDirectory: string,
) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 32 ||
    height < 32 ||
    rgb.length !== width * height * 3
  )
    throw new RangeError('前摄图像尺寸无效');
  const frame = { rgb, width, height };
  const model = path.join(modelDirectory, 'yolox_tiny.onnx');
  const regions = [
    { left: 0, top: 0, width, height },
    {
      left: Math.round(width * 0.2),
      top: Math.round(height * 0.22),
      width: Math.round(width * 0.6),
      height: Math.round(height * 0.57),
    },
  ];
  const candidates: LaneVehicle[] = [];
  const buffers = pool.pop() ?? allocate();
  try {
    for (const region of regions) {
      const { w, h } = prepare(frame, region, buffers.input.data);
      const out = await infer(model, buffers);
      candidates.push(...decode(out, frame, region, w, h));
    }
  } finally {
    if (pool.length < 2) pool.push(buffers);
  }
  const vehicles: LaneVehicle[] = [];
  for (const candidate of candidates.sort(
    (a, b) => b.confidence - a.confidence,
  )) {
    if (!vehicles.some((v) => overlap(v, candidate))) vehicles.push(candidate);
    if (vehicles.length >= 24) break;
  }
  const lines = detectPaintLines(
    rgb,
    width,
    height,
    vehicles.filter((v) => v.confidence >= 0.25),
  );
  return { vehicles, lines };
}
