import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MdAdd, MdRemove } from 'react-icons/md';

import { trackAt } from '../../electron/laneTrackAt';
import type { LaneCandidate } from '../../electron/laneTypes';
import { useI18n } from '../i18n';
import type { EvidenceTimeline } from '../utils/evidenceTimeline';
import { followView } from './evidence/followView';
import type { ReviewMedia } from './evidence/reviewMedia';

type Props = {
  media: ReviewMedia;
  suspended?: boolean;
  target?: Pick<LaneCandidate, 'signal' | 'track'>;
  seconds?: number;
  timeline: EvidenceTimeline;
  playing: boolean;
  rate: number;
  follow: boolean;
  onFollow: (enabled: boolean) => void;
  seek: { seconds: number };
  onTime: (seconds: number) => void;
  onEnded: () => void;
  onError: (message: string) => void;
};

function locate(timeline: EvidenceTimeline, seconds: number) {
  if (!Number.isFinite(seconds)) throw new RangeError('Invalid frame time');
  for (let i = timeline.segments.length - 1; i >= 0; i--) {
    const segment = timeline.segments[i];
    if (seconds < segment.startSeconds) continue;
    if (seconds >= segment.startSeconds + segment.duration) break;
    return { segment, index: i, local: seconds - segment.startSeconds };
  }
  throw new RangeError('No front-camera frame at this time');
}

const initialView = { zoom: 1, x: 0, y: 0 };

