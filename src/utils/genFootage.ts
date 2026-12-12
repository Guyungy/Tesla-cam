import { isCameraVideo } from './clipIdentity';
import {
  probeDurationFromUrl,
  probeMp4DurationFromFile,
} from './probeMp4Duration';
import { footageCacheKey, readCachedSei, writeCachedSei } from './seiCache';
import type { SeiWorkerResponse } from './seiWorker';
import { isTeslaFile, mediaUrlFor } from './teslaFile';
import type {
  CamClip,
  CamFootage,
  CamName,
  CamSegment,
  FileLike,
  SEIDataPoint,
} from './types';

const CONCURRENCY = 6;

async function runPool<T>(
  items: T[],
  limit: number,
  worker: (item: T, runner: number) => Promise<void>,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  let next = 0;
  let done = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async (_, runner) => {
      while (next < items.length && !signal?.aborted) {
        await worker(items[next++], runner);
        if (!signal?.aborted) onProgress?.(++done, items.length);
      }
    },
  );
  await Promise.all(runners);
}

function resolveCamName(fileName: string): CamName | undefined {
  if (!isCameraVideo(fileName)) return undefined;
  const restName = fileName.slice(20).toLowerCase();
  if (restName.startsWith('front')) return 'front';
  if (restName.startsWith('back')) return 'back';
  if (restName.startsWith('left_repeater')) return 'left';
  if (restName.startsWith('right_repeater')) return 'right';
  if (restName.startsWith('left_pillar')) return 'left_pillar';
  if (restName.startsWith('right_pillar')) return 'right_pillar';
  return undefined;
}

/**
 * Generate footage data from a list of video files.
 * Uses MP4 box probing (parallel) instead of per-file <video> metadata loads.
 */
export async function genFootage(
  files: FileLike[],
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal,
): Promise<CamFootage> {
  const urls: string[] = [];
  try {
    const map: Record<string, CamSegment> = {};

    // Create media URLs synchronously (cheap); probe durations in parallel.
    type Job = {
      file: FileLike;
      camName: CamName;
      segName: string;
      fileURL: string;
    };
    const jobs: Job[] = [];

    for (const file of files) {
      const camName = resolveCamName(file.name);
      if (!camName) continue;
      const segName = file.name.slice(0, 19);
      if (!map[segName]) {
        map[segName] = { name: segName, duration: 0, startSeconds: 0 };
      }
      // Path-backed files stream via teslacam://; picker files get a blob URL.
      const fileURL = mediaUrlFor(file);
      urls.push(fileURL);
      map[segName][camName] = fileURL;
      jobs.push({ file, camName, segName, fileURL });
    }

    await runPool(
      jobs,
      CONCURRENCY,
      async (job) => {
        let duration = await probeMp4DurationFromFile(job.file, signal);
        if (!(duration > 0)) {
          duration = await probeDurationFromUrl(job.fileURL, undefined, signal);
        }
        if (duration > 0) {
          const seg = map[job.segName];
          if (!seg.duration || duration > seg.duration) {
            seg.duration = duration;
          }
        }
      },
      signal,
      onProgress,
    );

    // Fallback duration for segments that still have 0 (use 60s like Python path)
    for (const seg of Object.values(map)) {
      if (!(seg.duration > 0)) seg.duration = 60;
    }

    const segments = Object.values(map);
    segments.sort((a, b) => a.name.localeCompare(b.name));

    let duration = 0;
    segments.forEach((i) => {
      i.startSeconds = duration;
      duration += i.duration;
    });

    return { segments, duration, urls, signal };
  } catch (error) {
    for (const url of urls)
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    throw error;
  }
}

