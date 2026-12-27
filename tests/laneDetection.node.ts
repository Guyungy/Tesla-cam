// Run with Node 24: node --test tests/laneDetection.node.ts
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import * as ort from 'onnxruntime-node';

import {
  detectLaneFrame,
  detectPaintLines,
  laneProvider,
} from '../electron/laneDetection.ts';

const w = 768;
const h = 498;

function road(brightness: number) {
  const rgb = new Uint8Array(w * h * 3).fill(brightness);
  for (let y = 269; y < 410; y++) {
    const x = Math.round(w * 0.5 + (y - h * 0.45) * 1.2);
    const half = Math.round((y - h * 0.45) * 0.04);
    rgb.fill(
      brightness * 2,
      (y * w + x - half) * 3,
      (y * w + x + half + 1) * 3,
    );
  }
  return rgb;
}

test('extracts normalized visible stripe endpoints on dim and daylight pavement', () => {
  for (const light of [16, 110]) {
    const lines = detectPaintLines(road(light), w, h, []);
    assert.equal(lines.length, 1);
    const [start, end] = lines[0];
    assert.ok(start.y >= 269 / h && end.y < 410 / h);
    assert.ok(end.y - start.y > 0.25);
    for (const p of [start, end])
      assert.ok(Math.abs((p.x - 0.5) * w - (p.y - 0.45) * h * 1.2) < 2);
  }
});

test('does not bridge an occluding vehicle or treat a horizontal bar as a divider', () => {
  const rgb = road(70);
  rgb.fill(240, w * 430 * 3, w * 450 * 3);
  const lines = detectPaintLines(rgb, w, h, [
    {
      label: 'car',
      x: 0.4,
      y: 0.63,
      width: 0.5,
      height: 0.08,
      confidence: 0.9,
    },
  ]);
  assert.equal(lines.length, 2);
  assert.ok(lines[0][1].y < 0.63);
  assert.ok(lines[1][0].y > 0.71);
});

test('rejects abrupt light transitions, red lamps and malformed frames', async () => {
  const rgb = road(100);
  for (let i = 0; i < rgb.length; i += 3) {
    if (rgb[i] > 100) {
      rgb[i + 1] = 20;
      rgb[i + 2] = 30;
    }
    if ((i / 3) % w < 300) rgb[i] = rgb[i + 1] = rgb[i + 2] = 240;
  }
  assert.deepEqual(detectPaintLines(rgb, w, h, []), []);
  await assert.rejects(
    detectLaneFrame(rgb, w, h - 1, 'build/models'),
    RangeError,
  );
});

test('packaged YOLOX detector runs against RGB24 input without detecting empty road', async () => {
  assert.equal(laneProvider(), undefined);
  const result = await detectLaneFrame(
    new Uint8Array(w * h * 3).fill(114),
    w,
    h,
    'build/models',
  );
  assert.deepEqual(result, { lines: [], vehicles: [] });
  assert.ok(['cpu', 'dml'].includes(laneProvider()!));
});

test('concurrent scans reuse the CPU session when DirectML initialization fails', async (t) => {
  const create = ort.InferenceSession.create.bind(ort.InferenceSession);
  const providers: string[] = [];
  t.mock.method(
    ort.InferenceSession,
    'create',
    async (model: string, options: ort.InferenceSession.SessionOptions) => {
      const provider = options.executionProviders?.[0];
      providers.push(String(provider));
      if (provider === 'dml') throw new Error('DirectML driver unavailable');
      return create(model, options);
    },
  );
  const modelDirectory = path.resolve('build/models');
  const results = await Promise.all(
    [18, 95].map((luma) => detectLaneFrame(road(luma), w, h, modelDirectory)),
  );
  assert.equal(laneProvider(), 'cpu');
  const dml =
    process.platform === 'win32' &&
    ort.listSupportedBackends().some((b) => b.bundled && b.name === 'dml');
  assert.deepEqual(providers, dml ? ['dml', 'cpu'] : ['cpu']);
  for (const result of results) assert.equal(result.lines.length, 1);
});
