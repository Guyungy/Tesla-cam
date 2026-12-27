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
  IoCameraOutline,
  IoChevronBack,
  IoChevronForward,
  IoDownloadOutline,
  IoEllipsisHorizontal,
  IoLocationOutline,
  IoPause,
  IoPlay,
  IoTrashOutline,
  IoVolumeHigh,
  IoVolumeMute,
  IoWarningOutline,
} from 'react-icons/io5';
import {
  MdPictureInPicture,
  MdReplay,
  MdSkipNext,
  MdSkipPrevious,
} from 'react-icons/md';
import { VscClose } from 'react-icons/vsc';

import {
  cameraCells,
  type PlayerSize,
  playerSize,
} from '../../electron/playerLayout';
import type { VisionCandidate } from '../../electron/visionTypes';
import { type TranslationKey, useI18n } from '../i18n';
import {
  calcEventSeconds,
  calcSeekInfo,
  type CamClip,
  type CameraZoom,
  type CamFootage,
  type CamName,
  type DeleteResult,
  deleteResultToast,
  EXPORT_MAX_WIDTH,
  formatDuration,
  genAllMapLinks,
  IDENTITY_ZOOM,
  manualSaveTime,
  parseEventCamera,
  parseTime,
  type PlayerState,
  type SeekInfo,
  type ViewType,
} from '../utils';
import { Dashboard } from './Dashboard';
import { ExportModal } from './ExportModal';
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
import { type WheelScanSummary, WheelScanTriggerButton } from './WheelScan';

export type ActiveCandidateReview = {
  candidate: VisionCandidate;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onDismiss: () => void;
};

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
  /** Wheel scan drawer integration */
  wheelScanOpen?: boolean;
  wheelScanSummary?: WheelScanSummary;
  onToggleWheelScan?: () => void;
  activeReview?: ActiveCandidateReview;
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

function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/** Shared camera labels for the stage, switcher, and exports */
const CAM_I18N_KEYS: Record<CamName, TranslationKey> = {
  front: 'cam.front',
  back: 'cam.back',
  left: 'cam.left',
  right: 'cam.right',
  left_pillar: 'cam.left_pillar',
  right_pillar: 'cam.right_pillar',
};

const GRID_LAYOUTS: { id: ViewType; labelKey: TranslationKey }[] = [
  { id: 'grid6', labelKey: 'layout.grid6' },
  { id: 'grid4', labelKey: 'layout.grid4' },
  { id: 'grid4old', labelKey: 'layout.grid4old' },
];

const SINGLE_CAM_LAYOUTS: CamName[] = [
  'front',
  'back',
  'left',
  'right',
  'left_pillar',
  'right_pillar',
];

