import { useCallback, useMemo, useRef } from 'react';

import type { SEIDataPoint } from '../utils';
import { correctNum, formatDuration } from '../utils';

type DragTarget = 'playhead' | 'in' | 'out';

type Props = {
  value?: number;
  max?: number;
  mark?: number;
  manual?: boolean;
  exportIn?: number;
  exportOut?: number;
  speedData?: SEIDataPoint[];
  /** Segment boundary positions (clip seconds) shown as subtle tick marks */
  segmentStarts?: number[];
  /** Hard-braking incident positions (clip seconds) shown as warning marks */
  warnMarks?: number[];
  /** Tooltip for warning marks */
  warnLabel?: string;
  /** AI wheel-scan candidate positions (clip seconds) for the active clip */
  candidateMarks?: number[];
  /** Tooltip for AI candidate marks */
  candidateLabel?: string;
  onChange?: (val: number) => void;
  onExportInChange?: (val: number) => void;
  onExportOutChange?: (val: number) => void;
};

/** Binary search nearest SEI speed sample at `seconds`. */
function sampleSpeedKph(
  data: SEIDataPoint[] | undefined,
  seconds: number,
): number | undefined {
  if (!data || data.length === 0) return undefined;
  let lo = 0;
  let hi = data.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (data[mid].offsetSeconds <= seconds) lo = mid;
    else hi = mid - 1;
  }
  return data[lo]?.speedKph;
}

