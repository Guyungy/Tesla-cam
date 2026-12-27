import dayjs from 'dayjs';

import type { EvidenceExportRequest } from '../../../electron/evidenceTypes';
import type { LaneRequest, PickedVehicle } from '../../../electron/laneTypes';
import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { parseTime } from '../../utils/parseTime';
import { sourcePathFor } from '../../utils/teslaFile';
import type { CamClip } from '../../utils/types';
import type { Feedback } from './reviewRank';

export type Edit = {
  anchor?: number;
  auto?: boolean;
  from: number;
  to: number;
  shots: [number, number, number];
};
export type ReviewStatus = 'pending' | 'flagged' | 'skipped' | 'exported';
export type Review = {
  status: ReviewStatus;
  signal?: string;
  feedback?: Feedback;
  edit?: Edit;
  source?: string;
  pick?: {
    clipKey: string;
    stamp: string;
    file: string;
    local: number;
    vehicle: PickedVehicle;
  };
};
export function candidateStatus(
  reviews: Record<string, Review>,
  hit: { id: string; source: string },
): ReviewStatus {
  const entry = reviews[hit.id];
  if (!entry || (entry.source && entry.source !== hit.source)) return 'pending';
  return entry.status;
}
export function scanRequest(timeline: EvidenceTimeline): LaneRequest {
  return {
    savedSeconds: timeline.savedSeconds,
    segments: timeline.segments.map((s) => ({
      path: sourcePathFor(s.file) ?? '',
      startSeconds: s.startSeconds,
      duration: s.duration,
    })),
  };
}
export const signals = [
  '待核对',
  '未见转向灯闪烁',
  '疑似打灯较晚',
  '可见转向灯闪烁',
  '无法判断',
];

export function reviewKey(clip: CamClip) {
  const last = clip.videos.filter((v) => v.name.endsWith('-front.mp4')).at(-1);
  return [
    clip.name,
    clip.event?.timestamp,
    last?.name,
    last?.size,
    last?.lastModified,
  ].join('|');
}

export function timelineKey(timeline: EvidenceTimeline) {
  return timeline.segments
    .map(({ file }) => [file.name, file.size, file.lastModified].join(':'))
    .join('|');
}

export function clockAt(
  timeline: EvidenceTimeline,
  seconds: number,
  format = 'HH:mm:ss.SSS',
) {
  const segment =
    [...timeline.segments].reverse().find((s) => s.startSeconds <= seconds) ??
    timeline.segments[0];
  return dayjs(parseTime(segment.name))
    .add(Math.floor((seconds - segment.startSeconds) * 1000 + 1e-6), 'ms')
    .format(format);
}

export function markCrossing(
  seconds: number,
  start: number,
  end: number,
): Edit {
  return {
    from: Math.max(start, seconds - 8),
    to: Math.min(end, seconds + 5),
    shots: [
      Math.max(start, seconds - 2),
      seconds,
      Math.min(end - 0.001, seconds + 2),
    ],
  };
}

export function validationError(
  edit: Edit,
  timeline: EvidenceTimeline,
  zh: boolean,
) {
  const {
    from,
    to,
    shots: [a, b, c],
  } = edit;
  if (
    !(
      0 <= from &&
      from <= a &&
      a < b &&
      b < c &&
      (edit.anchor === undefined ||
        (a < edit.anchor &&
          edit.anchor < c &&
          Math.abs(edit.anchor - b) <= 0.25001)) &&
      c < to &&
      to <= timeline.duration + 1e-6
    )
  )
    return zh
      ? '请保证前、中、后三帧依次位于视频范围内'
      : 'Keep three ordered frames inside the video range';
  if (to - from < 5 - 1e-6 || to - from > 60 + 1e-6)
    return zh
      ? '请将视频长度调整到 5–60 秒'
      : 'Select a video length of 5–60 seconds';
}

export function makeRequest(
  timeline: EvidenceTimeline,
  edit: Edit,
  location: string,
  signalReview: string,
): EvidenceExportRequest {
  const problem = validationError(edit, timeline, true);
  if (problem) throw new Error(problem);
  const segments = timeline.segments.flatMap(
    ({ file, startSeconds, duration }) => {
      const from = Math.max(0, edit.from - startSeconds);
      const to = Math.min(duration, edit.to - startSeconds);
      if (to <= from) return [];
      const path = sourcePathFor(file);
      if (!path) throw new Error('请在桌面应用里重新选择原片目录');
      return [{ path, from, to }];
    },
  );
  const [a, b, c] = edit.shots;
  return {
    segments,
    shots: [a - edit.from, b - edit.from, c - edit.from],
    timestamp: clockAt(timeline, edit.anchor ?? b, 'YYYY-MM-DD_HH-mm-ss'),
    location: location.slice(0, 160),
    signalReview,
  };
}