/** Extract one segment's SEI on a dedicated worker (off the main thread). */
function extractSegmentSEIViaWorker(
  worker: Worker,
  file: FileLike,
  startSeconds: number,
  duration: number,
  signal?: AbortSignal,
): Promise<SEIDataPoint[]> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      resolve([]);
    };
    const onError = (event: ErrorEvent) => {
      cleanup();
      reject(new Error(event.message));
    };
    const onMessage = (event: MessageEvent<SeiWorkerResponse>) => {
      cleanup();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.points ?? []);
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
    const source = isTeslaFile(file)
      ? {
          name: file.name,
          size: file.size,
          mime: file.type,
          relPath: file.webkitRelativePath,
          absPath: file.path,
        }
      : file;
    try {
      worker.postMessage({ file: source, startSeconds, duration });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

/**
 * Extract SEI metadata from front camera files asynchronously.
 * Runs in Web Workers so multi-GB scans never block the UI thread;
 * falls back to in-thread parsing when workers are unavailable.
 */
export async function extractFootageSEI(
  files: FileLike[],
  footage: CamFootage,
): Promise<SEIDataPoint[] | undefined> {
  const frontFiles: Record<string, FileLike> = {};
  for (const file of files) {
    const name = file.name.slice(0, 19);
    const restName = file.name.slice(20).toLowerCase();
    if (restName.startsWith('front')) {
      frontFiles[name] = file;
    }
  }

  const allDataPoints: SEIDataPoint[] = [];

  // Process front segments with limited concurrency to keep memory bounded.
  const frontJobs = footage.segments
    .map((seg) => ({ seg, file: frontFiles[seg.name] }))
    .filter(
      (j): j is { seg: (typeof footage.segments)[0]; file: FileLike } =>
        !!j.file,
    );

  const { signal } = footage;
  if (!frontJobs.length || signal?.aborted) return;

  // Each runner owns its worker, so a slow segment cannot accumulate a
  // backlog behind it while the other worker sits idle.
  const workers: (Worker | undefined)[] = [];
  try {
    for (let i = 0; i < Math.min(2, frontJobs.length); i++) {
      try {
        workers.push(
          new Worker(new URL('./seiWorker.ts', import.meta.url), {
            type: 'module',
          }),
        );
      } catch {
        break;
      }
    }
    await runPool(
      frontJobs,
      2,
      async ({ seg, file }, runner) => {
        const worker = workers[runner];
        if (worker) {
          try {
            const points = await extractSegmentSEIViaWorker(
              worker,
              file,
              seg.startSeconds,
              seg.duration,
              signal,
            );
            allDataPoints.push(...points);
            return;
          } catch (error) {
            worker.terminate();
            workers[runner] = undefined;
            console.warn('SEI worker failed, retrying in renderer:', error);
          }
        }
        try {
          const { extractSEIFromFile, convertToDataPoints } =
            await import('./parseSEI');
          const raw = await extractSEIFromFile(file, signal);
          if (raw.length)
            allDataPoints.push(
              ...convertToDataPoints(raw, seg.startSeconds, seg.duration),
            );
        } catch (error) {
          console.warn('SEI extraction failed for segment', seg.name, error);
        }
      },
      signal,
    );
  } finally {
    workers.forEach((worker) => worker?.terminate());
  }

  if (signal?.aborted) return;
  allDataPoints.sort((a, b) => a.offsetSeconds - b.offsetSeconds);
  return allDataPoints.length > 0 ? allDataPoints : undefined;
}

/**
 * Extract a clip's SEI series, reusing the cache when these exact files have
 * already been decoded. Extraction is deterministic for a given set of files,
 * so a hit is always equivalent to a fresh parse — it just skips the NAL walk.
 */
export async function loadFootageSEI(
  clip: CamClip,
  footage: CamFootage,
): Promise<SEIDataPoint[] | undefined> {
  const key = footageCacheKey(clip);
  const cached = await readCachedSei(key);
  if (cached) return cached;

  const extracted = await extractFootageSEI(clip.videos, footage);
  if (extracted && extracted.length > 0) writeCachedSei(key, extracted);
  return extracted;
}

export function revokeFootage(footage?: CamFootage) {
  footage?.urls.forEach((url) => {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  });
}
