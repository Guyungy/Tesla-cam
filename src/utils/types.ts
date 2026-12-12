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
  /** Directory identity within a single library import. */
  id: string;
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

export type CamFootage = {
  /** Aborted when the viewer releases this load, including its background scans. */
  signal?: AbortSignal;
  segments: CamSegment[];
  duration: number;
  urls: string[];
  /** Pre-parsed SEI metadata for the entire footage, indexed by seconds offset */
  seiData?: SEIDataPoint[];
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
