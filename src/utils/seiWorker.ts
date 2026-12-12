/**
 * Web Worker: extract Tesla SEI telemetry from a dashcam MP4 off the main
 * thread. One message per file; replies with converted datapoints.
 */
import { convertToDataPoints, extractSEIFromFile } from './parseSEI';
import { TeslaFile, type TeslaFileEntry } from './teslaFile';
import type { SEIDataPoint } from './types';

export type SeiWorkerRequest = {
  file: File | TeslaFileEntry;
  startSeconds: number;
  duration: number;
};

export type SeiWorkerResponse = {
  points?: SEIDataPoint[];
  error?: string;
};

// The project compiles against the DOM lib; cast to the worker-scope shape.
const workerSelf = self as unknown as {
  postMessage: (msg: SeiWorkerResponse) => void;
  onmessage: ((e: MessageEvent<SeiWorkerRequest>) => void) | null;
};

workerSelf.onmessage = async (e: MessageEvent<SeiWorkerRequest>) => {
  const { file, startSeconds, duration } = e.data;
  try {
    // Structured cloning preserves native Files but drops class methods.
    const source = 'absPath' in file ? new TeslaFile(file) : file;
    const raw = await extractSEIFromFile(source);
    const points =
      raw.length > 0 ? convertToDataPoints(raw, startSeconds, duration) : [];
    workerSelf.postMessage({ points });
  } catch (err) {
    workerSelf.postMessage({ error: String(err) });
  }
};
