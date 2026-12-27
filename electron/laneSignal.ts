import type {
  LampTrace,
  LaneBox,
  LaneCrossing,
  SignalDetails,
  SignalResult,
} from './laneTypes.js';

type Side = 'left' | 'right';
type Colour = 'amber' | 'red';
type Point = { x: number; y: number };
type Lamp = {
  amber: number;
  red: number;
  y: number;
  visible: boolean;
  centres?: Record<Colour, Point>;
};
export type SignalSample = {
  seconds: number;
  left: Lamp;
  right: Lamp;
  centreRed?: number;
  luma?: number;
  issue?: string;
};

const dark: Lamp = { amber: 0, red: 0, y: 0, visible: false };
const minLampLevel = 65;

function histogram() {
  return {
    counts: new Uint32Array(256),
    x: new Float64Array(256),
    y: new Float64Array(256),
  };
}

// Average the brightest patch, retaining its position relative to the vehicle.
// Locate amber and red independently so a steady tail light cannot pin the
// position of a passing amber reflection.
function peak({ counts, x, y }: ReturnType<typeof histogram>, k: number) {
  let sum = 0;
  let remaining = k;
  let cx = 0,
    cy = 0;
  for (let i = counts.length - 1; i > 0 && remaining; i--) {
    if (!counts[i]) continue;
    const n = Math.min(remaining, counts[i]);
    remaining -= n;
    sum += n * i;
    cx += (x[i] * n) / counts[i];
    cy += (y[i] * n) / counts[i];
  }
  const used = Math.max(1, k - remaining);
  return { level: sum / k, centre: { x: cx / used, y: cy / used } };
}

/** Extract features immediately. No image buffers survive the 10 fps pass. */
export function sampleSignal(
  rgb: Uint8Array,
  width: number,
  height: number,
  seconds: number,
  box: LaneBox | undefined,
  confidence: number,
): SignalSample {
  const reject = (issue: string) => ({
    seconds,
    left: dark,
    right: dark,
    issue,
  });
  if (!box) return reject('未跟踪到车尾');
  const x = box.x * width;
  const y = box.y * height;
  const w = box.width * width;
  const h = box.height * height;
  if (!(w >= 48 && h >= 26)) return reject('尾灯过小');
  if (!(confidence >= 0.35) || w / h > 2.2 || w / h < 0.55)
    return reject('车尾角度或跟踪不稳定');
  if (
    !(x > 0 && y > 0 && x + w < width && y + h < height) ||
    rgb.length < width * height * 3
  )
    return reject('车尾画面不完整');

  // Search each side separately, leaving out the centre brake light, plate,
  // road and wheels. Use vehicle-relative coordinates to tolerate scale changes.
  const stride = Math.max(1, Math.floor(Math.min(w, h) / 120));
  let luma = 0;
  let glare = 0;
  let total = 0;
  const scan = (start: number, end: number): Lamp => {
    const red = histogram();
    const amber = histogram();
    let warm = 0;
    let mass = 0;
    let sumY = 0;
    let pixels = 0;
    for (let j = Math.ceil(y + h * 0.22); j < y + h * 0.82; j += stride) {
      for (let i = Math.ceil(x + start * w); i < x + end * w; i += stride) {
        const p = 3 * (j * width + i);
        const r = rgb[p];
        const g = rgb[p + 1];
        const b = rgb[p + 2];
        pixels++;
        luma += (r + 2 * g + b) / 4;
        if (r > 238 && g > 230 && b > 215) glare++;
        if (r < 48 || r - g < 12 || r - b < 20) continue;
        const yellow = g > 55 && g > 0.32 * r && g - b > 24;
        if (!yellow && !(r - g > 22 && r > 1.35 * g)) continue;
        const channel = yellow ? amber : red;
        const level = yellow
          ? Math.min(r, Math.round(g * 1.65), (g - b) * 3)
          : r;
        channel.counts[level]++;
        channel.x[level] += (i - x) / w;
        channel.y[level] += (j - y) / h;
        warm++;
        const weight = r * (r - b);
        mass += weight;
        sumY += weight * (j - y);
      }
    }
    total += pixels;
    const k = Math.max(5, Math.ceil(pixels * 0.007));
    const a = peak(amber, k);
    const r = peak(red, k);
    return {
      amber: a.level,
      red: r.level,
      centres: { amber: a.centre, red: r.centre },
      y: mass ? sumY / mass / h : 0,
      visible:
        warm >= k &&
        warm < pixels * 0.52 &&
        Math.max(a.level, r.level) >= minLampLevel,
    };
  };
  const left = scan(0.015, 0.44);
  const right = scan(0.56, 0.985);
  if (glare > total * 0.12 || luma > total * 222) return reject('车尾过曝');
  if (luma < total * 12) return reject('车尾过暗');
  // High centre stop lamp. Its change can corroborate a brake application,
  // but a permanently red badge alone should never suppress a signal.
  let centreRed = 0;
  let centrePixels = 0;
  for (let j = Math.ceil(y + h * 0.05); j < y + h * 0.35; j += stride) {
    for (let i = Math.ceil(x + 0.38 * w); i < x + 0.62 * w; i += stride) {
      const p = 3 * (j * width + i);
      if (rgb[p] > 160 && rgb[p] > 1.5 * Math.max(rgb[p + 1], rgb[p + 2]))
        centreRed++;
      centrePixels++;
    }
  }
  return {
    seconds,
    left,
    right,
    centreRed: centreRed / centrePixels,
    luma: luma / total,
  };
}

