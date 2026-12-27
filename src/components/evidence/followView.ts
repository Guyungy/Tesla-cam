import type { LaneBox, TrackPoint } from '../../../electron/laneTypes';

type Size = {
  videoWidth: number;
  videoHeight: number;
  clientWidth: number;
  clientHeight: number;
};

// Smooth the camera motion, never the original image or the detection box.
// Sample on both sides of the playhead so pause, seek and replay agree.
export function followView(
  size: Size,
  box: LaneBox,
  before: LaneBox | undefined,
  after: LaneBox | undefined,
  scale: number,
) {
  const {
    videoWidth: w,
    videoHeight: h,
    clientWidth: width,
    clientHeight: height,
  } = size;
  if (!(w && h && width && height && box.width > 0 && box.height > 0))
    return { zoom: 1, x: 0, y: 0 };
  const fit = Math.min(width / w, height / h);
  const avg = (key: keyof LaneBox) =>
    before && after ? (before[key] + box[key] * 2 + after[key]) / 4 : box[key];
  // A wider margin for the vertical axis leaves room for the toolbar.
  const zoom = Math.max(
    1,
    Math.min(
      8,
      (width * 0.55 * scale) / (avg('width') * w * fit),
      (height * 0.64 * scale) / (avg('height') * h * fit),
      (width * 0.9) / (box.width * w * fit),
      (height * 0.88) / (box.height * h * fit),
    ),
  );
  function offset(
    axis: 'x' | 'y',
    length: 'width' | 'height',
    pixels: number,
    span: number,
  ) {
    const center = box[axis] + box[length] / 2;
    const margin = Math.max(0, (span / pixels - box[length]) / 2);
    const smoothed = Math.max(
      center - margin,
      Math.min(center + margin, avg(axis) + avg(length) / 2),
    );
    const limit = Math.max(0, (pixels - span) / 2);
    return Math.max(-limit, Math.min(limit, (0.5 - smoothed) * pixels));
  }
  return {
    zoom,
    x: offset('x', 'width', w * fit * zoom, width),
    y: offset('y', 'height', h * fit * zoom, height),
  };
}

// Keep a short replay inside the contiguous track around the selected frame.
// When marking on a different car, retain the actual time and show the full view.
export function lampWindow(
  track: TrackPoint[],
  at: number,
  start: number,
  end: number,
) {
  const from = Math.max(start, at - 4);
  const to = Math.min(end, at + 1.5);
  const i = track.findIndex((p) => p.seconds >= at);
  if (
    i < 0 ||
    (track[i].seconds > at &&
      (!i || track[i].seconds - track[i - 1].seconds > 0.55))
  )
    return { from, to, tracked: false };
  let a = i,
    b = i;
  while (a > 0 && track[a].seconds - track[a - 1].seconds <= 0.55) a--;
  while (
    b + 1 < track.length &&
    track[b + 1].seconds - track[b].seconds <= 0.55
  )
    b++;
  const left = Math.max(from, track[a].seconds);
  const right = Math.min(to, track[b].seconds);
  return right - left >= 0.5
    ? { from: left, to: right, tracked: true }
    : { from, to, tracked: false };
}
