import type { LaneBox, TrackPoint } from './laneTypes.js';

/** Relative inspection scores, not recognition probabilities. All coordinates
 * refer to the unmodified front frame, and times stay on the input timeline. */
export type FrameQuality = {
  seconds: number;
  score: number;
  level: 'good' | 'fair' | 'poor';
  reason: string;
  box?: LaneBox;
  plate?: LaneBox;
  plateScore: number;
};

export type QualitySelection = {
  shots?: [FrameQuality, FrameQuality, FrameQuality];
  plate?: FrameQuality & { plate: LaneBox };
  reason: string;
};

const unit = (value: number) => Math.max(0, Math.min(1, value));

// The colour of plate stock and tightly spaced vertical strokes should both
// stand out from the surrounding bodywork. A uniformly blue car, a bright
// bumper edge or a pair of lamps alone is insufficient. No text is inferred.
function findPlate(
  colour: Int32Array,
  edges: Int32Array,
  stride: number,
  rows: number,
) {
  function mean(map: Int32Array, x: number, y: number, w: number, h: number) {
    const i = y * stride + x;
    const j = i + h * stride;
    return (map[i] + map[j + w] - map[i + w] - map[j]) / (w * h);
  }
  const cols = stride - 1;
  let best;
  let peak = 0;
  for (const fraction of [0.15, 0.19, 0.23, 0.27, 0.31]) {
    const w = Math.round(cols * fraction);
    const h = Math.round(w / 3.4);
    if (w < 19 || h * 4 > rows) continue;
    const step = Math.max(1, Math.floor(h / 4));
    const side = Math.floor(w / 3);
    for (
      let y = Math.round(rows * 0.29);
      y + h / 2 < rows * 0.79 && y + 2 * h <= rows;
      y += step
    ) {
      for (
        let x = Math.round(cols * 0.23 - w / 2);
        x + w / 2 < cols * 0.77;
        x += step
      ) {
        const cover = mean(colour, x, y, w, h);
        if (cover < 0.23) continue;
        const surround =
          (mean(colour, x, y - h, w, h) + mean(colour, x, y + h, w, h)) / 2;
        const isolation = cover - surround;
        if (isolation < 0.16) continue;
        const ends = Math.min(
          mean(colour, x, y, side, h),
          mean(colour, x + w - side, y, side, h),
        );
        if (ends < 0.14) continue;
        const texture = mean(edges, x, y, w, h);
        if (texture < 3.5) continue;
        const weakest = Math.min(
          mean(edges, x, y, side, h),
          mean(edges, x + side, y, side, h),
          mean(edges, x + w - side, y, side, h),
        );
        if (weakest < 1.8) continue;
        const detail =
          0.6 * unit((texture - 2) / 20) + 0.4 * unit(weakest / 15);
        const contrast = unit(isolation / 0.6);
        const score =
          0.34 * detail +
          0.32 * contrast +
          0.22 * unit(w / (cols * 0.25)) +
          0.12 * unit(ends / 0.7) -
          0.32 * Math.abs((x + w / 2) / cols - 0.5);
        if (score > peak) {
          peak = score;
          best = { x, y, w, h, detail, contrast };
        }
      }
    }
  }
  return best;
}