type Interval = { start: number; end: number; faint: boolean };
type Pulse = Interval & Point & { seconds: number };
const maxGap = 0.225;
const tenth = (n: number) => Math.round(n * 10) / 10;

function quantile(values: number[], fraction: number) {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length * fraction)] ?? 0;
}

/** Measure intervals separately by colour. Keep weak or moving changes for
 * review, but only connect pulses that recur in the same physical lamp area. */
function inspect(
  samples: SignalSample[],
  side: Side,
  colour: Colour,
  changes: Set<SignalSample>,
) {
  const values = samples.map((s) => s[side][colour]);
  const low = quantile(values, 0.15);
  const high = values[Math.floor(values.length * 0.9)] ?? 0;
  const delta = colour === 'amber' ? 48 : 60;
  const bright = colour === 'amber' ? 100 : 165;
  const threshold = Math.max(low + delta * 0.65, low + (high - low) * 0.58);
  const intervals: Interval[] = [];
  const weak: Interval[] = [];
  const pulses: Pulse[] = [];
  let train: Pulse[] = [];
  let best: Pulse[] = [];
  let moving = false;
  let exposure = false;
  let first = -1;

  const close = (until: number) => {
    const lit = samples.slice(first, until);
    const start = lit[0].seconds;
    const end = lit[lit.length - 1].seconds;
    const level = Math.max(...lit.map((s) => s[side][colour]));
    const faint = level < bright || level - low < delta;
    // A single bright frame is worth a look, but has no measurable duration.
    if (faint && (level < bright * 0.8 || lit.length < 2)) return;
    const interval = { start, end, faint };
    intervals.push(interval);
    for (const s of lit) changes.add(s);
    const points = lit.map(
      (s) =>
        s[side].centres?.[colour] ?? {
          x: side === 'left' ? 0.2 : 0.8,
          y: s[side].y,
        },
    );
    const x = quantile(
      points.map((p) => p.x),
      0.5,
    );
    const y = quantile(
      points.map((p) => p.y),
      0.5,
    );
    const drift = (p: Point) =>
      Math.abs(p.x - x) > 0.15 || Math.abs(p.y - y) > 0.15;
    const unstable = points.filter(drift).length > points.length * 0.25;
    // Compare the patch with the broader rear just before the rise. A
    // street light or automatic exposure step can brighten both together.
    const background = (frames: SignalSample[]) =>
      quantile(
        frames.map((s) => s.luma ?? 0),
        0.5,
      );
    const before = samples
      .slice(Math.max(0, first - 3), first)
      .filter((s) => start - s.seconds <= 0.35);
    const baseline = background(before);
    const commonRise =
      before.length >= 2 &&
      baseline > 0 &&
      background(lit) > baseline + Math.max(16, baseline * 0.25);
    if (unstable) moving = true;
    if (commonRise) exposure = true;
    if (
      unstable ||
      commonRise ||
      faint ||
      end - start <= 0.065 ||
      end - start > 0.75
    ) {
      weak.push(interval);
      return;
    }
    const pulse = { ...interval, seconds: (start + end) / 2, x, y };
    const prev = train.at(-1);
    if (prev) {
      const period = pulse.seconds - prev.seconds;
      if (drift(prev)) moving = true;
      if (period < 0.36 || period > 1.23 || drift(prev) || drift(train[0]))
        train = [];
    }
    train.push(pulse);
    pulses.push(pulse);
    if (train.length >= best.length) best = [...train];
  };

  for (let i = 0; i < samples.length; i++) {
    const gap = i > 0 && samples[i].seconds - samples[i - 1].seconds > maxGap;
    const on = samples[i][side][colour] >= threshold;
    if (first >= 0 && (!on || gap)) {
      close(i);
      first = -1;
    }
    if (gap) train = [];
    if (on && first < 0) first = i;
  }
  if (first >= 0) close(samples.length);
  return { best, pulses, intervals, weak, low, moving, exposure };
}

