import { isCameraVideo, normalizedSourcePath } from './clipIdentity';
import { parseClipType, parseSaveType } from './parseFileType';
import { readEvent } from './readEvent';
import { sourcePathFor } from './teslaFile';
import type { CamClip, FileLike } from './types';

let importId = 0;

export async function genClips(
  files: FileList | FileLike[],
): Promise<CamClip[]> {
  const batch = ++importId;
  const groups = new Map<string, CamClip>();
  const events = new Map<CamClip, FileLike>();

  for (const file of files) {
    const isVideo = isCameraVideo(file.name);
    if (!isVideo && file.name !== 'thumb.png' && file.name !== 'event.json')
      continue;
    const paths = (file.webkitRelativePath ?? '').split(/[\\/]/);
    paths.pop();
    const parent = paths.at(-1);
    if (!parent) continue;

    // Saved and Sentry may share a timestamp. Group by directory, and
    // scope caches to this import even when a different drive reuses it.
    const path = sourcePathFor(file);
    const dir = path
      ? normalizedSourcePath(path).replace(/\/[^/]+$/, '')
      : paths.join('/');
    let clip = groups.get(dir);
    if (!clip) {
      clip = {
        id: batch + '/' + dir,
        name: parent,
        type: parent === 'RecentClips' ? 'recent' : parseClipType(paths.at(-2)),
        videos: [],
        sourceFiles: [],
        sourcePaths: [],
      };
      groups.set(dir, clip);
    }
    clip.sourceFiles!.push(file);
    if (path) clip.sourcePaths?.push(path);
    if (isVideo) clip.videos.push(file);
    else if (file.name === 'thumb.png') clip.thumb = file;
    else {
      clip.eventFile = file;
      events.set(clip, file);
    }
  }

  const clips = [...groups.values()].filter((clip) => clip.videos.length);
  for (const clip of clips) {
    clip.videos.sort((a, b) => a.name.localeCompare(b.name));
    clip.sourcePaths = [...new Set(clip.sourcePaths)];
    if (clip.type === 'recent') {
      clip.name = clip.videos[0].name.slice(0, 19);
    }
  }
  // Cap concurrent event reads on removable media. Skip orphan event files.
  const pending = clips.filter((clip) => events.has(clip));
  for (let i = 0; i < pending.length; i += 6) {
    await Promise.all(
      pending.slice(i, i + 6).map(async (clip) => {
        clip.event = await readEvent(events.get(clip)!);
        clip.saveType = parseSaveType(clip.event);
      }),
    );
  }

  // Tesla's fixed-width YYYY-MM-DD_HH-mm-ss names sort chronologically.
  return clips.sort((a, b) => b.name.localeCompare(a.name));
}