export function Progress({
  value = 0,
  max = 1,
  mark,
  manual,
  exportIn,
  exportOut,
  speedData,
  segmentStarts,
  warnMarks,
  warnLabel,
  candidateMarks,
  candidateLabel,
  onChange,
  onExportInChange,
  onExportOutChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hoverLineRef = useRef<HTMLDivElement>(null);
  const dragMode = useRef<DragTarget | null>(null);

  const safeMax = max > 0 ? max : 1;
  const percent = correctNum((value / safeMax) * 100, 0, 100);
  const markPercent =
    mark !== undefined ? correctNum((mark / safeMax) * 100, 0, 100) : undefined;

  const inPct =
    exportIn !== undefined
      ? correctNum((exportIn / safeMax) * 100, 0, 100)
      : undefined;
  const outPct =
    exportOut !== undefined
      ? correctNum((exportOut / safeMax) * 100, 0, 100)
      : undefined;
  const hasRange =
    inPct !== undefined && outPct !== undefined && outPct > inPct;

  const secondsAtClientX = useCallback(
    (clientX: number) => {
      if (!containerRef.current) return 0;
      const rect = containerRef.current.getBoundingClientRect();
      if (!rect.width) return 0;
      const x = clientX - rect.left;
      return correctNum((x / rect.width) * safeMax, 0, safeMax);
    },
    [safeMax],
  );

  const applyDrag = useCallback(
    (clientX: number, target: DragTarget) => {
      const seconds = secondsAtClientX(clientX);
      if (target === 'in' && onExportInChange) {
        const limit =
          exportOut !== undefined ? Math.max(0, exportOut - 0.5) : safeMax;
        onExportInChange(Math.min(seconds, limit));
      } else if (target === 'out' && onExportOutChange) {
        const floor =
          exportIn !== undefined ? Math.min(safeMax, exportIn + 0.5) : 0;
        onExportOutChange(Math.max(seconds, floor));
      } else {
        onChange?.(seconds);
      }
    },
    [
      exportIn,
      exportOut,
      onChange,
      onExportInChange,
      onExportOutChange,
      safeMax,
      secondsAtClientX,
    ],
  );

  // Update tooltip position via DOM refs (zero React re-renders during scrub)
  const updateTooltip = useCallback(
    (clientX: number) => {
      if (!containerRef.current || !tooltipRef.current || !hoverLineRef.current)
        return;
      const rect = containerRef.current.getBoundingClientRect();
      if (!rect.width) return;
      const localX = correctNum(clientX - rect.left, 0, rect.width);
      const pct = localX / rect.width;
      const seconds = pct * safeMax;
      const speed = sampleSpeedKph(speedData, seconds);

      tooltipRef.current.textContent =
        speed !== undefined
          ? `${formatDuration(seconds)} · ${Math.round(speed)} km/h`
          : formatDuration(seconds);
      tooltipRef.current.style.left = `${localX}px`;
      tooltipRef.current.style.display = 'block';

      hoverLineRef.current.style.left = `${pct * 100}%`;
      hoverLineRef.current.style.display = 'block';
    },
    [safeMax, speedData],
  );

  const hideTooltip = useCallback(() => {
    if (tooltipRef.current) tooltipRef.current.style.display = 'none';
    if (hoverLineRef.current) hoverLineRef.current.style.display = 'none';
  }, []);

  const startDrag = (e: React.PointerEvent, target: DragTarget) => {
    e.stopPropagation();
    dragMode.current = target;
    applyDrag(e.clientX, target);
    containerRef.current?.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    updateTooltip(e.clientX);
    if (dragMode.current) applyDrag(e.clientX, dragMode.current);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragMode.current) {
      applyDrag(e.clientX, dragMode.current);
      dragMode.current = null;
      if (containerRef.current?.hasPointerCapture(e.pointerId)) {
        containerRef.current.releasePointerCapture(e.pointerId);
      }
    }
  };

  // Speed curve SVG (always subtly visible — zero layout shift on hover)
  const speedCurvePath = useMemo(() => {
    if (!speedData || speedData.length === 0 || safeMax <= 0) return null;
    const maxPoints = 220;
    const step = Math.max(1, Math.floor(speedData.length / maxPoints));
    let maxSpeed = 0;
    for (let i = 0; i < speedData.length; i += step) {
      if (speedData[i].speedKph > maxSpeed) maxSpeed = speedData[i].speedKph;
    }
    if (maxSpeed === 0) return null;

    const svgW = 1000;
    const svgH = 24;
    const pts: string[] = [];
    for (let i = 0; i < speedData.length; i += step) {
      const d = speedData[i];
      const x = (d.offsetSeconds / safeMax) * svgW;
      const y = svgH - (d.speedKph / maxSpeed) * (svgH - 4) - 1;
      pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)},${y.toFixed(1)}`);
    }
    if (pts.length < 2) return null;
    const lastIdx = Math.min(speedData.length - 1, (pts.length - 1) * step);
    const lastX = (speedData[lastIdx].offsetSeconds / safeMax) * svgW;
    const firstX = (speedData[0].offsetSeconds / safeMax) * svgW;
    const area = `${pts.join(' ')} L ${lastX.toFixed(1)},${svgH} L ${firstX.toFixed(1)},${svgH} Z`;
    return { area, line: pts.join(' '), svgW, svgH };
  }, [speedData, safeMax]);

  return (
    <div
      ref={containerRef}
      className="group relative flex cursor-pointer touch-none items-center py-1.5 select-none"
      onPointerDown={(e) => startDrag(e, 'playhead')}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={(e) => {
        handlePointerUp(e);
        hideTooltip();
      }}
    >
      {/* Hover time + speed tooltip */}
      <div
        ref={tooltipRef}
        className="bg-surface-elevated pointer-events-none absolute -top-7 z-30 hidden -translate-x-1/2 rounded-md border border-white/15 px-2 py-0.5 font-mono text-[10px] font-medium whitespace-nowrap text-white tabular-nums shadow-lg"
      />

      {/* Fixed-height forensic timeline track (no jump on hover) */}
      <div className="relative h-6 w-full overflow-visible rounded-md bg-white/[0.045] ring-1 ring-white/[0.07] transition-colors group-hover:bg-white/[0.065] group-hover:ring-white/[0.12]">
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
          {/* Multi-segment boundary ticks */}
          {segmentStarts?.map(
            (s, i) =>
              s > 0 &&
              s < safeMax && (
                <div
                  key={`seg:${i}`}
                  className="absolute top-0 bottom-0 w-px bg-white/[0.08]"
                  style={{ left: `${(s / safeMax) * 100}%` }}
                />
              ),
          )}

          {/* Always-visible telemetry speed waveform */}
          {speedCurvePath && (
            <svg
              viewBox={`0 0 ${speedCurvePath.svgW} ${speedCurvePath.svgH}`}
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full opacity-75 transition-opacity group-hover:opacity-100"
            >
              <path d={speedCurvePath.area} fill="rgba(232,33,39,0.16)" />
              <path
                d={speedCurvePath.line}
                fill="none"
                stroke="rgba(232,33,39,0.52)"
                strokeWidth="1.35"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          )}

          {/* Played progress tint */}
          <div
            className="absolute top-0 bottom-0 left-0 bg-white/[0.09]"
            style={{ width: `${percent}%` }}
          />
          <div
            className="absolute bottom-0 left-0 h-[2px] bg-white/80"
            style={{ width: `${percent}%` }}
          />

          {/* IN/OUT range highlight */}
          {hasRange && (
            <div
              className="bg-ap-blue/25 border-ap-blue/40 absolute top-0 bottom-0 border-y"
              style={{ left: `${inPct}%`, width: `${outPct! - inPct!}%` }}
            />
          )}
        </div>

        {/* Event marker */}
        {markPercent !== undefined && (
          <div
            className={`pointer-events-none absolute -top-1 -bottom-1 z-10 w-[2px] -translate-x-1/2 rounded-full bg-current shadow-[0_0_8px_currentColor] ${manual ? 'text-emerald-400' : 'text-brand-primary'}`}
            style={{ left: `${markPercent}%` }}
          >
            <div className="absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full bg-current ring-1 ring-black" />
          </div>
        )}

        {/* Hard-braking warning marks (amber triangles above track) */}
        {warnMarks?.map(
          (s, i) =>
            s >= 0 &&
            s <= safeMax && (
              <div
                key={`warn:${i}`}
                title={warnLabel}
                className="absolute -top-2 z-10 h-0 w-0 -translate-x-1/2 border-x-[4px] border-t-[6px] border-x-transparent border-t-amber-400 drop-shadow"
                style={{ left: `${(s / safeMax) * 100}%` }}
              />
            ),
        )}

        {/* AI Wheel-Scan candidate markers (cyan diamonds at bottom edge) */}
        {candidateMarks?.map(
          (s, i) =>
            s >= 0 &&
            s <= safeMax && (
              <div
                key={`ai:${i}`}
                title={candidateLabel}
                className="absolute -bottom-1 z-10 h-2 w-2 -translate-x-1/2 rotate-45 rounded-[1px] bg-amber-300 ring-1 ring-black"
                style={{ left: `${(s / safeMax) * 100}%` }}
              />
            ),
        )}

        {/* Draggable IN trim handle */}
        {inPct !== undefined && (
          <div
            role="slider"
            aria-label="Export IN"
            aria-valuemin={0}
            aria-valuemax={safeMax}
            aria-valuenow={exportIn}
            onPointerDown={(e) => startDrag(e, 'in')}
            className="bg-ap-blue absolute -top-1 -bottom-1 z-20 w-1.5 -translate-x-1/2 cursor-ew-resize rounded-l-sm shadow"
            style={{ left: `${inPct}%` }}
          />
        )}

        {/* Draggable OUT trim handle */}
        {outPct !== undefined && (
          <div
            role="slider"
            aria-label="Export OUT"
            aria-valuemin={0}
            aria-valuemax={safeMax}
            aria-valuenow={exportOut}
            onPointerDown={(e) => startDrag(e, 'out')}
            className="bg-ap-blue absolute -top-1 -bottom-1 z-20 w-1.5 -translate-x-1/2 cursor-ew-resize rounded-r-sm shadow"
            style={{ left: `${outPct}%` }}
          />
        )}

        {/* Hover hairline */}
        <div
          ref={hoverLineRef}
          className="pointer-events-none absolute top-0 bottom-0 z-10 hidden w-px bg-white/45"
        />

        {/* Crisp Playhead Needle */}
        <div
          className="pointer-events-none absolute -top-1 -bottom-1 z-20 w-[2px] -translate-x-1/2 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.75)]"
          style={{ left: `${percent}%` }}
        >
          <div className="absolute -top-1 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-white shadow ring-2 ring-black/60 transition-transform group-hover:scale-110" />
        </div>
      </div>
    </div>
  );
}
