import clsx from 'clsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MdArrowBack,
  MdClose,
  MdFolderOpen,
  MdOutlineVideoLibrary,
} from 'react-icons/md';

import type { EvidenceExportRequest } from '../../../electron/evidenceTypes';
import type { PickedVehicle } from '../../../electron/laneTypes';
import { useI18n } from '../../i18n';
import { type CamClip, manualSaveTime } from '../../utils';
import {
  buildEvidenceTimeline,
  type EvidenceTimeline,
} from '../../utils/evidenceTimeline';
import { EvidenceReview } from './EvidenceReview';
import { LaneQueue, ScanControls } from './LaneQueue';
import {
  candidateStatus,
  clockAt,
  type Review,
  reviewKey,
  type ReviewStatus,
  timelineKey,
} from './model';
import { type LaneHit, type ReviewFilter, useLaneScan } from './useLaneScan';
import { VehiclePreview } from './VehiclePreview';

const storageKey = 'tesla-cam-lane-review-v1';
const learnKey = 'tesla-cam-lane-personal-order';
const empty: Review = { status: 'pending' };
const noFeedback: never[] = [];

function loadReviews(): Record<string, Review> {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

type Props = {
  items: CamClip[];
  clips: CamClip[];
  initialClip?: CamClip;
  onClose: () => void;
  onBusy: (busy: boolean) => void;
};

export function EvidenceWorkspace({
  items,
  clips,
  initialClip,
  onClose,
  onBusy,
}: Props) {
  const zh = useI18n().locale === 'zh-CN';
  const [reviews, setReviews] = useState(loadReviews);
  const keys = useMemo(() => clips.map(reviewKey), [clips]);
  const [index, setIndex] = useState(() => {
    if (initialClip && clips.includes(initialClip))
      return clips.indexOf(initialClip);
    const pending = keys.findIndex(
      (k) => !reviews[k] || reviews[k].status === 'pending',
    );
    return Math.max(0, pending);
  });
  const [learn, setLearn] = useState(() => {
    try {
      return localStorage.getItem(learnKey) !== 'off';
    } catch {
      return true;
    }
  });
  const feedback = useMemo(
    () =>
      Object.values(reviews).flatMap((r) => (r?.feedback ? [r.feedback] : [])),
    [reviews],
  );
  const scan = useLaneScan(items, clips, index, learn ? feedback : noFeedback);
  const [filter, setFilter] = useState<ReviewFilter>('manual');
  const [inspect, setInspect] = useState(false);
  const [active, setActive] = useState<LaneHit>();
  const [picked, setPicked] = useState<string>();
  const [removed, setRemoved] = useState<{ id: string; review: Review }>();
  const clipLookup = useMemo(
    () => new Map(keys.map((key, i) => [key, i])),
    [keys],
  );
  const fileLookup = useMemo(() => {
    const map = new Map<string, CamClip['videos'][number]>();
    for (const clip of items)
      for (const f of clip.videos)
        if (f.name.endsWith('-front.mp4'))
          map.set([f.name, f.size, f.lastModified].join(':'), f);
    return map;
  }, [items]);
  const chosen = useMemo(() => {
    const list = Object.entries(reviews).flatMap(([id, review]) => {
      const p = review?.pick;
      if (!p?.vehicle?.track?.length) return [];
      const i = clipLookup.get(p.clipKey);
      if (i === undefined) return [];
      const file = fileLookup.get(p.file);
      if (!file) return [];
      return [
        {
          id,
          index: i,
          stamp: p.stamp,
          thumbnail: { file, local: p.local, box: p.vehicle.box },
          status: review.status,
        },
      ];
    });
    return list.reverse();
  }, [clipLookup, fileLookup, reviews]);
  const queue = filter === 'manual' ? [] : scan.queues[filter];
  const clip = clips[index];
  const key = picked ?? active?.id ?? keys[index];
  const stored = reviews[key];
  const review =
    active && stored?.source && active.source !== stored.source
      ? empty
      : (stored ?? empty);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState('');
  const [directory, setDirectory] = useState('');
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  useEffect(() => {
    row.current?.scrollIntoView({ block: 'nearest' });
  }, [index, filter, picked]);
  useEffect(
    () => () => {
      if (lock.current) window.electronAPI?.cancelEvidence();
      onBusy(false);
    },
    [onBusy],
  );
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(reviews));
    } catch {
      setStorageError(true);
    }
  }, [reviews]);
  const update = (patch: Partial<Review>) =>
    setReviews((old) => {
      const previous = old[key];
      const base =
        patch.source && previous?.source !== patch.source
          ? empty
          : (previous ?? empty);
      return { ...old, [key]: { ...base, ...patch } };
    });
  const select = (i: number, hit?: LaneHit, pickId?: string) => {
    if (!lock.current) {
      setPicked(pickId);
      setActive(hit);
      setIndex(i);
      setError('');
    }
  };
  const pick = (vehicle: PickedVehicle, timeline: EvidenceTimeline) => {
    if (lock.current) return;
    const segment = [...timeline.segments]
      .reverse()
      .find((s) => s.startSeconds <= vehicle.seconds)!;
    const { file } = segment;
    const source = timelineKey(timeline);
    const { x, y, width, height } = vehicle.box;
    const id = [
      'picked',
      keys[index],
      vehicle.seconds.toFixed(2),
      ...[x, y, width, height].map((n) => n.toFixed(3)),
    ].join('|');
    const selection = {
      clipKey: keys[index],
      file: [file.name, file.size, file.lastModified].join(':'),
      local: vehicle.seconds - segment.startSeconds,
      stamp: clockAt(timeline, vehicle.seconds, 'MM/DD HH:mm:ss'),
      vehicle,
    };
    setReviews((old) => ({
      ...old,
      [id]: {
        ...(old[id]?.source === source ? old[id] : empty),
        pick: selection,
        source,
      },
    }));
    setFilter('manual');
    setRemoved(undefined);
    select(index, undefined, id);
  };
  const removePick = (id: string) => {
    if (lock.current || !reviews[id]?.pick) return;
    setRemoved({ id, review: reviews[id] });
    setReviews((old) => {
      const updated = { ...old };
      delete updated[id];
      return updated;
    });
    if (picked === id) select(index);
  };
  const chooseMode = (mode: typeof filter) => {
    if (lock.current) return;
    if (mode === 'manual') {
      setFilter(mode);
      select(index);
      return;
    }
    const list = scan.queues[mode];
    const hit =
      list.find((h) => candidateStatus(reviews, h) === 'pending') ?? list[0];
    if (hit) {
      setFilter(mode);
      select(hit.index, hit);
    }
  };
  const done = (status: ReviewStatus, source?: string) => {
    update(source ? { status, source } : { status });
    if (picked) {
      const next = chosen.find(
        (item) => item.id !== picked && item.status === 'pending',
      );
      if (next) select(next.index, undefined, next.id);
      else select(index);
      return;
    }
    if (active) {
      const next = queue.find(
        (hit) =>
          hit.id !== active.id && candidateStatus(reviews, hit) === 'pending',
      );
      if (next) select(next.index, next);
      return;
    }
    const next = keys.findIndex(
      (_, i) =>
        i > index && (reviews[keys[i]]?.status ?? 'pending') === 'pending',
    );
    const wrap = keys.findIndex(
      (_, i) =>
        i < index && (reviews[keys[i]]?.status ?? 'pending') === 'pending',
    );
    if (next >= 0 || wrap >= 0) select(next >= 0 ? next : wrap);
  };
  const statuses = zh
    ? {
        pending: '待看',
        flagged: '待复核',
        skipped: '已跳过',
        exported: '已导出',
      }
    : {
        pending: 'New',
        flagged: 'Review',
        skipped: 'Skipped',
        exported: 'Saved',
      };
  const completed = keys.filter((k) =>
    ['exported', 'skipped'].includes(reviews[k]?.status),
  ).length;

  async function choose() {
    try {
      if (!window.electronAPI?.selectEvidenceDirectory)
        throw new Error(
          zh ? '请在桌面应用内导出' : 'Export in the desktop app',
        );
      const dir = await window.electronAPI.selectEvidenceDirectory();
      if (dir) {
        setDirectory(dir);
        setError('');
      }
      return dir;
    } catch (e) {
      setError(String(e));
    }
  }
  async function save(request: EvidenceExportRequest, source: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    onBusy(true);
    setError('');
    let output = '';
    try {
      if (!directory && !(await choose())) return;
      const result = await window.electronAPI!.exportEvidence(request);
      if (result.ok) output = result.folder;
      else if (!result.canceled)
        setError(result.error || (zh ? '导出失败' : 'Export failed'));
    } catch (e) {
      setError(String(e));
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
    }
    if (output) {
      setLast(output);
      done('exported', source);
    }
  }
  return (
    <div
      className="flex min-h-0 flex-1 text-xs"
      onClickCapture={(e) => {
        // Mouse clicks must not steal Space / Enter from the review shortcuts.
        // Preserve focus for Tab navigation and keyboard activation.
        if (e.detail && e.target instanceof Element)
          e.target.closest('button')?.blur();
      }}
    >
      <aside className="bg-surface-panel flex w-[248px] shrink-0 flex-col overflow-y-auto border-r border-white/10 xl:w-[294px] 2xl:w-[318px]">
        <div className="space-y-2.5 border-b border-white/10 px-3 py-2.5">
          <button
            className="flex items-center gap-1 text-neutral-400 hover:text-white"
            disabled={busy}
            onClick={onClose}
          >
            <MdArrowBack size={16} />
            {zh ? '返回查看器' : 'Back to viewer'}
          </button>
          <div className="flex items-center gap-2 text-base font-semibold">
            <MdOutlineVideoLibrary className="text-emerald-400" size={20} />
            {zh ? '变道取证' : 'Lane review'}
          </div>
          {scan.available && (
            <ScanControls
              {...{ scan, zh, busy, filter }}
              total={clips.length}
              choose={chooseMode}
            />
          )}
          <div className="flex justify-between text-neutral-400">
            {active ? (
              <>
                <span>{zh ? '候选复核' : 'Candidates'}</span>
                <span>
                  {
                    queue.filter((h) =>
                      ['exported', 'skipped'].includes(
                        candidateStatus(reviews, h),
                      ),
                    ).length
                  }{' '}
                  / {queue.length} {zh ? '已处理' : 'done'}
                </span>
              </>
            ) : (
              <>
                <span>{zh ? '手动保存' : 'Manual saves'}</span>
                <span>
                  {completed} / {clips.length} {zh ? '已处理' : 'done'}
                </span>
              </>
            )}
          </div>
          {!scan.available && (
            <div className="h-1 rounded bg-white/10">
              <div
                className="h-full rounded bg-emerald-400"
                style={{ width: (completed / clips.length) * 100 + '%' }}
              />
            </div>
          )}
        </div>
        {active ? (
          <LaneQueue
            {...{ zh, busy, reviews, active }}
            hits={queue}
            select={(hit) => select(hit.index, hit)}
          />
        ) : (
          <div className="min-h-20 flex-1 space-y-1 overflow-y-auto p-2">
            {removed && (
              <div
                role="status"
                className="flex items-center justify-between rounded-md bg-white/5 p-2 text-[11px] text-neutral-300"
              >
                {zh ? '已移除自选记录' : 'Pick removed'}
                <button
                  type="button"
                  className="text-emerald-300 hover:underline"
                  onClick={() => {
                    setReviews((old) => ({
                      ...old,
                      [removed.id]: removed.review,
                    }));
                    setRemoved(undefined);
                  }}
                >
                  {zh ? '撤销' : 'Undo'}
                </button>
              </div>
            )}
            {chosen.length > 0 && (
              <>
                <p className="px-2 py-1 text-[11px] font-medium text-sky-300">
                  {zh ? '自选车辆' : 'Picked vehicles'} · {chosen.length}
                </p>
                {chosen.map((car) => (
                  <div className="group relative" key={car.id}>
                    <button
                      ref={picked === car.id ? row : null}
                      type="button"
                      disabled={busy}
                      onClick={() => select(car.index, undefined, car.id)}
                      aria-current={picked === car.id}
                      className="flex w-full items-center gap-2 rounded-lg border border-transparent p-2 text-left hover:bg-white/5 aria-[current=true]:border-sky-300/40 aria-[current=true]:bg-sky-300/10"
                    >
                      <VehiclePreview hit={car} zh={zh} />
                      <span>
                        <span className="block font-medium tabular-nums">
                          {car.stamp}
                        </span>
                        <span className="mt-1 block text-[11px] text-neutral-400">
                          {statuses[car.status]}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => removePick(car.id)}
                      aria-label={zh ? '移除自选记录' : 'Remove pick'}
                      title={
                        zh
                          ? '仅移除这条自选记录，保留原片和导出文件'
                          : 'Remove this review only. Keep recordings and exports.'
                      }
                      className="absolute right-1.5 bottom-1.5 rounded p-1 text-neutral-400 opacity-60 group-hover:opacity-100 hover:bg-white/10 hover:text-white focus:opacity-100"
                    >
                      <MdClose size={15} />
                    </button>
                  </div>
                ))}
                <p className="border-t border-white/10 px-2 pt-2 text-[11px] text-neutral-400">
                  {zh ? '手动保存' : 'Manual saves'}
                </p>
              </>
            )}
            {clips.map((item, i) => {
              const status = reviews[keys[i]]?.status ?? 'pending';
              const preview = scan.results.get(i)?.hits[0];
              return (
                <div
                  key={item.id ?? i}
                  className={clsx(
                    'flex w-full items-center gap-2 rounded-lg border p-2 text-left',
                    !picked && index === i
                      ? 'border-emerald-400/35 bg-emerald-400/10'
                      : 'border-transparent hover:bg-white/5',
                  )}
                >
                  {preview && (
                    <button
                      type="button"
                      disabled={busy}
                      title={zh ? '直接查看这辆车' : 'Review this vehicle'}
                      aria-label={
                        (zh ? '复核车辆 ' : 'Review car ') + preview.clock
                      }
                      className="shrink-0 overflow-hidden rounded-md hover:ring-1 hover:ring-emerald-300"
                      onClick={() => {
                        const hit =
                          scan.hits.find((h) => h.id === preview.id) ?? preview;
                        setFilter('ai');
                        select(hit.index, hit);
                      }}
                    >
                      <VehiclePreview key={preview.id} hit={preview} zh={zh} />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    ref={!picked && index === i ? row : null}
                    onClick={() => select(i)}
                    aria-current={!picked && index === i}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="flex items-center justify-between gap-1">
                      <span className="font-medium tabular-nums">
                        {manualSaveTime(item)?.format('MM/DD HH:mm:ss') ??
                          item.name}
                      </span>
                      <span
                        className={clsx(
                          'text-[10px]',
                          status === 'exported'
                            ? 'text-emerald-300'
                            : status === 'flagged'
                              ? 'text-amber-300'
                              : 'text-neutral-400',
                        )}
                      >
                        {statuses[status]}
                      </span>
                    </span>
                    <span className="mt-1 block truncate text-[11px] text-neutral-400">
                      {[item.event?.city, item.event?.street]
                        .filter(Boolean)
                        .join(' ') || (zh ? '未知位置' : 'No location')}
                    </span>
                    {scan.results.has(i) && (
                      <span
                        title={scan.results.get(i)?.error}
                        className="mt-1 block text-[10px] text-neutral-400"
                      >
                        {scan.results.get(i)?.short
                          ? zh
                            ? '连续前摄不足 2 秒'
                            : 'Under 2 s of video'
                          : scan.results.get(i)?.error
                            ? zh
                              ? '扫描失败'
                              : 'Scan failed'
                            : scan.results.get(i)?.hits.length
                              ? (zh ? '候选 ' : 'Candidates ') +
                                scan.results.get(i)!.hits.length
                              : zh
                                ? '未检出候选'
                                : 'No candidates'}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <div className="space-y-2 border-t border-white/10 p-3">
          {scan.available && (
            <label
              className="flex cursor-pointer items-center gap-2 text-[11px] text-neutral-300"
              title={
                zh
                  ? '根据已复核车辆的相似特征调整优先顺序。不会改变判定或上传数据。'
                  : 'Reorder similar cases using your local confirmations. Does not change results.'
              }
            >
              <input
                type="checkbox"
                className="accent-emerald-400"
                checked={learn}
                onChange={(e) => {
                  setLearn(e.target.checked);
                  try {
                    localStorage.setItem(
                      learnKey,
                      e.target.checked ? 'on' : 'off',
                    );
                  } catch {
                    setStorageError(true);
                  }
                }}
              />
              {zh ? '本机学习排序' : 'Personal order'}
              <span className="ml-auto text-neutral-400">
                {feedback.length} {zh ? '条反馈' : 'reviews'}
              </span>
            </label>
          )}
          <details className="text-[11px] leading-5 text-neutral-400">
            <summary className="cursor-pointer text-xs text-neutral-300 hover:text-white">
              {zh ? '随手拍准备与快捷键' : 'Review tips & shortcuts'}
            </summary>
            <p className="mt-2">
              {zh
                ? '滚轮放大，拖动查看车尾。请通过连续录像核对转向灯，提交前确认号牌、时间和实际地点。'
                : 'Zoom and pan to check the lights in motion. Verify the plate, time and location.'}
            </p>
            <p>
              {zh ? '空格 播放 / 暂停 · R 循环' : 'Space Play / pause · R Loop'}
            </p>
            <p>{zh ? '← → 跳 1 秒 · , . 逐帧' : '← → 1 s · , . Frame'}</p>
            <p>
              {zh
                ? 'P 号牌特写 · Q 取证检查'
                : 'P Plate detail · Q Evidence checks'}
            </p>
            <p>
              {zh
                ? 'L 跟随放大查灯 · ↑ ↓ 切换车辆'
                : 'L Follow lamps · ↑ ↓ Switch cars'}
            </p>
            <p>
              {zh
                ? 'V 选车 · M 标记 · 1 / 2 / 3 替换截图'
                : 'V Pick · M Mark · 1 / 2 / 3 Set frame'}
            </p>
            <p>
              {zh ? 'I / O 设起止 · 回车导出' : 'I / O Trim · Enter Export'}
            </p>
            <p>
              {zh
                ? '仅保存到本机，请留存原片。'
                : 'Local export only. Keep originals.'}
            </p>
          </details>
          {storageError && (
            <p className="text-amber-300">
              {zh ? '进度无法保存' : 'Cannot save progress'}
            </p>
          )}
          {last && (
            <button
              title={last}
              className="text-emerald-300 hover:underline"
              onClick={() => window.electronAPI?.showItemInFolder(last)}
            >
              {zh ? '✓ 查看上次导出' : '✓ Show last export'}
            </button>
          )}
          <button
            disabled={busy}
            className="flex w-full items-center gap-2 text-neutral-300 hover:text-white"
            title={directory}
            onClick={() => void choose()}
          >
            <MdFolderOpen size={16} className="shrink-0" />
            <span className="truncate">
              {directory || (zh ? '选择导出目录' : 'Output folder')}
            </span>
          </button>
        </div>
      </aside>
      <main className="relative flex min-w-0 flex-1 flex-col">
        {error && (
          <button
            role="alert"
            className="absolute top-14 left-1/2 z-40 max-w-[80%] -translate-x-1/2 rounded bg-red-950 px-3 py-2 text-red-100"
            onClick={() => setError('')}
          >
            {error} ×
          </button>
        )}
        <LoadReview
          key={key}
          hit={active}
          navigate={
            active
              ? (direction) => {
                  const at = queue.findIndex((item) => item.id === active.id);
                  const next = queue[at + direction];
                  if (next) select(next.index, next);
                }
              : undefined
          }
          {...{
            items,
            clip,
            zh,
            review,
            update,
            save,
            busy,
            done,
            pick,
            inspect,
            setInspect,
          }}
        />
      </main>
    </div>
  );
}

function LoadReview({
  items,
  clip,
  zh,
  ...props
}: Omit<React.ComponentProps<typeof EvidenceReview>, 'timeline'> & {
  items: CamClip[];
}) {
  const fromScan = props.hit?.timeline;
  const [timeline, setTimeline] = useState<EvidenceTimeline | undefined>(
    fromScan,
  );
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (fromScan) return;
    const controller = new AbortController();
    let current: EvidenceTimeline | undefined;
    buildEvidenceTimeline(clip, items, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) {
          result.dispose();
          return;
        }
        current = result;
        setTimeline(result);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setProblem(String(e));
      });
    return () => {
      controller.abort();
      current?.dispose();
    };
  }, [clip, items, fromScan]);
  if (!timeline)
    return (
      <div className="m-auto text-center text-sm text-neutral-300">
        {problem || (zh ? '正在读取前摄分段…' : 'Loading front camera…')}
        {problem && (
          <button
            className="ml-3 text-emerald-300"
            onClick={() => props.done('skipped')}
          >
            {zh ? '跳过' : 'Skip'}
          </button>
        )}
      </div>
    );
  if (
    (props.hit && props.hit.source !== timelineKey(timeline)) ||
    (props.review.pick && props.review.source !== timelineKey(timeline))
  ) {
    return (
      <p className="m-auto">
        {zh
          ? '录像已更换，请返回查看器重新导入'
          : 'Recording changed. Please re-import.'}
      </p>
    );
  }
  const review =
    props.review.source === timelineKey(timeline) ? props.review : empty;
  return <EvidenceReview {...props} {...{ clip, timeline, zh, review }} />;
}
