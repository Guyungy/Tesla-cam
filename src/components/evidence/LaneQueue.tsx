import clsx from 'clsx';
import { useEffect, useRef } from 'react';
import {
  MdArrowBack,
  MdArrowForward,
  MdPause,
  MdPlayArrow,
} from 'react-icons/md';

import { signalColor, signalLabel } from './laneLabels';
import { candidateStatus, type Review } from './model';
import type { LaneHit, ReviewFilter, useLaneScan } from './useLaneScan';
import { VehiclePreview } from './VehiclePreview';

type Props = {
  scan: ReturnType<typeof useLaneScan>;
  zh: boolean;
  total: number;
  busy: boolean;
  filter: ReviewFilter;
  choose: (key: Props['filter']) => void;
};
export function ScanControls({ scan, zh, total, busy, filter, choose }: Props) {
  const count = scan.queues.suspect.length;
  const extra = scan.queues.extra.length;
  const quiet = scan.queues.suspect.filter(
    (h) => h.candidate.signal.status === 'suspect',
  ).length;
  const actions = scan.running
    ? zh
      ? '暂停'
      : 'Pause'
    : scan.results.size === total
      ? zh
        ? '重试'
        : 'Retry'
      : zh
        ? '继续'
        : 'Resume';
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-1 text-[11px] text-neutral-300">
        <span>
          {scan.running
            ? zh
              ? '前摄扫描'
              : 'Scanning'
            : zh
              ? '已扫描'
              : 'Scanned'}{' '}
          {scan.results.size}/{total}
        </span>
        {scan.running || scan.results.size < total || !!scan.failed ? (
          <button
            type="button"
            className="flex items-center gap-0.5 rounded bg-white/10 px-1 py-0.5 hover:bg-white/20"
            onClick={scan.toggle}
          >
            {scan.running ? <MdPause /> : <MdPlayArrow />}
            {actions}
          </button>
        ) : (
          <span>{scan.percent}%</span>
        )}
      </div>
      <div
        className="h-1 rounded bg-white/10"
        role="progressbar"
        aria-label={zh ? '扫描进度' : 'Scan progress'}
        aria-valuenow={scan.percent}
      >
        <div
          className="h-full rounded bg-emerald-400 transition-all"
          style={{ width: scan.percent + '%' }}
        />
      </div>
      {!!scan.short && (
        <p className="text-[11px] text-neutral-400">
          {scan.short}{' '}
          {zh ? '条连续前摄不足 2 秒，已跳过' : 'skipped, under 2 s of video'}
        </p>
      )}
      {!!scan.failed && (
        <p
          className="text-[11px] text-amber-200"
          title={[...scan.results.values()].find((r) => r.error)?.error}
        >
          {scan.failed}{' '}
          {zh ? '条扫描失败，请手动回看' : 'failed, review manually'}
        </p>
      )}
      {!!scan.results.size && (
        <div className="flex items-center justify-between gap-1 text-[10px] text-neutral-400">
          <span>
            {scan.provider === 'dml'
              ? 'GPU · DirectML'
              : scan.provider === 'cpu'
                ? 'CPU'
                : zh
                  ? '本机处理'
                  : 'On device'}
          </span>
          <span>
            {zh ? '转向数据' : 'Steering'} {scan.steering}
          </span>
          <span>
            {zh ? '缓存' : 'Cached'} {scan.cached}
          </span>
        </div>
      )}
      <button
        type="button"
        disabled={busy || !count}
        aria-pressed={filter === 'suspect'}
        onClick={() => choose('suspect')}
        className="flex w-full items-center justify-between gap-1 rounded-md bg-amber-400/10 px-2 py-2 font-semibold text-amber-300 ring-1 ring-amber-400/20 hover:bg-amber-400/15 disabled:opacity-60 aria-pressed:ring-amber-300"
      >
        <span>
          {zh ? '优先复核' : 'Priority'} · {count}
        </span>
        <span className="text-[10px]">
          {zh ? '疑似未打灯 ' : 'No flash '}
          {quiet}
          {count > quiet &&
            (zh ? ' · 待确认 ' : ' · Check ') + (count - quiet)}{' '}
          →
        </span>
      </button>
      {!!extra && (
        <button
          type="button"
          disabled={busy}
          aria-pressed={filter === 'extra'}
          onClick={() => choose('extra')}
          title={
            zh
              ? '跨线前双侧尾灯可见至少 3 秒，未检测到变道侧明确闪烁，仍需核对灯光变化。'
              : 'Both lamps visible for at least 3 s. Verify ambiguous changes on video.'
          }
          className="flex w-full items-center justify-between gap-1 rounded-md bg-sky-400/[0.07] px-2 py-2 font-medium text-sky-200 ring-1 ring-sky-400/20 hover:bg-sky-400/15 disabled:opacity-60 aria-pressed:ring-sky-300"
        >
          <span>
            {zh ? '补充复核' : 'Second look'} · {extra}
          </span>
          <span className="text-[10px]">
            {zh ? '灯光待确认' : 'Unclear lights'} →
          </span>
        </button>
      )}
      <div className="flex rounded-md bg-black/40 p-0.5">
        {(['today', 'ai', 'manual'] as const).map((mode) => (
          <button
            type="button"
            className="flex-1 rounded px-1 py-1.5 text-[11px] text-neutral-400 hover:text-white aria-pressed:bg-white/10 aria-pressed:text-white"
            key={mode}
            disabled={busy || (mode !== 'manual' && !scan.queues[mode].length)}
            aria-pressed={filter === mode}
            onClick={() => choose(mode)}
          >
            {mode === 'today'
              ? zh
                ? '今天'
                : 'Today'
              : mode === 'manual'
                ? zh
                  ? '手动保存'
                  : 'Manual'
                : zh
                  ? '全部候选'
                  : 'Candidates'}{' '}
            {mode === 'manual' ? total : scan.queues[mode].length}
          </button>
        ))}
      </div>
    </div>
  );
}

