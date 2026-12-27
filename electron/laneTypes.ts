/** All boxes and points are normalized to the full front-camera frame. */
export type LaneBox = { x: number; y: number; width: number; height: number };
export type LaneVehicle = LaneBox & { confidence: number; label: string };
export type LaneLine = { x: number; y: number }[];
export type LaneFrame = {
  seconds: number;
  steeringAngleDeg?: number;
  speedKmh?: number;
  vehicles: LaneVehicle[];
  lines: LaneLine[];
};
export type TrackPoint = LaneBox & { seconds: number; confidence: number };
export type LaneCrossing = {
  seconds: number;
  direction: 'left' | 'right';
  confidence: number;
  basis: 'line' | 'motion';
  track: TrackPoint[];
};
export type SignalDetails = {
  risk:
    | 'quiet'
    | 'opposite-glint'
    | 'ambiguous'
    | 'hidden'
    | 'bilateral'
    | 'opposite'
    | 'late'
    | 'early'
    | 'flashing';
  leftFlashes: number;
  rightFlashes: number;
  leftVisible: number;
  rightVisible: number;
  weakChanges: number;
  coverage: number;
  firstFlash?: number;
  lastFlash?: number;
};
export type SignalResult = {
  details?: SignalDetails;
  status: 'suspect' | 'flashing' | 'unclear';
  reason: string;
  flashes: number;
  visibleSeconds: number;
};
export type LaneCandidate = LaneCrossing & {
  signal: SignalResult;
  draft?: {
    from: number;
    to: number;
    quality: import('./evidenceQuality.js').QualitySelection;
  };
};
export type LaneRequest = {
  segments: { path: string; startSeconds: number; duration: number }[];
  savedSeconds: number;
};
export type LaneResult =
  | {
      ok: true;
      candidates: LaneCandidate[];
      cached: boolean;
      provider?: 'dml' | 'cpu';
      steering?: boolean;
    }
  | { ok: false; error: string; canceled?: boolean };

/** A user-selected vehicle has no automatic crossing or signalling verdict. */
export type PickedVehicle = {
  seconds: number;
  track: TrackPoint[];
  box: LaneBox;
  leftFlashes: number;
  rightFlashes: number;
  signal: SignalResult;
};
export type VehicleRequest = LaneRequest & {
  seconds: number;
  needFrame?: boolean;
};
export type VehicleResult =
  | { ok: true; vehicles: PickedVehicle[]; still?: ArrayBuffer }
  | { ok: false; error: string };

export type LampRequest = LaneRequest & {
  direction?: 'left' | 'right';
  seconds: number;
  track: TrackPoint[];
};
export type LampTrace = {
  details?: SignalDetails;
  reason?: string;
  leftFlashes: number;
  rightFlashes: number;
  // 0 unavailable, 1 visible, 2 change worth reviewing (including weak ones).
  samples: { seconds: number; left: 0 | 1 | 2; right: 0 | 1 | 2 }[];
};
export type LampResponse =
  | { ok: true; trace: LampTrace }
  | { ok: false; error: string };

export type QualityRequest = LampRequest & { from: number; to: number };
export type QualityResponse =
  | { ok: true; selection: import('./evidenceQuality.js').QualitySelection }
  | { ok: false; error: string };
