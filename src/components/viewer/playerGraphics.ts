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
const font = 'Inter, system-ui, -apple-system, sans-serif';

function box(
  ctx: Context,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(0, w), Math.max(0, h), r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/**
 * Vector Tesla-style 3-spoke steering wheel icon rotated by `angleDeg`.
 * Lights up in Autopilot Blue when AP / FSD is engaged.
 */
function drawSteeringWheel(
  ctx: Context,
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number,
  apEngaged: boolean,
  hasData: boolean,
) {
  ctx.save();
  ctx.translate(cx, cy);

  if (apEngaged) {
    ctx.beginPath();
    ctx.arc(0, 0, radius + 3.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(59, 130, 246, 0.22)';
    ctx.fill();
  }

  const rad = ((Number.isFinite(angleDeg) ? angleDeg : 0) * Math.PI) / 180;
  ctx.rotate(rad);

  const color = !hasData ? '#52525b' : apEngaged ? '#60a5fa' : '#d4d4d8';

  // Outer rim
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.1;
  ctx.stroke();

  // Three spokes (left, right, bottom) + center hub
  ctx.beginPath();
  ctx.moveTo(-radius + 1, -0.5);
  ctx.lineTo(-2.2, 1);
  ctx.moveTo(radius - 1, -0.5);
  ctx.lineTo(2.2, 1);
  ctx.moveTo(0, 2.2);
  ctx.lineTo(0, radius - 1);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0.8, 2.6, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  ctx.restore();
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
  ctx.font = '600 10px ' + font;
  ctx.letterSpacing = '0.4px';
  ctx.textBaseline = 'middle';
  for (const cell of cameraCells(view, width / scale, height / scale)) {
    const { x, y, cam } = cell;
    if (x > 0) {
      ctx.fillStyle = 'rgba(255,255,255,.09)';
      ctx.fillRect(x - 0.5, y, 1, cell.height);
    }
    if (y > 0) {
      ctx.fillStyle = 'rgba(255,255,255,.09)';
      ctx.fillRect(x, y - 0.5, cell.width, 1);
    }
    const label = labels[cam].toUpperCase();
    const pillW = ctx.measureText(label).width + 14;
    box(
      ctx,
      x + 8,
      y + 7,
      pillW,
      19,
      5,
      'rgba(9,9,11,.72)',
      'rgba(255,255,255,.12)',
    );
    ctx.fillStyle = 'rgba(255,255,255,.86)';
    ctx.fillText(label, x + 15, y + 16.5);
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
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, width, height);

  const w = Math.max(920, width);
  const s = width / w;
  const mid = height / 2;

  // Instrument cluster housing
  box(ctx, 0, 0, width, height, 12, '#24242b');
  box(ctx, 1, 1, width - 2, height - 2, 11, '#131317');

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
    align: CanvasTextAlign = 'left',
  ) => {
    ctx.font = weight + ' ' + size + 'px ' + font;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    let out = value;
    if (ctx.measureText(out).width > max) {
      while (out.length && ctx.measureText(out + '…').width > max)
        out = out.slice(0, -1);
      out += '…';
    }
    ctx.fillText(out, x, y);
    ctx.textAlign = 'left';
  };

  const divider = (x: number, h = 28) => {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(x, -h / 2, 1, h);
  };

  const dim = '#71717a';
  const muted = '#a1a1aa';
  const white = '#fafafa';
  let x = 16;

  // ── Zone 1: Timestamp & Street/Coordinates ──
  if (timeText || locationText) {
    const max = showDriveData ? Math.min(w * 0.44, w - 535) : w - 32;
    if (timeText)
      text(timeText, x, locationText ? -10.5 : 0, 18.5, white, 700, max);
    if (locationText)
      text(locationText, x, timeText ? 12 : 0, 13.5, muted, 500, max);
    if (showDriveData) {
      ctx.font = '700 18.5px ' + font;
      const timeWidth = ctx.measureText(timeText || '').width;
      ctx.font = '500 13.5px ' + font;
      x +=
        Math.min(
          max,
          Math.max(timeWidth, ctx.measureText(locationText || '').width),
        ) + 16;
      divider(x, 36);
      x += 16;
    }
  }

  if (showDriveData) {
    // ── Zone 2: Speedometer + PRND Gear Selector ──
    const speed = data?.speedKph;
    const speedColor =
      speed === undefined
        ? dim
        : speed > 120
          ? '#f87171'
          : speed > 80
            ? '#fbbf24'
            : '#34d399';

    text(
      speed === undefined ? '--' : String(Math.round(speed)),
      x + 44,
      -1,
      26,
      speedColor,
      700,
      Infinity,
      'right',
    );
    text('KM/H', x + 50, 5, 9, dim, 600);
    x += 88;
    divider(x);
    x += 12;

    const gearColors = {
      P: '#3f3f46',
      R: '#dc2626',
      N: '#eab308',
      D: '#16a34a',
    };
    for (const gear of ['P', 'R', 'N', 'D'] as const) {
      const active = data?.gear === gear;
      box(
        ctx,
        x,
        -11,
        22,
        22,
        5,
        active ? gearColors[gear] : '#1c1c22',
        active ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.04)',
      );
      text(
        gear,
        x + 11,
        0.5,
        11,
        active ? (gear === 'N' ? '#09090b' : white) : '#52525b',
        700,
        Infinity,
        'center',
      );
      x += 25;
    }

    divider(x + 7);
    x += 20;

    // ── Zone 3: Rotating Steering Wheel + Angle + Autopilot / FSD Badge ──
    const apStatus = data?.apStatus;
    const apEngaged = apStatus === 'AP' || apStatus === 'FSD';
    const apStandby = apStatus === 'STANDBY';

    drawSteeringWheel(
      ctx,
      x + 11,
      0,
      9.5,
      data?.steeringAngleDeg ?? 0,
      apEngaged,
      Boolean(data),
    );

    const angleStr =
      (data
        ? (data.steeringAngleDeg > 0 ? '+' : '') +
          Math.round(data.steeringAngleDeg)
        : '--') + '°';
    text(
      angleStr,
      x + 27,
      apEngaged || apStandby ? -7.5 : 0,
      12.5,
      '#e4e4e7',
      600,
    );

    if (apEngaged) {
      const badgeLabel = apStatus === 'FSD' ? 'FSD' : 'AP';
      box(
        ctx,
        x + 27,
        3,
        badgeLabel === 'FSD' ? 30 : 24,
        14,
        4,
        'rgba(59, 130, 246, 0.22)',
        'rgba(96, 165, 250, 0.55)',
      );
      text(
        badgeLabel,
        x + 27 + (badgeLabel === 'FSD' ? 15 : 12),
        10.5,
        8.5,
        '#93c5fd',
        700,
        Infinity,
        'center',
      );
    } else if (apStandby) {
      box(ctx, x + 27, 3, 24, 14, 4, '#1c1c22', 'rgba(255,255,255,0.08)');
      text('AP', x + 39, 10.5, 8.5, '#71717a', 600, Infinity, 'center');
    }

    divider(x + 74);
    x += 88;

    // ── Zone 4: Dual Stacked Pedal Gauges (THR top, BRK bottom — 2x resolution) ──
    const barZoneWidth = Math.max(120, w - x - 16);
    const barTrackX = x + 32;
    const barTrackW = Math.max(40, barZoneWidth - 68);

    const rows: {
      label: string;
      value: number;
      y: number;
      color: string;
      lit: boolean;
    }[] = [
      {
        label: 'THR',
        value: Math.max(0, Math.min(100, data?.throttlePct ?? 0)),
        y: -9.5,
        color: '#22c55e',
        lit: (data?.throttlePct ?? 0) > 1,
      },
      {
        label: 'BRK',
        value: Math.max(0, Math.min(100, data?.brakePct ?? 0)),
        y: 9.5,
        color: '#e82127',
        lit: (data?.brakePct ?? 0) > 0,
      },
    ];

    for (const row of rows) {
      text(row.label, x, row.y, 9, row.lit ? row.color : dim, 700);
      box(ctx, barTrackX, row.y - 3, barTrackW, 6, 3, '#23232a');
      if (row.value > 0) {
        box(
          ctx,
          barTrackX,
          row.y - 3,
          (barTrackW * row.value) / 100,
          6,
          3,
          row.color,
        );
      }
      text(
        data ? `${Math.round(row.value)}%` : '--',
        x + barZoneWidth,
        row.y,
        10,
        row.lit ? '#e4e4e7' : dim,
        600,
        Infinity,
        'right',
      );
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
  ctx.fillStyle = '#09090b';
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
