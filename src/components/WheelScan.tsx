import clsx from 'clsx';
import dayjs from 'dayjs';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MdKeyboardArrowDown,
  MdOutlineCancel,
  MdOutlineSearch,
} from 'react-icons/md';
import { VscClose } from 'react-icons/vsc';

import type {
  VisionCamera,
  VisionCandidate,
  VisionScanProgress,
  WheelSide,
} from '../../electron/visionTypes';
import { type TranslationKey, useI18n } from '../i18n';
import type { CamClip } from '../utils';
import { formatDuration, parseTime } from '../utils';

export type WheelScanSummary = {
  scanning: boolean;
  percent: number;
  candidates: VisionCandidate[];
};

type TriggerProps = {
  open: boolean;
  summary: WheelScanSummary;
  onClick: () => void;
};

export function WheelScanTriggerButton({
  open,
  summary,
  onClick,
}: TriggerProps) {
  const { t } = useI18n();
  const count = summary.candidates.length;

  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors',
        open
          ? 'border-amber-400/50 bg-amber-400/15 text-amber-200'
          : summary.scanning
            ? 'border-amber-400/35 bg-amber-400/10 text-amber-200 hover:bg-amber-400/15'
            : 'bg-surface-elevated hover:bg-surface-hover border-white/[0.08] text-amber-200/90 hover:border-amber-400/30',
      )}
    >
      {summary.scanning ? (
        <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
      ) : (
        <MdOutlineSearch size={15} className="text-amber-300" />
      )}
      <span>
        {summary.scanning
          ? t('wheelScan.scanningBadge', {
              percent: summary.percent,
              count,
            })
          : t('wheelScan.open')}
      </span>
      {!summary.scanning && count > 0 && (
        <span className="rounded-full bg-amber-400/20 px-1.5 py-px font-mono text-[10px] font-semibold text-amber-200 tabular-nums">
          {count}
        </span>
      )}
    </button>
  );
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: CamClip[];
  activeCandidateId?: string;
  onReview: (
    clip: CamClip,
    seconds: number,
    candidate: VisionCandidate,
    orderedCandidates: VisionCandidate[],
  ) => void;
  onSummaryChange?: (summary: WheelScanSummary) => void;
};

const thumbnailCache = new Map<string, string>();

type CandidateGroup = {
  id: string;
  candidates: VisionCandidate[];
  startSeconds: number;
  endSeconds: number;
  maxScore: number;
};

const DET_LABEL_KEYS: Record<
  VisionCandidate['detections'][number]['label'],
  TranslationKey
> = {
  person: 'wheelScan.det.person',
  car: 'wheelScan.det.car',
  bicycle: 'wheelScan.det.bicycle',
  motorcycle: 'wheelScan.det.motorcycle',
  bus: 'wheelScan.det.bus',
  truck: 'wheelScan.det.truck',
};

