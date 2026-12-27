/// <reference types="vite/client" />

// Compose export IPC types are shared with the main process — single source
// of truth in electron/composeTypes.ts (type-only, no Node imports).
import type {
  ComposeExportRequest,
  ComposeExportResult,
  ComposeProgressEvent,
} from '../electron/composeTypes';
import type {
  EvidenceExportRequest,
  EvidenceExportResult,
} from '../electron/evidenceTypes';
import type {
  LampRequest,
  LampResponse,
  LaneRequest,
  LaneResult,
  QualityRequest,
  QualityResponse,
  VehicleRequest,
  VehicleResult,
} from '../electron/laneTypes';
import type {
  VisionScanProgress,
  VisionScanRequest,
  VisionScanResult,
} from '../electron/visionTypes';
import type { SEIDataPoint } from './utils/types';

declare global {
  interface Window {
    electronAPI?: {
      minimize: () => void;
      maximize: () => void;
      close: () => void;
      saveFile: (name: string, buffer: ArrayBuffer) => Promise<string | null>;
      showItemInFolder: (path: string) => void;
      getPathForFile: (file: File) => string;
      scanLaneClip: (request: LaneRequest) => Promise<LaneResult>;
      vehiclesAtFrame: (request: VehicleRequest) => Promise<VehicleResult>;
      cancelVehiclePick: () => void;
      lampTrace: (request: LampRequest) => Promise<LampResponse>;
      cancelLampTrace: () => void;
      selectEvidenceFrames: (
        request: QualityRequest,
      ) => Promise<QualityResponse>;
      cancelEvidenceFrames: () => void;
      stopLaneScan: () => void;
      onLaneProgress: (callback: (progress: number) => void) => () => void;
      selectEvidenceDirectory: () => Promise<string | undefined>;
      exportEvidence: (
        request: EvidenceExportRequest,
      ) => Promise<EvidenceExportResult>;
      cancelEvidence: () => void;
      trashFiles: (
        paths: string[],
        clipName: string,
        locale?: string,
      ) => Promise<{
        ok: boolean;
        canceled?: boolean;
        error?: string;
        trashedCount?: number;
        /** Files that could not be removed (partial delete). */
        failedCount?: number;
        /** Compatibility field; safe recycling always returns false. */
        permanent?: boolean;
        removedPaths?: string[];
        failedPaths?: string[];
      }>;
      // SEI telemetry cache — extraction results persisted across restarts
      seiCacheRead: (key: string) => Promise<unknown>;
      seiCacheWrite: (key: string, points: SEIDataPoint[]) => Promise<unknown>;
      seiCacheDelete: (key: string) => Promise<unknown>;
      seiCacheClear: () => Promise<unknown>;

      visionScanStart: (
        payload: VisionScanRequest,
      ) => Promise<VisionScanResult>;
      visionScanCancel: (sessionId: string) => void;
      visionThumbnail: (
        filePath: string,
        seconds: number,
      ) => Promise<string | null>;
      onVisionScanProgress: (
        callback: (data: VisionScanProgress) => void,
      ) => () => void;

      // Auto-detect / auto-import a connected TeslaCam drive
      detectTeslacamDrives: () => Promise<{ root: string; label: string }[]>;
      listTeslacamFiles: (root: string) => Promise<
        {
          name: string;
          size: number;
          relPath: string;
          lastModified?: number;
          absPath: string;
          mime: string;
        }[]
      >;
      onTeslacamChanged: (callback: (roots: string[]) => void) => () => void;

      // Fast compose export
      exportCompose: (
        payload: ComposeExportRequest,
        renderBar?: (offset: number) => Promise<ArrayBuffer>,
      ) => Promise<ComposeExportResult>;
      exportComposeCancel: (sessionId: string) => void;
      onExportComposeProgress?: (
        callback: (data: ComposeProgressEvent) => void,
      ) => () => void;

      // Legacy FFmpeg video export (canvas RGBA)
      exportStart: (opts: {
        sessionId: string;
        fileName: string;
        width: number;
        height: number;
        fps: number;
      }) => Promise<{
        ok: boolean;
        canceled?: boolean;
        filePath?: string;
        error?: string;
      }>;
      exportFrame: (
        sessionId: string,
        frameData: Uint8Array,
      ) => Promise<{
        ok: boolean;
        frameNum?: number;
        error?: string;
      }>;
      exportFinish: (sessionId: string) => Promise<{
        ok: boolean;
        filePath?: string;
        error?: string;
        frameCount?: number;
      }>;
      exportCancel: (sessionId: string) => void;
    };
  }
}

export {};
