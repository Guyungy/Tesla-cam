import dayjs from 'dayjs';

import { manualSaveTime } from './calcEventSeconds';
import { isCameraVideo } from './clipIdentity';
import { parseTime } from './parseTime';
import { probeMp4DurationFromFile } from './probeMp4Duration';
import { mediaUrlFor } from './teslaFile';
import type { CamClip, FileLike } from './types';

type Source = {
  file: FileLike;
  name: string;
  clock: number;
  external: boolean;
};

export type EvidenceTimeline = {
  segments: {
    file: FileLike;
    url: string;
    name: string;
    startSeconds: number;
    duration: number;
  }[];
  savedSeconds: number;
  duration: number;
  hasContinuation: boolean;
  dispose: () => void;
};

// Tesla names files to whole seconds. Consecutive front files can also
// need a fraction of a second to roll over. Never extend frames to fill it.
const MAX_GAP = 1.5;
const MAX_OVERLAP = 1;
const BEFORE = 60;
const AFTER = 10;

function libraryRoot(clip: CamClip) {
  // genClips includes the import ID and the parent directory in clip.id.
  const dir =
    clip.id ?? clip.videos[0]?.webkitRelativePath?.replace(/[/\\][^/\\]+$/, '');
  return dir
    ?.split(/[/\\]/)
    .slice(0, clip.type === 'recent' ? -1 : -2)
    .join('/');
}

function nearbySources(clip: CamClip, items: CamClip[], saved: number) {
  const root = libraryRoot(clip);
  const byName = new Map<string, Source>();
  // Filter by the fixed-width filename before parsing dates on a large drive.
  // Keep one full extra minute plus rollover margin before the review window.
  const first = dayjs.unix(saved - BEFORE - 65).format('YYYY-MM-DD_HH-mm-ss');
  const last = dayjs
    .unix(saved + AFTER + MAX_GAP)
    .format('YYYY-MM-DD_HH-mm-ss');
  // Prefer the selected directory over any copy in RecentClips.
  for (const item of [clip, ...items]) {
    const external = item !== clip;
    if (
      external &&
      ((item.type !== 'saved' && item.type !== 'recent') ||
        libraryRoot(item) !== root)
    )
      continue;
    for (const file of item.videos) {
      if (
        !file.name.toLowerCase().endsWith('-front.mp4') ||
        !isCameraVideo(file.name)
      )
        continue;
      const name = file.name.slice(0, 19);
      if (byName.has(name) || name > last || (external && name < first))
        continue;
      const time = dayjs(parseTime(name));
      const clock = time.unix();
      if (!time.isValid() || time.format('YYYY-MM-DD_HH-mm-ss') !== name)
        continue;
      byName.set(name, { file, name, clock, external });
    }
  }
  return [...byName.values()].sort((a, b) => a.clock - b.clock);
}

/** Return whole front files; UI and export offsets share their measured durations. */
export async function buildEvidenceTimeline(
  clip: CamClip,
  items: CamClip[],
  signal: AbortSignal,
): Promise<EvidenceTimeline> {
  signal.throwIfAborted();
  const saved = manualSaveTime(clip)?.unix();
  if (saved === undefined) throw new Error('未找到有效的手动保存时间');
  const sources = nearbySources(clip, items, saved);
  let index = sources.length - 1;
  while (
    index >= 0 &&
    (sources[index].external || sources[index].clock > saved)
  )
    index--;
  if (index < 0) throw new Error('未找到保存时刻对应的前摄录像');

  async function measure(source: Source) {
    const duration = await probeMp4DurationFromFile(source.file, signal);
    signal.throwIfAborted();
    return { ...source, duration };
  }

  const anchor = await measure(sources[index]);
  if (!anchor.duration) throw new Error('无法读取保存时刻的前摄录像时长');
  const offset = saved - anchor.clock;
  if (offset > anchor.duration + MAX_GAP)
    throw new Error('保存时刻的前摄录像缺失或中断');

  const selected = [anchor];
  let savedSeconds = Math.min(offset, anchor.duration);
  let after = anchor.duration - savedSeconds;
  // Probe only the adjacent files needed for the expanded review window.
  for (let i = index - 1; i >= 0 && savedSeconds < BEFORE; i--) {
    const previous = await measure(sources[i]);
    const gap = selected[0].clock - previous.clock - previous.duration;
    if (!previous.duration || gap < -MAX_OVERLAP || gap > MAX_GAP) break;
    selected.unshift(previous);
    savedSeconds += previous.duration;
  }
  let hasContinuation = false;
  for (let i = index + 1; i < sources.length && after < AFTER; i++) {
    const last = selected[selected.length - 1];
    const gap = sources[i].clock - last.clock - last.duration;
    if (gap < -MAX_OVERLAP || gap > MAX_GAP) break;
    const next = await measure(sources[i]);
    if (!next.duration) break;
    selected.push(next);
    after += next.duration;
    hasContinuation ||= next.external;
  }

  const segments: EvidenceTimeline['segments'] = [];
  let duration = 0;
  const dispose = () => {
    for (const { url } of segments) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    }
  };
  try {
    for (const source of selected) {
      const { name, file } = source;
      segments.push({
        file,
        name,
        url: mediaUrlFor(file),
        startSeconds: duration,
        duration: source.duration,
      });
      duration += source.duration;
    }
    return { segments, savedSeconds, duration, hasContinuation, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
