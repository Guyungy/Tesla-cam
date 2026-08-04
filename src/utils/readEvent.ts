import type { CamClip, FileLike } from './types';

export async function readEvent(file: FileLike): Promise<CamClip['event']> {
  try {
    return JSON.parse(await file.text());
  } catch {
    return undefined;
  }
}