function measure(input: SignalSample[], side: Side) {
  // Daylight off phases provide a baseline, but unreliable bright patches
  // (clipping, too few pixels or too broad a region) cannot count as flashes.
  const valid = input.filter((s) => {
    const lamp = s[side];
    return (
      !s.issue &&
      (lamp.visible || Math.max(lamp.amber, lamp.red) < minLampLevel)
    );
  });
  const changes = new Set<SignalSample>();
  const samples = valid.length >= 8 ? valid : [];
  const amber = inspect(samples, side, 'amber', changes);
  const red = inspect(samples, side, 'red', changes);
  const train = amber.best.length >= red.best.length ? amber.best : red.best;
  return {
    train,
    changes,
    amber,
    red,
    pulses: [...amber.pulses, ...red.pulses],
    weak: [...amber.weak, ...red.weak],
    moving: amber.moving || red.moving,
    exposure: amber.exposure || red.exposure,
    saturated: amber.low > 95 || red.low > 246,
  };
}

type Measurement = ReturnType<typeof measure>;

function paired(s: SignalSample) {
  if (
    !s.left.visible ||
    !s.right.visible ||
    Math.abs(s.left.y - s.right.y) > 0.16
  )
    return false;
  const centre = (lamp: Lamp) =>
    lamp.centres?.[lamp.amber > lamp.red ? 'amber' : 'red'];
  const a = centre(s.left),
    b = centre(s.right);
  // Two adjacent patches near the plate are poor evidence of visible lamps.
  return !a || !b || (b.x - a.x >= 0.36 && Math.abs(a.y - b.y) <= 0.2);
}

function visibility(samples: SignalSample[], at: number, side?: Side) {
  let cursor = at;
  let frames = 0;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i];
    if (s.seconds > at) continue;
    if (cursor - s.seconds > maxGap) break;
    if (s.issue || !(side ? s[side].visible : paired(s))) continue;
    cursor = s.seconds;
    frames++;
  }
  return { span: at - cursor, cursor, frames };
}

const simultaneous = (a: Interval, b: Interval) =>
  Math.abs(a.start - b.start) <= 0.2 &&
  Math.min(a.end, b.end) + 0.1 >= Math.max(a.start, b.start);

