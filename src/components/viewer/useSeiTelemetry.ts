import { useCallback, useEffect, useMemo } from 'react';

import type { CamClip, CamFootage, SEIDataPoint } from '../../utils';
import {
  detectHardBraking,
  loadFootageSEI,
  probeCodecFromFiles,
  shareInflight,
} from '../../utils';

/**
 * Extractions currently running, keyed by footage load, so repeated effect runs
 * for the same clip attach to one parse instead of starting or blocking each
 * other. Module scope: it must outlive an effect cleanup/setup cycle.
 */
const inflightSei = new Map<CamFootage, Promise<SEIDataPoint[] | undefined>>();

type Params = {
  clip: CamClip;
  footage: CamFootage;
  /** Callback to update footage with SEI data once loaded */
  onFootageUpdate?: (footage: CamFootage) => void;
  /** Current playhead position in clip seconds */
  clipPlayedSeconds: number;
};

/**
 * SEI telemetry for a clip: lazy background extraction, the current sample
 * at the playhead (with staleness handling), pre-sampled drive-text
 * windows for the compose export overlay, and — when extraction comes up
 * empty — a probe of the container codec so the UI can explain why.
 */
export function useSeiTelemetry({
  clip,
  footage,
  onFootageUpdate,
  clipPlayedSeconds,
}: Params) {
  // ── Lazy SEI metadata extraction (runs once per clip, off-thread) ──
  useEffect(() => {
    if (footage.seiData || footage.codec) return; // Already loaded

    // Share the in-flight extraction by clip rather than latching a boolean.
    // StrictMode runs effects twice in development: the first pass' cleanup
    // discarded its own result, and the old boolean guard was never reset, so
    // the second pass returned early and telemetry stayed blank forever.
    // Reusing the promise makes the second pass adopt the first pass' work
    // instead of re-parsing several hundred MB.
    const task = shareInflight(inflightSei, footage, () => {
      console.log(
        '[SEI] Starting metadata extraction for',
        clip.videos.length,
        'video files...',
      );
      return loadFootageSEI(clip, footage);
    });

    // Still drop the result on a real unmount — delivering it would push a
    // previous clip's footage back into a viewer that has moved on.
    let cancelled = false;
    task
      .then(async (seiData) => {
        if (cancelled || footage.signal?.aborted) return;
        if (seiData?.length) {
          console.log('[SEI] Found', seiData.length, 'data points');
          onFootageUpdate?.({ ...footage, seiData });
          return;
        }
        // Nothing decoded. Before reporting "this clip has no telemetry", rule
        // out the one other cause we can actually detect: an H.265/HEVC clip.
        // The reader mirrors Tesla's own parser, which is H.264-only, so HEVC
        // footage yields zero samples instead of an error — indistinguishable
        // from "the car recorded nothing" unless we look at the container.
        const codec = await probeCodecFromFiles(clip.videos);
        if (cancelled) return;
        console.log(
          `[SEI] No telemetry in this clip (codec=${codec}; parked, pre-2025.44, or unsupported codec)`,
        );
        onFootageUpdate?.({ ...footage, codec });
      })
      .catch((e) => {
        if (cancelled) return;
        console.warn('[SEI] Extraction failed:', e);
      });

    return () => {
      cancelled = true;
    };
  }, [clip, footage, onFootageUpdate]);

  // ── Series (real data only — never invent speed/gear) ──
  const seiSeries = useMemo<SEIDataPoint[]>(
    () =>
      footage.seiData && footage.seiData.length > 0 ? footage.seiData : [],
    [footage.seiData],
  );
  const hasRealMetadata = seiSeries.length > 0;

  const sampleAt = useCallback(
    (target: number): SEIDataPoint | null => {
      if (seiSeries.length === 0) return null;
      const data = seiSeries;
      let lo = 0;
      let hi = data.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (data[mid].offsetSeconds <= target) lo = mid;
        else hi = mid - 1;
      }
      const sample = data[lo];
      if (!sample) return null;
      if (sample.offsetSeconds > target) {
        // playhead before any sample
        return target + 0.5 < sample.offsetSeconds ? null : sample;
      }
      const age = target - sample.offsetSeconds;
      if (age > 2.0) {
        // Stale: keep GPS/gear context but force stopped speed/pedals
        return {
          ...sample,
          offsetSeconds: target,
          speedKph: sample.gear === 'P' || age > 5 ? 0 : sample.speedKph,
          throttlePct: age > 5 ? 0 : sample.throttlePct,
          brakePct: age > 5 ? 0 : sample.brakePct,
        };
      }
      return sample;
    },
    [seiSeries],
  );
  const currentSEI = sampleAt(clipPlayedSeconds);

  // ── Unreadable-codec notice ──
  // Only meaningful when the container was probed (i.e. telemetry came up empty)
  // and the codec is one the SEI reader cannot walk.
  const unsupportedCodec = !hasRealMetadata && footage.codec === 'h265';

  // Hard-braking incident marks for the timeline (derived once per series)
  const incidentMarks = useMemo(
    () => detectHardBraking(seiSeries),
    [seiSeries],
  );

  return {
    seiSeries,
    hasRealMetadata,
    currentSEI,
    sampleAt,
    unsupportedCodec,
    incidentMarks,
  };
}
