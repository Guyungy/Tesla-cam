import { useEffect, useRef, useState } from 'react';
import { MdClose, MdCropFree, MdOutlineFactCheck } from 'react-icons/md';

import type { QualitySelection } from '../../../electron/evidenceQuality';
import type { LaneCandidate, PickedVehicle } from '../../../electron/laneTypes';
import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { parseTime } from '../../utils/parseTime';
import { drawPictures } from './framePreview';
import { clockAt, type Edit } from './model';
import type { useQuality } from './useQuality';

type Props = {
  zh: boolean;
  timeline: EvidenceTimeline;
  edit: Edit;
  quality: ReturnType<typeof useQuality>;
  target?: LaneCandidate | PickedVehicle;
  markerTracked: boolean;
  busy: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  select: (s: number) => void;
  reviewed?: string;
};

function continuity(timeline: EvidenceTimeline, edit: Edit) {
  const files = timeline.segments.filter(
    (s) => s.startSeconds < edit.to && s.startSeconds + s.duration > edit.from,
  );
  let mismatch = 0;
  files.slice(1).forEach((file, i) => {
    const elapsed =
      (new Date(parseTime(file.name)).getTime() -
        new Date(parseTime(files[i].name)).getTime()) /
      1000;
    mismatch = Math.max(mismatch, Math.abs(elapsed - files[i].duration));
  });
  return mismatch;
}

const action =
  'flex items-center justify-center gap-1 rounded-md bg-white/[.07] px-2 py-1.5 text-neutral-200 hover:bg-white/15 disabled:opacity-45';

export function QualityReview({
  zh,
  timeline,
  edit,
  quality,
  target,
  busy,
  markerTracked,
  open,
  setOpen,
  toggle,
  select,
  reviewed,
}: Props) {
  const { selection, loading, error, smart } = quality;
  const plate = selection?.plate;
  const gap = continuity(timeline, edit);
  const anchor = edit.anchor ?? edit.shots[1];
  const checks = [
    {
      title: zh ? '变道过程' : 'Crossing',
      text:
        !target || !markerTracked
          ? zh
            ? '请确认压线时刻及同一辆车的连续轨迹'
            : 'Check the crossing and track'
          : !('basis' in target) ||
              target.basis !== 'line' ||
              Math.abs(target.seconds - anchor) > 0.25
            ? zh
              ? '未确认标线交叉，请回看全景'
              : 'Check the lane marking in full view'
            : '',
      ok: zh ? '已检出跨线轨迹' : 'Crossing detected',
    },
    {
      title: zh ? '左右尾灯' : 'Lights',
      text:
        target && Math.abs(target.seconds - anchor) > 0.25
          ? zh
            ? '压线时刻已改，请按 L 回放新位置'
            : 'Press L to inspect the new mark'
          : !target || !markerTracked || target.signal.visibleSeconds < 2.4
            ? zh
              ? '双侧灯光可见时间短，检查遮挡'
              : 'Check lamp visibility and occlusion'
            : target.signal.status === 'unclear'
              ? zh
                ? target.signal.reason
                : 'Verify in motion'
              : '',
      ok: zh
        ? '初筛双灯可见 ' + target?.signal.visibleSeconds.toFixed(1) + ' 秒'
        : 'Both lamps visible',
    },
    {
      title: zh ? '车辆号牌' : 'Plate',
      text: !plate
        ? zh
          ? '未定位可靠号牌，请放大原片检查'
          : 'No reliable plate region'
        : plate.plateScore < 60
          ? zh
            ? '号牌区域清晰度有限，请核对原片'
            : 'Plate area has low detail'
          : '',
      ok: zh ? '已找到候选区域，请人工核对号码' : 'Verify the plate visually',
    },
    {
      title: zh ? '前中后三帧' : 'Three frames',
      text:
        !selection?.shots || !smart
          ? zh
            ? '手动或固定选帧，请确认三张截图'
            : 'Verify the three frames'
          : selection.shots.some((f) => f.level === 'poor')
            ? zh
              ? selection.reason
              : 'Check image quality'
            : '',
      ok: zh ? '已按清晰度和时刻优选' : 'Frames selected',
    },
    {
      title: zh ? '录像衔接' : 'Continuity',
      text:
        anchor - edit.from < 4 || edit.to - anchor < 1.5
          ? zh
            ? '前后录像较短，请核对完整过程'
            : 'Limited footage around mark'
          : gap > 0.25
            ? zh
              ? '分段文件时钟与片长相差约 ' +
                gap.toFixed(2) +
                ' 秒，可能来自整秒命名，请检查衔接'
              : 'Segment clocks differ by ' +
                gap.toFixed(2) +
                ' s. Check transition.'
            : '',
      ok: zh ? '所选区间未发现明显时间跳变' : 'No large timestamp jumps',
    },
    {
      title: zh ? '人工判断' : 'Your review',
      text:
        !reviewed || reviewed === '待核对' || reviewed === '无法判断'
          ? zh
            ? '请连续回放后确认转向灯'
            : 'Verify the signal during playback'
          : '',
      ok: reviewed,
    },
  ];
  const count = checks.filter((c) => c.text).length;
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 text-[11px]">
        {quality.available && (
          <button
            type="button"
            disabled={busy}
            aria-pressed={smart}
            onClick={toggle}
            className={
              action +
              ' aria-pressed:bg-emerald-400/10 aria-pressed:text-emerald-200'
            }
            title={
              zh
                ? '切换清晰度优选和固定前后 2 秒'
                : 'Toggle best frames or ±2 s'
            }
          >
            {smart
              ? zh
                ? '自动选帧'
                : 'Auto frames'
              : zh
                ? '改用优选'
                : 'Use best frames'}
          </button>
        )}
        <span
          className="min-w-0 flex-1 truncate text-neutral-400"
          title={error ?? selection?.reason}
        >
          {error ? (
            <button
              type="button"
              className="text-amber-200"
              onClick={quality.retry}
            >
              {zh ? '选帧失败，点击重试' : 'Retry selection'}
            </button>
          ) : loading ? (
            zh ? (
              '正在检查清晰度和号牌…'
            ) : (
              'Checking frame quality…'
            )
          ) : !smart ? (
            zh ? (
              '保留当前截图'
            ) : (
              'Keeping current frames'
            )
          ) : zh ? (
            (selection?.reason ?? '请人工核对截图')
          ) : selection?.shots ? (
            'Selected by timing and detail'
          ) : (
            'Confirm frames'
          )}
        </span>
        {plate && (
          <button
            type="button"
            disabled={busy}
            className={action}
            onClick={() => setOpen(true)}
          >
            <MdCropFree size={15} />
            {zh ? '号牌特写' : 'Plate'} · P
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => setOpen(true)}
          className={action}
        >
          <MdOutlineFactCheck size={15} />
          {zh ? '取证检查' : 'Checks'} · Q
          {!loading && count > 0 && (
            <span className="rounded bg-amber-400/15 px-1.5 text-amber-200">
              {count}
            </span>
          )}
        </button>
      </div>
      {open && (
        <CheckDialog
          {...{ timeline, zh, checks, select, plate, setOpen, loading }}
        />
      )}
    </>
  );
}

