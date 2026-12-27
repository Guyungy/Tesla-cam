import type {
  LaneBox,
  LaneCrossing,
  LaneFrame,
  LaneLine,
  TrackPoint,
} from './laneTypes.js';

type Sample = TrackPoint & { frame: number };
type Observation = { point: Sample; x: number; slope: number; offset: number };
type Hit = Omit<LaneCrossing, 'track'>;
const FIRM = 0.25;
const center = (p: LaneBox) => p.x + p.width / 2;
const foot = (p: LaneBox) => p.y + p.height;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const median = (values: number[]) => {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (values[mid] + values[values.length - 1 - mid]) / 2;
};

function overlap(a: LaneBox, b: LaneBox) {
  return (
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(foot(a), foot(b)) - Math.max(a.y, b.y))
  );
}

/** Constant-velocity prediction in box widths; allow one missed detection at 4 Hz. */
function matchCost(track: Sample[], b: Sample) {
  const a = track[track.length - 1];
  const elapsed = b.seconds - a.seconds;
  if (elapsed <= 0 || elapsed > 0.56 || b.frame - a.frame > 2) return Infinity;
  const scale = Math.max(
    Math.abs(Math.log(b.width / a.width)),
    Math.abs(Math.log(b.height / a.height)),
  );
  if (scale > 0.47) return Infinity;
  const before = track[Math.max(0, track.length - 3)];
  const velocity =
    before === a
      ? 0
      : (center(a) - center(before)) / (a.seconds - before.seconds);
  const dx =
    (Math.abs(center(b) - center(a) - velocity * elapsed) /
      (a.width + b.width)) *
    2;
  const dy = (Math.abs(foot(a) - foot(b)) / (a.height + b.height)) * 2;
  if (dx > 0.62 || dy > 0.43) return Infinity;
  const area = overlap(a, b);
  const iou = area / (a.width * a.height + b.width * b.height - area);
  if (iou < 0.1 && (before === a || dx > 0.25)) return Infinity;
  return (
    dx + dy + 0.6 * scale + 0.4 * (1 - iou) + 0.25 * (b.frame - a.frame - 1)
  );
}

/** Assign each observation once, independent of the detector's confidence order. */
function associate(frames: LaneFrame[]) {
  const tracks: Sample[][] = [];
  frames.forEach(({ seconds, vehicles }, frame) => {
    const points: Sample[] = [];
    for (const v of vehicles) {
      if (
        v.width < 0.025 ||
        v.height < 0.028 ||
        v.confidence < 0.15 ||
        foot(v) < 0.34
      )
        continue;
      // A foreground vehicle covering much of the box makes target identity unsafe.
      const obscured = vehicles.some(
        (other) =>
          other !== v &&
          other.confidence >= FIRM &&
          foot(other) > foot(v) &&
          overlap(v, other) > 0.45 * v.width * v.height,
      );
      if (!obscured)
        points.push({
          frame,
          seconds,
          x: v.x,
          y: v.y,
          width: v.width,
          height: v.height,
          confidence: v.confidence,
        });
    }
    const edges = [];
    for (const track of tracks) {
      if (frame - track[track.length - 1].frame > 2) continue;
      for (const point of points) {
        // Rescue a dim or partially hidden target using low-score detections
        // only after a confident association. Never seed or indefinitely
        // extend a track from weak proposals.
        const weak = point.confidence < FIRM;
        if (
          weak &&
          (track.length < 2 ||
            track.slice(-2).every((p) => p.confidence < FIRM))
        )
          continue;
        const cost = matchCost(track, point);
        if (cost < (weak ? 0.79 : 1.14))
          edges.push({ track, point, cost: cost + (weak ? 2 : 0) });
      }
    }
    const used = new Set<Sample>();
    for (const { track, point } of edges.sort((a, b) => a.cost - b.cost)) {
      if (used.has(point) || track[track.length - 1].frame === frame) continue;
      track.push(point);
      used.add(point);
    }
    for (const p of points)
      if (!used.has(p) && p.confidence >= FIRM) tracks.push([p]);
  });
  return tracks.filter((track) => track.length >= 6);
}

