import dayjs from 'dayjs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  compareCandidates,
  crossingKey,
  priorityReview,
  reviewRank,
  supplementalReview,
  trackAt,
} from '../../../electron/laneTrackAt';
import type { LaneBox, LaneCandidate } from '../../../electron/laneTypes';
import {
  buildEvidenceTimeline,
  type EvidenceTimeline,
} from '../../utils/evidenceTimeline';
import type { CamClip, FileLike } from '../../utils/types';
import { clockAt, scanRequest, timelineKey } from './model';
import { type Feedback, reviewScore } from './reviewRank';

export type LaneHit = {
  id: string;
  index: number;
  source: string;
  clock: string;
  timestamp: string;
  candidate: LaneCandidate;
  thumbnail?: { file: FileLike; local: number; box: LaneBox };
  timeline?: EvidenceTimeline;
};
export type ReviewFilter = 'manual' | 'ai' | 'suspect' | 'extra' | 'today';
type Result = {
  hits: LaneHit[];
  error?: string;
  short?: boolean;
  cached?: boolean;
  provider?: 'cpu' | 'dml';
  steering?: boolean;
};

export function useLaneScan(
  items: CamClip[],
  clips: CamClip[],
  selected: number,
  feedback: Feedback[],
) {
  const available = !!window.electronAPI?.scanLaneClip;
  const [running, setRunning] = useState(available);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<Map<number, Result>>(() => new Map());
  const finished = useRef(new Map<number, Result>());
  const focus = useRef(selected);
  focus.current = selected;
  const toggle = useCallback(() => {
    if (!running) {
      for (const [i, entry] of finished.current)
        if (entry.error) finished.current.delete(i);
      setResults(new Map(finished.current));
    }
    setRunning(!running);
  }, [running]);
  useEffect(() => {
    const api = window.electronAPI;
    if (!running || !api?.scanLaneClip) return;
    const controller = new AbortController();
    const { signal } = controller;
    const off = api.onLaneProgress(setProgress);
    async function scan() {
      while (!signal.aborted) {
        const i = !finished.current.has(focus.current)
          ? focus.current
          : clips.findIndex((_, n) => !finished.current.has(n));
        if (i < 0) {
          setRunning(false);
          break;
        }
        const clip = clips[i];
        let result: Result;
        try {
          setProgress(0);
          const timeline = await buildEvidenceTimeline(clip, items, signal);
          try {
            signal.throwIfAborted();
            if (Math.min(timeline.duration, timeline.savedSeconds + 4) < 2) {
              result = { hits: [], short: true };
            } else {
              const response = await api!.scanLaneClip(scanRequest(timeline));
              if (!response.ok) throw new Error(response.error);
              const source = timelineKey(timeline);
              // Only drive URLs live beyond timeline.dispose(). Recreate picker
              // URLs when a candidate is selected, never keep revoked blobs.
              const reusable = timeline.segments.every((s) =>
                s.url.startsWith('teslacam:'),
              );
              const hits = response.candidates.map((candidate) => {
                const segment = [...timeline.segments]
                  .reverse()
                  .find((s) => s.startSeconds <= candidate.seconds)!;
                const { file } = segment;
                const box = trackAt(candidate.track, candidate.seconds);
                return {
                  thumbnail: box
                    ? {
                        file,
                        local: candidate.seconds - segment.startSeconds,
                        box,
                      }
                    : undefined,
                  timeline: reusable ? timeline : undefined,
                  id: crossingKey(
                    [file.name, file.size, file.lastModified].join(':'),
                    segment.startSeconds,
                    candidate,
                  ),
                  source,
                  index: i,
                  candidate,
                  clock: clockAt(timeline, candidate.seconds, 'MM/DD HH:mm:ss'),
                  timestamp: clockAt(
                    timeline,
                    candidate.seconds,
                    'YYYY-MM-DD HH:mm:ss.SSS',
                  ),
                };
              });
              // A previously cached scan can have a different ordering.
              hits.sort((a, b) => compareCandidates(a.candidate, b.candidate));
              result = {
                hits,
                cached: response.cached,
                provider: response.provider,
                steering: response.steering,
              };
            }
          } finally {
            timeline.dispose();
          }
        } catch (e) {
          result = {
            hits: [],
            error: e instanceof Error ? e.message : String(e),
          };
        }
        if (signal.aborted) return;
        finished.current.set(i, result);
        setResults(new Map(finished.current));
      }
    }
    void scan();
    return () => {
      controller.abort();
      off();
      api.stopLaneScan();
    };
  }, [clips, items, running]);
  const hits = useMemo(() => {
    const distinct = new Map<string, LaneHit>();
    for (const { hits } of results.values()) {
      for (const hit of hits) {
        if (!distinct.has(hit.id)) distinct.set(hit.id, hit);
      }
    }
    const list = [...distinct.values()];
    if (feedback.length)
      return list.sort(
        (a, b) =>
          reviewRank(a.candidate) - reviewRank(b.candidate) ||
          Number(a.candidate.basis !== 'line') -
            Number(b.candidate.basis !== 'line') ||
          reviewScore(b.candidate, feedback) -
            reviewScore(a.candidate, feedback) ||
          a.index - b.index,
      );
    return list.sort(
      (a, b) =>
        compareCandidates(a.candidate, b.candidate) || a.index - b.index,
    );
  }, [results, feedback]);
  const failed = [...results.values()].filter((r) => r.error).length;
  const suspect = useMemo(
    () =>
      hits
        .filter((h) => priorityReview(h.candidate))
        .sort(
          (a, b) =>
            reviewScore(b.candidate, feedback) -
              reviewScore(a.candidate, feedback) || a.index - b.index,
        ),
    [hits, feedback],
  );
  const extra = useMemo(
    () =>
      hits
        .filter(
          (h) =>
            !priorityReview(h.candidate) && supplementalReview(h.candidate),
        )
        .sort(
          (a, b) =>
            a.index - b.index || b.candidate.seconds - a.candidate.seconds,
        ),
    [hits],
  );
  const date = dayjs().format('YYYY-MM-DD');
  const today = useMemo(
    () =>
      hits
        .filter((h) => h.timestamp.startsWith(date))
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    [hits, date],
  );
  return {
    cached: [...results.values()].filter((r) => r.cached).length,
    steering: [...results.values()].filter((r) => r.steering).length,
    provider: [...results.values()].reverse().find((r) => r.provider)?.provider,
    available,
    running,
    toggle,
    results,
    failed,
    short: [...results.values()].filter((r) => r.short).length,
    hits,
    queues: { ai: hits, suspect, extra, today },
    percent: Math.min(
      100,
      Math.floor(
        (100 * (results.size + (running ? progress : 0))) / clips.length,
      ),
    ),
  };
}
