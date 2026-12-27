import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  compareCandidates,
  crossingKey,
  priorityReview,
  supplementalReview,
  trackAt,
} from '../electron/laneTrackAt.ts';
import type { LaneCandidate, TrackPoint } from '../electron/laneTypes.ts';
import {
  followView,
  lampWindow,
} from '../src/components/evidence/followView.ts';
import { vehicleCrop } from '../src/components/evidence/framePreview.ts';
import {
  confirmation,
  reviewScore,
} from '../src/components/evidence/reviewRank.ts';

const point = (seconds: number, x: number): TrackPoint => ({
  seconds,
  x,
  y: 0.5,
  width: 0.1,
  height: 0.09,
  confidence: 0.8,
});
const c: LaneCandidate = {
  seconds: 10,
  direction: 'right',
  basis: 'line',
  confidence: 0.8,
  track: [point(10, 0.4), point(10.25, 0.41)],
  signal: {
    status: 'suspect',
    flashes: 0,
    visibleSeconds: 4,
    reason: '未检测到明显闪烁',
  },
};

test('the target follows the vehicle only while tracked, hiding through long occlusions', () => {
  const points = [
    point(1, 0.1),
    point(1.25, 0.3),
    point(1.75, 0.4),
    point(2.5, 0.6),
  ];
  assert.equal(trackAt(points, 1.125)?.x, 0.2);
  assert.ok(trackAt(points, 1.5)!.confidence < 0.8);
  for (const seconds of [0, 2, 2.8])
    assert.equal(trackAt(points, seconds), undefined);
});

test('a brief glint opposite a crossing is prioritized without a new verdict', () => {
  const glint: LaneCandidate = {
    ...c,
    signal: {
      ...c.signal,
      status: 'unclear',
      details: {
        risk: 'opposite-glint',
        leftFlashes: 0,
        rightFlashes: 0,
        leftVisible: 4,
        rightVisible: 4,
        coverage: 1,
        weakChanges: 1,
      },
    },
  };
  assert(priorityReview(glint));
  assert.equal(glint.signal.status, 'unclear');
  assert(!priorityReview({ ...glint, basis: 'motion' }));
  assert(
    !priorityReview({
      ...glint,
      signal: { ...glint.signal, visibleSeconds: 1 },
    }),
  );
  assert(
    priorityReview({
      ...glint,
      signal: {
        ...glint.signal,
        details: { ...glint.signal.details!, risk: 'late' },
      },
    }),
  );
});

test('confirmation only adjusts similar reviews and ignores unrelated marks or unknown outcomes', () => {
  const baseline = reviewScore(c, []);
  const positive = confirmation(c, '未见转向灯闪烁', c.seconds)!;
  const negative = confirmation(c, '可见转向灯闪烁', c.seconds)!;
  assert(positive.positive && !negative.positive);
  assert.equal(confirmation(c, '无法判断', 10), undefined);
  assert.equal(confirmation(c, '待核对', 10), undefined);
  assert.equal(confirmation(c, '疑似打灯较晚', 13), undefined);
  assert(reviewScore(c, [positive]) > baseline);
  assert(reviewScore(c, [negative]) < baseline);
  assert.equal(reviewScore(c, [positive, negative]), baseline);
  assert.equal(reviewScore(c, [{ ...positive, bucket: 'hidden' }]), baseline);
  assert.equal(c.signal.status, 'suspect');
});

test('repeated saves merge the same crossing in the same source regardless of timeline start', () => {
  const key = crossingKey('a-front.mp4', 0, c);
  assert.equal(
    key,
    crossingKey('a-front.mp4', 60, {
      ...c,
      seconds: 70.003,
      track: [point(70, 0.4), point(70.25, 0.41)],
    }),
  );
  assert.notEqual(
    key,
    crossingKey('a-front.mp4', 0, { ...c, track: [point(10, 0.2)] }),
  );
  assert.notEqual(key, crossingKey('b-front.mp4', 0, c));
});

test('prioritize possible non-signals, then uncertain crossings over motion, then blinking', () => {
  const unclear: LaneCandidate = {
    ...c,
    signal: { ...c.signal, status: 'unclear' },
  };
  const flashing: LaneCandidate = {
    ...c,
    confidence: 0.99,
    signal: { ...c.signal, status: 'flashing' },
  };
  const motion: LaneCandidate = { ...unclear, basis: 'motion' };
  assert.deepEqual([flashing, motion, c, unclear].sort(compareCandidates), [
    c,
    unclear,
    motion,
    flashing,
  ]);
});

