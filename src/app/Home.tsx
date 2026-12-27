import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdFolderOpen, MdLockOutline, MdUsb } from 'react-icons/md';

import type { VisionCandidate } from '../../electron/visionTypes';
import { EvidenceWorkspace } from '../components/evidence/EvidenceWorkspace';
import { Sidebar } from '../components/Sidebar';
import { TitleBar } from '../components/TitleBar';
import { Toast } from '../components/Toast';
import { TslMark } from '../components/TslMark';
import { useAppSettings } from '../components/useAppSettings';
import { type ActiveCandidateReview, Viewer } from '../components/Viewer';
import {
  WheelScan,
  type WheelScanSummary,
  WheelScanTriggerButton,
} from '../components/WheelScan';
import { useI18n } from '../i18n';
import {
  type CamClip,
  clipIdentity,
  deleteCachedSei,
  type DeleteResult,
  deleteResultToast,
  footageCacheKey,
  genFootage,
  reconcileDeletedClip,
  revokeFootage,
} from '../utils';
import { type ClipSelection, createClipLoader } from '../utils/clipLoader';

type Props = {
  items: CamClip[];
  lastFolder?: string | null;
  onOpenFolder: () => void;
  onDeleteClip: (clip: CamClip, replacement?: CamClip) => void;
  onBusyChange: (busy: boolean) => void;
};