export function assessFrame(
  rgb: Uint8Array,
  width: number,
  height: number,
  seconds: number,
  point: TrackPoint | undefined,
): FrameQuality {
  const invalid = (reason: string): FrameQuality => ({
    seconds,
    score: 0,
    level: 'poor',
    reason,
    plateScore: 0,
  });
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 3 ||
    height < 3 ||
    rgb.length !== width * height * 3 ||
    !Number.isFinite(seconds) ||
    seconds < 0
  )
    return invalid('画面数据无效');
  if (
    !point ||
    ![point.x, point.y, point.width, point.height, point.confidence].every(
      Number.isFinite,
    ) ||
    point.confidence < 0.15 ||
    point.width <= 0 ||
    point.height <= 0
  )
    return invalid('未稳定跟踪到目标车');
  const x0 = unit(point.x);
  const y0 = unit(point.y);
  const bw = unit(point.x + point.width) - x0;
  const bh = unit(point.y + point.height) - y0;
  const visible = (bw * bh) / (point.width * point.height);
  if (bw <= 0 || bh <= 0 || visible < 0.8) return invalid('目标车超出画面');
  const box = { x: x0, y: y0, width: bw, height: bh };
  // Bound scratch space even if a nearby vehicle fills a high-resolution frame.
  const step = Math.max(1, Math.ceil(Math.max(bw * width, bh * height) / 640));
  const cols = Math.floor((bw * width) / step);
  const rows = Math.floor((bh * height) / step);
  if (cols < 18 || rows < 14) return invalid('目标车过小');
  const left = Math.floor(x0 * width);
  const top = Math.floor(y0 * height);
  const stride = cols + 1;
  const colour = new Int32Array(stride * (rows + 1));
  const edges = new Int32Array(colour.length);
  const luma = new Uint8Array(cols * rows);
  let dark = 0,
    clipped = 0,
    fine = 0,
    coarse = 0,
    total = 0;
  for (let y = 0; y < rows; y++) {
    let edgeSum = 0,
      colourSum = 0,
      colourHistory = 0;
    for (let x = 0; x < cols; x++) {
      const i = ((top + y * step) * width + left + x * step) * 3;
      const r = rgb[i],
        g = rgb[i + 1],
        b = rgb[i + 2];
      const j = y * cols + x;
      const v = (r + g * 2 + b) >> 2;
      luma[j] = v;
      if (v < 19) dark++;
      if (v > 241) clipped++;
      const tinted =
        v > 28 &&
        ((b > 84 && b > r + 52 && b > g + 5) ||
          (g > r + 13 && g > b + 12) ||
          (r > 110 && g > b + 50 && r > b + 72 && g >= r * 0.72));
      if (tinted) colourSum++;
      // A stroke must touch the coloured stock. Nearby grille texture must
      // not turn a plain coloured panel into a promising plate candidate.
      colourHistory = ((colourHistory << 1) | Number(tinted)) & 7;
      if (x >= 2 && colourHistory)
        edgeSum += Math.min(80, Math.max(0, Math.abs(v - luma[j - 2]) - 3));
      const k = (y + 1) * stride + x + 1;
      colour[k] = colour[k - stride] + colourSum;
      edges[k] = edges[k - stride] + edgeSum;
      if (
        x < 4 ||
        y < 4 ||
        y < rows * 0.15 ||
        y > rows * 0.87 ||
        x < cols * 0.08 ||
        x > cols * 0.92
      )
        continue;
      // Compare fine detail with local contrast. This reduces the advantage
      // of a bright but defocused vehicle over a darker, well-defined one.
      fine += Math.min(
        100,
        Math.max(
          0,
          Math.abs(v - luma[j - 1]) + Math.abs(v - luma[j - cols]) - 4,
        ),
      );
      coarse += Math.min(
        160,
        Math.abs(v - luma[j - 4]) + Math.abs(v - luma[j - 4 * cols]),
      );
      total++;
    }
  }
  const sharp =
    unit((fine / Math.max(1, coarse) - 0.12) / 0.32) *
    unit(fine / Math.max(1, total * 6));
  const exposure = unit(
    1 -
      Math.max(0, dark / luma.length - 0.2) * 1.4 -
      Math.max(0, clipped / luma.length - 0.035) * 3,
  );
  if (exposure < 0.08)
    return invalid(dark > clipped ? '目标车偏暗' : '画面过曝');
  if (coarse < total) return invalid('车身细节不足，可能被遮挡');
  const confidence = unit(point.confidence);
  const scale = unit((Math.min(bw * width, bh * height * 1.6) - 40) / 145);
  const cut =
    visible < 0.98 ||
    left === 0 ||
    top === 0 ||
    x0 + bw >= 0.998 ||
    y0 + bh >= 0.998;
  const angle = (bw * width) / (bh * height);
  const unstable = confidence < 0.37 || angle < 0.53 || angle > 2.45;
  const candidate =
    !cut && !unstable && exposure > 0.25
      ? findPlate(colour, edges, stride, rows)
      : undefined;
  let plate: LaneBox | undefined;
  let plateScore = 0;
  if (candidate) {
    const { x, y, w, h, detail, contrast } = candidate;
    // Retain a small border around the estimate so skewed plate edges survive.
    const padX = Math.ceil(Math.max(w * 0.28, (cols * 0.38 - w) / 2)),
      padY = Math.ceil(Math.max(h * 0.54, (rows * 0.18 - h) / 2));
    const x1 = Math.max(0, x - padX),
      y1 = Math.max(0, y - padY);
    plate = {
      x: (left + x1 * step) / width,
      y: (top + y1 * step) / height,
      width: ((Math.min(cols, x + w + padX) - x1) * step) / width,
      height: ((Math.min(rows, y + h + padY) - y1) * step) / height,
    };
    plateScore = Math.round(
      100 *
        (0.55 * detail + 0.25 * contrast + 0.2 * confidence) *
        unit((w * step - 12) / 36) *
        (0.6 + 0.4 * exposure),
    );
  }
  const score = Math.round(
    (23 * scale +
      18 * confidence +
      35 * sharp +
      10 * exposure +
      0.14 * plateScore) *
      (0.35 + 0.65 * exposure) *
      (cut || unstable ? 0.45 : 1),
  );
  let reason = plate ? '号牌区域清晰度有限' : '未定位到可靠号牌区域';
  if (cut) reason = '车身出画或被截断';
  else if (unstable) reason = '跟踪不稳或车身角度过大';
  else if (exposure < 0.6) reason = dark > clipped ? '目标车偏暗' : '画面过曝';
  else if (scale < 0.25) reason = '目标车较远';
  else if (sharp < 0.22) reason = '画面模糊或细节不足';
  else if (plateScore >= 60) reason = '车身和号牌区域较清晰';
  const level =
    score < 45 || sharp < 0.12 || scale < 0.25 || cut || unstable
      ? 'poor'
      : score >= 70 && sharp >= 0.45
        ? 'good'
        : 'fair';
  return { seconds, score, level, reason, box, plate, plateScore };
}

