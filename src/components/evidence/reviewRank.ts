import type { LaneCandidate, PickedVehicle } from '../../../electron/laneTypes';

// A review contributes at most once, even if edited or re-exported. Store
// coarse visual features alongside the existing local review, never pixels.
export type Feedback = {
  bucket: string;
  visibility: number;
  distance: number;
  positive: boolean;
};
type Car = LaneCandidate | PickedVehicle;
function features(car: Car) {
  const signal = car.signal;
  const bucket =
    signal.details?.risk ??
    (signal.flashes >= 2
      ? 'flashing'
      : signal.visibleSeconds < 2.4
        ? 'hidden'
        : signal.flashes === 0
          ? 'quiet'
          : 'ambiguous');
  const point = car.track.reduce((a, b) =>
    Math.abs(a.seconds - car.seconds) < Math.abs(b.seconds - car.seconds)
      ? a
      : b,
  );
  return {
    bucket,
    visibility: Math.min(1, signal.visibleSeconds / 4),
    distance: Math.min(1, point.width / 0.22),
  };
}
export function confirmation(
  car: Car | undefined,
  signal: string,
  anchor: number,
): Feedback | undefined {
  if (!car || !car.track.length || Math.abs(anchor - car.seconds) > 0.25)
    return;
  if (signal === '未见转向灯闪烁' || signal === '疑似打灯较晚')
    return { ...features(car), positive: true };
  if (signal === '可见转向灯闪烁') return { ...features(car), positive: false };
}

// A small regularized similarity vote nudges ordering within a review group.
// Neither the original lamp assessment nor the set of results depends on it.
export function reviewScore(car: LaneCandidate, feedback: Feedback[]) {
  const f = features(car);
  let sum = 0,
    weight = 0;
  for (const sample of feedback) {
    if (
      sample.bucket !== f.bucket ||
      !Number.isFinite(sample.visibility) ||
      !Number.isFinite(sample.distance)
    )
      continue;
    const k = Math.max(
      0,
      1 -
        Math.abs(sample.visibility - f.visibility) * 0.8 -
        Math.abs(sample.distance - f.distance) * 0.7,
    );
    weight += k;
    sum += k * (sample.positive ? 1 : -1);
  }
  return (
    car.confidence * 0.65 +
    f.visibility * 0.21 +
    f.distance * 0.14 +
    (sum / (weight + 4)) * 0.24
  );
}
