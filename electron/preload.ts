import { contextBridge, ipcRenderer, webUtils } from 'electron';

import type {
  ComposeExportRequest,
  ComposeProgressEvent,
} from './composeTypes.js';
import type { EvidenceExportRequest } from './evidenceTypes.js';
import type {
  LampRequest,
  LaneRequest,
  QualityRequest,
  VehicleRequest,
} from './laneTypes.js';
import type {
  VisionScanProgress,
  VisionScanRequest,
  VisionScanResult,
} from './visionTypes.js';

// Accept only native picker files and paths from main-process drive listings.
const selectedFiles = new Map<string, string>();
function getSelectedPath(file: File): string {
  const resolved = webUtils.getPathForFile(file);
  if (resolved) {
    const version = `${file.size}:${file.lastModified}`;
    if (selectedFiles.get(resolved) !== version) {
      selectedFiles.set(resolved, version);
      ipcRenderer.send('authorize-source-file', {
        path: resolved,
        size: file.size,
        lastModified: file.lastModified,
      });
    }
  }
  return resolved;
}

contextBridge.exposeInMainWorld('electronAPI', {
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close: () => ipcRenderer.send('window-close'),

  // File save (screenshots, CSV, etc.)
  saveFile: (name: string, buffer: ArrayBuffer) =>
    ipcRenderer.invoke('save-file', { name, buffer }),
  showItemInFolder: (path: string) =>
    ipcRenderer.invoke('show-item-in-folder', path),
  getPathForFile: getSelectedPath,
  vehiclesAtFrame: (request: VehicleRequest) =>
    ipcRenderer.invoke('vehicle-pick', request),
  cancelVehiclePick: () => ipcRenderer.send('vehicle-cancel'),
  lampTrace: (request: LampRequest) =>
    ipcRenderer.invoke('lamp-trace', request),
  cancelLampTrace: () => ipcRenderer.send('lamp-cancel'),
  selectEvidenceFrames: (request: QualityRequest) =>
    ipcRenderer.invoke('quality-frames', request),
  cancelEvidenceFrames: () => ipcRenderer.send('quality-cancel'),
  scanLaneClip: (request: LaneRequest) =>
    ipcRenderer.invoke('lane-scan', request),
  stopLaneScan: () => ipcRenderer.send('lane-stop'),
  onLaneProgress: (callback: (progress: number) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: number) =>
      callback(value);
    ipcRenderer.on('lane-progress', listener);
    return () => ipcRenderer.removeListener('lane-progress', listener);
  },
  selectEvidenceDirectory: () => ipcRenderer.invoke('evidence-directory'),
  exportEvidence: (request: EvidenceExportRequest) =>
    ipcRenderer.invoke('evidence-export', request),
  cancelEvidence: () => ipcRenderer.send('evidence-cancel'),
  trashFiles: (paths: string[], clipName: string, locale?: string) => {
    if (
      !Array.isArray(paths) ||
      !paths.length ||
      paths.some((p) => !selectedFiles.has(p))
    ) {
      return Promise.resolve({
        ok: false,
        error: 'Files were not selected in this window',
      });
    }
    return ipcRenderer.invoke('trash-files', { paths, clipName, locale });
  },

  // SEI telemetry cache (renderer extracts, main process persists)
  seiCacheRead: (key: string): Promise<unknown> =>
    ipcRenderer.invoke('sei-cache-read', { key }),
  seiCacheWrite: (key: string, points: unknown): Promise<unknown> =>
    ipcRenderer.invoke('sei-cache-write', { key, points }),
  seiCacheDelete: (key: string): Promise<unknown> =>
    ipcRenderer.invoke('sei-cache-delete', { key }),
  seiCacheClear: (): Promise<unknown> => ipcRenderer.invoke('sei-cache-clear'),

  // Offline left-wheel visual candidate scan
  visionScanStart: (payload: VisionScanRequest): Promise<VisionScanResult> =>
    ipcRenderer.invoke('vision-scan-start', payload),
  visionScanCancel: (sessionId: string) =>
    ipcRenderer.send('vision-scan-cancel', { sessionId }),
  visionThumbnail: (
    filePath: string,
    seconds: number,
  ): Promise<string | null> =>
    ipcRenderer.invoke('vision-thumbnail', { filePath, seconds }),
  onVisionScanProgress: (callback: (data: VisionScanProgress) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: VisionScanProgress,
    ) => callback(data);
    ipcRenderer.on('vision-scan-progress', listener);
    return () => ipcRenderer.removeListener('vision-scan-progress', listener);
  },

  // Auto-detect / auto-import a connected TeslaCam drive
  detectTeslacamDrives: () => ipcRenderer.invoke('teslacam:detect'),
  listTeslacamFiles: async (root: string) => {
    const entries = await ipcRenderer.invoke('teslacam:list', root);
    for (const entry of entries) selectedFiles.set(entry.absPath, 'drive');
    return entries;
  },
  onTeslacamChanged: (callback: (roots: string[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, roots: string[]) =>
      callback(roots);
    ipcRenderer.on('teslacam:changed', listener);
    return () => ipcRenderer.removeListener('teslacam:changed', listener);
  },

  // Fast compose export (source files → FFmpeg filter_complex)
  exportCompose: async (
    payload: ComposeExportRequest,
    renderBar?: (offset: number) => Promise<ArrayBuffer>,
  ) => {
    const connect = (event: Electron.IpcRendererEvent, id: string) => {
      if (id !== payload.sessionId) return;
      const port = event.ports[0];
      port.onmessage = async ({ data: seconds }) => {
        try {
          if (!renderBar) throw new Error('Missing dashboard renderer');
          const bytes = await renderBar(seconds);
          // Electron's main-process port expects a cloned ArrayBuffer.
          port.postMessage(bytes);
        } catch (error) {
          port.postMessage(String(error));
        }
      };
    };
    ipcRenderer.on('compose-dashboard', connect);
    try {
      return await ipcRenderer.invoke('export-compose', payload);
    } finally {
      ipcRenderer.removeListener('compose-dashboard', connect);
    }
  },
  exportComposeCancel: (sessionId: string) =>
    ipcRenderer.send('export-compose-cancel', { sessionId }),
  onExportComposeProgress: (callback: (data: ComposeProgressEvent) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: ComposeProgressEvent,
    ) => callback(data);
    ipcRenderer.on('export-compose-progress', listener);
    return () =>
      ipcRenderer.removeListener('export-compose-progress', listener);
  },

  // Legacy FFmpeg video export (canvas RGBA pipe — fallback)
  exportStart: (opts: {
    sessionId: string;
    fileName: string;
    width: number;
    height: number;
    fps: number;
  }) => ipcRenderer.invoke('export-start', opts),

  exportFrame: (sessionId: string, frameData: Uint8Array) =>
    ipcRenderer.invoke('export-frame', { sessionId, frameData }),

  exportFinish: (sessionId: string) =>
    ipcRenderer.invoke('export-finish', { sessionId }),

  exportCancel: (sessionId: string) =>
    ipcRenderer.send('export-cancel', { sessionId }),
});
