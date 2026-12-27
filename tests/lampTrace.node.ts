// Node 24: node --test tests/lampTrace.node.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';

import ffmpeg from 'ffmpeg-static';

import { type SignalSample, traceSignal } from '../electron/laneSignal.ts';
import type { LampRequest, TrackPoint } from '../electron/laneTypes.ts';
import { pathKey, snapshotSource } from '../electron/safeTrash.ts';

// Resolve Electron's build-time .js specifiers against these TypeScript sources.
const hooks = registerHooks({
  resolve(id, context, next) {
    if (
      context.parentURL?.includes('/electron/') &&
      id.startsWith('./') &&
      id.endsWith('.js')
    )
      return next(id.slice(0, -3) + '.ts', context);
    return next(id, context);
  },
});
const { steeringReadings } = await import('../electron/laneSteering.ts');
const { lampTrace, selectEvidenceFrames } =
  await import('../electron/laneScan.ts').finally(() => hooks.deregister());

test('steering is aligned by sequence number and ignores gaps or unrecognized SEI', () => {
  const nal = (i: number) => {
    const packet = Buffer.from([
      0,
      0,
      0,
      1,
      6,
      5,
      16,
      0x42,
      0x69,
      24,
      i,
      37,
      0,
      0,
      0,
      0,
      53,
      0,
      0,
      0,
      0,
      128,
    ]);
    packet.writeFloatLE(11.1, 12);
    packet.writeFloatLE(4.5, 17);
    return packet;
  };
  const values = steeringReadings(
    Buffer.concat(Array.from({ length: 20 }, (_, i) => nal(i))),
    1,
  );
  assert.equal(values.length, 20);
  assert.equal(values[10].seconds, 0.5);
  assert.equal(values[10].steeringAngleDeg, 4.5);
  assert(Math.abs(values[10].speedKmh - 39.96) < 0.01);
  assert.deepEqual(
    steeringReadings(Buffer.concat([nal(0), nal(1), nal(3), nal(80)]), 1),
    [],
  );
  assert.deepEqual(steeringReadings(Buffer.alloc(1024), 10), []);
});

function steady(): SignalSample[] {
  const lamp = { amber: 0, red: 100, y: 0.45, visible: true };
  return Array.from({ length: 55 }, (_, i) => ({
    seconds: i / 10,
    left: { ...lamp },
    right: { ...lamp },
  }));
}

test('weak opposite-side changes are marked without counting a flash', () => {
  const input = steady();
  input[3].right.amber = 86;
  input[4].right.amber = 62;
  input[40].left.amber = 230;
  const { samples, leftFlashes, rightFlashes } = traceSignal(input);
  assert.equal(leftFlashes, 0);
  assert.equal(rightFlashes, 0);
  assert.deepEqual(
    samples.filter((s) => s.left === 2 || s.right === 2),
    [
      { seconds: 0.3, left: 1, right: 2 },
      { seconds: 0.4, left: 1, right: 2 },
      { seconds: 4, left: 2, right: 1 },
    ],
  );
});

test('daylight off phases provide a dark baseline without claiming lamp visibility', () => {
  const input = steady();
  input.forEach((s, i) => {
    const on = i < 21 && i % 7 < 3;
    s.left = { red: 20, amber: on ? 180 : 0, y: 0.4, visible: on };
    s.right = { ...s.left, visible: false };
  });
  const trace = traceSignal(input);
  assert.equal(trace.leftFlashes, 3);
  assert.equal(trace.rightFlashes, 0);
  assert.deepEqual(trace.samples[0], { seconds: 0, left: 2, right: 0 });
  assert.deepEqual(trace.samples[3], { seconds: 0.3, left: 0, right: 0 });
});

test('count the best visible train independently, without bridging gaps or doubling colours', () => {
  const input = steady();
  for (let i = 0; i < 35; i++) {
    if (i % 7 < 3) {
      input[i].left.amber = 220;
      input[i].left.red = 210;
      if (i < 14) input[i].right.red = 235;
    }
    if (i >= 10 && i < 14) input[i].left.visible = false;
  }
  input[40].issue = '车尾过曝';
  const { samples, leftFlashes, rightFlashes } = traceSignal(input);
  assert.equal(leftFlashes, 3);
  assert.equal(rightFlashes, 2);
  assert.deepEqual(samples[1], { seconds: 0.1, left: 2, right: 2 });
  assert.deepEqual(samples[11], { seconds: 1.1, left: 0, right: 1 });
  assert.deepEqual(samples[40], { seconds: 4, left: 0, right: 0 });
  assert.equal(traceSignal(input.slice(0, 7)).leftFlashes, 0);
});

