import { useEffect, useState } from 'react';

import type { QualitySelection } from '../../../electron/evidenceQuality';
import type { LaneCandidate, TrackPoint } from '../../../electron/laneTypes';
import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { type Edit, scanRequest } from './model';

export function useQuality(
  timeline: EvidenceTimeline,
  track: TrackPoint[] | undefined,
  base: Edit | undefined,
  enabled: boolean,
  candidate?: LaneCandidate,
) {
  const [attempt, retry] = useState(0);
  const key = [
    base?.anchor ?? base?.shots[1],
    base?.from,
    base?.to,
    attempt,
  ].join('|');
  const [record, setRecord] = useState<{
    key: string;
    track: TrackPoint[];
    timeline: EvidenceTimeline;
    selection?: QualitySelection;
    error?: string;
  }>();
  const at = base?.anchor ?? base?.shots[1];
  const from = base?.from,
    to = base?.to;
  const draft = candidate?.draft;
  const prepared =
    draft && candidate?.seconds === at && draft.from === from && draft.to === to
      ? draft.quality
      : undefined;
  const available =
    enabled &&
    !!window.electronAPI?.selectEvidenceFrames &&
    !!track &&
    at !== undefined &&
    from !== undefined &&
    to !== undefined &&
    from <= at &&
    at < to &&
    to - from <= 60;
  useEffect(() => {
    const api = window.electronAPI;
    if (!available || !api || prepared) return;
    let active = true,
      pending = false;
    const timer = window.setTimeout(async () => {
      try {
        pending = true;
        const result = await api.selectEvidenceFrames({
          ...scanRequest(timeline),
          seconds: at,
          from,
          to,
          track: track.filter((p) => Math.abs(p.seconds - at) <= 5),
        });
        if (!result.ok) throw new Error(result.error);
        if (active)
          setRecord({ key, track, timeline, selection: result.selection });
      } catch (e) {
        if (active) setRecord({ key, track, timeline, error: String(e) });
      } finally {
        pending = false;
      }
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
      if (pending) api.cancelEvidenceFrames();
    };
  }, [available, at, from, to, track, key, timeline, prepared]);
  const current =
    available &&
    record?.key === key &&
    record.track === track &&
    record.timeline === timeline
      ? record
      : undefined;
  const selection = (available ? prepared : undefined) ?? current?.selection;
  const smart = base?.auto === true;
  const best = selection?.shots;
  let edit = base;
  if (base && best && smart) {
    const [a, b, c] = best;
    edit = {
      ...base,
      anchor: at,
      shots: [a.seconds, b.seconds, c.seconds],
      auto: true,
    };
  }
  return {
    available,
    edit,
    selection,
    error: current?.error,
    retry: () => retry((n) => n + 1),
    loading: available && !current && !prepared,
    smart,
  };
}