function classify(
  samples: SignalSample[],
  direction: Side,
  at: number,
  left: Measurement,
  right: Measurement,
): SignalResult {
  const valid = samples.filter((s) => !s.issue);
  const wanted = direction === 'left' ? left : right;
  const other = direction === 'left' ? right : left;
  const side = direction === 'left' ? '左' : '右';
  const opposite = direction === 'left' ? '右' : '左';
  const visible = visibility(samples, at);
  const visibleSeconds = tenth(visible.span);
  const train = wanted.train;
  const flashes = train.length;
  const coverage = Math.min(
    1,
    valid.filter((s) => s.seconds >= at - 4.05 && s.seconds < at && paired(s))
      .length / 40,
  );
  const result = (
    risk: SignalDetails['risk'],
    reason: string,
  ): SignalResult => ({
    status:
      risk === 'quiet'
        ? 'suspect'
        : risk === 'flashing'
          ? 'flashing'
          : 'unclear',
    flashes,
    visibleSeconds,
    reason,
    details: {
      risk,
      coverage,
      leftFlashes: left.train.length,
      rightFlashes: right.train.length,
      leftVisible: tenth(visibility(samples, at, 'left').span),
      rightVisible: tenth(visibility(samples, at, 'right').span),
      weakChanges: left.weak.length + right.weak.length,
      ...(flashes
        ? {
            firstFlash: tenth(train[0].seconds - at),
            lastFlash: tenth(train[flashes - 1].seconds - at),
          }
        : {}),
    },
  });
  if (valid.length < 8)
    return result(
      'hidden',
      samples.find((s) => s.issue)?.issue ?? '车尾跟踪时间不足',
    );

  const coincident = train.filter((p) =>
    other.pulses.some(
      (o) => simultaneous(p, o) || Math.abs(o.seconds - p.seconds) < 0.18,
    ),
  );
  const centreBase = quantile(
    valid.map((s) => s.centreRed ?? 0),
    0.15,
  );
  const centreLit = (s: SignalSample) =>
    (s.centreRed ?? 0) > centreBase + 0.025;
  const centreStop = (p: Interval) =>
    valid.some(
      (s, i) =>
        i > 0 &&
        i + 1 < valid.length &&
        Math.abs(s.seconds - p.start) <= 0.2 &&
        s.seconds - valid[i - 1].seconds <= maxGap &&
        valid[i + 1].seconds - s.seconds <= maxGap &&
        !centreLit(valid[i - 1]) &&
        centreLit(s) &&
        centreLit(valid[i + 1]),
    );
  const redTogether = left.red.intervals.some((p) =>
    right.red.intervals.some((o) => simultaneous(p, o)),
  );
  const centreBraking = [...left.red.intervals, ...right.red.intervals].some(
    centreStop,
  );
  if (coincident.length >= 2 && !centreBraking)
    return result('bilateral', '双侧后灯同步闪烁，可能是双闪');
  if ((redTogether || centreBraking) && wanted.amber.best.length < 2)
    return result(
      'bilateral',
      centreBraking
        ? '高位灯与后灯同时变亮，可能刹车'
        : '双侧红灯同时变亮，可能刹车',
    );
  if (flashes >= 2 && other.train.length >= 2)
    return result('bilateral', '两侧均有连续闪烁，方向需复核');
  if (coincident.length)
    return result('bilateral', '双侧灯光同时变化，需排除刹车或双闪');

  if (flashes >= 2) {
    const periods = train.slice(1).map((p, i) => p.seconds - train[i].seconds);
    if (Math.max(...periods) - Math.min(...periods) > 0.3)
      return result('ambiguous', '后灯亮暗间隔不稳定，需排除反光');
    // A later run can follow a separate earlier pulse. Never infer the time
    // the driver started signalling from that later run alone.
    if (
      train[0].start > at - 0.35 &&
      wanted.pulses.some((p) => p.start <= at - 0.35)
    )
      return result('ambiguous', '前后亮点位置或节奏不一致，需复核闪烁时机');
    if (train[0].start >= at)
      return result('late', '仅在压线后见' + side + '后灯连续闪烁');
    if (train[0].start > at - 0.35)
      return result('late', '临近压线才见' + side + '后灯闪烁，需核对时机');
    if (train[flashes - 1].end < at - 1.5)
      return result('early', side + '后灯较早闪烁，临近压线时未再观察到');
    return result('flashing', side + '后灯连续闪烁');
  }
  if (other.train.length >= 2)
    return result('opposite', '仅' + opposite + '后灯连续闪烁，与变道方向相反');
  if (wanted.pulses.length === 1 && !wanted.weak.length && train[0].start >= at)
    return result('late', '压线后见' + side + '后灯单次变化，无法确认转向灯');

  // Visibility here is a review threshold only. Do not use a brief view of
  // one lamp or a sparse, interrupted track as evidence of a missing signal.
  if (visible.span < 2.4 - 1e-6 || visible.frames < visibleSeconds * 7) {
    const issue = samples.find(
      (s) => s.issue && s.seconds >= visible.cursor - 0.4 && s.seconds <= at,
    )?.issue;
    return result('hidden', issue ?? '压线前双侧尾灯可见时间不足');
  }
  if (left.saturated || right.saturated)
    return result('ambiguous', '尾灯持续高亮，可能遮盖转向灯变化');
  if (left.exposure || right.exposure)
    return result('ambiguous', '灯区和车身同时变亮，需排除环境光变化');
  if (wanted.pulses.length || other.pulses.length)
    return result(
      'ambiguous',
      left.moving || right.moving
        ? '亮点位置不稳定，需排除反光或邻车灯光'
        : '灯光变化未形成连续闪烁，需复核',
    );
  if (
    !wanted.changes.size &&
    other.weak.length === 1 &&
    other.weak[0].faint &&
    other.weak[0].end - other.weak[0].start <= 0.35
  )
    return result(
      'opposite-glint',
      side + '后灯未见明显闪烁，' + opposite + '侧短暂弱光，需排除反光',
    );
  if (left.changes.size || right.changes.size)
    return result(
      'ambiguous',
      left.moving || right.moving
        ? '灯区亮点移动，可能是反光或邻车灯光'
        : '灯光变化不明确，需回放确认',
    );
  return result('quiet', '压线前未观察到明显闪烁');
}

