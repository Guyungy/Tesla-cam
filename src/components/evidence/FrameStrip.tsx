import { useEffect, useRef, useState } from 'react';
import { MdOutlineImage, MdSwapHoriz } from 'react-icons/md';

import type { FrameQuality } from '../../../electron/evidenceQuality';
import { trackAt } from '../../../electron/laneTrackAt';
import type { LaneBox, LaneCandidate } from '../../../electron/laneTypes';
import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { drawPictures } from './framePreview';
import { clockAt, type Edit } from './model';

type Props = {
  grades?: FrameQuality[];
  zh: boolean;
  timeline: EvidenceTimeline;
  edit?: Edit;
  target?: Pick<LaneCandidate, 'track' | 'signal'>;
  onSeek: (s: number) => void;
  replace: (i: number) => void;
  busy: boolean;
};

export function FrameStrip({
  grades,
  zh,
  timeline,
  edit,
  target,
  onSeek,
  replace,
  busy,
}: Props) {
  const [compare, setCompare] = useState(true);
  const labels = zh
    ? ['变道前', '变道中', '变道后']
    : ['Before', 'Crossing', 'After'];
  const color =
    target?.signal.status === 'suspect'
      ? '#fcd34d'
      : target?.signal.status === 'flashing'
        ? '#6ee7b7'
        : '#7dd3fc';
  const switchLabel = compare
    ? zh
      ? '三帧全景'
      : 'Full frames'
    : zh
      ? '三帧对照'
      : 'Compare all';
  return (
    <div className="relative grid grid-cols-3 gap-2">
      {labels.map((label, i) => {
        const time = edit?.shots[i];
        const box =
          target && time !== undefined
            ? trackAt(target.track, time)
            : undefined;
        const segment =
          time === undefined
            ? undefined
            : timeline.segments.find(
                (s) =>
                  time >= s.startSeconds && time < s.startSeconds + s.duration,
              );
        return (
          <div
            className="relative overflow-hidden rounded-lg border border-white/10 bg-white/[0.025]"
            key={i}
          >
            <button
              className="group relative flex h-[clamp(64px,16vh,188px)] w-full items-center justify-center bg-black/50 text-neutral-600"
              disabled={busy || time === undefined}
              aria-label={label}
              onClick={() => time !== undefined && onSeek(time)}
            >
              {time !== undefined ? (
                <Preview
                  key={[
                    segment?.url,
                    segment?.startSeconds,
                    time,
                    box?.x,
                    box?.y,
                    box?.width,
                    box?.height,
                  ].join('|')}
                  {...{ time, segment, zh, box, compare, color }}
                />
              ) : (
                <MdOutlineImage size={24} />
              )}
              <span className="absolute top-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[11px] text-white group-enabled:group-hover:text-emerald-300">
                {label}
                {target &&
                  compare &&
                  time !== undefined &&
                  !box &&
                  (zh ? ' · 未跟踪' : ' · Untracked')}
              </span>
            </button>
            <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[11px]">
              <span className="font-mono text-neutral-300">
                {time === undefined ? '--:--:--.---' : clockAt(timeline, time)}
              </span>
              {grades?.[i] && (
                <span
                  title={grades[i].reason}
                  className={
                    'truncate text-[10px] ' +
                    (grades[i].level === 'poor'
                      ? 'text-amber-300'
                      : grades[i].level === 'good'
                        ? 'text-emerald-300'
                        : 'text-neutral-400')
                  }
                >
                  {zh
                    ? { good: '较清晰', fair: '一般', poor: '需检查' }[
                        grades[i].level
                      ]
                    : grades[i].level}
                </span>
              )}
              <button
                className="text-emerald-300 hover:underline disabled:text-neutral-600"
                onClick={() => replace(i)}
                disabled={busy || !edit}
              >
                {zh ? '替换' : 'Set'} · {i + 1}
              </button>
            </div>
          </div>
        );
      })}
      {target && edit && (
        <button
          type="button"
          className="absolute top-1.5 right-1.5 flex items-center gap-1 rounded bg-black/80 px-1.5 py-0.5 text-[11px] text-emerald-300 ring-1 ring-white/20 hover:bg-emerald-950 disabled:text-neutral-500"
          title={zh ? `切换至${switchLabel}` : switchLabel}
          onClick={() => setCompare(!compare)}
          disabled={busy}
        >
          <MdSwapHoriz size={14} />
          {switchLabel}
        </button>
      )}
    </div>
  );
}

function Preview({
  segment,
  time,
  zh,
  box,
  compare,
  color,
}: {
  segment?: EvidenceTimeline['segments'][number];
  time: number;
  zh: boolean;
  box?: LaneBox;
  compare: boolean;
  color: string;
}) {
  const scene = useRef<HTMLCanvasElement>(null);
  const rear = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<
    { width: number; height: number } | 'error'
  >();
  const { x, y, width, height } = box ?? {};
  // Rebuilt timeline objects may describe the same source frame. Keep that
  // seek alive, but remount the canvases if its source or crop changes.
  const url = segment?.url;
  const local = segment && time - segment.startSeconds;
  useEffect(() => {
    if (!url || local === undefined) return;
    const controller = new AbortController();
    const canvas = scene.current!;
    const detail = rear.current;
    const crop =
      x !== undefined && y !== undefined && width && height
        ? { x, y, width, height }
        : undefined;
    drawPictures(url, local, controller.signal, [
      { canvas, width: 960 },
      ...(detail && crop
        ? [{ canvas: detail, width: 540, box: crop, rearOnly: true }]
        : []),
    ])
      .then(() => {
        if (!controller.signal.aborted)
          setSize({ width: canvas.width, height: canvas.height });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSize('error');
      });
    return () => controller.abort();
  }, [url, local, x, y, width, height]);
  if (!segment || size === 'error')
    return (
      <span className="text-amber-300">
        {zh ? '预览失败，点击回看' : 'Preview failed'}
      </span>
    );
  return (
    <>
      {!size && <span className="absolute text-neutral-400">…</span>}
      <span className="relative h-full min-w-0 flex-1">
        <canvas ref={scene} className="h-full w-full object-contain" />
        {size && box && compare && (
          <svg
            aria-hidden="true"
            viewBox={`0 0 ${size.width} ${size.height}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <rect
              x={box.x * size.width}
              y={box.y * size.height}
              width={box.width * size.width}
              height={box.height * size.height}
              vectorEffect="non-scaling-stroke"
              stroke={color}
              strokeWidth={1.5}
              fill="none"
              style={{ filter: 'drop-shadow(0 0 1px black)' }}
            />
          </svg>
        )}
      </span>
      {box && (
        <canvas
          hidden={!compare}
          ref={rear}
          className="h-full w-1/2 border-l border-white/15 object-contain"
          aria-label={zh ? '车尾特写' : 'Rear close-up'}
        />
      )}
    </>
  );
}
