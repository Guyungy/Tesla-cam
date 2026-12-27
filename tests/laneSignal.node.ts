// node --test tests/laneSignal.node.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  analyzeSignal,
  sampleSignal,
  traceSignal,
} from '../electron/laneSignal.ts';
import type { LaneCrossing } from '../electron/laneTypes.ts';

const crossing: LaneCrossing = {
  seconds: 4,
  direction: 'left',
  confidence: 0.9,
  basis: 'line',
  track: [],
};
type RGB = [number, number, number];
const red: RGB = [230, 25, 18];
const amber: RGB = [250, 158, 32];
const reflector: RGB = [100, 30, 20];
const grey: RGB = [70, 70, 70];
type Appearance = {
  left?: RGB;
  right?: RGB;
  body?: RGB;
  size?: number;
  confidence?: number;
  offset?: number;
  inset?: number;
  centre?: RGB;
};

function fixture(
  i: number,
  {
    left = reflector,
    right = reflector,
    body = grey,
    size = 88,
    confidence = 0.9,
    offset = 0,
    inset = 0,
    centre,
  }: Appearance = {},
) {
  const width = 200;
  const height = 128;
  const x = 80 - i + offset;
  const y = 24;
  const h = Math.floor(size * 0.8);
  const rgb = new Uint8Array(width * height * 3);
  const paint = (colour: RGB, l: number, t: number, w: number, r: number) => {
    for (let j = t; j < t + r; j++)
      for (let k = l; k < l + w; k++) {
        if (k >= 0 && k < width && j < height)
          rgb.set(colour, 3 * (width * j + k));
      }
  };
  paint(body, x, y, size, h);
  const lampY = y + Math.floor(h * 0.47);
  paint(left, x + 4 + inset, lampY, 12, 6);
  paint(right, x + size - 16 - inset, lampY, 12, 6);
  if (centre) paint(centre, x + Math.floor(size / 2) - 6, y + 9, 12, 4);
  return sampleSignal(
    rgb,
    width,
    height,
    i / 10,
    { x: x / width, y: y / height, width: size / width, height: h / height },
    confidence,
  );
}
function sequence(change: (i: number) => Appearance) {
  return Array.from({ length: 56 }, (_, i) => fixture(i, change(i)));
}
const on = (i: number) => i % 7 < 3;
const pulse = (i: number) => (on(i) ? amber : reflector);

test('steady visible rear lamps can flag a review, without claiming a violation', () => {
  const samples = sequence(() => ({}));
  const result = analyzeSignal(samples, crossing);
  assert.equal(result.status, 'suspect');
  assert.equal(result.visibleSeconds, 4);
  assert.equal(result.flashes, 0);
  assert.equal(analyzeSignal(samples.slice(22), crossing).status, 'unclear');
  assert.equal(
    analyzeSignal(
      samples.filter((_, i) => i < 20 || i >= 28),
      crossing,
    ).status,
    'unclear',
  );
  assert.equal(
    analyzeSignal(
      samples.filter((_, i) => i % 2 === 0),
      crossing,
    ).status,
    'unclear',
  );
  assert.equal(analyzeSignal(samples.slice(0, 30), crossing).status, 'unclear');
});

test('amber and red unilateral repeaters follow the tracked rear, in either direction', () => {
  for (const colour of [red, amber]) {
    for (const direction of ['left', 'right'] as const) {
      const samples = sequence((i) => ({
        [direction]: on(i) ? colour : reflector,
      }));
      const result = analyzeSignal(samples, { ...crossing, direction });
      assert.equal(result.status, 'flashing');
      assert.ok(result.flashes >= 4);
      assert.equal(
        analyzeSignal(samples, {
          ...crossing,
          direction: direction === 'left' ? 'right' : 'left',
        }).status,
        'unclear',
      );
    }
  }
});

test('hazards, braking, single flashes and signals seen only after the crossing need review', () => {
  const fixtures: Array<(i: number) => Appearance> = [
    (i) => ({ left: pulse(i), right: pulse(i) }),
    (i) => ({
      left: i > 17 ? red : reflector,
      right: i > 17 ? red : reflector,
    }),
    (i) => ({ left: i >= 17 && i < 20 ? amber : reflector }),
    (i) => ({ left: i === 30 ? amber : reflector }),
    (i) => ({ left: i > 40 ? pulse(i) : reflector }),
    (i) => ({ left: i < 16 ? pulse(i) : reflector }),
    () => ({ left: amber }),
  ];
  for (const change of fixtures) {
    assert.equal(
      analyzeSignal(sequence(change), crossing).status,
      'unclear',
      String(change),
    );
  }
});

test('dark, overexposed, small, clipped and obscured cars do not count as negative evidence', () => {
  const fixtures: Appearance[] = [
    { body: [0, 0, 0] },
    { body: [255, 255, 252] },
    { size: 36 },
    { offset: -75 },
    { left: grey },
    { right: grey },
    { confidence: 0.15 },
    { body: reflector },
    { left: [255, 15, 23], right: [255, 15, 23] },
  ];
  for (const change of fixtures)
    assert.equal(
      analyzeSignal(
        sequence(() => change),
        crossing,
      ).status,
      'unclear',
      JSON.stringify(change),
    );
  assert.equal(
    analyzeSignal(
      sequence((i) => ({ left: i >= 33 && i < 40 ? grey : reflector })),
      crossing,
    ).status,
    'unclear',
  );
});

