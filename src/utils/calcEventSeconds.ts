import dayjs from 'dayjs';

import { parseTime } from './parseTime';
import type { CamClip, CamFootage } from './types';

/** Tesla writes the directory a few seconds after the actual button press. */
export function manualSaveTime(clip: CamClip) {
  if (clip.saveType !== 'manual') return;
  const stamp = parseTime(clip.event?.timestamp);
  const time = dayjs(stamp);
  if (time.isValid() && time.format('YYYY-MM-DD HH:mm:ss') === stamp) {
    return time;
  }
}

/** 计算事件时间 */
export function calcEventSeconds(clip: CamClip, footage: CamFootage) {
  if (!clip.event?.timestamp) {
    return;
  }

  if (clip.saveType === 'manual') {
    const saved = manualSaveTime(clip);
    if (!saved) return;
    // File clocks have whole-second precision. Match the segment first so
    // rounding and gaps between files don't accumulate over a long clip.
    for (let i = footage.segments.length - 1; i >= 0; i--) {
      const segment = footage.segments[i];
      const offset = saved.diff(parseTime(segment.name), 'second');
      if (!Number.isFinite(offset) || offset < 0) continue;
      const tolerance = i === footage.segments.length - 1 ? 1 : 0;
      if (offset > segment.duration + tolerance) return;
      return Math.min(footage.duration, segment.startSeconds + offset);
    }
    return;
  }

  const eventTimeStr = parseTime(clip.event.timestamp);
  const eventTime = dayjs(eventTimeStr);
  // Unparseable timestamp (missing / numeric epoch / malformed) — no event
  // mark, and do not let an invalid date produce a bogus seek target.
  if (!eventTime.isValid()) {
    return;
  }

  let eventSeconds = 0;
  for (let i = footage.segments.length - 1; i >= 0; i--) {
    const segment = footage.segments[i];
    const segmentTimeStr = parseTime(segment.name);
    if (eventTime.isAfter(segmentTimeStr)) {
      const segmentSeconds = eventTime.diff(segmentTimeStr, 'second');
      eventSeconds = segment.startSeconds + segmentSeconds;
      break;
    }
  }

  // 标记点按情况提前一点
  if (clip.saveType === 'aeb') {
    eventSeconds -= 3;
  } else {
    eventSeconds -= 5;
  }

  // Clamp to valid range
  eventSeconds = Math.max(0, eventSeconds);

  if (eventSeconds > footage.duration) {
    return;
  }

  return eventSeconds;
}
