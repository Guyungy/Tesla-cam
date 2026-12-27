import type { LaneCandidate, TrackPoint } from './laneTypes.js';

/** Use the same short-gap interpolation for tail-light sampling and the review overlay. */
export function trackAt(
  track: TrackPoint[],
  seconds: number,
): TrackPoint | undefined {
  const index = track.findIndex((p) => p.seconds >= seconds);
  const b = track[index],
    a = index < 0 ? track.at(-1) : track[index - 1];
  if (b && Math.abs(b.seconds - seconds) < 0.001) return b;
  if (!a || !b || b.seconds - a.seconds > 0.55) return;
  const ratio = (seconds - a.seconds) / (b.seconds - a.seconds);
  return {
    seconds,
    x: a.x + (b.x - a.x) * ratio,
    y: a.y + (b.y - a.y) * ratio,
    width: a.width + (b.width - a.width) * ratio,
    height: a.height + (b.height - a.height) * ratio,
    confidence:
      Math.min(a.confidence, b.confidence) *
      (b.seconds - a.seconds > 0.35 ? 0.65 : 1),
  };
}

/** Overlapping manual saves can refer to the very same front file and vehicle. */
export function crossingKey(file: string, offset: number, c: LaneCandidate) {
  const p = trackAt(c.track, c.seconds) ?? c.track[0];
  return [
    'lane',
    file,
    Math.round((c.seconds - offset) * 4),
    c.direction,
    Math.round((p.x + p.width / 2) * 32),
    Math.round((p.y + p.height / 2) * 32),
  ].join('|');
}

// Keep these reviews distinct from a negative signal judgement. "flashes"
// counts pulses on the side of the maneuver, never the opposite side.
export function supplementalReview(c: LaneCandidate) {
  return (
    c.basis === 'line' &&
    c.signal.status === 'unclear' &&
    c.signal.visibleSeconds >= 3 &&
    c.signal.flashes === 0
  );
}

export function priorityReview(c: LaneCandidate) {
  if (c.signal.status === 'suspect') return true;
  const risk = c.signal.details?.risk;
  return (
    c.basis === 'line' &&
    c.signal.status === 'unclear' &&
    ((risk === 'opposite-glint' && c.signal.visibleSeconds >= 2.4) ||
      (risk === 'late' && c.signal.visibleSeconds >= 1.5))
  );
}

export function reviewRank(c: LaneCandidate) {
  if (priorityReview(c)) return 0;
  if (supplementalReview(c)) return 1;
  return c.signal.status === 'flashing' ? 3 : 2;
}

export function compareCandidates(a: LaneCandidate, b: LaneCandidate) {
  return (
    reviewRank(a) - reviewRank(b) ||
    Number(a.basis !== 'line') - Number(b.basis !== 'line') ||
    b.confidence - a.confidence
  );
}
