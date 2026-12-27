import type { LaneBox } from '../../../electron/laneTypes';

// Expand to the thumbnail aspect ratio in native pixels, keeping both lamps in view.
export function vehicleCrop(
  box: LaneBox,
  w: number,
  h: number,
  rearOnly = false,
) {
  const width = Math.min(
    w,
    h * 1.5,
    Math.max(
      box.width * w * (rearOnly ? 1.12 : 1.34),
      box.height * h * 1.5 * (rearOnly ? 0.84 : 1.24),
    ),
  );
  const height = width / 1.5;
  return {
    width,
    height,
    x: Math.max(
      0,
      Math.min(w - width, (box.x + box.width / 2) * w - width / 2),
    ),
    y: Math.max(
      0,
      Math.min(h - height, (box.y + box.height / 2) * h - height / 2),
    ),
  };
}

type View = {
  canvas: HTMLCanvasElement;
  width: number;
  box?: LaneBox;
  exactCrop?: boolean;
  rearOnly?: boolean;
};

// Each attempt owns its decoder. Never reuse a failed seek or a canceled frame.
async function drawAttempt(
  url: string,
  local: number,
  signal: AbortSignal,
  views: View[],
  timeoutMs: number,
) {
  signal.throwIfAborted();
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  if (url.startsWith('teslacam:')) video.crossOrigin = 'anonymous';
  const events = new AbortController();
  try {
    await new Promise<void>((resolve, reject) => {
      const options = { signal: events.signal };
      signal.addEventListener('abort', () => reject(signal.reason), options);
      video.addEventListener(
        'error',
        () => reject(new Error('Frame decode failed')),
        options,
      );
      // Native decoders may quantize the seek to an adjacent frame time.
      const atFrame = () =>
        !video.seeking &&
        video.readyState >= 2 &&
        Math.abs(video.currentTime - local) <= 0.04;
      const ready = () => {
        if (atFrame()) resolve();
      };
      const timeout = window.setTimeout(() => {
        if (atFrame()) resolve();
        else reject(new Error('Frame timeout'));
      }, timeoutMs);
      events.signal.addEventListener('abort', () => clearTimeout(timeout));
      video.addEventListener(
        'loadedmetadata',
        () => {
          if (local > 0) video.currentTime = local;
        },
        options,
      );
      video.addEventListener('loadeddata', ready, options);
      video.addEventListener('seeked', ready, options);
      video.addEventListener('canplay', ready, options);
      video.addEventListener('timeupdate', ready, options);
      video.src = url;
    });
    signal.throwIfAborted();
    const w = video.videoWidth,
      h = video.videoHeight;
    if (!w || !h) throw new Error('Empty frame');
    for (const { canvas, width, box, rearOnly, exactCrop } of views) {
      const crop =
        box && exactCrop
          ? {
              x: box.x * w,
              y: box.y * h,
              width: box.width * w,
              height: box.height * h,
            }
          : box
            ? vehicleCrop(box, w, h, rearOnly)
            : { x: 0, y: 0, width: w, height: h };
      canvas.width = box ? width : Math.min(w, width);
      canvas.height = Math.round((canvas.width * crop.height) / crop.width);
      const ctx = canvas.getContext('2d');
      if (!ctx || !canvas.width || !canvas.height)
        throw new Error('Empty frame');
      ctx.drawImage(
        video,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    }
  } finally {
    events.abort();
    video.removeAttribute('src');
    video.load();
  }
}

// The three review stills are independent of the single background decoder.
// On a slow drive, let other visible thumbnails pass before retrying a stall.
let thumbnails = Promise.resolve();
export async function drawPictures(
  url: string,
  local: number,
  signal: AbortSignal,
  views: View[],
  background = false,
) {
  const attempt = (timeoutMs: number) => {
    const run = () => drawAttempt(url, local, signal, views, timeoutMs);
    if (!background) return run();
    const task = thumbnails.then(run);
    thumbnails = task.catch(() => {});
    return task;
  };
  try {
    await attempt(background ? 2000 : 4000);
  } catch {
    signal.throwIfAborted();
    await attempt(background ? 4000 : 8000);
  }
}

// Only used for thumbnails. Exports always read the original frame with FFmpeg.
export async function capturePicture(
  url: string,
  local: number,
  signal: AbortSignal,
  box?: LaneBox,
): Promise<string> {
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  await drawPictures(
    url,
    local,
    signal,
    [{ canvas, box, width: box ? 240 : 960 }],
    true,
  );
  signal.throwIfAborted();
  return canvas.toDataURL('image/jpeg', 0.94);
}