export function Home({
  items,
  lastFolder,
  onOpenFolder,
  onDeleteClip,
  onBusyChange,
}: Props) {
  const { t, locale } = useI18n();
  const { appSettings } = useAppSettings();
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const manualClips = useMemo(
    () => items.filter((item) => item.saveType === 'manual'),
    [items],
  );
  const [selection, setSelection] = useState<ClipSelection>({ revision: 0 });
  const loaderRef = useRef<ReturnType<typeof createClipLoader> | null>(null);
  if (!loaderRef.current)
    loaderRef.current = createClipLoader({
      generate: genFootage,
      release: revokeFootage,
      change: setSelection,
    });
  const loader = loaderRef.current;
  const { clip, footage, progress: loadProgress, revision } = selection;
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const closeToast = useCallback(() => setToastMsg(null), []);
  const [reviewSeek, setReviewSeek] = useState<{
    clipName: string;
    seconds: number;
    nonce: number;
  }>();

  // ── Wheel Scan Drawer & Rapid Candidate Review State ──
  const [wheelScanOpen, setWheelScanOpen] = useState(false);
  const [wheelScanSummary, setWheelScanSummary] = useState<WheelScanSummary>({
    scanning: false,
    percent: 0,
    candidates: [],
  });
  const [reviewList, setReviewList] = useState<VisionCandidate[]>([]);
  const [activeCandidateId, setActiveCandidateId] = useState<string>();

  const deletingRef = useRef(false);
  const exportingRef = useRef(false);
  const mountedRef = useRef(true);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const visibleRef = useRef(items);
  const handleVisibleItems = useCallback((visible: CamClip[]) => {
    visibleRef.current = visible;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loader.dispose();
      onBusyChange(false);
    };
  }, [loader, onBusyChange]);
  useEffect(() => {
    if (selection.error) setToastMsg(t('toast.loadFailed'));
  }, [selection.error, t]);

  const loadClip = useCallback(
    async (item: CamClip) => {
      if (deletingRef.current || exportingRef.current) return;
      await loader.select(item);
    },
    [loader],
  );

  const reviewWheelCandidate = useCallback(
    async (
      item: CamClip,
      seconds: number,
      candidate: VisionCandidate,
      orderedCandidates: VisionCandidate[],
    ) => {
      setActiveCandidateId(candidate.id);
      setReviewList(orderedCandidates);
      setReviewSeek({ clipName: item.name, seconds, nonce: Date.now() });
      await loadClip(item);
    },
    [loadClip],
  );

  const stepReviewCandidate = useCallback(
    (offset: -1 | 1) => {
      if (!activeCandidateId || reviewList.length === 0) return;
      const idx = reviewList.findIndex((c) => c.id === activeCandidateId);
      if (idx < 0) return;
      const target = reviewList[idx + offset];
      if (!target) return;
      const targetClip = itemsRef.current.find(
        (c) => c.name === target.clipName,
      );
      if (!targetClip) return;
      void reviewWheelCandidate(
        targetClip,
        Math.max(0, target.startSeconds - 3),
        target,
        reviewList,
      );
    },
    [activeCandidateId, reviewList, reviewWheelCandidate],
  );

  const activeReview = useMemo<ActiveCandidateReview | undefined>(() => {
    if (!activeCandidateId || reviewList.length === 0) return undefined;
    const index = reviewList.findIndex((c) => c.id === activeCandidateId);
    if (index < 0) return undefined;
    return {
      candidate: reviewList[index],
      index,
      total: reviewList.length,
      onPrev: () => stepReviewCandidate(-1),
      onNext: () => stepReviewCandidate(1),
      onDismiss: () => setActiveCandidateId(undefined),
    };
  }, [activeCandidateId, reviewList, stepReviewCandidate]);

  const selectRelativeClip = useCallback(
    (offset: number) => {
      const list = visibleRef.current;
      const current = loader.current().clip;
      const idx = current ? list.indexOf(current) : -1;
      const next = current ? list[idx + offset] : list[0];
      if (next && (!current || idx >= 0)) void loadClip(next);
    },
    [loader, loadClip],
  );

  const handleDeleteClip = async (
    item: CamClip,
  ): Promise<DeleteResult | undefined> => {
    const api = window.electronAPI;
    if (!api?.trashFiles || deletingRef.current || exportingRef.current) return;
    if (!itemsRef.current.includes(item)) return;
    deletingRef.current = true;
    onBusyChange(true);
    const previous = loader.current().clip;
    const active = previous === item;
    const visibleBefore = visibleRef.current;
    const index = visibleBefore.indexOf(item);
    if (active) {
      loader.reset();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    }
    try {
      const result = await api.trashFiles(
        item.sourcePaths || [],
        item.name,
        locale,
      );
      if (!mountedRef.current) return result;
      if (!result.ok || !result.removedPaths?.length) {
        if (active) await loader.select(item, true);
        if (!result.canceled)
          setToastMsg(
            t('toast.deleteFailed', {
              error: result.error || t('toast.deleteNoChanges'),
            }),
          );
        return result;
      }
      const replacement = reconcileDeletedClip(item, result.removedPaths);
      onDeleteClip(item, replacement);
      void deleteCachedSei(footageCacheKey(item));
      if (active) {
        if (replacement) await loader.select(replacement, true);
        else {
          const remaining = visibleBefore.filter(
            (c) => c !== item && itemsRef.current.includes(c),
          );
          const next =
            remaining[Math.min(Math.max(index, 0), remaining.length - 1)];
          if (next) await loader.select(next, true);
        }
      }
      const toast = deleteResultToast(result);
      setToastMsg(t(toast.key, toast.params));
      return result;
    } catch (error) {
      const result = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
      if (mountedRef.current) {
        if (active) await loader.select(item, true);
        setToastMsg(t('toast.deleteFailed', { error: result.error }));
      }
      return result;
    } finally {
      deletingRef.current = false;
      if (mountedRef.current) onBusyChange(exportingRef.current);
    }
  };
  const deleteClipRef = useRef(handleDeleteClip);
  deleteClipRef.current = handleDeleteClip;
  useEffect(() => {
    if (evidenceOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        deletingRef.current ||
        exportingRef.current ||
        event.defaultPrevented ||
        target?.closest(
          'input, textarea, select, button, [contenteditable="true"], [role="dialog"]',
        )
      )
        return;
      if (event.code === 'ArrowUp' || event.code === 'ArrowDown') {
        event.preventDefault();
        selectRelativeClip(event.code === 'ArrowUp' ? -1 : 1);
      } else if (event.code === 'Delete') {
        event.preventDefault();
        const current = loader.current().clip;
        if (current) void deleteClipRef.current(current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loader, selectRelativeClip, evidenceOpen]);
  const handleClipEnded = useCallback(() => {
    if (appSettings.autoAdvance) selectRelativeClip(1);
  }, [appSettings.autoAdvance, selectRelativeClip]);
  const openFolder = () => {
    if (!deletingRef.current && !exportingRef.current) onOpenFolder();
  };
  const handleExportingChange = useCallback(
    (busy: boolean) => {
      exportingRef.current = busy;
      onBusyChange(busy || deletingRef.current);
    },
    [onBusyChange],
  );
  const toggleWheelScan = useCallback(() => {
    setWheelScanOpen((v) => !v);
  }, []);

  if (evidenceOpen && manualClips.length) {
    return (
      <div className="bg-surface-base flex h-screen flex-col overflow-hidden">
        <TitleBar />
        <EvidenceWorkspace
          items={items}
          clips={manualClips}
          initialClip={clip}
          onClose={() => setEvidenceOpen(false)}
          onBusy={handleExportingChange}
        />
      </div>
    );
  }

  return (
    <div className="bg-surface-base flex h-screen w-screen flex-col overflow-hidden text-gray-200">
      <Toast message={toastMsg} onClose={closeToast} />
      <TitleBar />
      <div className="flex flex-1 overflow-hidden">
        <Sidebar
          items={items}
          activeClip={clip}
          currentFolder={lastFolder}
          onSelect={loadClip}
          evidenceCount={manualClips.length}
          onEvidence={
            wheelScanSummary.scanning
              ? undefined
              : () => {
                  if (!deletingRef.current && !exportingRef.current) {
                    setWheelScanOpen(false);
                    setEvidenceOpen(true);
                  }
                }
          }
          onOpenFolder={openFolder}
          onVisibleItemsChange={handleVisibleItems}
        />

        {/* Center Workspace */}
        <div className="bg-surface-base relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {clip ? (
            footage ? (
              <div className="flex h-full min-h-0 w-full flex-col px-3.5 py-2.5">
                <Viewer
                  key={`${clipIdentity(clip)}:${revision}:${reviewSeek?.clipName === clip.name ? reviewSeek.nonce : 0}`}
                  clip={clip}
                  footage={footage}
                  initialSeekSeconds={
                    reviewSeek?.clipName === clip.name
                      ? reviewSeek.seconds
                      : undefined
                  }
                  onFootageUpdate={(next) =>
                    loader.update(clip, revision, next)
                  }
                  onDelete={handleDeleteClip}
                  onExportingChange={handleExportingChange}
                  onClipEnded={handleClipEnded}
                  wheelScanOpen={wheelScanOpen}
                  wheelScanSummary={wheelScanSummary}
                  onToggleWheelScan={toggleWheelScan}
                  activeReview={activeReview}
                />
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center">
                <div className="flex flex-col items-center gap-4">
                  <div className="border-brand-primary h-10 w-10 animate-spin rounded-full border-2 border-t-transparent" />
                  <span className="text-xs font-medium tracking-wider text-neutral-400">
                    {loadProgress
                      ? t('home.loadingProgress', {
                          current: loadProgress.current,
                          total: loadProgress.total,
                        })
                      : t('home.loading')}
                  </span>
                  {loadProgress && loadProgress.total > 0 && (
                    <div className="h-1 w-48 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="bg-brand-primary h-full transition-all duration-200"
                        style={{
                          width: `${(loadProgress.current / loadProgress.total) * 100}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            )
          ) : (
            /* Clean Empty State — no orphaned blank dashboard at bottom */
            <div className="relative flex flex-1 flex-col select-none">
              {items.length > 0 && (
                <div className="flex justify-end px-4 pt-3">
                  <WheelScanTriggerButton
                    open={wheelScanOpen}
                    summary={wheelScanSummary}
                    onClick={toggleWheelScan}
                  />
                </div>
              )}

              <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6">
                <div className="flex flex-col items-center gap-3.5 text-center">
                  <TslMark size="lg" />
                  <div className="text-brand-primary/85 text-[11px] font-semibold tracking-[0.42em]">
                    TSL CINEMA
                  </div>
                  <h1 className="text-lg font-medium tracking-wide text-neutral-200">
                    {t('home.selectClip')}
                  </h1>
                  <p className="max-w-md text-xs leading-relaxed text-neutral-500">
                    {t('home.subtitle')}
                  </p>
                </div>

                {items.length === 0 && (
                  <button
                    type="button"
                    onClick={openFolder}
                    className="bg-surface-panel hover:bg-surface-elevated flex flex-col items-center gap-1 rounded-xl border border-white/10 px-6 py-3 text-neutral-200 shadow-lg transition-all hover:border-white/20"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-medium">
                      <MdFolderOpen
                        size={16}
                        className="text-brand-primary/90"
                      />
                      {t('sidebar.selectFolder')}
                    </span>
                    {lastFolder && (
                      <span className="text-[11px] text-neutral-500">
                        {t('home.lastOpened', { folder: lastFolder })}
                      </span>
                    )}
                  </button>
                )}

                <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-neutral-500">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.06] bg-white/[0.02] px-3 py-1">
                    <MdUsb size={13} className="text-neutral-400" />
                    {t('home.guideUsb')}
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.06] bg-white/[0.02] px-3 py-1">
                    <MdFolderOpen size={13} className="text-neutral-400" />
                    {t('home.guideDrop')}
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.06] bg-white/[0.02] px-3 py-1">
                    <MdLockOutline size={13} className="text-neutral-400" />
                    {t('home.guidePrivacy')}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right Docked Drawer: Wheel Incident Visual Scanner */}
        <WheelScan
          open={wheelScanOpen}
          onOpenChange={setWheelScanOpen}
          items={items}
          activeCandidateId={activeCandidateId}
          onReview={reviewWheelCandidate}
          onSummaryChange={setWheelScanSummary}
        />
      </div>
    </div>
  );
}
