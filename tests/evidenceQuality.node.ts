import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  assessFrame,
  chooseFrames,
  type FrameQuality,
} from '../electron/evidenceQuality.ts';
import type { TrackPoint } from '../electron/laneTypes.ts';

const width = 640,
  height = 400;
const car: TrackPoint = {
  x: 0.25,
  y: 0.25,
  width: 0.5,
  height: 0.5,
  confidence: 0.91,
  seconds: 7.125,
};

// A textured body and striped colour patch. No characters or real identifiers.
function sample(point = car, colour = [16, 96, 192], stripes = true) {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = (x / width - point.x) / point.width;
      const v = (y / height - point.y) / point.height;
      const luma =
        65 + (Math.floor(x / 3) % 2) * 24 + (Math.floor(y / 6) % 2) * 30;
      const i = (y * width + x) * 3;
      if (Math.abs(u - 0.5) < 0.12 && Math.abs(v - 0.61) < 0.057) {
        if (stripes && Math.abs(v - 0.61) < 0.038 && Math.floor(x / 4) % 2)
          rgb.fill(218, i, i + 3);
        else rgb.set(colour, i);
      } else rgb.fill(luma, i, i + 3);
    }
  return rgb;
}

function quality(rgb: Uint8Array, point: TrackPoint = car) {
  return assessFrame(rgb, width, height, point.seconds, point);
}

test('padded plate crops contain the stock edges and stay within the target', () => {
  for (const colour of [
    [16, 96, 192],
    [87, 170, 73],
    [227, 198, 14],
  ]) {
    const rgb = sample(car, colour);
    const original = rgb.slice();
    const q = quality(rgb);
    assert.deepEqual(rgb, original);
    assert.equal(q.seconds, car.seconds);
    assert.ok(q.plateScore >= 60);
    const p = q.plate!;
    assert.ok(
      p.x >= car.x && p.y >= car.y && p.x + p.width <= car.x + car.width,
    );
    assert.ok(p.x < 0.44 && p.x + p.width > 0.56);
    assert.ok(p.y < 0.53 && p.y + p.height > 0.58);
  }
});

test('distance, low tracking confidence, blur and saturation lower reliability', () => {
  const rgb = sample();
  const sharp = quality(rgb);
  const far = { ...car, width: 0.1, height: 0.1 };
  const small = quality(sample(far), far);
  assert.equal(small.level, 'poor');
  assert.ok(small.plateScore < 60);
  assert.ok(small.score < sharp.score);
  const weak = quality(rgb, { ...car, confidence: 0.2 });
  assert.equal(weak.level, 'poor');
  assert.equal(weak.plate, undefined);
  const blurred = rgb.slice();
  for (let i = 15; i < rgb.length - 15; i++) {
    let sum = 0;
    for (let d = -15; d <= 15; d += 3) sum += rgb[i + d];
    blurred[i] = sum / 11;
  }
  const soft = quality(blurred);
  assert.ok(soft.score < sharp.score);
  assert.ok(soft.plateScore < sharp.plateScore);
  assert.match(quality(rgb.fill(255)).reason, /过曝/);
  assert.match(quality(rgb.fill(3)).reason, /偏暗/);
  assert.equal(quality(rgb.fill(128)).score, 0);
});

test('a uniform coloured panel does not establish a plate', () => {
  const panel = quality(sample(car, [16, 96, 192], false));
  assert.equal(panel.plate, undefined);
  assert.equal(panel.plateScore, 0);
});

test('reject missing tracks, malformed frames and severely clipped vehicles', () => {
  const rgb = sample();
  for (const f of [
    assessFrame(rgb, width, height, 7, undefined),
    quality(rgb.subarray(3)),
    quality(rgb, { ...car, x: -0.2 }),
    quality(rgb, { ...car, y: 0.97 }),
    quality(rgb, { ...car, width: 0 }),
    quality(rgb, { ...car, height: NaN }),
  ]) {
    assert.equal(f.level, 'poor');
    assert.equal(f.score, 0);
    assert.equal(f.plate, undefined);
  }
  assert.equal(quality(rgb, { ...car, x: 0 }).plate, undefined);
});

const anchor = 11.03125;
const fixed = quality(sample());
function frame(
  offset: number,
  patch: Partial<FrameQuality> = {},
): FrameQuality {
  return {
    ...fixed,
    seconds: anchor + offset,
    score: 75,
    plateScore: 50,
    ...patch,
  };
}

test('selection preserves timestamps, keeps crossing within 250 ms and chooses the clearest plate separately', () => {
  const near = frame(0.081235);
  const tooLate = frame(0.251, { score: 100, plateScore: 99 });
  const frames = [
    frame(2),
    tooLate,
    frame(-2),
    near,
    frame(-3.5),
    frame(4.5, { score: 100, plateScore: 100 }),
  ];
  const original = [...frames];
  const result = chooseFrames(frames, anchor);
  assert.deepEqual(frames, original);
  assert.deepEqual(
    result.shots?.map((f) => f.seconds),
    [anchor - 2, near.seconds, anchor + 2],
  );
  assert.equal(result.plate?.seconds, tooLate.seconds);
  assert.equal(
    chooseFrames([frame(-2), tooLate, frame(2)], anchor).shots,
    undefined,
  );
  assert.equal(chooseFrames([frame(-2), near], anchor).shots, undefined);
  assert.equal(chooseFrames([], anchor).plate, undefined);
});

test('ignore transient vehicle jumps and keep a usable but uncertain image for review', () => {
  const jump = frame(0, {
    box: { ...car, x: 0.02 },
    score: 100,
    plateScore: 100,
  });
  const result = chooseFrames(
    [frame(-2), frame(-0.125), jump, frame(0.125), frame(2)],
    anchor,
  );
  assert.ok(result.shots);
  assert.notEqual(result.shots[1].seconds, anchor);
  assert.notEqual(result.plate?.seconds, anchor);
  assert.match(result.reason, /核对/);
});