// Clamp against the actual picture rectangle, ignoring letterbox bars.
function constrain(
  video: Pick<
    HTMLVideoElement,
    'videoWidth' | 'videoHeight' | 'clientWidth' | 'clientHeight'
  >,
  zoom: number,
  x: number,
  y: number,
) {
  const {
    clientWidth: width,
    clientHeight: height,
    videoWidth,
    videoHeight,
  } = video;
  if (zoom <= 1 || !videoWidth || !videoHeight) return initialView;
  const scale = Math.min(width / videoWidth, height / videoHeight) * zoom;
  const maxX = Math.max(0, (videoWidth * scale - width) / 2);
  const maxY = Math.max(0, (videoHeight * scale - height) / 2);
  return {
    zoom,
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

export function EvidencePlayer({
  media,
  suspended = false,
  target,
  seconds,
  timeline,
  playing,
  rate,
  follow,
  onFollow,
  seek,
  onTime,
  onEnded,
  onError,
}: Props) {
  const { locale, t } = useI18n();
  const zh = locale === 'zh-CN';
  const videoRef = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const callbacks = useRef({
    onTime,
    onEnded,
    onError,
    onFollow,
    follow,
    playing,
  });
  useLayoutEffect(() => {
    callbacks.current = { onTime, onEnded, onError, onFollow, follow, playing };
  });

  // Each seek owns its subsequent natural transitions. A fresh request always
  // takes priority, including requests back to the exact same second.
  const request = useMemo(
    () =>
      locate(
        timeline,
        Math.max(0, Math.min(seek.seconds, timeline.duration - 0.001)),
      ),
    [timeline, seek],
  );
  const [advance, setAdvance] = useState<{
    request: typeof request;
    index: number;
  }>();
  const index = advance?.request === request ? advance.index : request.index;
  const segment = timeline.segments[index];
  const local = index === request.index ? request.local : 0;
  const decodeError = zh
    ? '无法读取当前前摄录像，请检查原文件。'
    : 'Cannot decode this front-camera recording.';
  const reportPosition = (video: HTMLVideoElement) => {
    if (
      video === videoRef.current &&
      video.readyState >= 2 &&
      !video.seeking &&
      !video.ended
    ) {
      callbacks.current.onTime(segment.startSeconds + video.currentTime);
    }
  };

  // Keep one decoder across file boundaries. Release it while the full-clip
  // preview owns playback. The caller saves the exact restore position.
  useEffect(() => {
    const video = videoRef.current!;
    return () => {
      if (!video.isConnected) {
        video.removeAttribute('src');
        video.load();
      }
    };
  }, []);
  useLayoutEffect(() => {
    const video = videoRef.current!;
    if (suspended) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      return;
    }
    const src = media.source(segment);
    const controller = new AbortController();
    const { signal } = controller;
    const position = () => {
      if (video.currentTime !== local) video.currentTime = local;
    };
    if (video.getAttribute('src') !== src || video.error) {
      video.src = src;
      video.load();
    }
    if (video.readyState >= 1) position();
    else video.addEventListener('loadedmetadata', position, { once: true });
    const ready = () => !video.seeking && video.readyState >= 2;
    const recover = async () => {
      if (video.error || ready() || signal.aborted) return;
      const url = await media.prepare(segment);
      if (signal.aborted || ready()) return;
      if (url && url !== src) video.src = url;
      video.addEventListener('loadedmetadata', position, { once: true });
      video.load();
      if (callbacks.current.playing) void video.play().catch(() => {});
    };
    const retry = window.setTimeout(() => void recover(), 1400);
    const timeout = window.setTimeout(() => {
      if (!ready() && !video.error) {
        controller.abort();
        callbacks.current.onError(decodeError);
      }
    }, 16000);
    const clear = () => {
      clearTimeout(retry);
      clearTimeout(timeout);
      controller.abort();
    };
    const loaded = () => {
      if (ready()) clear();
    };
    video.addEventListener('seeked', loaded);
    video.addEventListener('loadeddata', loaded);
    loaded();
    return () => {
      clear();
      video.removeEventListener('seeked', loaded);
      video.removeEventListener('loadeddata', loaded);
      video.removeEventListener('loadedmetadata', position);
    };
  }, [segment, request, local, decodeError, media, suspended]);

  useEffect(() => {
    const video = videoRef.current!;
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
  }, [rate, segment, suspended]);

  useEffect(() => {
    const video = videoRef.current!;
    if (!playing || suspended) {
      video.pause();
      return;
    }
    // A seek after the final frame can restart a loop in this same file.
    let stopped = false;
    void video.play().catch((error: Error) => {
      if (!stopped && error.name !== 'AbortError')
        callbacks.current.onError(decodeError);
    });
    // HTML timeupdate can lag by a quarter second, enough to miss a signal.
    const frame = (_now: number, info: VideoFrameCallbackMetadata) => {
      if (stopped) return;
      if (!video.seeking && video.readyState >= 2)
        callbacks.current.onTime(segment.startSeconds + info.mediaTime);
      frameId = video.requestVideoFrameCallback(frame);
    };
    let frameId = video.requestVideoFrameCallback(frame);
    return () => {
      stopped = true;
      video.cancelVideoFrameCallback(frameId);
      video.pause();
    };
  }, [playing, segment, request, decodeError, suspended]);

  const [manual, setView] = useState(initialView);
  const [magnification, setMagnification] = useState(1);
  const [outline, setOutline] = useState(true);
  const [closeUp, setCloseUp] = useState(true);
  const inset = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({
    videoWidth: 0,
    videoHeight: 0,
    clientWidth: 0,
    clientHeight: 0,
  });
  useLayoutEffect(() => {
    if (!target) return;
    const video = videoRef.current!;
    const measure = () => {
      const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
      setSize({ videoWidth, videoHeight, clientWidth, clientHeight });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(video);
    video.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      video.removeEventListener('resize', measure);
    };
  }, [segment, target]);

  // Read the displayed decoder directly, including paused seeks. Never copy
  // the tracking outline, zoom transform or any other review UI into the crop.
  useLayoutEffect(() => {
    const canvas = inset.current;
    const video = videoRef.current!;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !target || !closeUp || follow) return;
    const { clientWidth: width, clientHeight: height } = size;
    const aspect = canvas.width / canvas.height;
    const span = Math.min(width * 0.34, height * 0.32 * aspect, 360);
    canvas.style.width = `${span}px`;
    let onRight: boolean | undefined;
    const hide = () => {
      canvas.hidden = true;
    };
    const draw = (localTime: number) => {
      if (video.seeking || video.readyState < 2 || video.error || !span)
        return hide();
      const point = trackAt(target.track, segment.startSeconds + localTime);
      if (!point) return hide();
      const { videoWidth: w, videoHeight: h } = video;
      const x = point.x * w;
      const y = point.y * h;
      const bw = point.width * w;
      const bh = point.height * h;
      if (!(bw > 0 && bh > 0)) return hide();

      // Keep both rear lights in the original aspect ratio, including when
      // the vehicle approaches the edge of the front-camera frame.
      const sw = Math.min(
        w,
        h * aspect,
        Math.max(bw * 1.12, bh * 0.75 * aspect),
      );
      const sh = sw / aspect;
      const sx = Math.max(0, Math.min(w - sw, x + bw / 2 - sw / 2));
      const sy = Math.max(0, Math.min(h - sh, y + bh * 0.52 - sh / 2));

      // Project through object-contain and manual pan/zoom. Avoid covering
      // the target, even when the user has zoomed into a very large car.
      const scale = Math.min(width / w, height / h) * manual.zoom;
      const cx = width / 2 + manual.x + (x + bw / 2 - w / 2) * scale;
      const bottom = height / 2 + manual.y + (y + bh - h / 2) * scale;
      // Ignore small detector jitter around the centre unless space runs out.
      if (onRight === undefined || Math.abs(cx - width / 2) > width * 0.05)
        onRight = cx < width / 2;
      if (bottom > height - span / aspect - 16) {
        const clearance = span + 16 + (bw * scale) / 2;
        if (Math.max(cx, width - cx) < clearance) return hide();
        if ((onRight ? width - cx : cx) < clearance) onRight = !onRight;
      }
      canvas.style.left = onRight ? `${width - span - 12}px` : '12px';
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      canvas.hidden = false;
    };
    const refresh = () => draw(video.currentTime);
    const frame = (_now: number, info: VideoFrameCallbackMetadata) => {
      draw(info.mediaTime);
      frameId = video.requestVideoFrameCallback(frame);
    };
    let frameId = video.requestVideoFrameCallback(frame);
    video.addEventListener('seeking', hide);
    video.addEventListener('error', hide);
    video.addEventListener('seeked', refresh);
    video.addEventListener('loadeddata', refresh);
    refresh();
    return () => {
      video.cancelVideoFrameCallback(frameId);
      video.removeEventListener('seeking', hide);
      video.removeEventListener('error', hide);
      video.removeEventListener('seeked', refresh);
      video.removeEventListener('loadeddata', refresh);
      hide();
    };
  }, [segment, target, closeUp, follow, manual, size]);
  const box =
    target && seconds !== undefined
      ? trackAt(target.track, seconds)
      : undefined;
  const { videoWidth: w, videoHeight: h } = size;
  let view = follow ? initialView : manual;
  if (follow && target && box && seconds !== undefined) {
    view = followView(
      size,
      box,
      trackAt(target.track, seconds - 0.2),
      trackAt(target.track, seconds + 0.2),
      magnification,
    );
  }
  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
  const reset = () => {
    onFollow(false);
    setMagnification(1);
    setView(initialView);
  };
  const visibleView = useRef(view);
  useLayoutEffect(() => {
    visibleView.current = view;
  }, [view]);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const scaleAt = (factor: number, x = 0, y = 0) => {
    const video = videoRef.current!;
    if (callbacks.current.follow) {
      setMagnification((current) =>
        Math.min(1.4, Math.max(0.4, current * factor)),
      );
      return;
    }
    const old = visibleView.current;
    const zoom = Math.min(8, Math.max(1, old.zoom * factor));
    const ratio = zoom / old.zoom;
    setView(
      constrain(video, zoom, x + (old.x - x) * ratio, y + (old.y - y) * ratio),
    );
  };
  useEffect(() => {
    const el = stage.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      scaleAt(
        event.deltaY < 0 ? 1.25 : 0.8,
        event.clientX - rect.left - rect.width / 2,
        event.clientY - rect.top - rect.height / 2,
      );
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  return (
    <div
      ref={stage}
      className="relative h-full w-full overflow-hidden bg-black select-none"
    >
      <div
        className={`absolute inset-0 touch-none ${view.zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''}`}
        onPointerDown={(e) => {
          if (e.button !== 0 || view.zoom <= 1) return;
          if (follow) {
            setView(view);
            onFollow(false);
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX - view.x, y: e.clientY - view.y };
        }}
        onPointerMove={(e) => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId))
            return;
          setView(
            constrain(
              videoRef.current!,
              view.zoom,
              e.clientX - drag.current.x,
              e.clientY - drag.current.y,
            ),
          );
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onDoubleClick={reset}
        title={t('viewer.zoomHint')}
      >
        <video
          ref={videoRef}
          data-source={segment.url}
          muted
          playsInline
          preload="auto"
          crossOrigin={
            segment.url.startsWith('teslacam:') ? 'anonymous' : undefined
          }
          className="pointer-events-none h-full w-full object-contain"
          style={{ transform }}
          onSeeked={(e) => reportPosition(e.currentTarget)}
          onLoadedData={(e) => reportPosition(e.currentTarget)}
          onEnded={(e) => {
            if (!e.currentTarget.ended || e.currentTarget.seeking) return;
            if (index + 1 < timeline.segments.length)
              setAdvance({ request, index: index + 1 });
            else callbacks.current.onEnded();
          }}
          onError={(event) => {
            if (event.currentTarget.error)
              callbacks.current.onError(decodeError);
          }}
        />
        {target && follow && !box && (
          <span className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded bg-black/75 px-3 py-1 text-xs text-white">
            {zh
              ? '当前帧未跟踪到目标，显示全景'
              : 'Target out of track · Full frame'}
          </span>
        )}
        {target && outline && box && w > 0 && h > 0 && (
          <svg
            aria-hidden="true"
            viewBox={`0 0 ${w} ${h}`}
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ transform }}
          >
            <rect
              x={box.x * w}
              y={box.y * h}
              width={box.width * w}
              height={box.height * h}
              vectorEffect="non-scaling-stroke"
              fill="none"
              stroke={
                target.signal.status === 'suspect'
                  ? '#fcd34d'
                  : target.signal.status === 'flashing'
                    ? '#6ee7b7'
                    : '#7dd3fc'
              }
              strokeWidth={2 / view.zoom}
              style={{ filter: 'drop-shadow(0 0 2px black)' }}
            />
          </svg>
        )}
      </div>
      {target && closeUp && !follow && (
        <canvas
          ref={inset}
          hidden
          width={720}
          height={405}
          aria-label={zh ? '车尾特写' : 'Rear close-up'}
          className="pointer-events-none absolute bottom-3 rounded-lg shadow-lg ring-1 ring-white/60"
        />
      )}
      <div className="absolute top-3 right-3 flex items-center overflow-hidden rounded-lg bg-black/70 text-white ring-1 ring-white/20 backdrop-blur-sm">
        {target && (
          <>
            <button
              type="button"
              className="px-2 py-1.5 text-xs hover:bg-white/15 aria-pressed:bg-white/15"
              aria-pressed={outline}
              onClick={() => setOutline(!outline)}
            >
              {zh ? '跟踪框' : 'Box'}
            </button>
            <button
              type="button"
              className="px-2 py-1.5 text-xs hover:bg-white/15 aria-pressed:bg-emerald-500/30 aria-pressed:text-emerald-200"
              aria-pressed={closeUp && !follow}
              onClick={() => {
                setCloseUp(!closeUp || follow);
                onFollow(false);
              }}
            >
              {zh ? '车尾特写' : 'Rear close-up'}
            </button>
            <button
              type="button"
              className="px-2 py-1.5 text-xs hover:bg-white/15 aria-pressed:bg-emerald-500/30 aria-pressed:text-emerald-200"
              aria-pressed={follow}
              title={
                zh
                  ? '跟踪车尾并对照左右灯光 (L)'
                  : 'Follow and inspect both lamps (L)'
              }
              onClick={() => {
                setView(initialView);
                setMagnification(1);
                onFollow(!follow);
              }}
            >
              {zh ? '跟随放大' : 'Follow'} · L
            </button>
          </>
        )}
        <button
          type="button"
          title={zh ? '缩小' : 'Zoom out'}
          disabled={view.zoom <= 1 || (follow && magnification <= 0.4)}
          className="p-1.5 hover:bg-white/15 disabled:opacity-35"
          onClick={() => scaleAt(0.8)}
        >
          <MdRemove size={16} />
        </button>
        <button
          type="button"
          title={t('viewer.zoomReset')}
          aria-label={t('viewer.zoomReset')}
          className="min-w-12 px-1 py-1.5 font-mono text-xs hover:bg-white/15"
          onClick={reset}
        >
          {view.zoom.toFixed(1)}×
        </button>
        <button
          type="button"
          title={zh ? '放大' : 'Zoom in'}
          disabled={view.zoom >= 8 || (follow && magnification >= 1.4)}
          className="p-1.5 hover:bg-white/15 disabled:opacity-35"
          onClick={() => scaleAt(1.25)}
        >
          <MdAdd size={16} />
        </button>
      </div>
    </div>
  );
}