function CheckDialog({
  timeline,
  zh,
  checks,
  select,
  plate,
  setOpen,
  loading,
}: Pick<Props, 'timeline' | 'zh' | 'select' | 'setOpen'> & {
  plate?: QualitySelection['plate'];
  checks: { title: string; text: string; ok?: string }[];
  loading: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const rear = useRef<HTMLCanvasElement>(null);
  const crop = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    if (!plate || !rear.current || !crop.current) return;
    const segment = timeline.segments.find(
      (s) =>
        s.startSeconds <= plate.seconds &&
        plate.seconds < s.startSeconds + s.duration,
    );
    if (!segment) return;
    const controller = new AbortController();
    void drawPictures(
      segment.url,
      plate.seconds - segment.startSeconds,
      controller.signal,
      [
        { canvas: rear.current, width: 810, box: plate.box },
        { canvas: crop.current, width: 810, box: plate.plate, exactCrop: true },
      ],
    ).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [plate, timeline]);
  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={zh ? '取证检查' : 'Evidence checks'}
      onCancel={(e) => {
        e.preventDefault();
        setOpen(false);
      }}
      className="m-auto max-h-[88vh] w-[min(860px,92vw)] overflow-auto rounded-xl border border-white/15 bg-neutral-900 p-5 text-neutral-100 shadow-xl backdrop:bg-black/75"
    >
      <header className="mb-4 flex items-center justify-between text-base font-semibold">
        {zh ? '取证检查' : 'Evidence checks'}
        <button
          type="button"
          aria-label={zh ? '关闭检查' : 'Close checks'}
          className={action}
          onClick={() => setOpen(false)}
        >
          <MdClose size={18} />
        </button>
      </header>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col justify-center gap-2 rounded-lg bg-black/40 p-3">
          {plate ? (
            <>
              {failed ? (
                <span>
                  {zh ? '预览读取失败，可点击定位原片' : 'Preview unavailable'}
                </span>
              ) : (
                <>
                  <canvas
                    ref={rear}
                    className="max-h-[29vh] w-full object-contain"
                  />
                  <canvas
                    ref={crop}
                    className="max-h-[12vh] w-full object-contain"
                  />
                </>
              )}
              <button
                type="button"
                className="rounded-md bg-emerald-400/15 py-2 text-xs text-emerald-200 hover:bg-emerald-400/25"
                onClick={() => select(plate.seconds)}
              >
                {zh ? '定位号牌原帧' : 'Go to source frame'} ·{' '}
                {clockAt(timeline, plate.seconds)}
              </button>
            </>
          ) : (
            <div className="p-4 text-center text-neutral-400">
              {loading
                ? zh
                  ? '正在优选号牌…'
                  : 'Checking plates…'
                : zh
                  ? '未定位到可靠号牌，请手动放大核对'
                  : 'Verify the plate in full view'}
            </div>
          )}
        </div>
        <div className="divide-y divide-white/10">
          {checks.map(({ title, text, ok }) => (
            <div key={title} className="py-2 text-xs leading-5">
              <strong className={text ? 'text-amber-200' : 'text-emerald-300'}>
                {title}
              </strong>
              <p className="text-neutral-300">{text || ok}</p>
            </div>
          ))}
        </div>
      </div>
      <p className="mt-4 text-[11px] text-neutral-400">
        {zh
          ? '特写来自前摄原帧，仅供复核。导出保留完整画面。请核对实际时间、地点与号牌。'
          : 'Crops are for review. Check the time, place and plate. Full frames are exported.'}
      </p>
    </dialog>
  );
}