test('ambiguous light changes with a clear approach get a separate review tier', () => {
  const uncertain: LaneCandidate = {
    ...c,
    signal: { ...c.signal, status: 'unclear', visibleSeconds: 3 },
  };
  const obscured = {
    ...uncertain,
    signal: { ...uncertain.signal, visibleSeconds: 1 },
  };
  assert.equal(supplementalReview(uncertain), true);
  assert.equal(supplementalReview(c), false);
  assert.equal(supplementalReview(obscured), false);
  assert.equal(supplementalReview({ ...uncertain, basis: 'motion' }), false);
  assert.equal(
    supplementalReview({
      ...uncertain,
      signal: { ...uncertain.signal, flashes: 1 },
    }),
    false,
  );
  assert.deepEqual([obscured, uncertain, c].sort(compareCandidates), [
    c,
    uncertain,
    obscured,
  ]);
  assert.equal(uncertain.signal.status, 'unclear');
});

test('vehicle thumbnails keep both edges of a tracked car in a 3:2 frame', () => {
  for (const [x, y] of [
    [0, 0],
    [0.4, 0.6],
    [0.8, 0.8],
  ]) {
    const crop = vehicleCrop({ x, y, width: 0.2, height: 0.2 }, 2896, 1876);
    assert.ok(
      crop.x >= 0 &&
        crop.y >= 0 &&
        crop.x + crop.width <= 2896 &&
        crop.y + crop.height <= 1876,
    );
    assert.ok(crop.x <= x * 2896 && crop.x + crop.width >= (x + 0.2) * 2896);
    assert.ok(crop.y <= y * 1876 && crop.y + crop.height >= (y + 0.2) * 1876);
    assert.ok(Math.abs(crop.width / crop.height - 1.5) < 1e-6);
  }
});

test('follow magnifies distant cars and fits both sides through motion, zoom and letterboxing', () => {
  for (const [width, height] of [
    [1180, 320],
    [820, 630],
    [480, 600],
  ]) {
    const size = {
      clientWidth: width,
      clientHeight: height,
      videoWidth: 2896,
      videoHeight: 1876,
    };
    const scale = Math.min(width / 2896, height / 1876);
    for (const [w, h] of [
      [0.07, 0.09],
      [0.13, 0.15],
      [0.45, 0.37],
      [0.88, 0.91],
    ]) {
      for (const f of [0, 0.15, 0.5, 0.85, 1]) {
        const box = {
          x: (1 - w) * f,
          y: (1 - h) * (1 - f),
          width: w,
          height: h,
        };
        for (const boost of [0.4, 1, 1.4]) {
          const v = followView(
            size,
            box,
            { ...box, x: box.x + 0.06 },
            box,
            boost,
          );
          assert.ok(v.zoom >= 1 && v.zoom <= 8);
          for (const edge of [0, 1]) {
            const x = v.x + (box.x + edge * w - 0.5) * scale * v.zoom * 2896;
            const y = v.y + (box.y + edge * h - 0.5) * scale * v.zoom * 1876;
            assert.ok(
              Math.abs(x) <= width / 2 + 1e-6 &&
                Math.abs(y) <= height / 2 + 1e-6,
            );
          }
        }
      }
    }
  }
  const size = {
    clientWidth: 1180,
    clientHeight: 400,
    videoWidth: 2896,
    videoHeight: 1876,
  };
  const far = followView(size, point(1, 0.45), undefined, undefined, 1);
  const near = followView(
    size,
    { ...point(1, 0.45), height: 0.25 },
    undefined,
    undefined,
    1,
  );
  assert.ok(far.zoom > 5 && far.zoom > near.zoom);
});

test('lamp replay clips to the contiguous track, preserves the anchor, and respects media bounds', () => {
  const points = Array.from({ length: 41 }, (_, i) => point(i / 4, 0.55));
  assert.deepEqual(lampWindow(points, 5, 0, 10), {
    from: 1,
    to: 6.5,
    tracked: true,
  });
  assert.deepEqual(lampWindow(points, 5, 3, 6), {
    from: 3,
    to: 6,
    tracked: true,
  });
  const interrupted = points.filter((p) => p.seconds <= 3 || p.seconds >= 4);
  assert.deepEqual(lampWindow(interrupted, 5, 0, 10), {
    from: 4,
    to: 6.5,
    tracked: true,
  });
  assert.equal(lampWindow(interrupted, 3.5, 0, 10).tracked, false);
  assert.equal(lampWindow(points, 14, 0, 20).tracked, false);
  assert.equal(lampWindow([], 5, 0, 10).tracked, false);
});