function trackPoint({
  seconds,
  x,
  y,
  width,
  height,
  confidence,
}: Sample): TrackPoint {
  return { seconds, x, y, width, height, confidence };
}

/** Vehicles available to pick in a paused frame, independent of lane markings.
 * Require a real detection within half a 4 Hz step plus segment rounding. */
export function visibleVehicleTracks(
  frames: LaneFrame[],
  at: number,
): TrackPoint[][] {
  const window = frames.filter((f) => Math.abs(f.seconds - at) <= 5);
  const visible = [];
  for (const track of associate(window)) {
    const box = track.reduce((a, b) =>
      Math.abs(b.seconds - at) < Math.abs(a.seconds - at) ? b : a,
    );
    if (box.seconds < at - 0.14 || box.seconds > at + 0.14) continue;
    // Reject short bursts and intermittent detections around the selected car.
    const nearby = track.filter(
      (p) => Math.abs(p.seconds - box.seconds) <= 1.5,
    );
    const first = nearby[0],
      last = nearby[nearby.length - 1];
    const coverage = nearby.length / (last.frame - first.frame + 1);
    const quality = median(nearby.map((p) => p.confidence));
    if (last.seconds - first.seconds < 1 || coverage < 0.7 || quality < 0.35)
      continue;
    const score =
      Math.sqrt(box.width * box.height) * (box.confidence + quality) * coverage;
    visible.push({ track, box, score });
  }

  const kept: typeof visible = [];
  for (const target of visible.sort((a, b) => b.score - a.score)) {
    const a = target.box;
    if (
      kept.some(
        ({ box: b }) =>
          overlap(a, b) >
          0.65 * Math.min(a.width * a.height, b.width * b.height),
      )
    )
      continue;
    kept.push(target);
    if (kept.length === 10) break;
  }
  return kept.map(({ track }) => track.map(trackPoint));
}

/** Project only the nearby end of a visible stripe to the vehicle's contact row. */
function observe(point: Sample, line: LaneLine): Observation | undefined {
  const y = foot(point);
  let gap = Math.min(0.112, point.height * 0.82);
  let best: Observation | undefined;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1],
      b = line[i];
    if (Math.abs(a.y - b.y) < 0.003) continue;
    const distance = Math.max(
      0,
      Math.min(a.y, b.y) - y,
      y - Math.max(a.y, b.y),
    );
    if (distance > gap) continue;
    const slope = (b.x - a.x) / (b.y - a.y);
    if (Math.abs(slope) > 3.5) continue;
    const x = a.x + slope * (y - a.y);
    const offset = (center(point) - x) / point.width;
    if (Math.abs(offset) > 1.75) continue;
    best = { point, x, slope, offset };
    gap = distance;
  }
  return best;
}

/** Never let the nearest mark switch sides by jumping to a neighbouring stripe. */
function lineRuns(track: Sample[], frames: LaneFrame[]) {
  const runs: Observation[][] = [];
  for (const point of track) {
    for (const line of frames[point.frame].lines) {
      const obs = observe(point, line);
      if (!obs) continue;
      let best: Observation[] | undefined;
      let limit = 0.015 + 0.1 * point.width;
      for (const run of runs) {
        const last = run[run.length - 1];
        const elapsed = point.seconds - last.point.seconds;
        if (
          elapsed <= 0 ||
          elapsed > 0.8 ||
          Math.abs(last.slope - obs.slope) > 0.85
        )
          continue;
        const expected =
          last.x +
          ((foot(point) - foot(last.point)) * (last.slope + obs.slope)) / 2;
        // A missed dash allows slightly more drift at the next observation.
        const distance = Math.abs(expected - obs.x) * (elapsed > 0.4 ? 0.7 : 1);
        if (distance > limit) continue;
        best = run;
        limit = distance;
      }
      if (best) best.push(obs);
      else runs.push([obs]);
    }
  }
  return runs.filter((r) => r.length >= 6);
}

