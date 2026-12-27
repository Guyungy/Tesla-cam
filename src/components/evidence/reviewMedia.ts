import type { EvidenceTimeline } from '../../utils/evidenceTimeline';

type Segment = Pick<EvidenceTimeline['segments'][number], 'url' | 'file'>;

/** The review and the full-clip dialog take turns reading the same files.
 * Keep at most two original segments, only for the currently selected car. */
export class ReviewMedia {
  private urls = new Map<string, string>();
  private loading = new Map<string, Promise<string | undefined>>();
  private controller = new AbortController();

  source(segment: Segment) {
    return this.urls.get(segment.url) ?? segment.url;
  }

  async prepare({ url, file }: Segment) {
    const existing = this.urls.get(url) ?? this.loading.get(url);
    if (existing) return existing;
    if (
      !url.startsWith('teslacam:') ||
      !file.size ||
      file.size > 96 * 1024 * 1024 ||
      this.urls.size + this.loading.size >= 2
    )
      return;
    const { signal } = this.controller;
    const read = async () => {
      const response = await fetch(url, { signal });
      if (
        !response.ok ||
        Number(response.headers.get('Content-Length')) !== file.size
      ) {
        await response.body?.cancel();
        return;
      }
      const blob = await response.blob();
      if (signal.aborted || blob.size !== file.size) return;
      const local = URL.createObjectURL(blob);
      this.urls.set(url, local);
      return local;
    };
    const task = read()
      .catch(() => undefined)
      .finally(() => {
        if (!signal.aborted) this.loading.delete(url);
      });
    this.loading.set(url, task);
    return task;
  }

  dispose() {
    this.controller.abort();
    this.controller = new AbortController();
    this.loading.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}