export function chooseFrames(
  frames: FrameQuality[],
  anchor: number,
): QualitySelection {
  if (!Number.isFinite(anchor) || anchor < 0) return { reason: '压线时间无效' };
  const samples = frames
    .filter(
      (f) =>
        f.box &&
        f.score > 0 &&
        f.seconds >= 0 &&
        Math.abs(f.seconds - anchor) <= 4.001,
    )
    .sort((a, b) => a.seconds - b.seconds);
  // Reject transient box jumps relative to neighbouring tracked positions.
  // An occluding vehicle can look sharper than the original target.
  const stable = samples.filter((f, i) => {
    const a = samples[i - 1],
      b = samples[i + 1];
    if (!a || !b || b.seconds - a.seconds > 0.55 || b.seconds <= a.seconds)
      return true;
    const t = (f.seconds - a.seconds) / (b.seconds - a.seconds);
    const p = f.box!,
      l = a.box!,
      r = b.box!;
    const expected = (x: number, y: number) => x + t * (y - x);
    const w = expected(l.width, r.width),
      h = expected(l.height, r.height);
    return (
      p.width > w * 0.59 &&
      p.width < w * 1.6 &&
      p.height > h * 0.59 &&
      p.height < h * 1.6 &&
      Math.abs(
        p.x + p.width / 2 - expected(l.x + l.width / 2, r.x + r.width / 2),
      ) <
        w * 0.38 &&
      Math.abs(
        p.y + p.height / 2 - expected(l.y + l.height / 2, r.y + r.height / 2),
      ) <
        h * 0.3
    );
  });
  const plate = stable
    .filter(
      (f): f is FrameQuality & { plate: LaneBox } =>
        !!f.plate && f.plateScore >= 22,
    )
    .sort((a, b) => b.plateScore - a.plateScore || b.score - a.score)[0];
  function select(direction: -1 | 0 | 1) {
    let best: FrameQuality | undefined;
    let peak = -Infinity;
    for (const f of stable) {
      const d = f.seconds - anchor;
      if (direction ? d * direction < 0.65 : Math.abs(d) > 0.25) continue;
      const rank =
        f.score -
        Math.abs(d - direction * 2) * (direction ? 9 : 88) -
        (f.level === 'poor' ? 18 : 0);
      if (rank > peak) {
        best = f;
        peak = rank;
      }
    }
    return best;
  }
  const before = select(-1),
    crossing = select(0),
    after = select(1);
  if (!before || !crossing || !after)
    return {
      plate,
      reason: crossing
        ? '前后跟踪不足，请手动选帧'
        : '压线附近未稳定跟踪到目标车',
    };
  const shots: [FrameQuality, FrameQuality, FrameQuality] = [
    before,
    crossing,
    after,
  ];
  const poor = shots.find((f) => f.level === 'poor');
  return {
    shots,
    plate,
    reason: poor
      ? poor.reason + '，请手动核对'
      : !plate
        ? '未定位到可靠号牌区域，请核对原片'
        : plate.plateScore < 60
          ? '号牌区域清晰度有限，请核对原片'
          : '已按压线时间和清晰度选帧，请核对目标车辆',
  };
}