function lineHits(runs: Observation[][]) {
  const hits: Hit[] = [];
  for (const run of runs) {
    for (let i = 2; i < run.length - 1; i++) {
      const a = run[i - 1],
        b = run[i];
      if (
        a.offset * b.offset > 0 ||
        a.offset === b.offset ||
        b.point.seconds - a.point.seconds > 0.56 ||
        Math.abs(b.offset - a.offset) > 0.5 * (b.point.frame - a.point.frame)
      )
        continue;
      const sign = Math.sign(b.offset - a.offset);
      const seconds =
        a.point.seconds +
        (b.point.seconds - a.point.seconds) *
          Math.abs(a.offset / (b.offset - a.offset));
      const window = run.filter(
        (o) => Math.abs(o.point.seconds - seconds) <= 2.25,
      );
      const before = window.filter(
        (o) => o.point.seconds < seconds && sign * o.offset < -0.12,
      );
      const after = window.filter(
        (o) => o.point.seconds > seconds && sign * o.offset > 0.12,
      );
      if (window.length < 6 || before.length < 2 || after.length < 2) continue;
      const first = before[0].point,
        last = after[after.length - 1].point;
      if (last.seconds - first.seconds < 0.95) continue;
      const width = (first.width + last.width) / 2;
      if (sign * (center(last) - center(first)) < Math.max(0.025, 0.28 * width))
        continue;
      const shift =
        sign *
        (median(after.map((o) => o.offset)) -
          median(before.map((o) => o.offset)));
      if (shift < 0.5) continue;
      const reversals = window.filter(
        (o) => sign * (o.point.seconds - seconds) * o.offset < -0.09,
      );
      if (reversals.length > 1) continue;
      const quality = median(window.map((o) => o.point.confidence));
      if (
        quality < 0.35 ||
        (a.point.confidence < FIRM && b.point.confidence < FIRM)
      )
        continue;
      hits.push({
        basis: 'line',
        direction: sign > 0 ? 'right' : 'left',
        seconds,
        confidence:
          0.49 +
          0.22 * quality +
          0.15 * clamp(shift / 1.5) +
          0.1 * clamp(window.length / 10),
      });
    }
  }
  return hits;
}

/** Non-metric perspective compensation. Straight approach grows the box and
 * its horizontal distance from the vanishing point together. */
function lateral(p: Sample) {
  return (center(p) - 0.5) / p.width;
}

/** Compare movement over the same time interval. A steering correction alone
 * cannot invalidate an independent manoeuvre relative to lane paint. */
function sharedDrift(
  track: Sample[],
  tracks: Sample[][],
  frames: LaneFrame[],
  hit: Hit,
) {
  const window = track.filter((p) => Math.abs(p.seconds - hit.seconds) <= 1.8);
  const first = window[0],
    last = window[window.length - 1];
  const delta = center(last) - center(first);
  if (Math.abs(delta) < 0.025) return false;
  // Speed-weighted steering acts only as corroboration. Ignore missing
  // telemetry and steering while stopped.
  const turning =
    window.filter((p) => {
      const { steeringAngleDeg, speedKmh } = frames[p.frame];
      return (
        speedKmh !== undefined &&
        speedKmh > 5 &&
        Math.abs(steeringAngleDeg ?? 0) * speedKmh >= 200
      );
    }).length >= Math.max(3, window.length * 0.25);
  let aligned = 0;
  for (const other of tracks) {
    if (other === track) continue;
    const a = other.find((p) => p.frame === first.frame);
    const b = other.find((p) => p.frame === last.frame);
    if (!a || !b || Math.abs(Math.log(a.width / b.width)) > 0.46) continue;
    const drift = center(b) - center(a);
    if (Math.abs(drift - delta) <= Math.abs(delta) * 0.38) aligned++;
  }
  // A confirmed stripe crossing requires stronger contrary evidence than
  // a motion-only hint. In particular keep cut-ins during gentle turns.
  return hit.basis === 'line'
    ? turning && aligned >= 2
    : aligned >= (turning ? 1 : 2);
}