function CandidateThumbnail({ candidate }: { candidate: VisionCandidate }) {
  const { t } = useI18n();
  const key = `${candidate.videoPath}:${candidate.videoSeconds.toFixed(1)}`;
  const [src, setSrc] = useState(() => thumbnailCache.get(key));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (src || !candidate.videoPath) return;
    const root = rootRef.current;
    if (!root) return;
    let canceled = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void window.electronAPI
          ?.visionThumbnail(candidate.videoPath, candidate.videoSeconds)
          .then((value) => {
            if (!value || canceled) return;
            thumbnailCache.set(key, value);
            setSrc(value);
          });
      },
      { rootMargin: '160px' },
    );
    observer.observe(root);
    return () => {
      canceled = true;
      observer.disconnect();
    };
  }, [candidate.videoPath, candidate.videoSeconds, key, src]);

  return (
    <div
      ref={rootRef}
      className="relative h-20 w-28 shrink-0 overflow-hidden rounded-lg bg-black/60 ring-1 ring-white/10"
    >
      {src ? (
        <img
          src={src}
          alt=""
          className="h-full w-full object-cover"
          draggable={false}
        />
      ) : (
        <div className="h-full w-full animate-pulse bg-white/5" />
      )}
      {src &&
        candidate.tracks.map((track, index) => (
          <svg
            key={`track:${track.label}:${index}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <polyline
              points={track.points
                .map((point) => `${point.x * 100},${point.y * 100}`)
                .join(' ')}
              fill="none"
              stroke="#fbbf24"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
            {track.points.map((point, pointIndex) => (
              <circle
                key={pointIndex}
                cx={point.x * 100}
                cy={point.y * 100}
                r={pointIndex === track.points.length - 1 ? 3 : 2}
                fill="#fbbf24"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
        ))}
      {src &&
        candidate.detections.map((detection, index) => (
          <div
            key={`${detection.label}:${index}`}
            className="pointer-events-none absolute border-2 border-emerald-400 shadow-[0_0_0_1px_rgba(0,0,0,0.65)]"
            style={{
              left: `${detection.x * 100}%`,
              top: `${detection.y * 100}%`,
              width: `${detection.width * 100}%`,
              height: `${detection.height * 100}%`,
            }}
          >
            <span className="absolute -top-4 left-[-2px] bg-emerald-500 px-1 text-[8px] leading-4 font-bold whitespace-nowrap text-black">
              {t(DET_LABEL_KEYS[detection.label])}{' '}
              {Math.round(detection.confidence * 100)}%
            </span>
          </div>
        ))}
    </div>
  );
}

export function WheelScan({
  open,
  onOpenChange,
  items,
  activeCandidateId,
  onReview,
  onSummaryChange,
}: Props) {
  const { t } = useI18n();
  const [wheel, setWheel] = useState<WheelSide>('left_front');
  const [cameras, setCameras] = useState<VisionCamera[]>(['left']);
  const [sessionId, setSessionId] = useState<string>();
  const [progress, setProgress] = useState<VisionScanProgress>();
  const [candidates, setCandidates] = useState<VisionCandidate[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string>();
  const [cached, setCached] = useState(false);
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;

  useEffect(() => {
    return window.electronAPI?.onVisionScanProgress((next) => {
      if (next.sessionId === sessionRef.current) {
        setProgress(next);
        setCandidates(next.results);
      }
    });
  }, []);

  const percent =
    progress && progress.total > 0
      ? Math.round((progress.completed / progress.total) * 100)
      : 0;

  useEffect(() => {
    onSummaryChange?.({
      scanning: Boolean(sessionId),
      percent,
      candidates,
    });
  }, [sessionId, percent, candidates, onSummaryChange]);

  const clipsByName = useMemo(
    () => new Map(items.map((clip) => [clip.name, clip])),
    [items],
  );

  const formatClipHeading = (clipName: string) => {
    const clip = clipsByName.get(clipName);
    const parsed = dayjs(parseTime(clipName));
    const timeStr = parsed.isValid()
      ? parsed.format(t('format.clipDate'))
      : clipName;
    const loc = clip?.event
      ? [clip.event.city, clip.event.street].filter(Boolean).join(' ')
      : '';
    return loc ? `${timeStr} · ${loc}` : timeStr;
  };

  const candidateGroups = useMemo<CandidateGroup[]>(() => {
    const grouped = new Map<string, VisionCandidate[]>();
    for (const candidate of candidates) {
      const list = grouped.get(candidate.clipName) ?? [];
      list.push(candidate);
      grouped.set(candidate.clipName, list);
    }

    return [...grouped.entries()]
      .map(([id, values]) => {
        const ordered = [...values].sort(
          (a, b) => a.startSeconds - b.startSeconds || b.score - a.score,
        );
        return {
          id,
          candidates: ordered,
          startSeconds: Math.min(...ordered.map((item) => item.startSeconds)),
          endSeconds: Math.max(...ordered.map((item) => item.endSeconds)),
          maxScore: Math.max(...ordered.map((item) => item.score)),
        };
      })
      .sort((a, b) => b.maxScore - a.maxScore || a.id.localeCompare(b.id));
  }, [candidates]);

  const orderedAllCandidates = useMemo(
    () => candidateGroups.flatMap((g) => g.candidates),
    [candidateGroups],
  );

  useEffect(() => {
    if (candidateGroups.length === 0) {
      setExpandedGroups(new Set());
      return;
    }
    setExpandedGroups((current) => {
      if (current.size > 0) return current;
      return new Set([candidateGroups[0].id]);
    });
  }, [candidateGroups]);

  // Auto-expand the group containing `activeCandidateId` when stepping with prev/next
  useEffect(() => {
    if (!activeCandidateId) return;
    const owner = candidateGroups.find((g) =>
      g.candidates.some((c) => c.id === activeCandidateId),
    );
    if (!owner) return;
    setExpandedGroups((current) => {
      if (current.has(owner.id)) return current;
      const next = new Set(current);
      next.add(owner.id);
      return next;
    });
  }, [activeCandidateId, candidateGroups]);

  const start = async () => {
    if (!window.electronAPI?.visionScanStart || items.length === 0) return;
    const id = crypto.randomUUID();
    setSessionId(id);
    setProgress({
      sessionId: id,
      completed: 0,
      total: 0,
      candidates: 0,
      results: [],
    });
    setCandidates([]);
    setExpandedGroups(new Set());
    setError(undefined);
    setCached(false);
    const result = await window.electronAPI.visionScanStart({
      sessionId: id,
      wheel,
      cameras,
      clips: items.map((clip) => ({
        clipName: clip.name,
        paths: clip.sourcePaths ?? [],
        clipType: clip.type,
      })),
    });
    if (sessionRef.current !== id) return;
    setSessionId(undefined);
    if (result.ok) {
      setCandidates(result.candidates);
      setCached(Boolean(result.cached));
    } else if (!result.canceled) {
      setError(result.error || t('wheelScan.failed'));
    }
  };

  const cameraOptions: { id: VisionCamera; label: string }[] = [
    { id: 'left', label: t('wheelScan.camera.left') },
    { id: 'left_pillar', label: t('wheelScan.camera.leftPillar') },
    { id: 'front', label: t('wheelScan.camera.front') },
    { id: 'back', label: t('wheelScan.camera.back') },
    { id: 'right', label: t('wheelScan.camera.right') },
    { id: 'right_pillar', label: t('wheelScan.camera.rightPillar') },
  ];

  const cameraLabel = (camera: VisionCamera) =>
    cameraOptions.find((option) => option.id === camera)?.label ?? camera;

  const movementLabel = (
    movement: VisionCandidate['tracks'][number]['movement'],
  ) =>
    movement === 'approaching'
      ? t('wheelScan.movement.approaching')
      : movement === 'leaving'
        ? t('wheelScan.movement.leaving')
        : t('wheelScan.movement.stable');

  const proximityLabel = (
    proximity: VisionCandidate['tracks'][number]['proximity'],
  ) =>
    proximity === 'very_near'
      ? t('wheelScan.proximity.veryNear')
      : proximity === 'near'
        ? t('wheelScan.proximity.near')
        : proximity === 'medium'
          ? t('wheelScan.proximity.medium')
          : t('wheelScan.proximity.far');

  const toggleCamera = (camera: VisionCamera) => {
    setCameras((current) => {
      if (current.includes(camera)) {
        return current.length === 1
          ? current
          : current.filter((item) => item !== camera);
      }
      return [...current, camera];
    });
  };

  const cancel = () => {
    if (!sessionId) return;
    window.electronAPI?.visionScanCancel(sessionId);
  };

  const review = (candidate: VisionCandidate) => {
    const clip = clipsByName.get(candidate.clipName);
    if (!clip) return;
    // Keep the drawer docked open so the user can step through candidates rapidly!
    onReview(
      clip,
      Math.max(0, candidate.startSeconds - 3),
      candidate,
      orderedAllCandidates,
    );
  };

  const toggleGroup = (id: string) => {
    setExpandedGroups((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <aside
      aria-label={t('wheelScan.title')}
      className={clsx(
        'bg-surface-panel flex h-full w-[368px] shrink-0 flex-col border-l border-white/[0.06]',
        !open && 'hidden',
      )}
    >
      {/* Drawer Header */}
      <div className="flex items-start justify-between gap-3 border-b border-white/[0.06] px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white">
            {t('wheelScan.title')}
          </h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-neutral-500">
            {t('wheelScan.description')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          className="rounded-md p-1 text-neutral-500 transition-colors hover:bg-white/[0.06] hover:text-white"
          title={t('wheelScan.drawerClose')}
          aria-label={t('wheelScan.drawerClose')}
        >
          <VscClose size={18} />
        </button>
      </div>

      {/* Scan Controls */}
      <div className="flex flex-col gap-2.5 border-b border-white/[0.06] px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="w-14 shrink-0 text-[11px] text-neutral-500">
            {t('wheelScan.damageLocation')}
          </span>
          <div className="grid flex-1 grid-cols-2 gap-1.5">
            {(['left_front', 'left_rear'] as const).map((value) => (
              <button
                type="button"
                key={value}
                disabled={Boolean(sessionId)}
                onClick={() => setWheel(value)}
                className={clsx(
                  'rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
                  wheel === value
                    ? 'border-amber-400/50 bg-amber-400/12 text-amber-200'
                    : 'border-white/10 text-neutral-400 hover:border-white/20 hover:text-neutral-200',
                )}
              >
                {t(
                  value === 'left_front'
                    ? 'wheelScan.leftFront'
                    : 'wheelScan.leftRear',
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-start gap-2">
          <span className="mt-1 w-14 shrink-0 text-[11px] text-neutral-500">
            {t('wheelScan.views')}
          </span>
          <div className="flex flex-1 flex-wrap gap-1">
            {cameraOptions.map((option) => {
              const selected = cameras.includes(option.id);
              return (
                <button
                  type="button"
                  key={option.id}
                  disabled={Boolean(sessionId)}
                  onClick={() => toggleCamera(option.id)}
                  className={clsx(
                    'rounded-md border px-2 py-1 text-[11px] transition-colors disabled:opacity-50',
                    selected
                      ? 'border-sky-400/40 bg-sky-400/12 text-sky-200'
                      : 'border-white/10 text-neutral-500 hover:text-neutral-300',
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[10px] text-neutral-600">
            {t('wheelScan.viewsHint')}
          </span>
          {sessionId ? (
            <button
              type="button"
              onClick={cancel}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/[0.07] px-3 py-1.5 text-xs font-medium text-neutral-200 transition-colors hover:bg-white/12"
            >
              <MdOutlineCancel size={14} /> {t('wheelScan.cancel')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void start()}
              disabled={items.length === 0}
              className="bg-brand-primary shrink-0 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-600 disabled:opacity-40"
            >
              {t('wheelScan.start')}
            </button>
          )}
        </div>
      </div>

      {/* Live Progress Strip */}
      {sessionId && (
        <div className="border-b border-white/[0.06] px-4 py-2.5">
          <div className="mb-1.5 flex justify-between text-[11px] text-neutral-400 tabular-nums">
            <span className="truncate pr-2">
              {progress?.clipName
                ? formatClipHeading(progress.clipName)
                : t('wheelScan.preparing')}
            </span>
            <span className="shrink-0">
              {percent}% · {progress?.candidates ?? 0}{' '}
              {t('wheelScan.candidateUnit')}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-amber-400 transition-all"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      )}

      {sessionId && candidates.length > 0 && (
        <div className="border-b border-amber-400/10 bg-amber-400/[0.04] px-4 py-1.5 text-[11px] text-amber-200/80">
          {t('wheelScan.reviewWhileScanning')}
        </div>
      )}

      {/* Candidate List */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {error && (
          <div className="rounded-lg border border-red-400/20 bg-red-400/5 p-3 text-xs text-red-300">
            {error}
          </div>
        )}
        {!sessionId && !error && candidates.length === 0 && (
          <div className="py-12 text-center text-xs text-neutral-500">
            {t('wheelScan.empty')}
          </div>
        )}
        {cached && candidates.length > 0 && (
          <div className="mb-2.5 text-[11px] text-neutral-500">
            {t('wheelScan.cached')}
          </div>
        )}
        <div className="flex flex-col gap-2.5">
          {candidateGroups.map((group) => {
            const expanded = expandedGroups.has(group.id);
            return (
              <section
                key={group.id}
                className="overflow-hidden rounded-xl border border-white/[0.07] bg-white/[0.02]"
              >
                <button
                  type="button"
                  onClick={() => toggleGroup(group.id)}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-white/[0.035]"
                  aria-expanded={expanded}
                >
                  <MdKeyboardArrowDown
                    size={18}
                    className={clsx(
                      'shrink-0 text-neutral-500 transition-transform',
                      !expanded && '-rotate-90',
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div
                      className="truncate text-xs font-medium text-neutral-200"
                      title={group.id}
                    >
                      {formatClipHeading(group.id)}
                    </div>
                    <div className="mt-0.5 text-[10px] text-neutral-500 tabular-nums">
                      {formatDuration(group.startSeconds)}–
                      {formatDuration(group.endSeconds)} ·{' '}
                      {group.candidates.length} {t('wheelScan.candidateUnit')}
                    </div>
                  </div>
                  <div
                    className={clsx(
                      'shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums',
                      group.maxScore >= 75
                        ? 'bg-red-400/15 text-red-300'
                        : group.maxScore >= 50
                          ? 'bg-amber-400/15 text-amber-300'
                          : 'bg-sky-400/15 text-sky-300',
                    )}
                  >
                    {group.maxScore}
                  </div>
                </button>

                {expanded && (
                  <div className="flex flex-col gap-1.5 border-t border-white/[0.05] p-2">
                    {group.candidates.map((candidate) => {
                      const active = activeCandidateId === candidate.id;
                      return (
                        <button
                          type="button"
                          key={candidate.id}
                          onClick={() => review(candidate)}
                          className={clsx(
                            'flex items-center gap-2.5 rounded-lg border p-2 text-left transition-colors',
                            active
                              ? 'border-amber-400/50 bg-amber-400/[0.09]'
                              : 'border-white/[0.05] bg-white/[0.02] hover:border-amber-400/30 hover:bg-white/[0.05]',
                          )}
                        >
                          <CandidateThumbnail candidate={candidate} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-xs font-medium text-neutral-200">
                                {cameraLabel(candidate.camera)}
                              </span>
                              <span
                                className={clsx(
                                  'shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums',
                                  candidate.score >= 75
                                    ? 'bg-red-400/15 text-red-300'
                                    : candidate.score >= 50
                                      ? 'bg-amber-400/15 text-amber-300'
                                      : 'bg-sky-400/15 text-sky-300',
                                )}
                              >
                                {candidate.score}
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-neutral-400 tabular-nums">
                              {formatDuration(candidate.startSeconds)}–
                              {formatDuration(candidate.endSeconds)}
                            </div>
                            {candidate.tracks[0] && (
                              <div className="mt-1.5 flex flex-wrap gap-1 text-[10px]">
                                <span className="rounded bg-amber-400/10 px-1.5 py-0.5 text-amber-200">
                                  {movementLabel(candidate.tracks[0].movement)}
                                </span>
                                <span className="rounded bg-sky-400/10 px-1.5 py-0.5 text-sky-200">
                                  {proximityLabel(
                                    candidate.tracks[0].proximity,
                                  )}
                                </span>
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>

      {/* Footer Disclaimer */}
      <div className="border-t border-white/[0.05] px-4 py-2 text-[10px] leading-relaxed text-neutral-600">
        {t('wheelScan.disclaimer')}
      </div>
    </aside>
  );
}
