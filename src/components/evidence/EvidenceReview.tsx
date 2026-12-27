import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MdCenterFocusStrong,
  MdPause,
  MdPlayArrow,
  MdRepeat,
  MdSkipNext,
  MdSkipPrevious,
} from 'react-icons/md';

import type { EvidenceExportRequest } from '../../../electron/evidenceTypes';
import type { PickedVehicle } from '../../../electron/laneTypes';
import { type CamClip, manualSaveTime } from '../../utils';
import { stepEvidenceFrame } from '../../utils/evidenceFrames';
import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { EvidencePlayer } from '../EvidencePlayer';
import { ClipPreview } from './ClipPreview';
import { lampWindow } from './followView';
import { FrameStrip } from './FrameStrip';
import { LampTimeline } from './LampTimeline';
import { signalColor, signalLabel } from './laneLabels';
import {
  clockAt,
  type Edit,
  makeRequest,
  markCrossing,
  type Review,
  type ReviewStatus,
  signals,
  timelineKey,
  validationError,
} from './model';
import { QualityReview } from './QualityReview';
import { ReviewMedia } from './reviewMedia';
import { confirmation } from './reviewRank';
import type { LaneHit } from './useLaneScan';
import { useQuality } from './useQuality';
import { VehiclePicker } from './VehiclePicker';

type Props = {
  hit?: LaneHit;
  pick: (vehicle: PickedVehicle, timeline: EvidenceTimeline) => void;
  timeline: EvidenceTimeline;
  clip: CamClip;
  zh: boolean;
  busy: boolean;
  review: Review;
  update: (patch: Partial<Review>) => void;
  done: (status: ReviewStatus, source?: string) => void;
  save: (request: EvidenceExportRequest, source: string) => Promise<void>;
  inspect: boolean;
  setInspect: (enabled: boolean) => void;
  navigate?: (direction: 1 | -1) => void;
};
const btn =
  'rounded-md bg-white/[.065] px-2.5 py-1.5 font-medium text-neutral-200 hover:bg-white/15 disabled:opacity-40';
