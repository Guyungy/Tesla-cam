import type { FileLike } from './types';

export const TESLACAM_SCHEME = 'teslacam';

export type TeslaDrive = { root: string; label: string };

/** An entry from the main process's directory walk of a tesla root. */
export type TeslaFileEntry = {
  name: string;
  size: number;
  lastModified?: number;
  relPath: string;
  absPath: string;
  mime: string;
};

/** teslacam://local/<encodeURIComponent(absolutePath)> */
export function teslacamUrl(absPath: string): string {
  return `${TESLACAM_SCHEME}://local/${encodeURIComponent(absPath)}`;
}

/**
 * A path-backed file on a detected TeslaCam drive, exposed to the pipeline as
 * a `FileLike` so genClips / genFootage / the SEI parser treat it exactly like
 * a picker `File`. Byte reads go through the `teslacam://` protocol (range
 * requests), so GB-scale footage is never loaded into memory.
 */
export class TeslaFile implements FileLike {
  name: string;
  size: number;
  lastModified?: number;
  type: string;
  webkitRelativePath: string;
  /** Absolute path on disk (used by delete + compose export). */
  path: string;
  /** teslacam:// URL used as the <video> src and for range reads. */
  url: string;

  constructor(entry: TeslaFileEntry) {
    this.name = entry.name;
    this.size = entry.size;
    this.lastModified = entry.lastModified;
    this.type = entry.mime;
    this.webkitRelativePath = entry.relPath;
    this.path = entry.absPath;
    this.url = teslacamUrl(entry.absPath);
  }

  slice(
    start?: number,
    end?: number,
  ): { arrayBuffer: () => Promise<ArrayBuffer> } {
    const s = Math.max(0, start ?? 0);
    const e = Math.min(this.size, end ?? this.size);
    return { arrayBuffer: () => fetchRange(this.url, s, Math.max(s, e - 1)) };
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return fetchRange(this.url, 0, Math.max(0, this.size - 1));
  }

  async text(): Promise<string> {
    const buf = await this.arrayBuffer();
    return new TextDecoder().decode(buf);
  }
}

/** Whether a file is a path-backed TeslaFile rather than a picker File. */
export function isTeslaFile(f: FileLike): f is TeslaFile {
  return (
    (f as TeslaFile).url !== undefined && (f as TeslaFile).path !== undefined
  );
}

/** Absolute disk path for a file (TeslaFile carries it; picker Files need the
 *  main process to resolve them), or undefined when unavailable. */
export function sourcePathFor(f: FileLike): string | undefined {
  if (isTeslaFile(f)) return f.path;
  const legacy = (f as File & { path?: string }).path;
  if (legacy) return legacy;
  try {
    return window.electronAPI?.getPathForFile(f as File) || undefined;
  } catch {
    return undefined;
  }
}

/** The teslacam:// URL to feed <video> / poster extraction, else a blob URL. */
export function mediaUrlFor(f: FileLike): string {
  if (isTeslaFile(f)) return f.url;
  return URL.createObjectURL(f as File);
}

async function fetchRange(
  url: string,
  start: number,
  end: number,
): Promise<ArrayBuffer> {
  const res = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}` },
  });
  if (!res.ok) {
    throw new Error(`Failed to read ${url} (HTTP ${res.status})`);
  }
  return res.arrayBuffer();
}

/** Detect connected TeslaCam drives via the main process. */
export async function detectTeslacamDrives(): Promise<TeslaDrive[]> {
  return (await window.electronAPI?.detectTeslacamDrives?.()) ?? [];
}

/** List every file under a tesla root and wrap it as a TeslaFile. */
export async function loadTeslacamFiles(root: string): Promise<TeslaFile[]> {
  const entries = (await window.electronAPI?.listTeslacamFiles?.(root)) ?? [];
  return entries.map((e) => new TeslaFile(e));
}
