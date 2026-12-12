import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import type { SourceSnapshot } from './safeTrash.js';

const CLIP_DIRS = ['RecentClips', 'SavedClips', 'SentryClips'];

async function isDirectory(dir: string) {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

export async function teslaRootFor(
  volume: string,
): Promise<string | undefined> {
  if (!(await isDirectory(volume))) return;
  const cam = path.join(volume, 'TeslaCam');
  if (await isDirectory(cam)) return cam;
  for (const name of CLIP_DIRS) {
    if (await isDirectory(path.join(volume, name))) return volume;
  }
}

export async function detectTeslacams(): Promise<string[]> {
  let volumes: string[];
  if (process.platform === 'win32') {
    volumes = Array.from(
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      (letter) => letter + ':\\',
    );
  } else if (process.platform === 'linux') {
    const user = process.env.USER;
    const bases = ['/media', '/run/media'];
    if (user && path.basename(user) === user)
      bases.push('/media/' + user, '/run/media/' + user);
    volumes = bases.map((base) => path.join(base, 'TESLADRIVE'));
  } else {
    const names = await readdir('/Volumes').catch(() => []);
    volumes = names.map((name) => path.join('/Volumes', name));
  }
  const roots = await Promise.all(volumes.map(teslaRootFor));
  return roots.filter((root): root is string => !!root);
}

function mimeForName(name: string) {
  if (name === 'thumb.png') return 'image/png';
  if (name === 'event.json') return 'application/json';
  if (name.toLowerCase().endsWith('.mp4')) return 'video/mp4';
}

type DriveEntry = {
  name: string;
  size: number;
  relPath: string;
  absPath: string;
  mime: string;
  snapshot?: SourceSnapshot;
};

export async function listTeslacamFiles(root: string): Promise<DriveEntry[]> {
  const files: DriveEntry[] = [];
  // A volume can itself be the import root. Never descend into unrelated
  // directories or follow links, and only stat files used by the viewer.
  const walk = async (dir: string, depth: number) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const { name } = entry;
      const absPath = path.join(dir, name);
      if (
        entry.isDirectory() &&
        depth < 2 &&
        (depth || CLIP_DIRS.includes(name))
      ) {
        await walk(absPath, depth + 1);
      } else if (depth && entry.isFile()) {
        const mime = mimeForName(name);
        if (!mime) continue;
        files.push({
          name,
          absPath,
          mime,
          size: 0,
          relPath: path.relative(root, absPath).split(path.sep).join('/'),
        });
      }
    }
  };
  await walk(root, 0);
  // Bound outstanding disk operations even on a drive with thousands of files.
  for (let i = 0; i < files.length; i += 8) {
    await Promise.all(
      files.slice(i, i + 8).map(async (file) => {
        try {
          const { size, mtimeMs, ino, dev } = await stat(file.absPath);
          file.size = size;
          file.snapshot = { path: file.absPath, size, mtimeMs, ino, dev };
        } catch {
          file.size = -1;
        }
      }),
    );
  }
  return files.filter((file) => file.size >= 0);
}

/** Only paths in the current drive listings may be streamed. Discovery runs
 * on insertion/removal polls, never on a video range request. */
export class TeslaLibrary {
  private drives = new Map<string, Set<string>>();

  update(roots: string[]) {
    const current = new Set(roots);
    let changed = false;
    for (const root of this.drives.keys()) {
      if (!current.has(root)) {
        this.drives.delete(root);
        changed = true;
      }
    }
    for (const root of current) {
      if (!this.drives.has(root)) {
        this.drives.set(root, new Set());
        changed = true;
      }
    }
    return changed;
  }

  async list(root: string) {
    const paths = this.drives.get(root);
    if (!paths) return [];
    const entries = await listTeslacamFiles(root);
    if (paths !== this.drives.get(root)) return [];
    paths.clear();
    for (const entry of entries) paths.add(entry.absPath);
    return entries;
  }

  async serve(request: Request, rendererOrigin: string) {
    try {
      const url = new URL(request.url);
      const filePath = decodeURIComponent(url.pathname.slice(1));
      if (
        url.host !== 'local' ||
        !Array.from(this.drives.values()).some((files) => files.has(filePath))
      ) {
        return new Response('Not a TeslaCam path', { status: 404 });
      }
      const { size } = await stat(filePath);
      const range = request.headers.get('range');
      const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
      let start = 0;
      let end = size - 1;
      if (match) {
        if (match[1]) {
          start = Number(match[1]);
          if (match[2]) end = Math.min(end, Number(match[2]));
        } else {
          start = Math.max(0, size - Number(match[2]));
        }
      }
      const headers = new Headers({
        'Access-Control-Allow-Origin': rendererOrigin,
        'Content-Type': mimeForName(path.basename(filePath))!,
        'Accept-Ranges': 'bytes',
      });
      if (range !== null && (!match || start > end)) {
        headers.set('Content-Range', 'bytes */' + size);
        return new Response(null, { status: 416, headers });
      }
      headers.set('Content-Length', String(end - start + 1));
      if (match)
        headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
      // Passing a Node stream directly makes undici wrap its async iterator.
      // At EOF its queued close can race Chromium cancelling a seek or a
      // camera switch. The Web adapter owns cancellation and file cleanup.
      const body =
        size && request.method !== 'HEAD'
          ? Readable.toWeb(createReadStream(filePath, { start, end }), {
              strategy: { highWaterMark: 1 },
            })
          : null;
      // Node and DOM declarations disagree on the optional EOF value.
      return new Response(body as ReadableStream<Uint8Array> | null, {
        status: match ? 206 : 200,
        headers,
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  }
}