test('a single strong peak cannot promote a separate weak reflection to a second flash', () => {
  const samples = sequence((i) => ({
    left:
      i >= 27 && i < 30 ? [98, 58, 12] : i >= 34 && i < 37 ? amber : reflector,
  }));
  const result = analyzeSignal(samples, crossing);
  assert.equal(result.status, 'unclear');
  assert.equal(result.flashes, 1);
});

test('a short opposite-side glint stays unclear and reviewable in both directions', () => {
  for (const direction of ['left', 'right'] as const) {
    const other = direction === 'left' ? 'right' : 'left';
    const samples = sequence((i) => ({
      left: red,
      right: red,
      [other]: i === 3 ? [86, 56, 12] : i === 4 ? [76, 56, 12] : red,
    }));
    const result = analyzeSignal(samples, { ...crossing, direction });
    assert.equal(result.status, 'unclear');
    assert.deepEqual(result.details, {
      risk: 'opposite-glint',
      leftFlashes: 0,
      rightFlashes: 0,
      leftVisible: 4,
      rightVisible: 4,
      weakChanges: 1,
      coverage: 1,
    });
    assert.match(
      result.reason,
      direction === 'left' ? /左后灯.*右侧/ : /右后灯.*左侧/,
    );
    const trace = traceSignal(samples, direction, crossing.seconds);
    assert.deepEqual(trace.details, result.details);
    assert.equal(trace.reason, result.reason);
    assert.equal(trace.samples[3][other], 2);
    assert.equal(trace.samples[3][direction], 1);
    assert.equal(traceSignal(samples).details, undefined);
  }
});

test('keep coverage and side visibility separate when one lamp disappears', () => {
  const result = analyzeSignal(
    sequence((i) => (i >= 20 && i < 38 ? { right: grey } : {})),
    crossing,
  );
  assert.equal(result.status, 'unclear');
  assert.equal(result.details?.risk, 'hidden');
  assert.equal(result.visibleSeconds, 0.2);
  assert.equal(result.details?.leftVisible, 4);
  assert.equal(result.details?.rightVisible, 0.2);
  assert.equal(result.details?.coverage, 0.55);
  assert.equal(
    analyzeSignal(
      sequence(() => ({ inset: 21 })),
      crossing,
    ).details?.risk,
    'hidden',
  );
});

test('distinguish synchronized hazards, sustained braking and the centre stop lamp', () => {
  const hazards = analyzeSignal(
    sequence((i) => ({ left: pulse(i), right: pulse(i) })),
    crossing,
  );
  assert.equal(hazards.details?.risk, 'bilateral');
  assert.match(hazards.reason, /双闪/);
  const braking = analyzeSignal(
    sequence((i) => (i > 23 ? { left: red, right: red } : {})),
    crossing,
  );
  assert.equal(braking.details?.risk, 'bilateral');
  assert.match(braking.reason, /刹车/);
  const stop = analyzeSignal(
    sequence((i) => (on(i) ? { left: red, centre: red } : {})),
    crossing,
  );
  assert.equal(stop.details?.risk, 'bilateral');
  assert.match(stop.reason, /高位灯/);
  const badge = analyzeSignal(
    sequence((i) => ({ left: on(i) ? red : reflector, centre: red })),
    crossing,
  );
  assert.equal(badge.status, 'flashing');
});

test('do not promote ambient brightness steps or moving bright spots to repeaters', () => {
  const bright = sequence((i) =>
    i >= 7 && on(i) ? { left: amber, body: [165, 165, 165] } : {},
  );
  const change = analyzeSignal(bright, crossing);
  assert.equal(change.details?.risk, 'ambiguous');
  assert.equal(change.flashes, 0);
  assert.match(change.reason, /环境光/);
  const moving = sequence((i) =>
    i >= 7 && on(i)
      ? {
          left: amber,
          inset: i % 14 < 3 ? 18 : 0,
        }
      : {},
  );
  const glints = analyzeSignal(moving, crossing);
  assert.equal(glints.status, 'unclear');
  assert.match(glints.reason, /反光/);
  assert.equal(glints.flashes, 1);
});

test('use observed onsets for timing warnings and report pulse centres relative to crossing', () => {
  const check = (...starts: number[]) =>
    analyzeSignal(
      sequence((i) => ({
        left: starts.some((j) => i >= j && i < j + 3) ? amber : reflector,
      })),
      crossing,
    );
  const after = check(42, 49);
  assert.equal(after.status, 'unclear');
  assert.equal(after.details?.risk, 'late');
  assert.equal(after.details?.firstFlash, 0.3);
  assert.equal(after.details?.lastFlash, 1);
  assert.match(after.reason, /压线后/);
  const near = check(38, 45, 52);
  assert.equal(near.details?.risk, 'late');
  assert.match(near.reason, /临近压线/);
  assert.equal(check(6, 13, 20).details?.risk, 'early');
  assert.equal(check(25, 32, 39).details?.risk, 'flashing');
  assert.equal(check(23, 27, 38).details?.risk, 'ambiguous');
  assert.equal(check(7, 42, 49).details?.risk, 'ambiguous');
  const opposite = analyzeSignal(
    sequence((i) => ({ right: pulse(i) })),
    crossing,
  );
  assert.equal(opposite.details?.risk, 'opposite');
  assert.equal(opposite.details?.leftFlashes, 0);
  assert.equal(opposite.details?.rightFlashes, 8);
});
