export type ClipType = 'recent' | 'saved' | 'sentry';

/**
 * The minimal file surface the pipeline needs. Real `File` objects (from the
 * folder picker / drag-drop) satisfy it structurally; `TeslaFile` implements
 * it for auto-imported paths backed by the `teslacam://` protocol, so the SEI
 * parser, duration probe and clip scan work identically for both.
 */
export type FileLike = {
  name: string;
  size: number;
  type: string;
  webkitRelativePath?: string;
  lastModified?: number;
  /** Byte-range read (the SEI parser / duration probe use these only). */
  slice: (
    start?: number,
    end?: number,
  ) => {
    arrayBuffer: () => Promise<ArrayBuffer>;
  };
  arrayBuffer: () => Promise<ArrayBuffer>;
  text: () => Promise<string>;
};

export type CamClip = {
  /** Source-directory identity; never use the display name as an identifier. */
  id?: string;
  /** Explicitly recognized files owned by this clip, including sidecars. */
  sourceFiles?: FileLike[];
  eventFile?: FileLike;
  name: string;
  type?: ClipType;
  saveType?: 'aeb' | 'manual';
  thumb?: FileLike;
  event?: CamClipEvent;
  videos: FileLike[];
  sourcePaths?: string[];
};

export type CamClipEvent = {
  timestamp: string;
  city: string;
  street?: string;
  est_lat: string;
  est_lon: string;
  reason: string;
  camera: string;
};

/** All 6 Tesla camera positions (4 original + 2 B-pillar) */
export type CamName =
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'left_pillar'
  | 'right_pillar';

/** Layout modes for the viewer */
export type ViewType =
  | 'grid6' // 6-camera grid (3x2): all cameras
  | 'grid4' // 4-camera grid (2x2): front, back, left, right (new layout)
  | 'grid4old' // 4-camera grid (legacy): front top-wide, 3 bottom
  | 'front' // Single camera fullscreen
  | 'back'
  | 'left'
  | 'right'
  | 'left_pillar'
  | 'right_pillar';

/**
 * Video codec of a clip's camera streams, read from the MP4 sample description.
 * `unknown` means the container could not be read, not that it is exotic.
 */
export type VideoCodec = 'h264' | 'h265' | 'unknown';

export type CamFootage = {
  /** Aborted when the viewer releases this load, including its background scans. */
  signal?: AbortSignal;
  segments: CamSegment[];
  duration: number;
  urls: string[];
  /** Pre-parsed SEI metadata for the entire footage, indexed by seconds offset */
  seiData?: SEIDataPoint[];
  /**
   * Probed video codec. Only filled in when SEI extraction came up empty, so the
   * UI can say "this clip is H.265" instead of silently showing a blank dashboard.
   */
  codec?: VideoCodec;
};

export type CamSegment = {
  name: string;
  duration: number;
  startSeconds: number; // 方便进度相关计算
} & {
  [T in CamName]?: string;
};

export type PlayerState = {
  index?: number;
  currentTime?: number;
  ended?: boolean;
};

export type CameraZoom = {
  scale: number;
  /** Normalized horizontal offset (-0.5..0.5 * (scale - 1)) relative to cell width */
  panX: number;
  /** Normalized vertical offset (-0.5..0.5 * (scale - 1)) relative to cell height */
  panY: number;
};

export const IDENTITY_ZOOM: CameraZoom = { scale: 1, panX: 0, panY: 0 };

export type SeekInfo = {
  index: number;
  seconds: number;
};

// ── SEI Metadata Types (Tesla Software 2025.44.25.11+) ──────────────

/** Gear state */
export type GearState = 'P' | 'R' | 'N' | 'D' | 'UNKNOWN';

/** Autopilot / FSD engagement status */
export type APStatus = 'OFF' | 'STANDBY' | 'AP' | 'FSD' | 'UNKNOWN';

/** A single point of driving telemetry extracted from SEI NAL units */
export type SEIDataPoint = {
  /** Absolute seconds from the start of the entire footage */
  offsetSeconds: number;
  /** Speed in km/h */
  speedKph: number;
  /** Current gear */
  gear: GearState;
  /** Steering wheel angle in degrees (negative = left, positive = right) */
  steeringAngleDeg: number;
  /** Brake pedal percentage (0-100) */
  brakePct: number;
  /** Throttle pedal percentage (0-100) */
  throttlePct: number;
  /** Autopilot status */
  apStatus: APStatus;
  /** GPS latitude */
  latitude: number;
  /** GPS longitude */
  longitude: number;
};
