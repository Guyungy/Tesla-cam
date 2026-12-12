import clsx from 'clsx';
import dayjs from 'dayjs';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  IoPause,
  IoPlay,
  IoTrashOutline,
  IoVolumeHigh,
  IoVolumeMute,
  IoWarningOutline,
} from 'react-icons/io5';
import { MdPictureInPicture, MdReplay } from 'react-icons/md';

import {
  cameraCells,
  type PlayerSize,
  playerSize,
} from '../../electron/playerLayout';
import { type TranslationKey, useI18n } from '../i18n';
import {
  calcEventSeconds,
  calcSeekInfo,
  type CamClip,
  type CamFootage,
  type CamName,
  type DeleteResult,
  deleteResultToast,
  EXPORT_MAX_WIDTH,
  formatDuration,
  genAllMapLinks,
  parseTime,
  type PlayerState,
  type SeekInfo,
  type ViewType,
} from '../utils';
import { Dashboard } from './Dashboard';
import { ExportModal } from './ExportModal';
import { IconBtn } from './IconBtn';
import { Player } from './Player';
import { Progress } from './Progress';
import { Rate } from './Rate';
import { Toast } from './Toast';
import { TrackMap } from './TrackMap';
import { TripReport } from './TripReport';
import { useAppSettings } from './useAppSettings';
import { useExportSettings } from './useExportSettings';
import {
  canvasContext,
  drawExportBar,
  drawLabels,
} from './viewer/playerGraphics';
import { useSeiTelemetry } from './viewer/useSeiTelemetry';
import { useVideoExport } from './viewer/useVideoExport';

type Props = {
  clip: CamClip;
  footage: CamFootage;
  /** Callback to update footage with SEI data once loaded */
  onFootageUpdate?: (footage: CamFootage) => void;
  onDelete?: (clip: CamClip) => Promise<DeleteResult | undefined>;
  /** Fired once when playback reaches the end of the whole clip */
  onClipEnded?: () => void;
  /** One-shot review target supplied by the wheel candidate scanner. */
  initialSeekSeconds?: number;
  onExportingChange?: (busy: boolean) => void;
};

/** All 6 camera names */
const ALL_CAMS: CamName[] = [
  'front',
  'back',
  'left',
  'right',
  'left_pillar',
  'right_pillar',
];

/** Extract a human-readable message from an unknown thrown value. */
function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/** Shared camera labels for the stage and exports */
const CAM_I18N_KEYS: Record<CamName, TranslationKey> = {
  front: 'cam.front',
  back: 'cam.back',
  left: 'cam.left',
  right: 'cam.right',
  left_pillar: 'cam.left_pillar',
  right_pillar: 'cam.right_pillar',
};

/** Layout definitions for view switcher */
const LAYOUT_OPTIONS: { id: ViewType; label: string }[] = [
  { id: 'grid6', label: '6 Grid' },
  { id: 'grid4', label: '4 Grid' },
  { id: 'grid4old', label: '4 Classic' },
  { id: 'front', label: 'Front' },
  { id: 'back', label: 'Back' },
  { id: 'left', label: 'Left' },
  { id: 'right', label: 'Right' },
  { id: 'left_pillar', label: 'L-Pillar' },
  { id: 'right_pillar', label: 'R-Pillar' },
];