/** Keep invalid observations on the trace. A weak reflection may highlight
 * an interval without contributing a pulse, even on the opposite side. */
export function traceSignal(
  input: SignalSample[],
  direction?: Side,
  seconds?: number,
): LampTrace {
  const left = measure(input, 'left');
  const right = measure(input, 'right');
  const state = (s: SignalSample, side: Side, m: Measurement) =>
    s.issue || !s[side].visible ? 0 : m.changes.has(s) ? 2 : 1;
  const trace: LampTrace = {
    leftFlashes: left.train.length,
    rightFlashes: right.train.length,
    samples: input.map((s) => ({
      seconds: s.seconds,
      left: state(s, 'left', left),
      right: state(s, 'right', right),
    })),
  };
  if (direction && seconds !== undefined && Number.isFinite(seconds)) {
    const result = classify(input, direction, seconds, left, right);
    trace.details = result.details;
    trace.reason = result.reason;
  }
  return trace;
}

export function analyzeSignal(
  input: SignalSample[],
  crossing: LaneCrossing,
): SignalResult {
  const at = crossing.seconds;
  const samples = input
    .filter((s) => s.seconds >= at - 4.05 && s.seconds <= at + 1.55)
    .sort((a, b) => a.seconds - b.seconds);
  return classify(
    samples,
    crossing.direction,
    at,
    measure(samples, 'left'),
    measure(samples, 'right'),
  );
}
