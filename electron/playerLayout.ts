// Shared by the DOM stage, canvas capture, and FFmpeg. Keep this module
// independent of both Node and the browser.
import type { CamName, ComposeViewType as ViewType } from './composeTypes.js';

export const DASHBOARD_HEIGHT = 65;
export const DASHBOARD_GAP = 12;

export function cameraCells(layout: ViewType, width: number, height: number) {
  const rows: CamName[][] =
    layout === 'grid6'
      ? [
          ['left', 'front', 'right'],
          ['left_pillar', 'back', 'right_pillar'],
        ]
      : layout === 'grid4'
        ? [
            ['front', 'back'],
            ['left', 'right'],
          ]
        : layout === 'grid4old'
          ? [['front'], ['left', 'back', 'right']]
          : [[layout]];
  const split = layout === 'grid4old' ? height * 0.6 : height / rows.length;
  return rows.flatMap((row, i) =>
    row.map((cam, j) => ({
      cam,
      x: (j * width) / row.length,
      y: i * split,
      width: width / row.length,
      height: i === 0 ? split : height - split,
    })),
  );
}

export type PlayerSize = {
  width: number;
  videoHeight: number;
  barHeight: number;
  height: number;
  scale: number;
};

/** Preserve the stage's actual aspect ratio including its letterboxing.
 * Snap each cell to even pixels for yuv420p, also in the 60/40 layout.
 * Bound total pixels for very narrow windows on portrait displays. */
export function playerSize(
  view: ViewType,
  stageWidth: number,
  stageHeight: number,
  maxWidth: number,
  showBar: boolean,
): PlayerSize {
  const cols = view === 'grid4' ? 2 : view.startsWith('grid') ? 3 : 1;
  const rowStep = view === 'grid4old' ? 10 : view.startsWith('grid') ? 4 : 2;
  const ratio = stageHeight / stageWidth;
  const limit = Math.min(
    maxWidth,
    Math.sqrt(
      (10_000_000 * stageWidth) /
        (stageHeight + DASHBOARD_HEIGHT + DASHBOARD_GAP),
    ),
    4096 / ratio,
  );
  const width = Math.floor(limit / (cols * 2)) * cols * 2;
  const scale = width / stageWidth;
  const videoHeight = Math.max(
    rowStep,
    Math.round((width * ratio) / rowStep) * rowStep,
  );
  const barHeight = showBar
    ? 2 * Math.round(((DASHBOARD_HEIGHT + DASHBOARD_GAP) * scale) / 2)
    : 0;
  return {
    width,
    height: videoHeight + barHeight,
    videoHeight,
    barHeight,
    scale,
  };
}