function motionHits(
  track: Sample[],
  tracks: Sample[][],
  runs: Observation[][],
) {
  const hits: Hit[] = [];
  for (let i = 0; i < track.length; i++) {
    const a = track[i];
    for (let j = i + 9; j < track.length; j++) {
      const b = track[j];
      const span = b.seconds - a.seconds;
      if (span > 4.5) break;
      if (span < 1.5 || b.frame - a.frame > j - i + 1) continue;
      const width = (a.width + b.width) / 2;
      const delta = center(b) - center(a);
      const sign = Math.sign(delta);
      const change = sign * (lateral(b) - lateral(a));
      if (
        width < 0.06 ||
        Math.abs(delta) < Math.max(0.064, width * 0.95) ||
        Math.abs(delta) > width * 2.8 ||
        change < 1.04 ||
        Math.abs(Math.log(a.width / b.width)) > 0.42 ||
        Math.abs(center(b) - 0.5) > 0.26 ||
        Math.min(Math.abs(center(a) - 0.5), Math.abs(center(b) - 0.5)) > 0.17
      )
        continue;
      // With no line to confirm a crossing, require the car to settle ahead.
      // This rejects vehicles sweeping through a bend or leaving the image.
      if (
        !track[j + 3] ||
        track
          .slice(j + 1, j + 7)
          .some(
            (p) =>
              Math.abs(center(p) - center(b)) > b.width * 0.35 ||
              Math.abs(Math.log(p.width / b.width)) > 0.3,
          )
      )
        continue;
      const points = track.slice(i, j + 1);
      if (
        points.some(
          (p) => p.x < 0.005 || p.x + p.width > 0.995 || foot(p) > 0.98,
        )
      )
        continue;
      const travel = points
        .slice(1)
        .reduce(
          (sum, p, k) => sum + Math.abs(center(p) - center(points[k])),
          0,
        );
      if (Math.abs(delta) / travel < 0.76) continue;
      // A line remaining on the same side throughout the move contradicts a
      // crossing. Also veto common motion from steering / camera movement.
      if (
        runs.some((run) => {
          const seen = run.filter(
            (o) => o.point.seconds >= a.seconds && o.point.seconds <= b.seconds,
          );
          return (
            seen.length >= points.length * 0.65 &&
            seen.every((o) => o.offset * seen[0].offset > 0)
          );
        })
      )
        continue;
      const peers = [];
      for (const other of tracks) {
        if (track === other) continue;
        const start = other.find((p) => p.frame === a.frame);
        const end = other.find((p) => p.frame === b.frame);
        if (start && end) peers.push(center(end) - center(start));
      }
      if (peers.length && sign * median(peers) > 0.5 * Math.abs(delta))
        continue;
      const mid = points.find(
        (p) => sign * (center(p) - center(a)) >= Math.abs(delta) / 2,
      )!;
      hits.push({
        basis: 'motion',
        direction: sign > 0 ? 'right' : 'left',
        seconds: mid.seconds,
        confidence: 0.26 + 0.16 * clamp(change / 2) + 0.1 * mid.confidence,
      });
    }
  }
  return hits;
}

export function findLaneCrossings(frames: LaneFrame[]): LaneCrossing[] {
  const tracks = associate(frames);
  const results: LaneCrossing[] = [];
  for (const track of tracks) {
    const runs = lineRuns(track, frames);
    const hits = lineHits(runs);
    if (!hits.length) hits.push(...motionHits(track, tracks, runs));
    const kept: Hit[] = [];
    for (const hit of hits.sort((a, b) => b.confidence - a.confidence)) {
      if (
        kept.some(
          (h) =>
            hit.basis === 'motion' || Math.abs(h.seconds - hit.seconds) < 2,
        )
      )
        continue;
      if (sharedDrift(track, tracks, frames, hit)) continue;
      kept.push(hit);
      const samples = track.filter(
        (p) => p.seconds >= hit.seconds - 5 && p.seconds <= hit.seconds + 2.5,
      );
      results.push({
        ...hit,
        track: samples.map(trackPoint),
      });
    }
  }
  return results.sort((a, b) => a.seconds - b.seconds);
}