const point = (seconds: number): TrackPoint => ({
  seconds,
  confidence: 0.9,
  x: 0.3,
  y: 0.3,
  width: 0.3,
  height: 0.4,
});

test('decode only the requested window across front files and reject malformed tracks', async (t) => {
  assert.ok(ffmpeg);
  const binary = ffmpeg;
  const scratch = path.resolve('test-results');
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(path.join(scratch, 'lamp-'));
  t.after(async () => {
    assert.equal(path.dirname(dir), scratch);
    await rm(dir, { recursive: true, force: true });
  });
  const segments = [0, 3].map((startSeconds) => {
    const file = path.join(
      dir,
      '2026-01-01_00-00-0' + startSeconds + '-front.mp4',
    );
    execFileSync(
      binary,
      [
        '-v',
        'error',
        '-nostdin',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x282828:s=320x200:r=20:d=3,drawbox=x=' +
          (startSeconds ? 166 : 105) +
          ':y=90:w=16:h=12:c=0x631515:t=fill',
        '-c:v',
        'libx264',
        file,
      ],
      { windowsHide: true },
    );
    return { path: file, duration: 3, startSeconds };
  });
  const request: LampRequest = {
    segments,
    savedSeconds: 5,
    seconds: 4.5,
    track: Array.from({ length: 21 }, (_, i) => point(0.5 + i / 4)).filter(
      (p) => p.seconds < 1 || p.seconds >= 1.5,
    ),
  };
  const registry = new Map(
    segments.map((s) => [pathKey(s.path), snapshotSource(s.path)]),
  );
  const options = {
    registry,
    ffmpeg: binary,
    signal: new AbortController().signal,
    modelDirectory: '',
    cacheDirectory: path.join(dir, 'no-cache'),
  };
  const { samples } = await lampTrace(request, options);
  assert.equal(samples.length, 55);
  assert.deepEqual(samples[0], { seconds: 0.5, left: 1, right: 0 });
  assert.deepEqual(samples[5], { seconds: 1, left: 0, right: 0 });
  assert.deepEqual(samples[25], { seconds: 3, left: 0, right: 1 });
  assert.deepEqual(samples.at(-1), { seconds: 5.9, left: 0, right: 0 });
  assert.equal((await readdir(dir)).length, 2);
  const qualityReq = { ...request, from: 0, to: 6 };
  const chosen = await selectEvidenceFrames(qualityReq, options);
  assert.equal(typeof chosen.reason, 'string');
  assert.deepEqual(
    JSON.stringify(await selectEvidenceFrames(qualityReq, options)),
    JSON.stringify(chosen),
  );
  await assert.rejects(
    selectEvidenceFrames({ ...qualityReq, to: 7 }, options),
    /选帧/,
  );
  await assert.rejects(
    selectEvidenceFrames({ ...qualityReq, from: 5 }, options),
    /选帧/,
  );
  await assert.rejects(
    selectEvidenceFrames(qualityReq, { ...options, registry: new Map() }),
    /原片/,
  );
  const reject = (overrides: Partial<LampRequest>) =>
    assert.rejects(
      lampTrace({ ...request, ...overrides }, options),
      /轨迹|时刻|时间/,
    );
  await reject({ seconds: NaN });
  for (const track of [
    [],
    [point(4.5)],
    Array.from({ length: 65 }, (_, i) => point(i / 12)),
    [point(1), point(2)],
    [point(4.5), point(4.5)],
    [point(5), point(4)],
    [point(4), point(Infinity)],
  ])
    await reject({ track });
  for (const invalid of [
    { x: NaN },
    { y: -0.01 },
    { width: 0 },
    { height: 0.71 },
    { confidence: 1.1 },
  ])
    await reject({ track: [point(4), { ...point(5), ...invalid }] });
  await assert.rejects(
    lampTrace(request, { ...options, signal: AbortSignal.abort() }),
    { name: 'AbortError' },
  );
  registry.clear();
  await assert.rejects(lampTrace(request, options), /原片/);
});
