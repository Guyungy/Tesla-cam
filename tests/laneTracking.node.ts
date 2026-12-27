// Run with Node 24: node --test tests/laneTracking.node.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  findLaneCrossings,
  visibleVehicleTracks,
} from '../electron/laneTracking.ts';
import type { LaneFrame, LaneVehicle } from '../electron/laneTypes.ts';

function car(cx: number, width = 0.1, bottom = 0.65): LaneVehicle {
  return {
    x: cx - width / 2,
    y: bottom - 0.1,
    width,
    height: 0.1,
    confidence: 0.84,
    label: 'car',
  };
}
function stripe(x: number, start = 0.55) {
  return [
    { x: x + (0.65 - start) * 0.65, y: start },
    { x: x - 0.13, y: 0.85 },
  ];
}

const frames = (
  make: (seconds: number, i: number) => Omit<LaneFrame, 'seconds'>,
) =>
  Array.from({ length: 33 }, (_, i) => ({ seconds: i / 4, ...make(i / 4, i) }));
const movement = (seconds: number) =>
  Math.min(0.085, Math.max(-0.085, (seconds - 5) * 0.06));

test('sustained crossing in both directions retains the same vehicle before and after the line', () => {
  for (const sign of [-1, 1]) {
    const series = frames((t, i) => {
      const traffic = [car(0.48 + sign * movement(t)), car(0.75)];
      return {
        vehicles: i % 2 ? traffic.reverse() : traffic,
        lines: [stripe(0.3), stripe(0.48, 0.68), stripe(0.64)],
      };
    });
    const candidates = findLaneCrossings(series);
    assert.equal(candidates.length, 1);
    const [hit] = candidates;
    assert.equal(hit.basis, 'line');
    assert.equal(hit.direction, sign > 0 ? 'right' : 'left');
    assert.ok(Math.abs(hit.seconds - 5) < 0.01);
    assert.ok(hit.track[0].seconds <= 1 && hit.track.at(-1)!.seconds >= 6.5);
    assert.ok(
      hit.track.every(
        (p) =>
          Math.abs(p.x + p.width / 2 - (0.48 + sign * movement(p.seconds))) <
          0.001,
      ),
    );
  }
});

test('changing to a nearby marking or road motion cannot flag a stationary car', () => {
  for (const x of [
    (t: number) => (t < 5 ? 0.56 : 0.4),
    (t: number) => 0.48 + movement(t),
  ]) {
    assert.deepEqual(
      findLaneCrossings(
        frames((t) => ({ vehicles: [car(0.48)], lines: [stripe(x(t))] })),
      ),
      [],
    );
  }
  assert.deepEqual(
    findLaneCrossings(
      frames((t) => ({
        vehicles: [car(0.43 + movement(t))],
        lines: [stripe(0.46 + movement(t))],
      })),
    ),
    [],
  );
});

test('occlusion around a crossing breaks the track; minor box jitter is not a crossing', () => {
  const missing = frames((t) => ({
    vehicles: Math.abs(t - 5) < 0.7 ? [] : [car(0.48 + movement(t))],
    lines: [stripe(0.48)],
  }));
  assert.deepEqual(findLaneCrossings(missing), []);
  const shake = frames((_, i) => ({
    vehicles: [car(0.48 + 0.012 * (i % 2 ? 1 : -1))],
    lines: [stripe(0.48)],
  }));
  assert.deepEqual(findLaneCrossings(shake), []);
});

test('common lateral drift and perspective scale change are not independent lane changes', () => {
  const group = frames((t) => ({
    vehicles: [car(0.42 + movement(t)), car(0.62 + movement(t))],
    lines: [],
  }));
  assert.deepEqual(findLaneCrossings(group), []);
  const approach = frames((t) => {
    const width = 0.045 + 0.023 * t;
    return { vehicles: [car(0.5 + 1.4 * width, width)], lines: [] };
  });
  assert.deepEqual(findLaneCrossings(approach), []);
});

test('a large lateral translation with no stripe is only a low-confidence motion hint', () => {
  const series = frames((t) => ({
    vehicles: [car(0.48 + movement(t))],
    lines: [],
  }));
  const hits = findLaneCrossings(series);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].basis, 'motion');
  assert.equal(hits[0].direction, 'right');
  assert.ok(hits[0].confidence < 0.53);
});

test('a close, slowly merging car remains identifiable across a missing detection and dashed paint', () => {
  const data = frames((seconds, i) => {
    const x = 0.55 - Math.max(-0.13, Math.min(0.13, (seconds - 5) * 0.06));
    return {
      vehicles: i === 20 ? [] : [{ ...car(x, 0.3), y: 0.47, height: 0.18 }],
      lines: i % 4 === 2 ? [] : [stripe(0.55, 0.75)],
    };
  });
  const hits = findLaneCrossings(data);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].basis, 'line');
  assert.equal(hits[0].direction, 'left');
  assert.ok(Math.abs(hits[0].seconds - 5) < 0.01);
  assert.ok(!hits[0].track.some((p) => p.seconds === 5));
});

