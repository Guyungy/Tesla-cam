import { useEffect, useMemo, useState } from 'react';
import { MdReplay } from 'react-icons/md';

import type { LampTrace, TrackPoint } from '../../../electron/laneTypes';
import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { clockAt, scanRequest } from './model';

// One result per tracked car. Changing the mark always invalidates the trace.
const cache = new WeakMap<TrackPoint[], { anchor: number; trace: LampTrace }>();
const sides = ['left', 'right'] as const;
type Props = {
  timeline: EvidenceTimeline;
  track: TrackPoint[];
  anchor: number;
  time: number;
  zh: boolean;
  direction?: 'left' | 'right';
  onSeek: (s: number) => void;
  onReplay: () => void;
};

function changes(trace: LampTrace) {
  const events: { seconds: number; side: 'left' | 'right' }[] = [];
  trace.samples.forEach((s, i, samples) => {
    for (const side of sides) {
      const prev = samples[i - 1];
      if (
        s[side] === 2 &&
        (!prev || prev[side] !== 2 || s.seconds - prev.seconds > 0.15)
      )
        events.push({ seconds: s.seconds, side });
    }
  });
  return events;
}

export function LampTimeline({
  timeline,
  track,
  anchor,
  time,
  zh,
  direction,
  onSeek,
  onReplay,
}: Props) {
  const [trace, setTrace] = useState(() => {
    const hit = cache.get(track);
    return hit?.anchor === anchor ? hit.trace : undefined;
  });
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [next, setNext] = useState(0);
  useEffect(() => {
    if (trace) return;
    const api = window.electronAPI;
    if (!api?.lampTrace) return;
    let active = true;
    // Skip work for cars passed over quickly with the arrow keys.
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.lampTrace({
          ...scanRequest(timeline),
          seconds: anchor,
          direction,
          // A replacement middle shot may shift the analysis within a track.
          track: track.filter((p) => Math.abs(p.seconds - anchor) <= 5),
        });
        if (!active) return;
        if (!result.ok) throw new Error(result.error);
        cache.set(track, { anchor, trace: result.trace });
        setTrace(result.trace);
      } catch (e) {
        if (active) setError(String(e));
      }
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
      api.cancelLampTrace();
    };
  }, [attempt, track, anchor, timeline, trace, direction]);
  const events = useMemo(() => (trace ? changes(trace) : []), [trace]);
  const event = events[next];
  const start = Math.max(0, anchor - 4);
  const end = Math.min(timeline.duration, anchor + 1.5);
  const percent = (s: number) => (100 * (s - start)) / (end - start);
  const sideLabel = zh
    ? { left: '左灯', right: '右灯' }
    : { left: 'Left', right: 'Right' };
  const sideTitle = zh
    ? '箭头表示变道方向。0 次表示没有识别到符合条件的闪烁。反光、刹车也可能使画面变亮。'
    : 'Pulse count. Changes can be reflections or braking.';
  const position =
    event &&
    (event.seconds - anchor >= 0 ? '+' : '') +
      (event.seconds - anchor).toFixed(1) +
      's';
  const bars = useMemo(
    () =>
      trace &&
      sides.map((side, i) => (
        <g key={side}>
          {trace.samples.map((s, j) => (
            <rect
              key={j}
              x={Math.max(0, s.seconds - start)}
              y={i * 16}
              width={Math.max(
                0.001,
                Math.min(
                  0.1,
                  (trace.samples[j + 1]?.seconds ?? end) - s.seconds,
                ),
              )}
              height={11}
              fill={
                s[side] === 2
                  ? '#fbbf24'
                  : s[side] === 1
                    ? '#6b879a'
                    : '#303236'
              }
              stroke="#191a1c"
              strokeWidth={0.9}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </g>
      )),
    [trace, start, end],
  );

  return (
    <div className="flex shrink-0 items-center gap-3 rounded-lg border border-white/10 bg-white/[.035] px-3 py-1.5 text-[11px] tabular-nums">
      {trace ? (
        <>
          <div title={sideTitle} className="shrink-0 self-start leading-4">
            {sides.map((side) => {
              const visible = trace.samples.filter((s) => s[side] !== 0).length;
              const count =
                side === 'left' ? trace.leftFlashes : trace.rightFlashes;
              return (
                <div
                  key={side}
                  className={
                    'flex items-center gap-1.5 ' +
                    (direction === side
                      ? 'font-semibold text-emerald-200'
                      : 'text-neutral-300')
                  }
                >
                  <span className="w-3">
                    {direction === side ? (side === 'left' ? '←' : '→') : ''}
                  </span>
                  <span>{sideLabel[side]}</span>
                  <span className="min-w-12 text-right">
                    {visible < 8
                      ? zh
                        ? '不足'
                        : 'N/A'
                      : zh
                        ? '闪烁 ' + count + ' 次'
                        : count + ' pulses'}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative h-7 focus-within:ring-1 focus-within:ring-white/70">
              <svg
                viewBox={'0 0 ' + (end - start) + ' 27'}
                preserveAspectRatio="none"
                className="absolute inset-0 h-full w-full overflow-hidden rounded-sm"
                aria-hidden="true"
              >
                {bars}
              </svg>
              <div
                className="absolute -inset-y-1 w-0.5 bg-emerald-300"
                style={{ left: percent(anchor) + '%' }}
              />
              {time >= start && time <= end && (
                <div
                  className="absolute -inset-y-1 w-0.5 bg-white ring-1 ring-black/60"
                  style={{ left: percent(time) + '%' }}
                />
              )}
              <input
                type="range"
                step="any"
                className="absolute inset-0 h-full w-full cursor-crosshair appearance-none opacity-0 [&::-webkit-slider-thumb]:w-px [&::-webkit-slider-thumb]:appearance-none"
                min={start}
                max={end}
                value={Math.max(start, Math.min(end, time))}
                aria-label={zh ? '灯光时间轴' : 'Lamp timeline'}
                aria-valuetext={clockAt(timeline, time)}
                onChange={(e) => onSeek(+e.target.value)}
              />
            </div>
            <div className="mt-1 flex justify-between gap-1 text-[10px] text-neutral-400">
              <span>−{+(anchor - start).toFixed(1)}s</span>
              <span className="flex items-center gap-1">
                <i className="size-2 rounded-sm bg-[#6b879a]" />
                {zh ? '可见' : 'Visible'}
              </span>
              <span className="flex items-center gap-1">
                <i className="size-2 rounded-sm bg-[#303236] ring-1 ring-white/10" />
                {zh ? '看不清' : 'Unavailable'}
              </span>
              <span className="flex items-center gap-1 text-amber-300">
                <i className="size-2 rounded-sm bg-amber-400" />
                {zh ? '亮度变化' : 'Brightness change'}
              </span>
              <button
                type="button"
                className="text-emerald-300 hover:underline"
                onClick={() => onSeek(anchor)}
              >
                {zh ? '标记' : 'Mark'} {clockAt(timeline, anchor, 'HH:mm:ss')}
              </button>
              <span>+{+(end - anchor).toFixed(1)}s</span>
            </div>
          </div>
          <div
            className="max-w-[20%] shrink-0 text-center text-neutral-400"
            title={trace.reason}
          >
            {event ? (
              <button
                className="rounded-md bg-amber-400/10 px-2 py-1 font-medium text-amber-200 hover:bg-amber-400/20"
                type="button"
                title={
                  (zh ? '跳到变化 · ' : 'Jump to change · ') +
                  clockAt(timeline, event.seconds)
                }
                onClick={() => {
                  onSeek(event.seconds);
                  setNext((next + 1) % events.length);
                }}
              >
                {sideLabel[event.side]} {position}{' '}
                {events.length > 1 && next + 1 + '/' + events.length}
              </button>
            ) : (
              <span>{zh ? '未标出变化' : 'No changes marked'}</span>
            )}
            <p className="mt-0.5 line-clamp-2 text-[10px]">
              {zh ? (trace.reason ?? '请看连续画面确认') : 'Verify in motion'}
            </p>
          </div>
        </>
      ) : (
        <div
          role="status"
          className="flex h-12 flex-1 items-center text-neutral-300"
        >
          {error ? (
            <button
              type="button"
              className="text-amber-200 hover:underline"
              title={error}
              onClick={() => {
                setError('');
                setAttempt((n) => n + 1);
              }}
            >
              {zh ? '灯光读取失败，点击重试' : 'Could not read lights. Retry'}
            </button>
          ) : !window.electronAPI?.lampTrace ? (
            zh ? (
              '请通过桌面版读取灯光'
            ) : (
              'Lamp analysis requires desktop'
            )
          ) : zh ? (
            '正在读取左右尾灯…'
          ) : (
            'Reading both lamps…'
          )}
        </div>
      )}
      <button
        type="button"
        className="flex shrink-0 items-center gap-1 rounded-md bg-white/10 px-2 py-2 text-neutral-100 hover:bg-white/20"
        onClick={onReplay}
      >
        <MdReplay size={15} />
        {zh ? '重播' : 'Replay'}
      </button>
    </div>
  );
}
