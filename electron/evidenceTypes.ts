export type EvidenceExportRequest = {
  /** Trims are relative to their original front-camera files, in seconds. */
  segments: { path: string; from: number; to: number }[];
  /** Before, crossing and after, relative to the exported clip. */
  shots: [number, number, number];
  timestamp: string;
  location: string;
  signalReview: string;
};

export type EvidenceExportResult =
  | { ok: true; folder: string }
  | { ok: false; error?: string; canceled?: boolean };
