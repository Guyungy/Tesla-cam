import clsx from 'clsx';
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { useI18n } from '../i18n';
import {
  type CameraZoom,
  type CamName,
  IDENTITY_ZOOM,
  type PlayerState,
} from '../utils';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

type Props = {
  videoRef: RefObject<HTMLVideoElement | null>;
  index?: number;
  unique?: CamName;
  url?: string;
  playing: boolean;
  playbackRate: number;
  full?: boolean;
  zoom?: CameraZoom;
  onZoomChange?: (cam: CamName, zoom: CameraZoom) => void;
  className?: string;
  onChangeState?: (name: CamName, state: PlayerState) => void;
  onDoubleClick?: () => void;
};

export function Player({
  videoRef,
  index,
  unique,
  url,
  playing,
  playbackRate,
  full,
  zoom = IDENTITY_ZOOM,
  onZoomChange,
  className,
  onChangeState,
  onDoubleClick,
}: Props) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const state = useRef<PlayerState>({});
  const lastUpdateRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);

  const updateState = useCallback(
    (val: PlayerState) => {
      if (unique) {
        state.current = { ...state.current, ...val };
        onChangeState?.(unique, state.current);
      }
    },
    [onChangeState, unique],
  );

  useEffect(() => {
    updateState?.({
      index,
      ended: !url,
      currentTime: 0,
    });
  }, [index, updateState, url]);

  const playTokenRef = useRef(0);

  const syncPlaying = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.src || state.current.ended) return;

    if (!playing) {
      playTokenRef.current++;
      video.pause();
      return;
    }
    if (!video.paused) return;

    const token = ++playTokenRef.current;
    void video.play().catch((error: unknown) => {
      if (token !== playTokenRef.current) return;
      const name = (error as Error)?.name;
      if (name === 'AbortError' || name === 'NotAllowedError') return;
      console.warn('[Player] play() failed', error);
    });
  }, [playing, videoRef]);
  useEffect(syncPlaying, [syncPlaying]);

  useEffect(() => {
    const video = videoRef.current;
    const playToken = playTokenRef;
    return () => {
      playToken.current++;
      if (video && !video.paused) video.pause();
    };
  }, [url, videoRef]);

  const syncPlaybackRate = useCallback(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, videoRef]);
  useEffect(syncPlaybackRate, [syncPlaybackRate]);

  const handleTimeUpdate = useCallback(() => {
    const now = performance.now();
    if (!videoRef.current?.paused && now - lastUpdateRef.current < 120) return;
    lastUpdateRef.current = now;

    if (videoRef.current) {
      const { currentTime, duration } = videoRef.current;
      updateState({
        currentTime,
        ended: duration > 0 && duration - currentTime < 0.1,
      });
    }
  }, [videoRef, updateState]);

  // ── Cursor-centered mouse wheel zoom (1x – 5x) ──
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !unique || !onZoomChange) return;

    const onWheel = (e: WheelEvent) => {
      if (!url) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const cur = zoomRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextScale = clamp(cur.scale * factor, 1, 5);

      if (nextScale <= 1.02) {
        if (cur.scale !== 1) onZoomChange(unique, IDENTITY_ZOOM);
        return;
      }

      const u = (e.clientX - rect.left) / rect.width - 0.5;
      const v = (e.clientY - rect.top) / rect.height - 0.5;
      const maxPan = (nextScale - 1) / 2;
      const nextPanX = clamp(
        u - (u - cur.panX) * (nextScale / cur.scale),
        -maxPan,
        maxPan,
      );
      const nextPanY = clamp(
        v - (v - cur.panY) * (nextScale / cur.scale),
        -maxPan,
        maxPan,
      );

      onZoomChange(unique, {
        scale: Number(nextScale.toFixed(3)),
        panX: nextPanX,
        panY: nextPanY,
      });
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [unique, onZoomChange, url]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (zoom.scale <= 1 || e.button !== 0 || !unique || !onZoomChange) return;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: zoom.panX,
      panY: zoom.panY,
      moved: false,
    };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const start = dragStartRef.current;
    const el = containerRef.current;
    if (!start || !el || !unique || !onZoomChange) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) start.moved = true;

    const maxPan = (zoom.scale - 1) / 2;
    onZoomChange(unique, {
      scale: zoom.scale,
      panX: clamp(start.panX + dx / rect.width, -maxPan, maxPan),
      panY: clamp(start.panY + dy / rect.height, -maxPan, maxPan),
    });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const isZoomed = zoom.scale > 1.02;

  return (
    <div
      ref={containerRef}
      className={clsx(
        'group/cell flex h-full w-full items-center justify-center overflow-hidden bg-black select-none',
        full ? 'absolute top-0 left-0 z-10' : 'relative',
        isZoomed && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        className,
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={() => {
        if (isZoomed && unique && onZoomChange) {
          onZoomChange(unique, IDENTITY_ZOOM);
        } else {
          onDoubleClick?.();
        }
      }}
    >
      {url ? (
        <video
          ref={videoRef}
          crossOrigin={url.startsWith('teslacam:') ? 'anonymous' : undefined}
          src={url}
          muted
          onSeeking={syncPlaying}
          onLoadStart={() => {
            syncPlaying();
            syncPlaybackRate();
          }}
          onTimeUpdate={handleTimeUpdate}
          onSeeked={handleTimeUpdate}
          onEnded={() => updateState({ ended: true })}
          className="h-full w-full object-contain will-change-transform"
          style={
            isZoomed
              ? {
                  transform: `translate(${(zoom.panX * 100).toFixed(2)}%, ${(zoom.panY * 100).toFixed(2)}%) scale(${zoom.scale})`,
                  transformOrigin: 'center center',
                }
              : undefined
          }
        />
      ) : (
        <div className="h-full w-full bg-black" />
      )}

      {isZoomed && unique && onZoomChange && (
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onZoomChange(unique, IDENTITY_ZOOM);
          }}
          className="absolute top-2 right-2 z-20 inline-flex items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-1 font-mono text-[10px] font-medium text-white/90 ring-1 ring-white/20 backdrop-blur-md transition-colors hover:bg-black/90 hover:text-white"
          title={t('viewer.zoomReset')}
        >
          <span>{zoom.scale.toFixed(1)}×</span>
          <span className="text-neutral-400">·</span>
          <span className="font-sans">{t('viewer.zoomReset')}</span>
        </button>
      )}
    </div>
  );
}