export function Viewer({
  clip,
  footage,
  onFootageUpdate,
  onDelete,
  onClipEnded,
  initialSeekSeconds,
  onExportingChange,
  wheelScanOpen = false,
  wheelScanSummary,
  onToggleWheelScan,
  activeReview,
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

  // ── Forensic Zoom State per Camera ──
  const [zoomMap, setZoomMap] = useState<Record<CamName, CameraZoom>>(() => ({
    front: IDENTITY_ZOOM,
    back: IDENTITY_ZOOM,
    left: IDENTITY_ZOOM,
    right: IDENTITY_ZOOM,
    left_pillar: IDENTITY_ZOOM,
    right_pillar: IDENTITY_ZOOM,
  }));
  const handleZoomChange = useCallback((cam: CamName, next: CameraZoom) => {
    setZoomMap((prev) => ({ ...prev, [cam]: next }));
  }, []);
  const resetAllZooms = useCallback(() => {
    setZoomMap({
      front: IDENTITY_ZOOM,
      back: IDENTITY_ZOOM,
      left: IDENTITY_ZOOM,
      right: IDENTITY_ZOOM,
      left_pillar: IDENTITY_ZOOM,
      right_pillar: IDENTITY_ZOOM,
    });
  }, []);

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

  const hasPillarCams = useMemo(() => {
    return footage.segments.some((s) => s.left_pillar || s.right_pillar);
  }, [footage.segments]);

  const segmentStarts = useMemo(
    () => footage.segments.map((s) => s.startSeconds).filter((s) => s > 0),
    [footage.segments],
  );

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
  const saved = useMemo(() => manualSaveTime(clip), [clip]);
  const markerSeconds = useMemo(
    () => calcEventSeconds(clip, footage),
    [clip, footage],
  );
  // A manual save normally ends the recording. Keep automatic seeking and
  // event shortcuts for incidents, with an explicit replay button for saves.
  const eventSeconds = saved ? undefined : markerSeconds;

  const footageStartMs = useMemo(() => {
    const first = footage.segments[0];
    return first ? dayjs(parseTime(first.name)).valueOf() : Number.NaN;
  }, [footage.segments]);

  // AI candidate positions belonging to this clip (for timeline diamonds)
  const clipCandidateMarks = useMemo(() => {
    if (!wheelScanSummary?.candidates.length) return undefined;
    const marks = wheelScanSummary.candidates
      .filter((c) => c.clipName === clip.name)
      .map((c) => c.peakSeconds);
    return marks.length > 0 ? marks : undefined;
  }, [wheelScanSummary?.candidates, clip.name]);

  // ── SEI telemetry ──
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

  // ── Auto-seek ──
  useEffect(() => {
    if (initialSeekSeconds !== undefined) {
      seek(initialSeekSeconds);
      return;
    }
    if (!appSettings.autoSeekEvent) return;
    if (eventSeconds === undefined || eventSeconds <= 0) return;
    seek(eventSeconds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Sentry focus ──
  const sentryCam = useMemo<CamName | undefined>(() => {
    if (clip.type !== 'sentry') return undefined;
    const cam = parseEventCamera(clip.event?.camera);
    if (cam && footage.segments.some((s) => s[cam])) return cam;
    return undefined;
  }, [clip.type, clip.event?.camera, footage.segments]);

  // ── View Type ──
  const defaultView: ViewType = 'grid6';
  const [viewType, setViewTypeState] = useState<ViewType>(() => {
    if (appSettings.sentryCameraFocus && sentryCam) return sentryCam;
    const preferred = appSettings.preferredView;
    if (!preferred) return defaultView;
    if (!hasPillarCams && preferred.includes('pillar')) {
      return defaultView;
    }
    return preferred;
  });
  const setViewType = useCallback(
    (v: ViewType) => {
      resetAllZooms();
      setViewTypeState(v);
      setAppSettings({ preferredView: v });
    },
    [resetAllZooms, setAppSettings],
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

  const availableSingleCams = useMemo(
    () =>
      SINGLE_CAM_LAYOUTS.filter((cam) => {
        if ((cam === 'left_pillar' || cam === 'right_pillar') && !hasPillarCams)
          return false;
        return true;
      }),
    [hasPillarCams],
  );

  const viewLabel = useCallback(
    (v: ViewType): string => {
      const grid = GRID_LAYOUTS.find((g) => g.id === v);
      if (grid) return t(grid.labelKey);
      return t(CAM_I18N_KEYS[v as CamName]);
    },
    [t],
  );

  // ── Volume Control ──
  const [muted, setMuted] = useState(true);
  useEffect(() => {
    players.forEach((p) => {
      if (p.current) p.current.muted = muted;
    });
  }, [muted, players, segmentIndex, viewType]);

  // ── More Actions Menu ──
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  // ── UI feedback state ──
  const [toastMsg, setToastMsg] = useState<string | null>(null);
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
    (
      ctx: CanvasRenderingContext2D,
      size: PlayerSize,
      seconds: number,
      applyZoom = false,
    ) => {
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
        const w = video.videoWidth * fit;
        const h = video.videoHeight * fit;
        const zoom = applyZoom ? zoomMap[cell.cam] : IDENTITY_ZOOM;

        if (zoom && zoom.scale > 1.02) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(cell.x, cell.y, cell.width, cell.height);
          ctx.clip();
          const cx = cell.x + cell.width / 2 + zoom.panX * cell.width;
          const cy = cell.y + cell.height / 2 + zoom.panY * cell.height;
          ctx.translate(cx, cy);
          ctx.scale(zoom.scale, zoom.scale);
          ctx.translate(
            -(cell.x + cell.width / 2),
            -(cell.y + cell.height / 2),
          );
          ctx.drawImage(
            video,
            cell.x + (cell.width - w) / 2,
            cell.y + (cell.height - h) / 2,
            w,
            h,
          );
          ctx.restore();
        } else {
          ctx.drawImage(
            video,
            cell.x + (cell.width - w) / 2,
            cell.y + (cell.height - h) / 2,
            w,
            h,
          );
        }
      }
      if (viewType.startsWith('grid')) {
        drawLabels(ctx, viewType, localizedCamLabels, scale, videoHeight);
      }
      drawExportBar(ctx, size, frameAt(seconds));
    },
    [viewType, refMap, localizedCamLabels, frameAt, zoomMap],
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
          event.preventDefault();
          stepFrame(-1);
          break;
        case 'Period':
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

  // ── Screenshots (captures zoomed crop if user zoomed in on a plate/wheel) ──
  const exportScreenshot = useCallback(async () => {
    try {
      const size = resolveCanvasSize();
      const ctx = canvasContext(size.width, size.height);
      drawFrame(ctx, size, clipPlayedSeconds, true);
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
    setMoreOpen(false);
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
    setMoreOpen(false);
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

  const renderPlayer = useCallback(
    (cam: CamName) => (
      <Player
        key={cam}
        videoRef={refMap[cam]}
        url={segment[cam]}
        playing={playing}
        playbackRate={playbackRate}
        full={isSingleView && viewType === cam}
        zoom={zoomMap[cam]}
        onZoomChange={handleZoomChange}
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
      zoomMap,
      handleZoomChange,
      handleChangeState,
      segmentIndex,
      refMap,
      toggleCameraZoom,
    ],
  );

  const hasExportMarks = exportIn !== undefined || exportOut !== undefined;
  const hasExportRange =
    exportIn !== undefined && exportOut !== undefined && exportOut > exportIn;
  const exportStart = hasExportRange ? exportIn : clipPlayedSeconds;
  const exportRange = `${formatExportPoint(exportStart)}–${formatExportPoint(exportStart + exportableSeconds)}`;
  const exportView = viewLabel(viewType);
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
    <div className="animate-fade-in relative flex h-full min-h-0 flex-col gap-2">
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

      {/* ── Dedicated Stage Toolbar (zero overlap with video feeds!) ── */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        {/* Left: Multi-grid & Single-camera Switcher */}
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="bg-surface-panel flex items-center gap-0.5 rounded-lg border border-white/[0.07] p-0.5">
            {GRID_LAYOUTS.map((opt) => (
              <button
                type="button"
                key={opt.id}
                onClick={() => setViewType(opt.id)}
                className={clsx(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  viewType === opt.id
                    ? 'bg-white text-black shadow-xs'
                    : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200',
                )}
              >
                {t(opt.labelKey)}
              </button>
            ))}
          </div>

          <div className="bg-surface-panel flex items-center gap-0.5 rounded-lg border border-white/[0.07] p-0.5">
            {availableSingleCams.map((cam) => (
              <button
                type="button"
                key={cam}
                onClick={() => setViewType(cam)}
                className={clsx(
                  'rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                  viewType === cam
                    ? 'bg-white text-black shadow-xs'
                    : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200',
                )}
              >
                {t(CAM_I18N_KEYS[cam])}
              </button>
            ))}
          </div>
        </div>

        {/* Right: AI Wheel Scan, Snapshot, Maps & Isolated More Menu */}
        <div className="flex items-center gap-1.5">
          {onToggleWheelScan && wheelScanSummary && (
            <WheelScanTriggerButton
              open={wheelScanOpen}
              summary={wheelScanSummary}
              onClick={onToggleWheelScan}
            />
          )}

          {mapLinks.length > 0 && (
            <div className="bg-surface-elevated flex h-8 items-center rounded-lg border border-white/[0.08] px-1">
              <IoLocationOutline
                size={13}
                className="mx-1 shrink-0 text-neutral-400"
              />
              {mapLinks.map((link, idx) => (
                <a
                  key={link.provider}
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  className={clsx(
                    'rounded px-2 py-1 text-[11px] font-medium text-neutral-300 transition-colors hover:bg-white/[0.08] hover:text-white',
                    idx > 0 && 'border-l border-white/[0.06]',
                  )}
                >
                  {link.label}
                </a>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={exportScreenshot}
            className="bg-surface-elevated hover:bg-surface-hover inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] px-2.5 text-xs font-medium text-neutral-200 transition-colors hover:text-white"
            title={t('viewer.zoomHint')}
          >
            <IoCameraOutline size={15} />
            <span>{t('viewer.snapshot')}</span>
          </button>

          {/* More Menu — isolates PiP, CSV, and destructive Delete */}
          <div ref={moreRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              aria-label={t('viewer.moreActions')}
              aria-expanded={moreOpen}
              className="bg-surface-elevated hover:bg-surface-hover flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] text-neutral-300 transition-colors hover:text-white"
              title={t('viewer.moreActions')}
            >
              <IoEllipsisHorizontal size={16} />
            </button>

            {moreOpen && (
              <div className="bg-surface-elevated absolute top-full right-0 z-40 mt-1.5 min-w-44 overflow-hidden rounded-xl border border-white/10 p-1 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    void togglePiP();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs text-neutral-200 transition-colors hover:bg-white/[0.07]"
                >
                  <MdPictureInPicture size={15} className="text-neutral-400" />
                  <span>{t('viewer.pip')}</span>
                </button>

                {hasRealMetadata && (
                  <button
                    type="button"
                    onClick={exportCSV}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs text-neutral-200 transition-colors hover:bg-white/[0.07]"
                  >
                    <IoDownloadOutline size={15} className="text-neutral-400" />
                    <span>{t('viewer.exportCsv')}</span>
                  </button>
                )}

                {onDelete && (
                  <>
                    <div className="my-1 border-t border-white/[0.06]" />
                    <button
                      type="button"
                      onClick={deleteClip}
                      disabled={deleting || exporting}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs text-red-400 transition-colors hover:bg-red-500/12 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <IoTrashOutline size={15} />
                      <span>
                        {deleting
                          ? t('viewer.deleting')
                          : t('viewer.deleteClip')}
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Main Video Stage (100% unobstructed) ── */}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-black shadow-2xl ring-1 ring-white/10">
        <TrackMap data={seiSeries} playedSeconds={clipPlayedSeconds} />

        <div ref={stageRef} className="absolute inset-0">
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

      {/* Codec notice */}
      {unsupportedCodec && (
        <div className="bg-surface-panel flex items-start gap-2 rounded-lg border border-amber-400/25 px-3 py-1.5 text-[11px] leading-relaxed text-amber-200/90">
          <IoWarningOutline className="mt-0.5 shrink-0" size={14} />
          <span>{t('viewer.codecUnsupported')}</span>
        </div>
      )}

      {/* Driving telemetry HUD */}
      <Dashboard
        data={currentSEI}
        timeText={formatTime}
        locationText={locationText}
      />

      {/* Slim collapsible Trip Summary digest */}
      <TripReport data={seiSeries} startTimeMs={footageStartMs} />

      {/* Rapid Candidate Review Navigation Strip (shown when stepping AI scan results) */}
      {activeReview && (
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 rounded-lg border border-amber-400/25 bg-amber-400/[0.07] px-3 py-1.5 text-xs">
          <div className="flex min-w-0 items-center gap-2 text-amber-100">
            <span className="rounded bg-amber-400/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-200 tabular-nums">
              {t('wheelScan.reviewingProgress', {
                current: activeReview.index + 1,
                total: activeReview.total,
              })}
            </span>
            <span className="truncate text-neutral-200">
              {t(CAM_I18N_KEYS[activeReview.candidate.camera as CamName])} ·{' '}
              <span className="font-mono tabular-nums">
                {formatDuration(activeReview.candidate.startSeconds)}–
                {formatDuration(activeReview.candidate.endSeconds)}
              </span>{' '}
              · {t('wheelScan.highestRisk')}{' '}
              <strong className="font-mono text-amber-300 tabular-nums">
                {activeReview.candidate.score}
              </strong>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={activeReview.onPrev}
              disabled={activeReview.index <= 0}
              className="inline-flex items-center gap-0.5 rounded-md bg-white/[0.08] px-2 py-1 text-[11px] font-medium text-neutral-200 transition-colors hover:bg-white/15 disabled:opacity-35"
            >
              <IoChevronBack size={12} />
              <span>{t('wheelScan.prevCandidate')}</span>
            </button>
            <button
              type="button"
              onClick={activeReview.onNext}
              disabled={activeReview.index >= activeReview.total - 1}
              className="inline-flex items-center gap-0.5 rounded-md bg-white/[0.08] px-2 py-1 text-[11px] font-medium text-neutral-200 transition-colors hover:bg-white/15 disabled:opacity-35"
            >
              <span>{t('wheelScan.nextCandidate')}</span>
              <IoChevronForward size={12} />
            </button>
            <button
              type="button"
              onClick={activeReview.onDismiss}
              className="ml-1 rounded p-1 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
              aria-label={t('settings.close')}
            >
              <VscClose size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ── Compact Control Bar ── */}
      <div className="bg-surface-panel/95 mx-auto flex w-full max-w-6xl flex-col gap-2 rounded-xl border border-white/[0.07] px-4 py-2.5 shadow-xl">
        {/* Timeline Row */}
        <div className="flex items-center gap-3 font-mono text-xs font-medium text-neutral-400 tabular-nums">
          <span className="w-11 text-left">
            {formatDuration(clipPlayedSeconds)}
          </span>
          <div className="flex-1">
            <Progress
              value={clipPlayedSeconds}
              max={footage.duration}
              mark={markerSeconds}
              manual={!!saved}
              exportIn={exportIn}
              exportOut={exportOut}
              speedData={seiSeries}
              segmentStarts={segmentStarts}
              warnMarks={incidentMarks}
              warnLabel={t('viewer.hardBraking')}
              candidateMarks={clipCandidateMarks}
              candidateLabel={t('viewer.aiCandidateMark')}
              onChange={seek}
              onExportInChange={setExportIn}
              onExportOutChange={setExportOut}
            />
          </div>
          <span className="w-11 text-right text-neutral-500">
            {formatDuration(footage.duration)}
          </span>
          {saved && (
            <button
              type="button"
              disabled={markerSeconds === undefined}
              onClick={() =>
                markerSeconds !== undefined &&
                seek(Math.max(0, markerSeconds - 5))
              }
              title={t(
                markerSeconds === undefined
                  ? 'viewer.saveOutsideFootage'
                  : 'viewer.reviewSave',
              )}
              className="shrink-0 rounded-md bg-emerald-500/15 px-2 py-1 text-emerald-300 enabled:hover:bg-emerald-500/25"
            >
              {t('clipType.manual')} {saved.format('HH:mm:ss')}
            </button>
          )}
        </div>

        {/* Conditional Export Details Row — only shown when IN/OUT is active or exporting */}
        {(hasExportMarks || exporting) && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg bg-white/[0.03] px-2.5 py-1 text-[11px] text-neutral-400">
            <span>
              <span className="text-neutral-500">{t('export.range')}</span>{' '}
              <span className="ml-1 font-mono font-medium text-neutral-200 tabular-nums">
                {shownExportDetails.range}
              </span>
            </span>
            <span>
              <span className="text-neutral-500">{t('export.duration')}</span>{' '}
              <span className="ml-1 font-mono font-medium text-neutral-200 tabular-nums">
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
              <span className="ml-1 font-mono font-medium text-neutral-200 tabular-nums">
                {shownExportDetails.resolution}
              </span>
            </span>
          </div>
        )}

        {/* Action & Transport Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Left: Trim & Export */}
          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-0.5 rounded-lg border border-white/[0.06] bg-black/35 p-0.5">
              <button
                type="button"
                onClick={markExportIn}
                className={clsx(
                  'rounded-md px-2 py-1 font-mono text-[11px] tabular-nums transition-colors',
                  exportIn !== undefined
                    ? 'bg-ap-blue/20 text-sky-300'
                    : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200',
                )}
                title={t('export.setIn')}
              >
                {t('export.in')} {formatExportPoint(exportIn)}
              </button>
              <button
                type="button"
                onClick={markExportOut}
                className={clsx(
                  'rounded-md px-2 py-1 font-mono text-[11px] tabular-nums transition-colors',
                  exportOut !== undefined
                    ? 'bg-ap-blue/20 text-sky-300'
                    : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200',
                )}
                title={t('export.setOut')}
              >
                {t('export.out')} {formatExportPoint(exportOut)}
              </button>
              {hasExportMarks && (
                <button
                  type="button"
                  onClick={() => {
                    setExportIn(undefined);
                    setExportOut(undefined);
                  }}
                  className="rounded px-1.5 py-1 text-[10px] text-neutral-500 transition-colors hover:text-neutral-200"
                  title={t('viewer.clearInOut')}
                >
                  ✕
                </button>
              )}
            </div>

            <button
              type="button"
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
              className="bg-brand-primary disabled:hover:bg-brand-primary flex h-8 items-center gap-1 rounded-lg px-3 text-xs font-medium text-white transition-colors hover:bg-red-600 disabled:opacity-50"
            >
              {exporting ? t('viewer.exporting') : t('viewer.exportClip')}
            </button>

            {eventSeconds !== undefined && (
              <button
                type="button"
                onClick={quickExportEvent}
                disabled={exporting}
                className="h-8 rounded-lg border border-amber-400/25 bg-amber-400/10 px-2.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/15 disabled:opacity-50"
                title={t('viewer.quickExportEventHint')}
              >
                {t('viewer.quickExportEvent')}
              </button>
            )}
          </div>

          {/* Center: Playback + Explicit Frame-Step Buttons */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => jump(-5)}
              className="rounded-lg px-2 py-1.5 font-mono text-xs font-semibold text-neutral-300 tabular-nums transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              -5s
            </button>
            <button
              type="button"
              onClick={() => stepFrame(-1)}
              title={t('viewer.stepPrevFrame')}
              className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2 py-1 text-[11px] font-medium text-neutral-300 transition-colors hover:bg-white/[0.09] hover:text-white"
            >
              <MdSkipPrevious size={14} />
              <span>{t('viewer.frameShortPrev')}</span>
            </button>

            {isClipEnded ? (
              <button
                type="button"
                onClick={replay}
                className="mx-1 flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow transition-transform hover:scale-105"
              >
                <MdReplay size={20} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setPlaying(!playing)}
                className="mx-1 flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow transition-transform hover:scale-105"
                title="Play/Pause (Space)"
              >
                {playing ? <IoPause size={20} /> : <IoPlay size={20} />}
              </button>
            )}

            <button
              type="button"
              onClick={() => stepFrame(1)}
              title={t('viewer.stepNextFrame')}
              className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2 py-1 text-[11px] font-medium text-neutral-300 transition-colors hover:bg-white/[0.09] hover:text-white"
            >
              <span>{t('viewer.frameShortNext')}</span>
              <MdSkipNext size={14} />
            </button>
            <button
              type="button"
              onClick={() => jump(5)}
              className="rounded-lg px-2 py-1.5 font-mono text-xs font-semibold text-neutral-300 tabular-nums transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              +5s
            </button>
          </div>

          {/* Right: Jump to Event, Rate, Mute & Inline Shortcut Popover */}
          <div className="flex items-center gap-2">
            {eventSeconds !== undefined && (
              <button
                type="button"
                onClick={() => seek(eventSeconds)}
                className="bg-brand-primary/15 text-brand-primary hover:bg-brand-primary/25 h-8 rounded-lg px-2.5 text-xs font-medium transition-colors"
              >
                {t('viewer.jumpToEvent')}
              </button>
            )}
            <Rate value={playbackRate} onChange={setPlaybackRate} />
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-white/[0.08] hover:text-white"
              title={muted ? t('viewer.unmute') : t('viewer.mute')}
            >
              {muted ? <IoVolumeMute size={17} /> : <IoVolumeHigh size={17} />}
            </button>

            <div className="group/kb relative flex items-center">
              <span
                aria-label="Keyboard shortcuts"
                className="flex h-8 w-7 cursor-default items-center justify-center rounded-lg text-xs text-neutral-500 transition-colors group-hover/kb:bg-white/[0.06] group-hover/kb:text-neutral-200"
              >
                ⌨
              </span>
              <div className="bg-surface-elevated pointer-events-none absolute right-0 bottom-full z-40 mb-2 hidden rounded-xl border border-white/10 px-3.5 py-2.5 shadow-2xl group-hover/kb:block">
                <div className="grid grid-cols-3 gap-x-5 gap-y-1.5 text-[11px] whitespace-nowrap text-neutral-300">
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
      </div>
    </div>
  );
}
