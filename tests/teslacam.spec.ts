import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { TeslaLibrary, teslaRootFor } from '../electron/teslacam';
import {
  calcEventSeconds,
  manualSaveTime,
} from '../src/utils/calcEventSeconds';
import { genClips } from '../src/utils/genClips';
import { parseSaveType } from '../src/utils/parseFileType';
import { parseEvent } from '../src/utils/readEvent';
import { teslacamUrl, TeslaFile } from '../src/utils/teslaFile';
import type { CamClip, CamFootage } from '../src/utils/types';

const stamp = '2026-10-01_11-22-33';
const name = stamp + '-front.mp4';

test('manual save uses the recorded clock and actual segment offsets', () => {
  const clip: CamClip = {
    name: '2026-10-01_11-23-38',
    videos: [],
    saveType: 'manual',
    event: parseEvent({ timestamp: '2026-10-01T11:23:37' }),
  };
  const footage: CamFootage = {
    urls: [],
    duration: 64.6,
    segments: [
      { name: stamp, startSeconds: 0, duration: 60.2 },
      { name: '2026-10-01_11-23-33', startSeconds: 60.2, duration: 4.4 },
    ],
  };
  expect(manualSaveTime(clip)?.format('HH:mm:ss')).toBe('11:23:37');
  expect(calcEventSeconds(clip, footage)).toBeCloseTo(64.2);
  const markAt = (timestamp: string) =>
    calcEventSeconds({ ...clip, event: parseEvent({ timestamp }) }, footage);
  expect(markAt('2026-10-01T11:22:33')).toBe(0);
  expect(markAt('2026-10-01T11:23:33')).toBe(60.2);
  expect(markAt('2026-10-01T11:23:38')).toBe(footage.duration);
  expect(markAt('2026-10-01T11:23:39')).toBeUndefined();
  expect(markAt('2026-10-01T11:22:32')).toBeUndefined();
  expect(markAt('invalid')).toBeUndefined();
  expect(markAt('')).toBeUndefined();
});

test('manual saves include the multifunction button and exclude Sentry', () => {
  const event = {
    timestamp: stamp,
    city: '',
    est_lat: '',
    est_lon: '',
    camera: '',
  };
  for (const reason of [
    'user_interaction_dashcam_icon_tapped',
    'user_interaction_dashcam_launcher_action_tapped',
    'user_interaction_dashcam_multifunction_selected',
  ]) {
    expect(parseSaveType({ ...event, reason })).toBe('manual');
  }
  expect(
    parseSaveType({ ...event, reason: 'sentry_aware_object_detection' }),
  ).toBeUndefined();
});

test('auto-import recognizes individual clip directories at the volume root', async () => {
  const root = test.info().outputPath('volume');
  expect(await teslaRootFor(root)).toBeUndefined();
  await mkdir(path.join(root, 'SentryClips'), { recursive: true });
  expect(await teslaRootFor(root)).toBe(root);
  await mkdir(path.join(root, 'TeslaCam'));
  expect(await teslaRootFor(root)).toBe(path.join(root, 'TeslaCam'));
});

test('drive listing and byte ranges are limited to connected, indexed footage', async () => {
  const root = test.info().outputPath('测试 #1');
  const dir = path.join(root, 'SavedClips', stamp);
  await mkdir(dir, { recursive: true });
  const video = path.join(dir, name);
  await writeFile(video, '0123456789');
  await writeFile(path.join(dir, 'notes.txt'), 'unrelated');
  await mkdir(path.join(root, 'other'));
  const other = path.join(root, 'other', name);
  await writeFile(other, 'unrelated');

  const library = new TeslaLibrary();
  const read = (file: string, range: string) =>
    library.serve(
      new Request(teslacamUrl(file), { headers: { Range: range } }),
      'file://',
    );
  expect(await library.list(root)).toEqual([]);
  expect(library.update([root])).toBe(true);
  expect((await read(video, 'bytes=0-')).status).toBe(404);
  const entries = await library.list(root);
  expect(entries).toEqual([
    {
      name,
      mime: 'video/mp4',
      size: 10,
      snapshot: expect.objectContaining({
        path: video,
        size: 10,
        mtimeMs: expect.any(Number),
      }),
      absPath: video,
      relPath: ['SavedClips', stamp, name].join('/'),
    },
  ]);
  const clips = await genClips(entries.map((entry) => new TeslaFile(entry)));
  expect(clips[0].sourcePaths).toEqual([video]);
  expect(library.update([root])).toBe(false);
  const part = await read(video, 'bytes=1-3');
  expect(part.status).toBe(206);
  expect(part.headers.get('Content-Range')).toBe('bytes 1-3/10');
  expect(await part.text()).toBe('123');
  expect(await (await read(video, 'bytes=-2')).text()).toBe('89');
  expect(await (await read(video, 'bytes=8-100')).text()).toBe('89');
  expect((await read(video, 'bytes=10-')).status).toBe(416);
  expect((await read(other, 'bytes=0-')).status).toBe(404);
  expect(library.update([])).toBe(true);
  expect((await read(video, 'bytes=0-')).status).toBe(404);
});

test('cancelling a media range during the final read never closes it twice', async () => {
  const root = test.info().outputPath('volume');
  const dir = path.join(root, 'RecentClips');
  const video = path.join(dir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(video, '0123456789');
  const library = new TeslaLibrary();
  library.update([root]);
  await library.list(root);

  // Vary the cancellation point across the microtasks between the last
  // chunk and EOF. Electron 40's undici used to throw outside the handler.
  for (let delay = 0; delay < 8; delay++) {
    const response = await library.serve(
      new Request(teslacamUrl(video), { headers: { Range: 'bytes=1-3' } }),
      'file://',
    );
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('123');
    const eof = reader.read();
    for (let i = 0; i < delay; i++) await Promise.resolve();
    await reader.cancel();
    expect((await eof).done).toBe(true);
    await reader.closed;
  }
});

test('equal timestamps in separate folders keep independent videos, events and delete paths', async () => {
  const file = (dir: string, filename: string, content = '') => {
    const rel = dir + filename;
    return Object.assign(
      new File([content], filename, {
        type: filename.endsWith('.mp4') ? 'video/mp4' : '',
      }),
      {
        webkitRelativePath: rel,
        path: 'disk/' + rel,
      },
    );
  };
  const saved = 'SavedClips\\' + stamp + '\\';
  const sentry = 'SentryClips/' + stamp + '/';
  const files = [
    file(saved, name),
    file(
      saved,
      'event.json',
      JSON.stringify({ reason: 'vehicle_auto_emergency_braking' }),
    ),
    file(saved, 'notes.txt'),
    file(sentry, name),
    file(sentry, 'event.json', JSON.stringify({ city: 'Shanghai' })),
    file('RecentClips/', '2026-10-01_11-23-33-back.mp4'),
    file('RecentClips/', name),
  ];
  const clips = await genClips(files);
  expect(clips.map((clip) => clip.name)).toEqual([stamp, stamp, stamp]);
  expect(new Set(clips.map((clip) => clip.id)).size).toBe(3);
  expect(clips[0].saveType).toBe('aeb');
  expect(clips[0].sourcePaths).toEqual([files[0].path, files[1].path]);
  expect(clips[1].event?.city).toBe('Shanghai');
  expect(clips[1].sourcePaths).toEqual([files[3].path, files[4].path]);
  expect(clips[2].videos).toHaveLength(2);
  expect((await genClips(files))[0].id).not.toBe(clips[0].id);
});