test('nearby vehicles crossing different lines at the same time remain separate', () => {
  const data = frames((t, i) => {
    const pair = [car(0.35 + movement(t)), car(0.65 - movement(t))];
    return {
      vehicles: i % 2 ? pair : pair.reverse(),
      lines: [stripe(0.35), stripe(0.65)],
    };
  });
  const hits = findLaneCrossings(data);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits.map((h) => h.direction).sort(), ['left', 'right']);
  for (const h of hits) {
    assert.equal(h.basis, 'line');
    assert.ok(
      h.track.every((p) =>
        h.direction === 'right'
          ? p.x + p.width / 2 < 0.5
          : p.x + p.width / 2 > 0.5,
      ),
    );
  }
});

test('a vehicle sweeping through a bend without settling is not a motion candidate', () => {
  const data = frames((seconds) => ({
    vehicles: [car(0.7 - Math.abs(seconds - 4) * 0.1)],
    lines: [],
  }));
  assert.deepEqual(findLaneCrossings(data), []);
});

test('picking requires a real detection at the requested time, including near segment boundaries', () => {
  const data = frames((_, i) => ({
    vehicles: i === 16 ? [] : [car(0.5)],
    lines: [],
  }));
  // The association can bridge a missing frame, but it cannot be selected there.
  assert.deepEqual(visibleVehicleTracks(data, 4), []);
  assert.deepEqual(visibleVehicleTracks(data, 4.109), []);
  assert.equal(visibleVehicleTracks(data, 4.11).length, 1);
  assert.equal(visibleVehicleTracks(data, 3.89).length, 1);
  assert.deepEqual(visibleVehicleTracks(data, 3.891), []);
  assert.equal(visibleVehicleTracks(data, 0).length, 1);
  assert.equal(visibleVehicleTracks(data, 8).length, 1);
});

test('manual tracking is independent of crossing detection and trims to five seconds either side', () => {
  const data = Array.from({ length: 65 }, (_, i) => ({
    seconds: i / 4,
    vehicles: [car(0.65), car(0.3, 0.18)],
    lines: [],
  }));
  const tracks = visibleVehicleTracks(data, 8);
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0][0].width, 0.18);
  for (const track of tracks) {
    assert.equal(track.length, 41);
    assert.equal(track[0].seconds, 3);
    assert.equal(track.at(-1)!.seconds, 13);
    assert.ok(track.every((p) => !('frame' in p)));
  }
  assert.deepEqual(findLaneCrossings(data), []);
});

test('manual picker drops brief, intermittent and low-confidence detections', () => {
  const data = frames((_, i) => ({
    vehicles: [
      ...(i % 2 === 0 ? [car(0.2)] : []),
      ...(Math.abs(i - 16) <= 2 ? [car(0.4)] : []),
      { ...car(0.6), confidence: 0.27 },
      car(0.8),
    ],
    lines: [],
  }));
  const tracks = visibleVehicleTracks(data, 4);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0][0].x, car(0.8).x);
});

test('manual picker prioritizes large, clear vehicles and deduplicates before applying the limit', () => {
  const traffic = Array.from({ length: 11 }, (_, i) =>
    car(0.24 + i * 0.066, 0.04),
  );
  const data = frames(() => ({
    vehicles: [
      ...traffic,
      { ...car(0.11, 0.15), confidence: 0.55 },
      car(0.12, 0.15),
    ],
    lines: [],
  }));
  const tracks = visibleVehicleTracks(data, 4);
  assert.equal(tracks.length, 10);
  assert.equal(tracks[0][0].confidence, 0.84);
  assert.equal(tracks[0][0].width, 0.15);
  assert.ok(tracks.slice(1).every((t) => t[0].width === 0.04));
});

test('two dim detections bridge an established distant car, never create one', () => {
  const data = frames((t, i) => ({
    vehicles: [
      {
        ...car(0.5 + movement(t) * 0.36, 0.028),
        y: 0.615,
        height: 0.035,
        confidence: i === 17 || i === 18 ? 0.19 : 0.72,
      },
    ],
    lines: [stripe(0.5)],
  }));
  const hits = findLaneCrossings(data);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].basis, 'line');
  assert.equal(hits[0].track[0].seconds, 0);
  assert.equal(visibleVehicleTracks(data, 4.25).length, 1);
  for (const f of data) f.vehicles[0].confidence = 0.19;
  assert.deepEqual(visibleVehicleTracks(data, 5), []);
  assert.deepEqual(findLaneCrossings(data), []);
});

test('steering supports a common drift veto but allows independent stripe crossings', () => {
  const series = (speedKmh: number, drift: boolean) =>
    frames((t) => ({
      steeringAngleDeg: -8,
      speedKmh,
      vehicles: [
        car(0.5 + movement(t)),
        car(0.25 + (drift ? movement(t) : 0)),
        car(0.75 + (drift ? movement(t) : 0)),
      ],
      lines: [stripe(0.5)],
    }));
  assert.deepEqual(findLaneCrossings(series(50, true)), []);
  assert.equal(findLaneCrossings(series(50, false))[0].basis, 'line');
  assert.equal(findLaneCrossings(series(0, true))[0].basis, 'line');
});