export function Viewer({
  clip,
  footage,
  onFootageUpdate,
  onDelete,
  onClipEnded,
  initialSeekSeconds,
  onExportingChange,
}: Props) {
  const { t } = useI18n();
  const { exportSettings } = useExportSettings();
  const { appSettings, setAppSettings } = useAppSettings();

  // ── Video Refs (6 cameras) ──
  const frontRef = useRef<HTMLVideoElement>(null);
  const backRef = useRef<HTMLVideoElement>(null);
  const leftRef = useRef<HTMLVideoElement>(null);
  const rightRef = useRef<HTMLVideoElement>(null);
  const leftPillarRef = useRef<HTMLVideoElement>(null);
  const rightPillarRef = useRef<HTMLVideoElement>(null);

  const refMap: Record<
    CamName,
    React.RefObject<HTMLVideoElement | null>
  > = useMemo(
    () => ({
      front: frontRef,
      back: backRef,
      left: leftRef,
      right: rightRef,
      left_pillar: leftPillarRef,
      right_pillar: rightPillarRef,
    }),
    [],
  );

  const players = useMemo(() => Object.values(refMap), [refMap]);

  // ── Playing State ──
  const [statesMap, setStateMap] = useState<Record<CamName, PlayerState>>(
    () => ({
      back: {},
      front: {},
      left: {},
      right: {},
      left_pillar: {},
      right_pillar: {},
    }),
  );
  const handleChangeState = useCallback((key: CamName, val: PlayerState) => {
    setStateMap((s) => ({ ...s, [key]: val }));
  }, []);
  const states = useMemo(() => Object.values(statesMap), [statesMap]);

  // ── Segment Control ──
  const [segmentIndex, setSegmentIndex] = useState(0);
  const segmentIndexRef = useRef(0);
  const segment = footage.segments[segmentIndex];
  const isLastSegment = segmentIndex === footage.segments.length - 1;
  const isSegmentsEnded = states.every(
    (i) => i.index === segmentIndex && i.ended,
  );

  useEffect(() => {
    segmentIndexRef.current = segmentIndex;
  }, [segmentIndex]);

  useEffect(() => {
    if (isSegmentsEnded && !isLastSegment) {
      setSegmentIndex((i) => i + 1);
    }
  }, [isLastSegment, isSegmentsEnded]);

  // Check if B-pillar cameras exist
  const hasPillarCams = useMemo(() => {
    return footage.segments.some((s) => s.left_pillar || s.right_pillar);
  }, [footage.segments]);

  // ── Playback Info ──
  const segmentPlayedSeconds = Math.max(
    0,
    ...states
      .filter((i) => i.index === segmentIndex)
      .map((i) => i.currentTime || 0),
  );
  const timestampFmt = t('format.timestamp');
  const formatTime = dayjs(parseTime(segment.name))
    .add(segmentPlayedSeconds, 'second')
    .format(timestampFmt);

  const locationText = useMemo(() => {
    if (!clip.event) return t('viewer.noLocation');
    const { city, street, est_lat, est_lon } = clip.event;
    const locationName = [city, street].filter(Boolean).join(' ');
    const coord = [est_lat, est_lon].filter(Boolean).join(', ');
    if (locationName && coord) return `${locationName}（${coord}）`;
    return locationName || coord || t('viewer.noLocation');
  }, [clip.event, t]);

  const clipPlayedSeconds = segment.startSeconds + segmentPlayedSeconds;
  const eventSeconds = calcEventSeconds(clip, footage);

  // Wall-clock start of the whole footage (not the current segment), so the
  // trip summary can place its bounds in real time.
  const footageStartMs = useMemo(() => {
    const first = footage.segments[0];
    return first ? dayjs(parseTime(first.name)).valueOf() : Number.NaN;
  }, [footage.segments]);

  // ── SEI telemetry (lazy extraction + playhead sample + drive windows) ──
  const {
    seiSeries,
    hasRealMetadata,
    currentSEI,
    sampleAt,
    unsupportedCodec,
    incidentMarks,
  } = useSeiTelemetry({ clip, footage, onFootageUpdate, clipPlayedSeconds });
  const stageRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLCanvasElement>(null);

  // ── Controls ──
  const [playing, setPlaying] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const isClipEnded = isSegmentsEnded && isLastSegment;

  const replay = () => {
    setSegmentIndex(0);
    setPlaying(true);
  };

  // Notify parent exactly once when the whole clip finishes (auto-advance)
  const clipEndedNotifiedRef = useRef(false);
  useEffect(() => {
    if (!isClipEnded) {
      clipEndedNotifiedRef.current = false;
      return;
    }
    if (clipEndedNotifiedRef.current) return;
    clipEndedNotifiedRef.current = true;
    onClipEnded?.();
  }, [isClipEnded, onClipEnded]);
  const seek = useCallback(
    (seconds: number) => {
      const res = calcSeekInfo(footage, seconds);
      if (res) {
        setSegmentIndex(res.index);
        setSeekTask(res);
      }
    },
    [footage],
  );

  const jump = useCallback(
    (seconds: number) => {
      if (isClipEnded && seconds > 0) return;
      seek(clipPlayedSeconds + seconds);
    },
    [isClipEnded, clipPlayedSeconds, seek],
  );

  /**
   * Frame-accurate step (~1/30s). Reads the live element time — the throttled
   * state can lag up to 120ms, which would make steps land unpredictably.
   */
  const stepFrame = useCallback(
    (dir: 1 | -1) => {
      setPlaying(false);
      const video = players.find((p) => p.current)?.current;
      const segSeconds = video ? video.currentTime : segmentPlayedSeconds;
      seek(segment.startSeconds + segSeconds + dir / 30);
    },
    [players, segment.startSeconds, segmentPlayedSeconds, seek],
  );

  // ── PiP ──
  const togglePiP = useCallback(async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (frontRef.current) {
        await frontRef.current.requestPictureInPicture();
      }
    } catch (e) {
      console.warn('PiP failed:', e);
    }
  }, []);

  const [seekTask, setSeekTask] = useState<SeekInfo>();
  useEffect(() => {
    if (!seekTask) return;
    players.forEach((i) => {
      const video = i.current;
      if (!video) return;
      if (video.readyState >= 1) {
        video.currentTime = seekTask.seconds;
      } else {
        // Not loaded yet (fresh mount / segment switch): setting currentTime
        // now can be silently lost — apply it once metadata arrives.
        const target = seekTask.seconds;
        video.addEventListener(
          'loadedmetadata',
          () => {
            video.currentTime = target;
          },
          { once: true },
        );
      }
    });
    setSeekTask(undefined);
  }, [players, seekTask, states]);

  // ── Auto-seek: open event clips just before the recorded moment ──
  // calcEventSeconds already includes the pre-roll (AEB −3s, others −5s).
  useEffect(() => {
    if (initialSeekSeconds !== undefined) {
      seek(initialSeekSeconds);
      return;
    }
    if (!appSettings.autoSeekEvent) return;
    if (eventSeconds === undefined || eventSeconds <= 0) return;
    seek(eventSeconds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Once per clip/review target (Viewer remounts via key)

  // ── Sentry focus: the event.json `camera` field says which camera fired ──
  // Mapping per community-documented TeslaCam values; unknown values fall
  // back to the normal grid so a wrong guess can never hide footage.
  const sentryCam = useMemo<CamName | undefined>(() => {
    if (clip.type !== 'sentry') return undefined;
    const map: Record<string, CamName> = {
      '0': 'front',
      '3': 'left',
      '4': 'right',
      '5': 'back',
    };
    const cam = map[clip.event?.camera ?? ''];
    if (cam && footage.segments.some((s) => s[cam])) return cam;
    return undefined;
  }, [clip.type, clip.event?.camera, footage.segments]);

  // ── View Type (sentry trigger camera > user preference > default) ──
  const defaultView: ViewType = 'grid6';
  const [viewType, setViewTypeState] = useState<ViewType>(() => {
    if (appSettings.sentryCameraFocus && sentryCam) return sentryCam;
    const preferred = appSettings.preferredView;
    if (!preferred) return defaultView;
    // Pillar-cam layouts fall back gracefully when the clip lacks those cams
    if (!hasPillarCams && preferred.includes('pillar')) {
      return defaultView;
    }
    return preferred;
  });
  const setViewType = useCallback(
    (v: ViewType) => {
      setViewTypeState(v);
      setAppSettings({ preferredView: v });
    },
    [setAppSettings],
  );

  const isSingleView = !viewType.startsWith('grid');

  const cells = useMemo(() => cameraCells(viewType, 100, 100), [viewType]);
  const toggleCameraZoom = useCallback(
    (cam: CamName) => {
      const current = cells
        .map(({ cam }) => refMap[cam].current)
        .filter(
          (video): video is HTMLVideoElement =>
            !!video && video.readyState >= 1,
        );
      const seconds = current.length
        ? Math.max(...current.map((video) => video.currentTime))
        : segmentPlayedSeconds;
      setSeekTask({ index: segmentIndex, seconds });
      setViewType(isSingleView ? 'grid6' : cam);
    },
    [
      cells,
      refMap,
      segmentPlayedSeconds,
      segmentIndex,
      setViewType,
      isSingleView,
    ],
  );

  // Filter layout options based on available cameras
  const availableLayouts = useMemo(() => {
    return LAYOUT_OPTIONS.filter((opt) => {
      if (opt.id === 'left_pillar' && !hasPillarCams) return false;
      if (opt.id === 'right_pillar' && !hasPillarCams) return false;
      return true;
    });
  }, [hasPillarCams]);

  // ── Volume Control ──
  const [muted, setMuted] = useState(true);
  // Re-sync on segment/layout change too: newly-mounted or reloaded <video>
  // elements start muted (attribute), so an unmuted state must be re-applied.
  useEffect(() => {
    players.forEach((p) => {
      if (p.current) p.current.muted = muted;
    });
  }, [muted, players, segmentIndex, viewType]);

  // ── UI feedback state (export state itself lives in useVideoExport) ──
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  // Stable identity so Toast's timer isn't re-armed by every Viewer render
  // (~8×/s during playback) — an inline closure kept toasts on screen forever.
  const closeToast = useCallback(() => setToastMsg(null), []);
  const [deleting, setDeleting] = useState(false);

  const localizedCamLabels = useMemo(
    () =>
      Object.fromEntries(
        ALL_CAMS.map((cam) => [cam, t(CAM_I18N_KEYS[cam])]),
      ) as Record<CamName, string>,
    [t],
  );

  useLayoutEffect(() => {
    const canvas = labelsRef.current;
    if (!canvas) return;
    const paint = () => {
      const scale = window.devicePixelRatio;
      canvas.width = Math.round(canvas.clientWidth * scale);
      canvas.height = Math.round(canvas.clientHeight * scale);
      const ctx = canvas.getContext('2d');
      if (ctx) drawLabels(ctx, viewType, localizedCamLabels, scale);
    };
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    paint();
    return () => observer.disconnect();
  }, [viewType, localizedCamLabels]);

  const resolveCanvasSize = useCallback(
    (maxWidth = EXPORT_MAX_WIDTH) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect?.width || !rect.height)
        throw new Error('Player is not visible');
      const { showTime, showDriveData, showLocation } = exportSettings;
      return playerSize(
        viewType,
        rect.width,
        rect.height,
        maxWidth,
        showTime || showDriveData || showLocation,
      );
    },
    [viewType, exportSettings],
  );

  const frameAt = useCallback(
    (seconds: number) => {
      const info = calcSeekInfo(footage, seconds);
      return {
        timeText:
          exportSettings.showTime && info
            ? dayjs(parseTime(footage.segments[info.index].name))
                .add(info.seconds, 'second')
                .format(timestampFmt)
            : undefined,
        locationText: exportSettings.showLocation ? locationText : undefined,
        data: exportSettings.showDriveData ? sampleAt(seconds) : null,
        showDriveData: exportSettings.showDriveData,
      };
    },
    [exportSettings, footage, locationText, sampleAt, timestampFmt],
  );

  const drawFrame = useCallback(
    (ctx: CanvasRenderingContext2D, size: PlayerSize, seconds: number) => {
      const { width, videoHeight, scale } = size;
      ctx.fillStyle = 'black';
      ctx.fillRect(0, 0, width, videoHeight);
      for (const cell of cameraCells(viewType, width, videoHeight)) {
        const video = refMap[cell.cam].current;
        if (
          !video ||
          video.readyState < 2 ||
          !video.videoWidth ||
          !video.videoHeight
        )
          continue;
        const fit = Math.min(
          cell.width / video.videoWidth,
          cell.height / video.videoHeight,
        );
        const w = video.videoWidth * fit,
          h = video.videoHeight * fit;
        ctx.drawImage(
          video,
          cell.x + (cell.width - w) / 2,
          cell.y + (cell.height - h) / 2,
          w,
          h,
        );
      }
      if (viewType.startsWith('grid')) {
        drawLabels(ctx, viewType, localizedCamLabels, scale, videoHeight);
      }
      drawExportBar(ctx, size, frameAt(seconds));
    },
    [viewType, refMap, localizedCamLabels, frameAt],
  );

  const {
    exporting,
    exportProgress,
    exportFrameCount,
    exportEta,
    exportEncoding,
    exportIn,
    exportOut,
    setExportIn,
    setExportOut,
    markExportIn,
    markExportOut,
    formatExportPoint,
    exportableSeconds,
    exportCurrentView,
    cancelExport,
  } = useVideoExport({
    clip,
    footage,
    viewType,
    players,
    clipPlayedSeconds,
    playbackRate,
    setPlaying,
    setPlaybackRate,
    segmentIndexRef,
    setSegmentIndex,
    drawFrame,
    resolveCanvasSize,
    frameAt,
    camLabels: localizedCamLabels,
    exportSettings,
    t,
    setToastMsg,
  });

  const quickExportEvent = useCallback(() => {
    if (eventSeconds === undefined || exporting) return;
    const startSeconds = Math.max(0, eventSeconds - 10);
    const endSeconds = Math.min(footage.duration, eventSeconds + 10);
    setExportIn(startSeconds);
    setExportOut(endSeconds);
    void exportCurrentView({
      startSeconds,
      durationSeconds: endSeconds - startSeconds,
    });
  }, [
    eventSeconds,
    exporting,
    footage.duration,
    setExportIn,
    setExportOut,
    exportCurrentView,
  ]);
  useEffect(() => {
    onExportingChange?.(exporting);
    return () => onExportingChange?.(false);
  }, [exporting, onExportingChange]);

  // ── Keyboard Shortcuts ──
  const handleKeyboardControl = useCallback(
    (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
        return;

      switch (event.code) {
        case 'Space':
          event.preventDefault();
          setPlaying((p) => !p);
          break;
        case 'ArrowLeft':
          event.preventDefault();
          jump(event.shiftKey ? -1 : -5);
          break;
        case 'ArrowRight':
          event.preventDefault();
          jump(event.shiftKey ? 1 : 5);
          break;
        case 'Comma':
          // Frame step back — pauses playback for precise scrubbing
          event.preventDefault();
          stepFrame(-1);
          break;
        case 'Period':
          // Frame step forward
          event.preventDefault();
          stepFrame(1);
          break;
        case 'KeyF':
          event.preventDefault();
          if (document.fullscreenElement) {
            document.exitFullscreen();
          } else {
            document.documentElement.requestFullscreen?.();
          }
          break;
        case 'KeyP':
          event.preventDefault();
          togglePiP();
          break;
        case 'KeyI':
          event.preventDefault();
          markExportIn();
          break;
        case 'KeyO':
          event.preventDefault();
          markExportOut();
          break;
        case 'KeyM':
          event.preventDefault();
          setMuted((m) => !m);
          break;
      }
    },
    [jump, stepFrame, togglePiP, markExportIn, markExportOut],
  );
  useEffect(() => {
    window.addEventListener('keydown', handleKeyboardControl);
    return () => window.removeEventListener('keydown', handleKeyboardControl);
  }, [handleKeyboardControl]);

  // ── Screenshots ──
  const exportScreenshot = useCallback(async () => {
    try {
      const size = resolveCanvasSize();
      const ctx = canvasContext(size.width, size.height);
      drawFrame(ctx, size, clipPlayedSeconds);
      ctx.canvas.toBlob(
        async (blob) => {
          if (!blob) return;
          try {
            const arrayBuffer = await blob.arrayBuffer();
            const fileName = `${clip.name}-${viewType}.jpg`;
            const path = await window.electronAPI?.saveFile(
              fileName,
              arrayBuffer,
            );
            if (path) {
              setToastMsg(t('toast.screenshotSaved'));
              window.electronAPI?.showItemInFolder(path);
            }
          } catch (e) {
            console.error('Save screenshot failed', e);
            setToastMsg(t('toast.saveFailed', { error: errText(e) }));
          }
        },
        'image/jpeg',
        0.92,
      );
    } catch (error) {
      console.error('Screenshot failed', error);
      setToastMsg(t('toast.screenshotFailed', { error: errText(error) }));
    }
  }, [clip.name, drawFrame, resolveCanvasSize, viewType, t, clipPlayedSeconds]);

  const deleteClip = useCallback(async () => {
    if (!onDelete || deleting || exporting) return;
    setDeleting(true);
    try {
      const result = await onDelete(clip);
      if (!result?.ok && !result?.canceled) {
        setToastMsg(
          t('toast.deleteFailed', { error: result?.error || 'unknown' }),
        );
        return;
      }
      if (result?.ok) {
        const toast = deleteResultToast(result);
        setToastMsg(t(toast.key, toast.params));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';
      setToastMsg(t('toast.deleteFailed', { error: message }));
    } finally {
      setDeleting(false);
    }
  }, [clip, deleting, exporting, onDelete, t]);

  // ── CSV Export ──
  const exportCSV = useCallback(async () => {
    if (!footage.seiData || footage.seiData.length === 0) {
      setToastMsg(t('toast.noMetadata'));
      return;
    }
    try {
      const header =
        'offset_s,speed_kph,gear,steering_deg,brake_pct,throttle_pct,ap_status,latitude,longitude';
      const lines = footage.seiData.map((d) =>
        [
          d.offsetSeconds.toFixed(3),
          d.speedKph.toFixed(2),
          d.gear,
          d.steeringAngleDeg.toFixed(2),
          d.brakePct.toFixed(0),
          d.throttlePct.toFixed(2),
          d.apStatus,
          d.latitude.toFixed(8),
          d.longitude.toFixed(8),
        ].join(','),
      );
      const csv = [header, ...lines].join('\n');
      const blob = new Blob([csv], { type: 'text/csv' });
      const arrayBuffer = await blob.arrayBuffer();
      const fileName = `${clip.name}-metadata.csv`;
      const path = await window.electronAPI?.saveFile(fileName, arrayBuffer);
      if (path) {
        setToastMsg(t('toast.csvExported'));
        window.electronAPI?.showItemInFolder(path);
      }
    } catch (e) {
      console.error('CSV export failed', e);
      setToastMsg(t('toast.csvFailed', { error: errText(e) }));
    }
  }, [clip.name, footage.seiData, t]);

  // ── Map Links ──
  const mapLinks = useMemo(() => {
    if (!clip.event) return [];
    return genAllMapLinks(clip.event);
  }, [clip.event]);

  // ── Render helpers for each layout ──
  const renderPlayer = useCallback(
    (cam: CamName) => (
      <Player
        key={cam}
        videoRef={refMap[cam]}
        url={segment[cam]}
        playing={playing}
        playbackRate={playbackRate}
        full={isSingleView && viewType === cam}
        onChangeState={handleChangeState}
        unique={cam}
        index={segmentIndex}
        onDoubleClick={() => toggleCameraZoom(cam)}
      />
    ),
    [
      segment,
      playing,
      playbackRate,
      isSingleView,
      viewType,
      handleChangeState,
      segmentIndex,
      refMap,
      toggleCameraZoom,
    ],
  );

  const hasExportRange =
    exportIn !== undefined && exportOut !== undefined && exportOut > exportIn;
  const exportStart = hasExportRange ? exportIn : clipPlayedSeconds;
  const exportRange = `${formatExportPoint(exportStart)}–${formatExportPoint(exportStart + exportableSeconds)}`;
  const exportView =
    LAYOUT_OPTIONS.find((option) => option.id === viewType)?.label ?? viewType;
  const exportResolution =
    exportSettings.videoMaxWidth === 3840
      ? '4K'
      : `${exportSettings.videoMaxWidth}px`;
  const [activeExportDetails, setActiveExportDetails] = useState<{
    range: string;
    view: string;
    resolution: string;
    duration: number;
  }>();
  const shownExportDetails =
    exporting && activeExportDetails
      ? activeExportDetails
      : {
          range: exportRange,
          view: exportView,
          resolution: exportResolution,
          duration: exportableSeconds,
        };

  return (
    <div className="animate-fade-in relative flex h-full min-h-0 flex-col gap-3">
      <Toast message={toastMsg} onClose={closeToast} />
      <ExportModal
        open={exporting}
        progress={exportProgress}
        clipName={clip.name}
        range={shownExportDetails.range}
        view={shownExportDetails.view}
        resolution={shownExportDetails.resolution}
        frameCount={exportFrameCount}
        eta={exportEta}
        encoding={exportEncoding}
        onCancel={cancelExport}
      />

      <div className="absolute top-7 right-6 z-20 flex items-center gap-2">
        {mapLinks.map((link) => (
          <a
            key={link.provider}
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="glass-panel rounded-md px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            {link.label}
          </a>
        ))}
        <button
          onClick={togglePiP}
          className="glass-panel rounded-md px-2 py-1.5 text-neutral-300 transition-colors hover:bg-white/10 hover:text-white"
          title="Picture in Picture (P)"
        >
          <MdPictureInPicture size={16} />
        </button>
        <button
          onClick={deleteClip}
          disabled={deleting || exporting}
          className="glass-panel rounded-md px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-1.5">
            <IoTrashOutline size={14} />
            {deleting ? t('viewer.deleting') : t('viewer.deleteClip')}
          </span>
        </button>
        <button
          onClick={exportScreenshot}
          className="glass-panel rounded-md px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors hover:bg-white/10 hover:text-white"
        >
          {t('viewer.snapshot')}
        </button>
        {hasRealMetadata && (
          <button
            onClick={exportCSV}
            className="glass-panel rounded-md px-3 py-1.5 text-xs font-medium text-neutral-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            {t('viewer.exportCsv')}
          </button>
        )}
      </div>

      {/* Main Stage */}
      <div className="relative flex-1 overflow-hidden rounded-xl bg-black shadow-2xl ring-1 ring-white/10">
        {/* GPS track panel (renders only when the clip has GPS data) */}
        <TrackMap data={seiSeries} playedSeconds={clipPlayedSeconds} />

        <div ref={stageRef} className="absolute inset-0">
          {/* Keep every camera mounted across layout changes so seeking and playback stay in sync. */}
          {ALL_CAMS.map((cam) => {
            const cell = cells.find((c) => c.cam === cam);
            return (
              <div
                key={cam}
                className={cell ? 'absolute' : 'hidden'}
                style={
                  cell
                    ? {
                        left: cell.x + '%',
                        top: cell.y + '%',
                        width: cell.width + '%',
                        height: cell.height + '%',
                      }
                    : undefined
                }
              >
                {renderPlayer(cam)}
              </div>
            );
          })}
          {!isSingleView && (
            <canvas
              ref={labelsRef}
              className="pointer-events-none absolute inset-0 h-full w-full"
            />
          )}
        </div>
      </div>

      {/* Codec notice — explains an empty dashboard instead of leaving it ambiguous */}
      {unsupportedCodec && (
        <div className="glass-panel flex items-start gap-2 rounded-xl border border-amber-400/25 px-3.5 py-2 text-[11px] leading-relaxed text-amber-200/90">
          <IoWarningOutline className="mt-px shrink-0" size={14} />
          <span>{t('viewer.codecUnsupported')}</span>
        </div>
      )}

      {/* Driving telemetry strip */}
      <Dashboard
        data={currentSEI}
        timeText={formatTime}
        locationText={locationText}
      />

      {/* Trip summary stays in the document flow so it never covers a camera. */}
      <TripReport data={seiSeries} startTimeMs={footageStartMs} />

      {/* View Switcher */}
      <div className="flex flex-wrap justify-center gap-1.5">
        {availableLayouts.map((opt) => (
          <button
            key={opt.id}
            onClick={() => setViewType(opt.id)}
            className={clsx(
              'rounded-full border px-3 py-1 text-[11px] font-medium tracking-wider uppercase transition-all',
              viewType === opt.id
                ? 'border-white bg-white text-black'
                : 'bg-surface-panel border-white/5 text-neutral-500 hover:border-white/20 hover:text-neutral-300',
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Control Bar */}
      <div className="glass-panel mx-auto flex w-full max-w-6xl flex-col gap-3 rounded-2xl p-4">
        {/* Timeline */}
        <div className="flex items-center gap-3 text-xs font-medium text-neutral-500">
          <span>{formatDuration(clipPlayedSeconds)}</span>
          <div className="flex-1">
            <Progress
              value={clipPlayedSeconds}
              max={footage.duration}
              mark={eventSeconds}
              exportIn={exportIn}
              exportOut={exportOut}
              speedData={seiSeries}
              warnMarks={incidentMarks}
              warnLabel={t('viewer.hardBraking')}
              onChange={seek}
            />
          </div>
          <span>{formatDuration(footage.duration)}</span>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-white/5 pt-3 text-[11px] text-neutral-400">
          <span>
            <span className="text-neutral-500">{t('export.range')}</span>{' '}
            <span className="ml-1 font-medium text-neutral-200 tabular-nums">
              {shownExportDetails.range}
            </span>
          </span>
          <span>
            <span className="text-neutral-500">{t('export.duration')}</span>{' '}
            <span className="ml-1 font-medium text-neutral-200 tabular-nums">
              {formatDuration(shownExportDetails.duration)}
            </span>
          </span>
          <span>
            <span className="text-neutral-500">{t('export.view')}</span>{' '}
            <span className="ml-1 font-medium text-neutral-200">
              {shownExportDetails.view}
            </span>
          </span>
          <span>
            <span className="text-neutral-500">{t('export.resolution')}</span>{' '}
            <span className="ml-1 font-medium text-neutral-200">
              {shownExportDetails.resolution}
            </span>
          </span>
        </div>

        {/* Buttons */}
        <div className="flex items-center justify-between">
          {/* Left: Export Tools */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1">
              <button
                onClick={markExportIn}
                className={clsx(
                  'rounded px-2 py-1 text-[10px]',
                  exportIn !== undefined
                    ? 'bg-brand-primary/20 text-brand-primary'
                    : 'text-neutral-500 hover:text-neutral-300',
                )}
                title={t('export.setIn')}
              >
                {t('export.in')} {formatExportPoint(exportIn)}
              </button>
              <button
                onClick={markExportOut}
                className={clsx(
                  'rounded px-2 py-1 text-[10px]',
                  exportOut !== undefined
                    ? 'bg-brand-primary/20 text-brand-primary'
                    : 'text-neutral-500 hover:text-neutral-300',
                )}
                title={t('export.setOut')}
              >
                {t('export.out')} {formatExportPoint(exportOut)}
              </button>
              {(exportIn !== undefined || exportOut !== undefined) && (
                <button
                  onClick={() => {
                    setExportIn(undefined);
                    setExportOut(undefined);
                  }}
                  className="rounded px-1.5 py-1 text-[10px] text-neutral-600 hover:text-neutral-300"
                  title={t('viewer.clearInOut')}
                >
                  ✕
                </button>
              )}
            </div>
            <button
              onClick={() => {
                setActiveExportDetails({
                  range: exportRange,
                  view: exportView,
                  resolution: exportResolution,
                  duration: exportableSeconds,
                });
                void exportCurrentView();
              }}
              disabled={exporting || exportableSeconds <= 0}
              className="bg-brand-primary disabled:hover:bg-brand-primary flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs text-white transition-colors hover:bg-red-600 disabled:opacity-50"
            >
              {exporting ? t('viewer.exporting') : t('viewer.exportClip')}
            </button>
            {eventSeconds !== undefined && (
              <button
                onClick={quickExportEvent}
                disabled={exporting}
                className="rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-1.5 text-xs text-amber-200 transition-colors hover:bg-amber-400/15 disabled:opacity-50"
                title={t('viewer.quickExportEventHint')}
              >
                {t('viewer.quickExportEvent')}
              </button>
            )}
          </div>

          {/* Center: Playback */}
          <div className="flex items-center gap-6">
            <IconBtn onClick={() => jump(-5)}>
              <span className="text-sm font-semibold tabular-nums">-5s</span>
            </IconBtn>
            {isClipEnded ? (
              <button
                onClick={replay}
                className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-black transition-transform hover:scale-105"
              >
                <MdReplay size={24} />
              </button>
            ) : (
              <button
                onClick={() => setPlaying(!playing)}
                className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-black transition-transform hover:scale-105"
                title="Play/Pause (Space)"
              >
                {playing ? <IoPause size={24} /> : <IoPlay size={24} />}
              </button>
            )}
            <IconBtn onClick={() => jump(5)}>
              <span className="text-sm font-semibold tabular-nums">+5s</span>
            </IconBtn>
          </div>

          {/* Right: Event Jump & Speed & Shortcuts */}
          <div className="flex items-center gap-3">
            {eventSeconds !== undefined && (
              <button
                onClick={() => seek(eventSeconds)}
                className="text-brand-primary text-xs font-medium tracking-wider uppercase hover:text-red-400"
              >
                {t('viewer.jumpToEvent')}
              </button>
            )}
            <Rate value={playbackRate} onChange={setPlaybackRate} />
            <button
              onClick={() => setMuted((m) => !m)}
              className="rounded-lg p-2 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
              title={muted ? t('viewer.unmute') : t('viewer.mute')}
            >
              {muted ? <IoVolumeMute size={18} /> : <IoVolumeHigh size={18} />}
            </button>
          </div>
        </div>

        {/* Keyboard shortcuts — hover tooltip */}
        <div className="group/kb relative flex justify-center">
          <span className="cursor-default text-[10px] text-neutral-600 transition-colors group-hover/kb:text-neutral-400">
            ⌨
          </span>
          <div className="pointer-events-none absolute bottom-full left-1/2 z-40 mb-2 hidden -translate-x-1/2 rounded-lg bg-neutral-900 px-4 py-2 whitespace-nowrap shadow-xl ring-1 ring-white/10 group-hover/kb:block">
            <div className="flex gap-4 text-[10px] text-neutral-400">
              <span>{t('viewer.hint.playPause')}</span>
              <span>{t('viewer.hint.seek')}</span>
              <span>{t('viewer.hint.fineSeek')}</span>
              <span>{t('viewer.hint.frameStep')}</span>
              <span>{t('viewer.hint.clipNav')}</span>
              <span>M: {t('viewer.mute')}</span>
              <span>{t('viewer.hint.fullscreen')}</span>
              <span>{t('viewer.hint.pip')}</span>
              <span>{t('viewer.hint.inOut')}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