export function EvidenceReview({
  hit,
  pick,
  clip,
  timeline,
  zh,
  busy,
  review,
  update,
  done,
  save,
  inspect,
  setInspect,
  navigate,
}: Props) {
  const source = useMemo(() => timelineKey(timeline), [timeline]);
  const { savedSeconds: saved, duration } = timeline;
  const candidate = hit?.candidate;
  const selected = review.pick?.vehicle;
  const target = candidate ?? selected;
  const playerRoot = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState<{
    seconds: number;
    frame?: HTMLCanvasElement;
  }>();
  const end = Math.min(duration, saved + 10);
  const base =
    review.source === source && review.edit
      ? review.edit
      : target
        ? {
            ...markCrossing(target.seconds, Math.max(0, saved - 60), end),
            auto: true,
            anchor: target.seconds,
          }
        : undefined;
  const [expanded, setExpanded] = useState(!!base && base.from < saved - 30);
  const start = Math.max(0, saved - (expanded ? 60 : 30));
  const follow = inspect && !!target;
  const anchor = base?.anchor ?? base?.shots[1] ?? target?.seconds ?? start;
  const [media] = useState(() => new ReviewMedia());
  useEffect(() => () => media.dispose(), [media]);
  useEffect(() => {
    if (!target) return;
    const parts = timeline.segments.filter(
      (s) =>
        s.startSeconds < anchor + 2.5 &&
        s.startSeconds + s.duration > anchor - 4,
    );
    if (parts.length < 2) return;
    // Warm the shorter file first. No reads while scrolling quickly through cars.
    const timer = window.setTimeout(() => {
      for (const part of parts.sort((a, b) => a.file.size - b.file.size))
        void media.prepare(part);
    }, 350);
    return () => clearTimeout(timer);
  }, [media, timeline, target, anchor]);
  const windowAt = useMemo(
    () => lampWindow(target?.track ?? [], anchor, start, end),
    [target, anchor, start, end],
  );
  const quality = useQuality(
    timeline,
    target?.track,
    base,
    windowAt.tracked,
    candidate,
  );
  const { edit } = quality;
  const selecting = quality.loading && quality.smart;
  const [checks, setChecks] = useState(false);
  const [preview, setPreview] = useState(false);
  function previewClip() {
    if (!edit || problem || busy) return;
    setPlaying(false);
    setSeek({ seconds: time });
    setPreview(true);
  }
  function openChecks(show: boolean) {
    if (show) setPlaying(false);
    setChecks(show);
  }
  const followStart = (center: number) =>
    Math.max(
      center - 4,
      Math.min(center - 0.75, target?.track[0]?.seconds ?? center - 4),
    );
  const [time, setTime] = useState(
    follow
      ? windowAt.from
      : target
        ? Math.max(start, followStart(anchor))
        : (edit?.shots[1] ?? start),
  );
  const [seek, setSeek] = useState({ seconds: time });
  const [playing, setPlaying] = useState(!!target || !edit);
  const [loop, setLoop] = useState(!!target);
  const [rate, setRate] = useState(target ? 0.75 : 1);
  const [lampRate, setLampRate] = useState(0.5);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const stepRef = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => stepRef.current?.abort(), []);
  const place = [clip.event?.city, clip.event?.street]
    .filter(Boolean)
    .join(' ');
  const location = [
    place,
    [clip.event?.est_lat, clip.event?.est_lon].filter(Boolean).join(', '),
  ]
    .filter(Boolean)
    .join(' · ');
  const problem = edit ? validationError(edit, timeline, zh) : undefined;
  const setEdit = (next: Edit) => {
    setError('');
    const moved = (next.anchor ?? next.shots[1]) !== anchor;
    if (moved && review.signal && review.signal !== signals[0])
      setChanged(true);
    update({
      status: 'pending',
      source,
      edit: next,
      ...(moved ? { signal: undefined, feedback: undefined } : {}),
    });
  };
  const jump = (target: number, play = false) => {
    stepRef.current?.abort();
    const seconds = Math.max(start, Math.min(end - 0.001, target));
    setError('');
    setTime(seconds);
    setSeek({ seconds });
    setPlaying(play);
  };
  const autoLoop = !!target && !review.edit;
  const loopStart =
    follow && loop
      ? windowAt.from
      : loop && edit && !problem
        ? autoLoop
          ? Math.max(edit.from, followStart(anchor))
          : edit.from
        : start;
  const loopEnd =
    follow && loop
      ? windowAt.to
      : loop && edit && !problem
        ? autoLoop
          ? Math.min(edit.to, anchor + 2.5)
          : edit.to
        : end;
  function finish() {
    if (loop) jump(loopStart, true);
    else setPlaying(false);
  }
  function onFollow(enabled: boolean) {
    if (!target || enabled === follow) return;
    setInspect(enabled);
    if (enabled) {
      setLoop(true);
      jump(windowAt.from, true);
    }
  }
  function toggle() {
    if (!playing && (time >= loopEnd - 0.08 || time < loopStart))
      jump(loopStart, true);
    else setPlaying(!playing);
  }
  async function step(direction: 1 | -1) {
    setPlaying(false);
    stepRef.current?.abort();
    const controller = new AbortController();
    stepRef.current = controller;
    try {
      const target = await stepEvidenceFrame(
        timeline,
        time,
        direction,
        controller.signal,
      );
      if (!controller.signal.aborted) jump(target);
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e));
    }
  }
  function mark() {
    jump(time);
    setLoop(false);
    const next = markCrossing(time, Math.max(0, saved - 60), end);
    if (next.from < start) setExpanded(true);
    setEdit({ ...next, anchor: time, auto: !!target });
  }
  function startPick() {
    if (busy || !window.electronAPI?.vehiclesAtFrame) return;
    const video = playerRoot.current?.querySelector('video');
    const segment = timeline.segments.find(
      (s) => s.startSeconds <= time && time < s.startSeconds + s.duration,
    );
    let frame: HTMLCanvasElement | undefined;
    // Freeze the native picture before seeking or opening the modal. The
    // player's zoom, overlays and any letterbox bars are deliberately excluded.
    if (
      video &&
      segment &&
      video.dataset.source === segment.url &&
      !video.seeking &&
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      Math.abs(segment.startSeconds + video.currentTime - time) < 0.06
    ) {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0);
        frame = canvas;
      }
    }
    jump(time);
    setPicking({ seconds: time, frame });
  }
  function replace(i: number) {
    if (!edit) return;
    const shots: [number, number, number] = [...edit.shots];
    shots[i] = time;
    setPlaying(false);
    setEdit({ ...edit, shots, anchor: i === 1 ? time : anchor, auto: false });
  }
  function trim(field: 'from' | 'to') {
    if (!edit) return;
    setPlaying(false);
    setEdit({ ...edit, [field]: time });
  }
  function exportNow() {
    if (busy || !edit || problem || selecting) return;
    setPlaying(false);
    try {
      void save(
        makeRequest(timeline, edit, location, review.signal ?? signals[0]),
        source,
      );
    } catch (e) {
      setError(String(e));
    }
  }
  function repeat() {
    if (!loop)
      jump(
        follow
          ? windowAt.from
          : edit && !problem
            ? autoLoop
              ? Math.max(edit.from, followStart(anchor))
              : edit.from
            : start,
        true,
      );
    setLoop(!loop);
  }
  const note = edit
    ? [clockAt(timeline, anchor, 'YYYY-MM-DD HH:mm:ss'), location]
        .filter(Boolean)
        .join('  ')
    : '';
  async function copyNote() {
    try {
      await navigator.clipboard.writeText(note);
      setCopied(note);
    } catch {
      setError(
        zh
          ? '无法复制，请查看导出的事件信息.txt'
          : 'Clipboard unavailable. See the exported TXT file.',
      );
    }
  }
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if (
        busy ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      )
        return;
      const el = e.target as HTMLElement;
      if (
        el.closest(
          'input:not([type=range]),select,textarea,[role=dialog],[contenteditable=true]',
        )
      )
        return;
      if (
        el.closest('button:focus-visible') &&
        ['Space', 'Enter'].includes(e.code)
      )
        return;
      if (
        e.repeat &&
        !['Comma', 'Period', 'ArrowLeft', 'ArrowRight'].includes(e.code)
      )
        return;
      switch (e.code) {
        case 'KeyT':
          previewClip();
          break;
        case 'KeyP':
        case 'KeyQ':
          if (!edit) return;
          openChecks(true);
          break;
        case 'ArrowUp':
        case 'ArrowDown':
          if (!navigate) return;
          navigate(e.code === 'ArrowUp' ? -1 : 1);
          break;
        case 'KeyL':
          onFollow(!follow);
          break;
        case 'KeyV':
          startPick();
          break;
        case 'KeyM':
          mark();
          break;
        case 'Digit1':
        case 'Digit2':
        case 'Digit3':
          replace(Number(e.code.slice(-1)) - 1);
          break;
        case 'Space':
          toggle();
          break;
        case 'KeyR':
          repeat();
          break;
        case 'KeyI':
          trim('from');
          break;
        case 'KeyO':
          trim('to');
          break;
        case 'KeyN':
          done('skipped', source);
          break;
        case 'Enter':
          exportNow();
          break;
        case 'Comma':
        case 'Period':
          void step(e.code === 'Comma' ? -1 : 1);
          break;
        case 'ArrowLeft':
        case 'ArrowRight':
          jump(time + (e.code === 'ArrowLeft' ? -1 : 1));
          break;
        default:
          return;
      }
      e.preventDefault();
    }
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  });
  const at = (s: number) => (100 * (s - start)) / (end - start) + '%';
  const signalLabels = zh
    ? signals
    : [
        'Not reviewed',
        'No flash observed',
        'Possibly late',
        'Flashing visible',
        'Inconclusive',
      ];
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5 text-xs tabular-nums xl:gap-3 xl:px-5">
      <header className="flex shrink-0 items-center gap-3">
        <strong className="text-sm text-emerald-300">
          {zh ? '手动保存' : 'Manual'}{' '}
          {manualSaveTime(clip)?.format('MM/DD HH:mm:ss')}
        </strong>
        <span
          className="min-w-0 flex-1 truncate text-neutral-400"
          title={location}
        >
          {place && (zh ? '保存位置 · ' : 'Saved near · ')}
          {place}
        </span>
        {note && (
          <button className={btn} onClick={copyNote} title={note}>
            {copied === note
              ? zh
                ? '已复制'
                : 'Copied'
              : zh
                ? '复制时间地点'
                : 'Copy time & place'}
          </button>
        )}
        <span className={changed ? 'text-amber-300' : 'text-neutral-400'}>
          {changed
            ? zh
              ? '时刻已变，请重新复核'
              : 'Recheck signal'
            : zh
              ? '转向灯复核'
              : 'Signal'}
        </span>
        <select
          className="bg-surface-elevated rounded-md px-2 py-1.5"
          disabled={busy}
          aria-label={zh ? '转向灯复核' : 'Signal review'}
          value={review.signal ?? signals[0]}
          onChange={(e) => {
            setChanged(false);
            update({
              signal: e.target.value,
              status: 'pending',
              source,
              feedback: confirmation(target, e.target.value, anchor),
            });
            e.target.blur();
          }}
        >
          {signals.map((value, i) => (
            <option value={value} key={value}>
              {signalLabels[i]}
            </option>
          ))}
        </select>
      </header>
      {preview && edit && (
        <ClipPreview
          {...{ timeline, edit, zh, media }}
          close={() => setPreview(false)}
        />
      )}
      {picking !== undefined && (
        <VehiclePicker
          zh={zh}
          timeline={timeline}
          seconds={picking.seconds}
          frozen={picking.frame}
          close={() => setPicking(undefined)}
          choose={(vehicle) => {
            setPicking(undefined);
            pick(vehicle, timeline);
          }}
        />
      )}
      {target && edit && !windowAt.tracked && (
        <p className="rounded bg-amber-400/10 px-3 py-2 text-amber-200">
          {zh
            ? '标记处的跟踪不足，请按 V 确认目标车辆。'
            : 'Insufficient tracking at this mark. Press V to verify the vehicle.'}
        </p>
      )}
      {selected && !follow && windowAt.tracked && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-sky-300/20 bg-sky-300/5 px-3 py-2 text-[11px]">
          <strong className="text-sky-300">
            {zh ? '自选车辆' : 'Picked vehicle'} ·{' '}
            {clockAt(timeline, selected.seconds, 'HH:mm:ss')}
          </strong>
          <span className="min-w-0 flex-1 text-neutral-300">
            {zh
              ? '请确认压线时间，按 M 重新标记'
              : 'Verify the crossing. Press M to mark it again.'}
          </span>
          <span
            className="text-neutral-300"
            title={
              zh
                ? '选车时刻前 4 秒至后 1.5 秒检测到的闪烁，0 次不代表未打灯'
                : 'Pulses in the available 4 s before and 1.5 s after selection. Zero is inconclusive.'
            }
          >
            {zh ? '选车时双灯可见' : 'Visible at pick'}{' '}
            {selected.signal.visibleSeconds.toFixed(1)}s ·{' '}
            {zh ? '左灯闪烁' : 'Left pulses'} {selected.leftFlashes} ·{' '}
            {zh ? '右灯闪烁' : 'Right pulses'} {selected.rightFlashes}
          </span>
        </div>
      )}
      {candidate && !follow && windowAt.tracked && (
        <div className="flex shrink-0 items-center gap-3 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-[11px]">
          <strong className={signalColor(candidate)}>
            {signalLabel(candidate, zh)}
          </strong>
          <span>
            {zh ? '初筛' : 'Scan'} {candidate.direction === 'left' ? '←' : '→'}{' '}
            {candidate.basis === 'line'
              ? zh
                ? '跨线'
                : 'Crossing'
              : zh
                ? '疑似横移'
                : 'Possible drift'}{' '}
            · {clockAt(timeline, candidate.seconds, 'HH:mm:ss')}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-neutral-300"
            title={candidate.signal.reason}
          >
            {candidate.signal.reason}
          </span>
          <span className="shrink-0 text-neutral-400">
            {zh ? '双灯可见' : 'Visible'}{' '}
            {candidate.signal.visibleSeconds.toFixed(1)}s ·{' '}
            {zh
              ? candidate.direction === 'left'
                ? '左灯闪烁'
                : '右灯闪烁'
              : candidate.direction === 'left'
                ? 'Left pulses'
                : 'Right pulses'}{' '}
            {candidate.signal.flashes}
          </span>
        </div>
      )}
      <div
        ref={playerRoot}
        className="relative min-h-40 flex-1 overflow-hidden rounded-lg border border-white/10"
      >
        <EvidencePlayer
          {...{ timeline, seek, playing, follow, onFollow, media }}
          suspended={preview}
          rate={follow ? lampRate : rate}
          target={target}
          seconds={time}
          onTime={(s) => {
            if (playing && s >= loopEnd) {
              finish();
              return;
            }
            setTime(Math.max(start, Math.min(s, end - 0.001)));
          }}
          onEnded={finish}
          onError={(message) => {
            setError(message);
            setPlaying(false);
          }}
        />
        <div className="pointer-events-none absolute top-3 left-3 flex gap-2 rounded bg-black/70 px-2 py-1.5 font-mono text-white">
          {zh ? '前摄' : 'FRONT'} · {clockAt(timeline, time)}
          {follow && (
            <span className="text-emerald-200">
              {time - anchor >= 0 ? '+' : ''}
              {(time - anchor).toFixed(1)}s
            </span>
          )}
        </div>
        {error && (
          <div
            className="absolute inset-x-0 bottom-0 bg-red-950/90 p-2 text-center"
            role="alert"
          >
            {error}
          </div>
        )}
      </div>
      {target && follow && windowAt.tracked && (
        <LampTimeline
          key={anchor}
          {...{ timeline, zh, anchor, time }}
          direction={candidate?.direction}
          track={target.track}
          onSeek={jump}
          onReplay={() => {
            setLoop(true);
            jump(windowAt.from, true);
          }}
        />
      )}
      <div className="flex shrink-0 items-center gap-3 font-mono text-neutral-400">
        <span>{clockAt(timeline, start, 'HH:mm:ss')}</span>
        <div className="relative flex h-6 flex-1 items-center">
          <div className="absolute h-1 w-full rounded-full bg-white/20" />
          {edit && edit.to > edit.from && (
            <div
              className="absolute h-2 rounded-sm bg-sky-400/40"
              style={{
                left: at(edit.from),
                right: (100 * (end - edit.to)) / (end - start) + '%',
              }}
            />
          )}
          <span
            className="absolute h-4 w-0.5 bg-emerald-400"
            title={zh ? '手动保存' : 'Manual save'}
            style={{ left: at(saved) }}
          />
          {edit?.shots.map((s, i) => (
            <span
              key={i}
              className="absolute h-3 w-0.5 bg-amber-400"
              style={{ left: at(s) }}
            />
          ))}
          <input
            aria-label={zh ? '前摄进度' : 'Front timeline'}
            type="range"
            min={start}
            max={end}
            value={time}
            step="any"
            className="relative z-10 w-full cursor-pointer appearance-none bg-transparent accent-white"
            onChange={(e) => jump(+e.target.value)}
          />
        </div>
        <span>{clockAt(timeline, end, 'HH:mm:ss')}</span>
        <button
          disabled={
            busy ||
            saved <= 30 ||
            (expanded && !!edit && edit.from < saved - 30)
          }
          title={
            zh
              ? '切换保存前 30 / 60 秒回看'
              : 'Switch between 30 and 60 seconds before the save'
          }
          className={btn}
          onClick={() => {
            const seconds = Math.max(0, saved - (expanded ? 30 : 60));
            setExpanded(!expanded);
            setTime(seconds);
            setSeek({ seconds });
            setPlaying(true);
            setLoop(false);
          }}
        >
          {zh ? '回看 ' : ''}
          {Math.ceil(saved - start)}s ⇄
        </button>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          <button
            title={zh ? '上一帧 (,)' : 'Previous frame (,)'}
            className={btn}
            onClick={() => void step(-1)}
          >
            <MdSkipPrevious size={17} />
          </button>
          <button
            title={zh ? '播放或暂停 (Space)' : 'Play / Pause (Space)'}
            className="rounded-full bg-white p-2 text-black"
            onClick={toggle}
          >
            {playing ? <MdPause size={17} /> : <MdPlayArrow size={17} />}
          </button>
          <button
            title={zh ? '下一帧 (.)' : 'Next frame (.)'}
            className={btn}
            onClick={() => void step(1)}
          >
            <MdSkipNext size={17} />
          </button>
          <select
            className="bg-surface-elevated rounded-md px-1 py-1.5"
            aria-label={zh ? '倍速' : 'Rate'}
            value={follow ? lampRate : rate}
            onChange={(e) => {
              (follow ? setLampRate : setRate)(+e.target.value);
              e.target.blur();
            }}
          >
            {[0.25, 0.5, 0.75, 1, 1.5, 2].map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
          <button
            className={
              btn +
              ' aria-pressed:bg-emerald-400/20 aria-pressed:text-emerald-300'
            }
            title={zh ? '循环回放 (R)' : 'Repeat (R)'}
            aria-pressed={loop}
            onClick={repeat}
          >
            <MdRepeat size={16} />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          {window.electronAPI?.vehiclesAtFrame && (
            <button
              type="button"
              className="flex items-center gap-1 rounded-md bg-sky-400/10 px-2.5 py-2 font-medium text-sky-200 hover:bg-sky-400/20 disabled:opacity-45"
              disabled={busy}
              onClick={startPick}
              title={
                zh
                  ? '在压线附近暂停，选中要跟踪的车 (V)'
                  : 'Pick a vehicle at the current time (V)'
              }
            >
              <MdCenterFocusStrong size={16} />
              {zh ? '选车跟踪' : 'Pick car'} · V
            </button>
          )}
          <button
            className="rounded-md bg-amber-400/15 px-3 py-2 font-semibold text-amber-300 hover:bg-amber-400/25"
            disabled={busy}
            onClick={mark}
          >
            {zh ? '标记压线' : 'Mark crossing'} · M
          </button>
        </div>
        <div className="flex items-center gap-1">
          <button
            className={btn}
            disabled={!edit || busy}
            onClick={() => trim('from')}
            title={zh ? '设为视频起点 (I)' : 'Set start (I)'}
          >
            I {edit ? clockAt(timeline, edit.from, 'HH:mm:ss') : '--:--:--'}
          </button>
          <button
            className={btn}
            disabled={!edit || busy}
            onClick={() => trim('to')}
            title={zh ? '设为视频终点 (O)' : 'Set end (O)'}
          >
            O {edit ? clockAt(timeline, edit.to, 'HH:mm:ss') : '--:--:--'}
          </button>
        </div>
      </div>
      {edit && (
        <QualityReview
          {...{ timeline, edit, zh, target, quality, busy }}
          markerTracked={windowAt.tracked}
          reviewed={review.signal}
          open={checks}
          setOpen={openChecks}
          select={(s) => {
            setChecks(false);
            jump(s);
          }}
          toggle={() => {
            const fixed = markCrossing(anchor, edit.from, edit.to);
            setEdit({
              ...edit,
              shots: fixed.shots,
              anchor,
              auto: !quality.smart,
            });
          }}
        />
      )}
      <FrameStrip
        {...{ zh, timeline, edit, busy, replace, target }}
        grades={quality.smart ? quality.selection?.shots : undefined}
        onSeek={(s) => jump(s)}
      />
      <footer className="flex shrink-0 items-center justify-between gap-2">
        <div className="min-w-0 flex-1 text-[11px] leading-5 text-neutral-400">
          {problem ? (
            <p className="text-amber-300">{problem}</p>
          ) : edit ? (
            <p>{(edit.to - edit.from).toFixed(1)}s MP4 · 3 PNG · TXT</p>
          ) : (
            <p>
              {zh
                ? '压线时按 M 生成三帧，滚轮放大核对尾灯'
                : 'Press M at the crossing. Scroll to zoom.'}
            </p>
          )}
          <p
            className={
              end - saved < 5 || saved < 8
                ? 'text-amber-300'
                : 'text-emerald-400'
            }
          >
            {saved < 8 && (zh ? '前段不足 · ' : 'Short lead · ')}
            {end - saved < 5
              ? zh
                ? '保存后录像不足 5 秒'
                : 'Under 5 s after save'
              : timeline.hasContinuation
                ? zh
                  ? '已衔接后续前摄'
                  : 'Next clip connected'
                : zh
                  ? '前摄录像'
                  : 'Front camera'}
          </p>
        </div>
        {busy ? (
          <button
            className={btn}
            onClick={() => window.electronAPI?.cancelEvidence()}
          >
            {zh ? '导出中 · 取消' : 'Exporting · Cancel'}
          </button>
        ) : (
          <>
            {edit && (
              <button
                type="button"
                disabled={!!problem}
                className={btn}
                onClick={previewClip}
              >
                {zh ? '预览片段' : 'Preview'} · T
              </button>
            )}
            <button className={btn} onClick={() => done('flagged', source)}>
              {zh ? '待复核' : 'Review later'}
            </button>
            <button className={btn} onClick={() => done('skipped', source)}>
              {zh ? '跳过' : 'Skip'} · N
            </button>
            <button
              className="bg-brand-primary rounded-lg px-3 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-40"
              disabled={!edit || !!problem || selecting}
              onClick={exportNow}
            >
              {zh ? '导出并下一条' : 'Export & next'} ↵
            </button>
          </>
        )}
      </footer>
    </section>
  );
}
