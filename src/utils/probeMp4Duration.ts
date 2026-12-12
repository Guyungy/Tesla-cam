/**
 * Probe MP4 duration by parsing the moov/mvhd atom.
 * Avoids creating <video> elements (much faster for bulk clip loading).
 */

import type { FileLike } from './types';

// Read adjacent box headers together. A normal MP4 needs one window at
// the start and, for trailing moov, one more after skipping the mdat.
const WINDOW_SIZE = 4096;

export async function probeMp4DurationFromFile(
  file: FileLike,
  signal?: AbortSignal,
): Promise<number> {
  let pos = 0;
  let end = file.size;
  let inMoov = false;
  let base = 0;
  let view = new DataView(new ArrayBuffer(0));
  try {
    // Bound the work for damaged files containing endless tiny boxes.
    for (let boxes = 0; boxes < 256 && pos + 8 <= end; boxes++) {
      if (signal?.aborted) return 0;
      // Largest prefix needed: extended header + version 1 mvhd fields.
      const required = Math.min(48, end - pos);
      if (pos + required > base + view.byteLength) {
        base = pos;
        view = new DataView(
          await file.slice(pos, Math.min(pos + WINDOW_SIZE, end)).arrayBuffer(),
        );
        if (view.byteLength < required) break;
      }
      const offset = pos - base;
      let size = view.getUint32(offset);
      const type = view.getUint32(offset + 4);
      const header = size === 1 ? 16 : 8;
      if (size === 1) size = Number(view.getBigUint64(offset + 8));
      else if (size === 0) size = end - pos;
      if (size < header || size > end - pos) break;

      if (!inMoov && type === 0x6d6f6f76) {
        // moov
        inMoov = true;
        end = pos + size;
        pos += header;
        continue;
      }
      if (inMoov && type === 0x6d766864) {
        // mvhd
        const body = offset + header;
        const version = view.getUint8(body);
        if (version > 1 || size - header < (version ? 32 : 20)) break;
        const scaleAt = body + (version ? 20 : 12);
        const scale = view.getUint32(scaleAt);
        const ticks = version
          ? Number(view.getBigUint64(scaleAt + 4))
          : view.getUint32(scaleAt + 4);
        // All bits set denotes an unknown duration.
        if (
          !scale ||
          !Number.isSafeInteger(ticks) ||
          (!version && ticks === 0xffffffff)
        )
          break;
        return ticks / scale;
      }
      pos += size;
    }
  } catch {
    /* Leave unreadable or unsupported files to the metadata fallback. */
  }
  return 0;
}

/**
 * Probe duration from a browser/object URL via lightweight <video> metadata load.
 * Used as fallback when box parsing fails.
 */
export function probeDurationFromUrl(
  url: string,
  timeoutMs = 8000,
  signal?: AbortSignal,
): Promise<number> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(0);
    const video = document.createElement('video');
    video.preload = 'metadata';
    let settled = false;
    const done = (value: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      video.removeAttribute('src');
      video.load();
      resolve(value);
    };
    const stop = () => done(0);
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    video.addEventListener('loadedmetadata', () =>
      done(Number.isFinite(video.duration) ? video.duration : 0),
    );
    video.addEventListener('error', stop);
    video.src = url;
  });
}
