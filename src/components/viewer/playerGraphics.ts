import {
  cameraCells,
  DASHBOARD_GAP,
  type PlayerSize,
} from '../../../electron/playerLayout';
import type { CamName, SEIDataPoint, ViewType } from '../../utils/types';

export type DashboardFrame = {
  timeText?: string;
  locationText?: string;
  data: SEIDataPoint | null;
  showDriveData?: boolean;
};

type Context = CanvasRenderingContext2D;
const font = 'Inter, system-ui, sans-serif';

function box(
  ctx: Context,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

/** Draw the same transparent grid lines and badges on screen and in both exports. */
export function drawLabels(
  ctx: Context,
  view: ViewType,
  labels: Record<CamName, string>,
  scale: number,
  videoHeight?: number,
) {
  const { width } = ctx.canvas;
  const height = videoHeight ?? ctx.canvas.height;
  if (videoHeight === undefined) ctx.clearRect(0, 0, width, height);
  if (!view.startsWith('grid')) return;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.font = '500 10px ' + font;
  ctx.letterSpacing = '0.5px';
  ctx.textBaseline = 'middle';
  for (const cell of cameraCells(view, width / scale, height / scale)) {
    const { x, y, cam } = cell;
    if (x > 0) {
      ctx.fillStyle = 'rgba(255,255,255,.08)';
      ctx.fillRect(x - 1, y, 1, cell.height);
    }
    if (y > 0) {
      ctx.fillStyle = 'rgba(255,255,255,.08)';
      ctx.fillRect(x, y - 1, cell.width, 1);
    }
    const label = labels[cam].toUpperCase();
    box(
      ctx,
      x + 8,
      y + 6,
      ctx.measureText(label).width + 12,
      19,
      4,
      'rgba(0,0,0,.6)',
    );
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    ctx.fillText(label, x + 14, y + 15.5);
  }
  ctx.restore();
}

/** Coordinates are authored in player CSS pixels, independent of output resolution. */
export function drawDashboard(
  ctx: Context,
  width: number,
  height: number,
  frame: DashboardFrame,
) {
  const { timeText, locationText, data, showDriveData = true } = frame;
  ctx.save();
  ctx.fillStyle = '#0a0a0a';
  ctx.fillRect(0, 0, width, height);
  const w = Math.max(880, width);
  const s = width / w;
  const mid = height / 2;
  box(ctx, 0, 0, width, height, 12, '#242424');
  box(ctx, 1, 1, width - 2, height - 2, 11, '#141414');
  ctx.translate(0, mid);
  ctx.scale(s, s);
  ctx.textBaseline = 'middle';
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    color: string,
    weight = 500,
    max = Infinity,
  ) => {
    ctx.font = weight + ' ' + size + 'px ' + font;
    ctx.fillStyle = color;
    if (ctx.measureText(value).width > max) {
      while (value.length && ctx.measureText(value + '…').width > max)
        value = value.slice(0, -1);
      value += '…';
    }
    ctx.fillText(value, x, y);
  };
  const divider = (x: number, h = 20) => {
    ctx.fillStyle = '#333';
    ctx.fillRect(x, -h / 2, 1, h);
  };
  const dim = '#858585';
  const white = '#fafafa';
  let x = 15;
  if (timeText || locationText) {
    const max = showDriveData ? Math.min(w * 0.48, w - 515) : w - 30;
    if (timeText)
      text(timeText, x, locationText ? -11 : 0, 20, white, 700, max);
    if (locationText)
      text(locationText, x, timeText ? 13 : 0, 16, '#d4d4d4', 500, max);
    if (showDriveData) {
      ctx.font = '700 20px ' + font;
      const timeWidth = ctx.measureText(timeText || '').width;
      ctx.font = '500 16px ' + font;
      x +=
        Math.min(
          max,
          Math.max(timeWidth, ctx.measureText(locationText || '').width),
        ) + 14;
      divider(x, 36);
      x += 14;
    }
  }
  if (showDriveData) {
    const speed = data?.speedKph;
    const color =
      speed === undefined
        ? dim
        : speed > 120
          ? '#ff6467'
          : speed > 80
            ? '#ffdf20'
            : '#05df72';
    text(
      speed === undefined ? '--' : String(Math.round(speed)),
      x,
      0,
      24,
      color,
      700,
    );
    text('KM/H', x + 48, 4, 9, dim);
    x += 86;
    divider(x);
    x += 12;
    const colors = { P: '#525252', R: '#dc2626', N: '#eab308', D: '#16a34a' };
    for (const gear of ['P', 'R', 'N', 'D'] as const) {
      const active = data?.gear === gear;
      box(ctx, x, -12, 24, 24, 4, active ? colors[gear] : '#212121');
      text(
        gear,
        x + 8,
        0,
        11,
        active ? (gear === 'N' ? 'black' : white) : '#656565',
        700,
      );
      x += 26;
    }
    divider(x + 10);
    x += 22;
    text('STR', x, 0, 9, dim, 700);
    text(
      (data ? Math.round(data.steeringAngleDeg) : '--') + '°',
      x + 25,
      0,
      12,
      '#ddd',
    );
    divider(x + 73);
    x += 86;
    const pedalWidth = (w - x - 27) / 2;
    for (const brake of [false, true]) {
      const value = Math.max(
        0,
        Math.min(100, (brake ? data?.brakePct : data?.throttlePct) ?? 0),
      );
      const color = brake ? '#e82127' : '#22c55e';
      text(brake ? 'BRK' : 'THR', x, 0, 9, brake ? color : dim, 700);
      box(ctx, x + 29, -3, pedalWidth - 58, 6, 3, '#303030');
      if (value > 0)
        box(ctx, x + 29, -3, ((pedalWidth - 58) * value) / 100, 6, 3, color);
      text(
        data ? String(Math.round(value)) : '--',
        x + pedalWidth - 21,
        0,
        10,
        dim,
      );
      x += pedalWidth + 12;
    }
  }
  ctx.restore();
}

export function drawExportBar(
  ctx: Context,
  size: PlayerSize,
  frame: DashboardFrame,
) {
  if (!size.barHeight) return;
  ctx.save();
  const y = ctx.canvas.height - size.barHeight;
  ctx.fillStyle = '#0a0a0a';
  ctx.fillRect(0, y, size.width, size.barHeight);
  ctx.translate(0, y + size.scale * DASHBOARD_GAP);
  ctx.scale(size.scale, size.scale);
  drawDashboard(
    ctx,
    size.width / size.scale,
    size.barHeight / size.scale - DASHBOARD_GAP,
    frame,
  );
  ctx.restore();
}

export function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Cannot create export canvas');
  return ctx;
}

export function png(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('PNG encoding failed')),
      'image/png',
    ),
  ).then((blob) => blob.arrayBuffer());
}