export function LaneQueue({
  hits,
  zh,
  busy,
  active,
  select,
  reviews,
}: {
  hits: LaneHit[];
  zh: boolean;
  busy: boolean;
  active?: LaneHit;
  select: (hit: LaneHit) => void;
  reviews: Record<string, Review>;
}) {
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <div className="min-h-20 flex-1 space-y-1 overflow-y-auto p-2">
      {hits.map((hit) => {
        const { candidate: c } = hit;
        const { signal } = c;
        const status = candidateStatus(reviews, hit);
        return (
          <button
            type="button"
            ref={hit.id === active?.id ? current : null}
            key={hit.id}
            aria-current={hit.id === active?.id}
            disabled={busy}
            onClick={() => select(hit)}
            className={clsx(
              'flex w-full items-center gap-2 rounded-lg border border-transparent p-2 text-left hover:bg-white/5 aria-[current=true]:border-emerald-400/40 aria-[current=true]:bg-emerald-400/10',
              (status === 'exported' || status === 'skipped') && 'opacity-60',
            )}
          >
            <VehiclePreview hit={hit} zh={zh} />
            <span className="block min-w-0 flex-1">
              <span className="flex items-center justify-between gap-1 font-medium tabular-nums">
                <span>{hit.clock}</span>
                {c.direction === 'left' ? (
                  <MdArrowBack aria-label={zh ? '向左' : 'Left'} />
                ) : (
                  <MdArrowForward aria-label={zh ? '向右' : 'Right'} />
                )}
              </span>
              <span className="mt-1 flex items-center justify-between text-[11px]">
                <span className={signalColor(c)}>{signalLabel(c, zh)}</span>
                {status === 'exported'
                  ? zh
                    ? '已导出'
                    : 'Saved'
                  : status === 'skipped'
                    ? zh
                      ? '已跳过'
                      : 'Skipped'
                    : status === 'flagged'
                      ? zh
                        ? '待复核'
                        : 'Flagged'
                      : c.basis === 'line'
                        ? zh
                          ? '跨线'
                          : 'Crossing'
                        : zh
                          ? '横移'
                          : 'Drift'}
              </span>
              <span
                className="mt-1 block truncate text-[10px] text-neutral-400"
                title={signal.reason}
              >
                {signal.reason}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
