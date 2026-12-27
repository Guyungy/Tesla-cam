import {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  spawn,
} from 'child_process';
import { createHash } from 'crypto';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  protocol,
  shell,
} from 'electron';
import fs from 'fs';
import fsPromises from 'fs/promises';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { DASHBOARD_FPS, prepareComposeExport } from './composeExport.js';
import type {
  ComposeExportRequest,
  ComposeExportResult,
} from './composeTypes.js';
import { exportEvidence } from './evidenceExport.js';
import type {
  EvidenceExportRequest,
  EvidenceExportResult,
} from './evidenceTypes.js';
import {
  lampTrace,
  scanLaneClip,
  selectEvidenceFrames,
  vehiclesAtFrame,
} from './laneScan.js';
import type {
  LampRequest,
  LampResponse,
  LaneRequest,
  LaneResult,
  QualityRequest,
  QualityResponse,
  VehicleRequest,
  VehicleResult,
} from './laneTypes.js';
import {
  pathKey,
  recycleManifest,
  sameSource,
  snapshotSource,
  type SourceSnapshot,
  validateTrashManifest,
} from './safeTrash.js';
import { detectTeslacams, TeslaLibrary } from './teslacam.js';
import {
  cancelVisionScan,
  getVisionThumbnail,
  runVisionScan,
} from './visionScan.js';
import type { VisionScanRequest, VisionScanResult } from './visionTypes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

/** Extract a human-readable message from an unknown thrown value. */
function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/**
 * Validate a compose request coming over IPC. The renderer is trusted code,
 * but with contextIsolation on we still refuse obviously bad input at the
 * process boundary: every source path must be an absolute path to an existing
 * .mp4 file, and numeric fields must be sane.
 */
function validateComposeRequest(req: ComposeExportRequest): string | null {
  if (!req || typeof req !== 'object') return 'Invalid request';
  if (
    typeof req.sessionId !== 'string' ||
    !/^[\w.-]{1,64}$/.test(req.sessionId)
  ) {
    return 'Invalid session id';
  }
  if (!Number.isFinite(req.durationSeconds) || req.durationSeconds <= 0) {
    return 'Invalid duration';
  }
  if (req.durationSeconds > 3600) return 'Export duration too long';
  if (!Number.isFinite(req.startSeconds) || req.startSeconds < 0) {
    return 'Invalid start time';
  }
  if (!Array.isArray(req.segments) || req.segments.length === 0) {
    return 'No segments';
  }
  if (req.player) {
    const { width, height, videoHeight, barHeight, labelsPng } = req.player;
    if (
      ![width, height, videoHeight].every(
        (n) => Number.isInteger(n) && n > 0 && n % 2 === 0 && n <= 8192,
      ) ||
      barHeight < 0 ||
      videoHeight + barHeight !== height ||
      (labelsPng &&
        (!(labelsPng instanceof ArrayBuffer) ||
          labelsPng.byteLength > 8 * 1024 * 1024))
    ) {
      return 'Invalid player geometry';
    }
  }
  for (const seg of req.segments) {
    if (!seg || typeof seg !== 'object' || !seg.paths) return 'Invalid segment';
    for (const p of Object.values(seg.paths)) {
      if (p === undefined) continue;
      if (typeof p !== 'string' || !path.isAbsolute(p))
        return 'Invalid source path';
      if (path.extname(p).toLowerCase() !== '.mp4')
        return 'Invalid source path';
      try {
        if (!fs.statSync(p).isFile()) return 'Source file not found';
      } catch {
        return 'Source file not found';
      }
    }
  }
  return null;
}

// Exact selected-file capabilities, scoped to the trusted main frame/window.
const authorizedSources = new Map<number, Map<string, SourceSnapshot>>();
const deletingWindows = new Set<number>();
function sourceRegistry(sender: Electron.WebContents) {
  let registry = authorizedSources.get(sender.id);
  if (!registry) {
    registry = new Map();
    const id = sender.id;
    authorizedSources.set(id, registry);
    sender.once('destroyed', () => {
      authorizedSources.delete(id);
      deletingWindows.delete(id);
    });
  }
  return registry;
}
function trustedSourceEvent(
  event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
): boolean {
  if (event.senderFrame !== event.sender.mainFrame) return false;
  const expected =
    !app.isPackaged && process.env['ELECTRON_RENDERER_URL']
      ? process.env['ELECTRON_RENDERER_URL']
      : pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
  try {
    const actual = new URL(event.senderFrame.url);
    const target = new URL(expected as string);
    return (
      actual.protocol === target.protocol &&
      actual.host === target.host &&
      actual.pathname === target.pathname
    );
  } catch {
    return false;
  }
}

type ExportSession = {
  outputPath: string;
  frameCount: number;
  width: number;
  height: number;
  fps: number;
  canceled: boolean;
  process: ChildProcessWithoutNullStreams;
  completion: Promise<void>;
};

type ComposeSession = {
  outputPath: string;
  canceled: boolean;
  process: ChildProcess;
  durationSeconds: number;
  fps: number;
};

if (require('electron-squirrel-startup')) {
  app.quit();
}

// ── File logging: mirror console output to userData/logs/main.log ──
// Keeps a diagnosable trail for packaged builds where stdout is invisible.
function setupFileLogging() {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'main.log');
    try {
      // Simple rotation: start fresh once the log passes 1MB
      if (fs.statSync(logFile).size > 1024 * 1024) fs.rmSync(logFile);
    } catch {
      /* no log yet */
    }
    const write = (level: string, args: unknown[]) => {
      try {
        const line = args
          .map((a) => (a instanceof Error ? (a.stack ?? a.message) : String(a)))
          .join(' ');
        fs.appendFileSync(
          logFile,
          `[${new Date().toISOString()}] [${level}] ${line}\n`,
        );
      } catch {
        /* disk full / permission — never crash on logging */
      }
    };
    for (const level of ['log', 'warn', 'error'] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        original(...args);
        write(level, args);
      };
    }
  } catch {
    /* logging is best-effort */
  }
}
setupFileLogging();

// ── Auto-detect a connected TeslaCam drive ─────────────────────────────
// Register the teslacam:// scheme so the renderer can range-read files from
// an auto-imported drive (fetch + <video> streaming). Must be registered
// before app ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'teslacam',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

// Remote debugging: always on in development; in packaged builds only when
// explicitly requested via env var (used by automated packaged-app checks).
if (!app.isPackaged) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222');
} else if (/^\d{4,5}$/.test(process.env['TESLA_CAM_DEBUG_PORT'] ?? '')) {
  app.commandLine.appendSwitch(
    'remote-debugging-port',
    process.env['TESLA_CAM_DEBUG_PORT'] as string,
  );
}

/**
 * The Tesla mark the compose overlay draws in its info bar. Shipped in the
 * renderer bundle (`dist/`) so it exists in both dev and packaged builds;
 * returns undefined when missing so the export just omits the glyph.
 */
function resolveOverlayIcon(): string | undefined {
  let candidate = path.join(__dirname, '../dist/tesla-icon.png');
  // FFmpeg is a separate process and cannot read inside app.asar, while
  // fs.statSync can — so the archived path looks valid here and then fails at
  // encode time. The asset is unpacked (see build.asarUnpack) and resolved the
  // same way as the ffmpeg binary itself.
  if (candidate.includes('app.asar')) {
    candidate = candidate.replace('app.asar', 'app.asar.unpacked');
  }
  try {
    return fs.statSync(candidate).isFile() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

/** Window/taskbar icon. Packaged Windows builds use the executable's icon. */
function resolveWindowIcon(): string | undefined {
  for (const candidate of [
    path.join(__dirname, '../dist/favicon.ico'),
    path.join(__dirname, '../build/icon.png'),
  ]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* try the next one */
    }
  }
  return undefined;
}

function getFFmpegPath(): string {
  const ffmpegStatic = require('ffmpeg-static') as string;
  if (app.isPackaged && ffmpegStatic.includes('app.asar')) {
    return ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
  }
  return ffmpegStatic;
}

function getVisionModelPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'models', 'yolox_tiny.onnx')
    : path.join(__dirname, '../build/models/yolox_tiny.onnx');
}

// ── Hardware H.264 encoder detection (probed once, cached) ──
// A listed encoder is not necessarily usable (driver/GPU dependent), so each
// candidate is verified with a tiny real encode.
let hwEncoderPromise: Promise<string | null> | null = null;

function testEncoder(encoder: string): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn(
      getFFmpegPath(),
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=320x240:d=0.2:r=10',
        '-c:v',
        encoder,
        '-f',
        'null',
        '-',
      ],
      { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true },
    );
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve(false);
    }, 10000);
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/**
 * Frame rate of a source file, read from ffmpeg's stream line.
 *
 * Tesla footage is not 30 fps: current firmware records ~36 fps and older
 * clips ~24. Encoding either at a hardcoded 30 resamples every frame —
 * dropping ~1 frame in 6 from 36 fps footage, which matters when the export is
 * being used as evidence. Returns null when it cannot be determined.
 */
function detectSourceFps(filePath: string): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v: number | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const proc = spawn(getFFmpegPath(), ['-hide_banner', '-i', filePath], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let err = '';
    proc.stderr?.on('data', (c: Buffer) => {
      err += c.toString();
      if (err.length > 8000) err = err.slice(-8000);
    });
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish(null);
    }, 8000);
    proc.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
    proc.on('close', () => {
      clearTimeout(timer);
      const m = err.match(/([\d.]+)\s*fps/);
      const v = m ? Number(m[1]) : NaN;
      finish(Number.isFinite(v) && v >= 1 && v <= 240 ? v : null);
    });
  });
}

function detectHwEncoder(): Promise<string | null> {
  if (!hwEncoderPromise) {
    hwEncoderPromise = (async () => {
      for (const encoder of ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
        if (await testEncoder(encoder)) {
          console.log(`[ComposeExport] Hardware encoder available: ${encoder}`);
          return encoder;
        }
      }
      console.log('[ComposeExport] No hardware encoder — using libx264');
      return null;
    })();
  }
  return hwEncoderPromise;
}

// ── SEI telemetry cache ──
// Extraction results persisted per clip fingerprint so a restart does not
// re-walk every NAL unit the user already paid for. One JSON file per clip,
// keyed by a hash of the renderer's fingerprint (the key embeds file names,
// sizes and mtimes, so it must not be used as a path component directly).
const SEI_CACHE_MAX_BYTES = 256 * 1024 * 1024;
const SEI_CACHE_MAX_ENTRIES = 2000;
/** A single clip's telemetry is a few MB at most; anything larger is bogus. */
const SEI_CACHE_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
/** Bound on the fingerprint string accepted over IPC (a clip has ~6 files). */
const SEI_CACHE_MAX_KEY_CHARS = 64 * 1024;

function seiCacheDir(): string {
  return path.join(app.getPath('userData'), 'sei-cache');
}

function seiCacheFile(key: string): string {
  const digest = createHash('sha1').update(key).digest('hex');
  return path.join(seiCacheDir(), `${digest}.json`);
}

/**
 * Drop the oldest cache files until the directory fits its budget. Called
 * after each write, which is rare (once per clip extraction), so the O(n)
 * stat pass is not on any hot path.
 */
async function pruneSeiCache(): Promise<void> {
  try {
    const dir = seiCacheDir();
    const names = (await fsPromises.readdir(dir)).filter((n) =>
      n.endsWith('.json'),
    );
    if (names.length <= 1) return;

    const entries: { file: string; mtimeMs: number; size: number }[] = [];
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const stat = await fsPromises.stat(file);
        entries.push({ file, mtimeMs: stat.mtimeMs, size: stat.size });
      } catch {
        /* vanished between readdir and stat */
      }
    }

    // Newest first: keep from the front, delete the tail.
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    const doomed: string[] = [];
    entries.forEach((entry, index) => {
      total += entry.size;
      if (total > SEI_CACHE_MAX_BYTES || index >= SEI_CACHE_MAX_ENTRIES) {
        doomed.push(entry.file);
      }
    });

    for (const file of doomed) {
      await fsPromises.rm(file, { force: true }).catch(() => {});
    }
  } catch {
    /* cache maintenance is best-effort */
  }
}

// Track active export sessions
const exportSessions = new Map<string, ExportSession>();
const composeSessions = new Map<string, ComposeSession>();

const createWindow = () => {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0a0a0a',
      symbolColor: '#ffffff',
      height: 30,
    },
    autoHideMenuBar: true,
    backgroundColor: '#0a0a0a',
    icon: resolveWindowIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // Security: renderer must not get Node integration.
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false, // need webUtils.getPathForFile in preload
    },
  });

  const isDev = !app.isPackaged && process.env['ELECTRON_RENDERER_URL'];

  if (isDev) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'] as string);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
};

app.on('ready', () => {
  const library = new TeslaLibrary();
  const rendererUrl = !app.isPackaged && process.env['ELECTRON_RENDERER_URL'];
  const origin = rendererUrl ? new URL(rendererUrl).origin : 'file://';
  protocol.handle('teslacam', (request) => library.serve(request, origin));

  // Share the initial scan with the first renderer request. Start the next
  // poll only once this one finishes, even if a drive is slow to respond.
  let roots: string[] = [];
  const refresh = async () => {
    roots = await detectTeslacams();
    if (library.update(roots)) {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('teslacam:changed', roots);
      }
    }
    setTimeout(refresh, 5000);
  };
  const initialScan = refresh();
  ipcMain.handle('teslacam:detect', async () => {
    await initialScan;
    return roots.map((root) => ({ root, label: path.basename(root) || root }));
  });
  ipcMain.handle('teslacam:list', async (event, root: string) => {
    if (!trustedSourceEvent(event)) return [];
    const entries = await library.list(root);
    if (event.sender.isDestroyed() || !trustedSourceEvent(event)) return [];
    // Keep the exact drive file versions read during discovery. The recycle
    // handler validates them again before and after the confirmation dialog.
    const registry = sourceRegistry(event.sender);
    return entries.map(({ snapshot, ...entry }) => {
      if (snapshot) registry.set(pathKey(entry.absPath), snapshot);
      return { ...entry, lastModified: snapshot?.mtimeMs };
    });
  });
  createWindow();

  // ── Window Controls ──
  ipcMain.on('window-minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.on('window-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });

  ipcMain.on('window-close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  // ── File Save ──
  ipcMain.handle(
    'save-file',
    async (event, { name, buffer }: { name: string; buffer: ArrayBuffer }) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) return null;

      const ext = path.extname(name).toLowerCase();
      let filters: Electron.FileFilter[];
      if (ext === '.csv') {
        filters = [
          { name: 'CSV', extensions: ['csv'] },
          { name: 'All', extensions: ['*'] },
        ];
      } else if (ext === '.jpg' || ext === '.png') {
        filters = [
          { name: 'Images', extensions: ['jpg', 'jpeg', 'png'] },
          { name: 'All', extensions: ['*'] },
        ];
      } else {
        filters = [
          { name: 'Videos', extensions: ['mp4'] },
          { name: 'All', extensions: ['*'] },
        ];
      }

      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: name,
        filters,
      });
      if (canceled || !filePath) return null;

      await fsPromises.writeFile(filePath, Buffer.from(buffer));
      return filePath;
    },
  );

  ipcMain.handle('show-item-in-folder', async (_event, filePath: string) => {
    shell.showItemInFolder(filePath);
  });

  // Each review window can have only one front-camera scan in flight.
  const laneJobs = new Map<number, AbortController>();
  ipcMain.on('lane-stop', (event) => {
    if (trustedSourceEvent(event)) laneJobs.get(event.sender.id)?.abort();
  });
  ipcMain.handle(
    'lane-scan',
    async (event, request: LaneRequest): Promise<LaneResult> => {
      const { sender } = event;
      const id = sender.id;
      if (!trustedSourceEvent(event) || deletingWindows.has(id))
        return { ok: false, error: '当前无法读取原片' };
      const previous = laneJobs.get(id);
      if (previous && !previous.signal.aborted)
        return { ok: false, error: '扫描任务正在进行中' };
      const controller = new AbortController();
      laneJobs.set(id, controller);
      const cancel = () => controller.abort();
      sender.once('destroyed', cancel);
      try {
        return await scanLaneClip(request, {
          signal: controller.signal,
          ffmpeg: getFFmpegPath(),
          modelDirectory: path.dirname(getVisionModelPath()),
          cacheDirectory: path.join(app.getPath('userData'), 'lane-cache'),
          registry: sourceRegistry(sender),
          progress: (value) => {
            if (!sender.isDestroyed() && !controller.signal.aborted)
              sender.send('lane-progress', value);
          },
        });
      } catch (error) {
        return {
          ok: false,
          canceled: controller.signal.aborted,
          error: errMsg(error),
        };
      } finally {
        sender.removeListener('destroyed', cancel);
        if (laneJobs.get(id) === controller) laneJobs.delete(id);
      }
    },
  );

  // Interactive requests can be cancelled without invalidating the queue.
  function interactiveJob<
    T,
    R extends VehicleResult | LampResponse | QualityResponse,
  >(
    channel: string,
    cancelChannel: string,
    run: (
      request: T,
      options: Parameters<typeof vehiclesAtFrame>[1],
    ) => Promise<R>,
  ) {
    const jobs = new Map<number, AbortController>();
    ipcMain.on(cancelChannel, (event) => {
      if (trustedSourceEvent(event)) jobs.get(event.sender.id)?.abort();
    });
    ipcMain.handle(channel, async (event, request: T) => {
      const { sender } = event;
      const id = sender.id;
      if (!trustedSourceEvent(event) || deletingWindows.has(id))
        return { ok: false, error: '当前无法读取原片' };
      jobs.get(id)?.abort();
      const controller = new AbortController();
      jobs.set(id, controller);
      const abort = () => controller.abort();
      sender.once('destroyed', abort);
      try {
        return await run(request, {
          signal: controller.signal,
          ffmpeg: getFFmpegPath(),
          modelDirectory: path.dirname(getVisionModelPath()),
          registry: sourceRegistry(sender),
          cacheDirectory: path.join(app.getPath('userData'), 'lane-cache'),
        });
      } catch (e) {
        return { ok: false, error: errMsg(e) };
      } finally {
        sender.removeListener('destroyed', abort);
        if (jobs.get(id) === controller) jobs.delete(id);
      }
    });
  }
  interactiveJob<VehicleRequest, VehicleResult>(
    'vehicle-pick',
    'vehicle-cancel',
    vehiclesAtFrame,
  );
  interactiveJob<LampRequest, LampResponse>(
    'lamp-trace',
    'lamp-cancel',
    async (request, options) => ({
      ok: true,
      trace: await lampTrace(request, options),
    }),
  );

  interactiveJob<QualityRequest, QualityResponse>(
    'quality-frames',
    'quality-cancel',
    async (request, options) => ({
      ok: true,
      selection: await selectEvidenceFrames(request, options),
    }),
  );

  // Output authority comes exclusively from the native directory dialog.
  const evidenceRoots = new WeakMap<Electron.WebContents, string>();
  const evidenceJobs = new Map<number, AbortController>();
  ipcMain.handle('evidence-directory', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !trustedSourceEvent(event) || evidenceJobs.has(event.sender.id))
      return;
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: evidenceRoots.get(event.sender) ?? app.getPath('videos'),
    });
    if (result.canceled || !result.filePaths[0]) return;
    const root = await fsPromises.realpath(result.filePaths[0]);
    evidenceRoots.set(event.sender, root);
    return root;
  });
  ipcMain.on('evidence-cancel', (event) => {
    if (trustedSourceEvent(event)) evidenceJobs.get(event.sender.id)?.abort();
  });
  ipcMain.handle(
    'evidence-export',
    async (
      event,
      request: EvidenceExportRequest,
    ): Promise<EvidenceExportResult> => {
      const { sender } = event;
      const id = sender.id;
      const root = evidenceRoots.get(sender);
      if (
        !trustedSourceEvent(event) ||
        !root ||
        evidenceJobs.has(id) ||
        deletingWindows.has(id)
      )
        return { ok: false, error: '请检查导出目录或等待当前任务完成' };
      const controller = new AbortController();
      const cancel = () => controller.abort();
      sender.once('destroyed', cancel);
      evidenceJobs.set(id, controller);
      try {
        if (!Array.isArray(request?.segments) || request.segments.length > 64)
          throw new Error('前摄分段无效');
        const registry = sourceRegistry(sender);
        for (const segment of request.segments) {
          const approved = registry.get(pathKey(segment.path));
          if (!approved || !sameSource(approved, snapshotSource(segment.path)))
            throw new Error('原片已改变或未授权，请重新导入录像');
        }
        const folder = await exportEvidence(
          getFFmpegPath(),
          root,
          request,
          controller.signal,
        );
        return { ok: true, folder };
      } catch (error) {
        return {
          ok: false,
          canceled: controller.signal.aborted,
          error: errMsg(error),
        };
      } finally {
        sender.removeListener('destroyed', cancel);
        evidenceJobs.delete(id);
      }
    },
  );

  ipcMain.on('authorize-source-file', (event, payload) => {
    if (!trustedSourceEvent(event)) return;
    try {
      const snapshot = snapshotSource(payload?.path);
      // File's size/mtime came from webUtils in isolated preload, not a raw path API.
      if (
        snapshot.size !== payload.size ||
        Math.abs(snapshot.mtimeMs - payload.lastModified) >= 1
      )
        return;
      const registry = sourceRegistry(event.sender);
      registry.set(pathKey(snapshot.path), snapshot);
    } catch {
      /* Invalid or stale files stay read-only. */
    }
  });

  ipcMain.handle('trash-files', async (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const id = event.sender.id;
    if (!win || !trustedSourceEvent(event))
      return { ok: false, error: 'Untrusted source' };
    if (
      deletingWindows.has(id) ||
      exportSessions.size ||
      composeSessions.size ||
      evidenceJobs.size
    )
      return { ok: false, error: 'Another operation is active' };
    deletingWindows.add(id);
    const zh = payload?.locale === 'zh-CN';
    try {
      if (
        typeof payload?.clipName !== 'string' ||
        payload.clipName.length > 256
      )
        throw new Error('Invalid clip name');
      const registry =
        authorizedSources.get(id) ?? new Map<string, SourceSnapshot>();
      const files = validateTrashManifest(payload.paths, registry);
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        buttons: zh
          ? ['移到回收站', '取消']
          : ['Move to Recycle Bin', 'Cancel'],
        title: zh ? '确认移到回收站' : 'Recycle clip?',
        message: zh
          ? `将「${payload.clipName}」的 ${files.length} 个文件移到回收站？`
          : `Recycle ${files.length} files in "${payload.clipName}"?`,
        detail:
          (zh
            ? '仅处理以下文件。如果磁盘不支持回收站，将停止操作，绝不改为永久删除。\n\n'
            : 'Only the files below will be processed. Stop on failure; never permanently delete when recycling is unavailable.\n\n') +
          files.map((f) => f.path).join('\n'),
      });
      if (response !== 0 || event.sender.isDestroyed())
        return { ok: false, canceled: true };
      const result = await recycleManifest(files, (p) => shell.trashItem(p));
      for (const p of result.removedPaths) registry.delete(pathKey(p));
      if (result.failedCount)
        result.error = zh
          ? '部分或全部文件无法移到回收站（可能为磁盘不支持、文件已变化或被占用）。剩余文件已保留，未执行永久删除。'
          : 'Recycling failed or the source changed. Remaining files are preserved; no permanent deletion was attempted.';
      return result;
    } catch (e) {
      return {
        ok: false,
        error: zh
          ? `未删除任何文件，请重新导入后再试：${errMsg(e)}`
          : errMsg(e),
      };
    } finally {
      deletingWindows.delete(id);
    }
  });

  // ── SEI telemetry cache ──
  // The renderer owns the extraction; this side only persists it, so the
  // payload shape is validated structurally rather than trusted.

  ipcMain.handle('sei-cache-read', async (_event, { key }) => {
    if (typeof key !== 'string' || !key || key.length > SEI_CACHE_MAX_KEY_CHARS)
      return null;
    const file = seiCacheFile(key);
    try {
      const parsed = JSON.parse(await fsPromises.readFile(file, 'utf8')) as {
        points?: unknown;
      };
      if (!Array.isArray(parsed?.points)) return null;
      // A read is a use: keep the mtime meaningful for eviction ordering.
      const now = new Date();
      await fsPromises.utimes(file, now, now).catch(() => {});
      return parsed.points;
    } catch {
      return null; // missing or unreadable — both mean "not cached"
    }
  });

  ipcMain.handle('sei-cache-write', async (_event, { key, points }) => {
    if (typeof key !== 'string' || !key || key.length > SEI_CACHE_MAX_KEY_CHARS)
      return { ok: false, error: 'Invalid key' };
    if (!Array.isArray(points)) return { ok: false, error: 'Invalid points' };

    try {
      const payload = JSON.stringify({
        version: 1,
        savedAt: Date.now(),
        points,
      });
      if (Buffer.byteLength(payload, 'utf8') > SEI_CACHE_MAX_ENTRY_BYTES) {
        return { ok: false, error: 'Entry too large' };
      }

      await fsPromises.mkdir(seiCacheDir(), { recursive: true });
      const target = seiCacheFile(key);
      // Write-then-rename: a crash mid-write must not leave a truncated file
      // behind, because the next read would happily JSON-parse half a series.
      const tmp = `${target}.${process.pid}.tmp`;
      await fsPromises.writeFile(tmp, payload, 'utf8');
      await fsPromises.rename(tmp, target);
      await pruneSeiCache();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  });

  ipcMain.handle('sei-cache-delete', async (_event, { key }) => {
    if (typeof key !== 'string' || !key || key.length > SEI_CACHE_MAX_KEY_CHARS)
      return { ok: false, error: 'Invalid key' };
    try {
      // Deleting a clip should not leave its telemetry behind to be matched by
      // a future clip that happens to share the fingerprint prefix.
      await fsPromises.rm(seiCacheFile(key), { force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  });

  ipcMain.handle('sei-cache-clear', async () => {
    try {
      await fsPromises.rm(seiCacheDir(), { recursive: true, force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  });

  // ── Left-wheel visual candidate scan ──
  // FFmpeg decodes tiny grayscale frames in the main process while the
  // renderer remains responsive. Results are candidate moments for human
  // review, not claims that contact definitely occurred.
  ipcMain.handle(
    'vision-scan-start',
    async (event, request: VisionScanRequest): Promise<VisionScanResult> => {
      try {
        const result = await runVisionScan(
          getFFmpegPath(),
          getVisionModelPath(),
          path.join(app.getPath('userData'), 'vision-cache'),
          request,
          (progress) => {
            if (!event.sender.isDestroyed()) {
              event.sender.send('vision-scan-progress', progress);
            }
          },
        );
        return { ok: true, ...result };
      } catch (error) {
        const canceled =
          typeof error === 'object' &&
          error !== null &&
          'canceled' in error &&
          Boolean((error as { canceled?: unknown }).canceled);
        return { ok: false, canceled, error: errMsg(error) };
      }
    },
  );

  ipcMain.on('vision-scan-cancel', (_event, { sessionId }) => {
    if (typeof sessionId === 'string') cancelVisionScan(sessionId);
  });

  ipcMain.handle(
    'vision-thumbnail',
    async (
      _event,
      { filePath, seconds }: { filePath: string; seconds: number },
    ) =>
      getVisionThumbnail(
        getFFmpegPath(),
        path.join(app.getPath('userData'), 'vision-cache'),
        filePath,
        seconds,
      ),
  );

  // ── Fast compose export (source files → filter_complex → H.264) ──

  ipcMain.handle(
    'export-compose',
    async (event, req: ComposeExportRequest): Promise<ComposeExportResult> => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) return { ok: false, error: 'No window' };

      const invalid = validateComposeRequest(req);
      if (invalid) return { ok: false, error: invalid };

      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: req.fileName,
        filters: [
          { name: 'MP4 Video', extensions: ['mp4'] },
          { name: 'All', extensions: ['*'] },
        ],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };

      const ffmpegPath = getFFmpegPath();

      // Match the source frame rate unless the renderer pinned one.
      let effectiveReq = req;
      if (!(typeof req.fps === 'number' && req.fps > 0)) {
        const firstSource = req.segments
          .flatMap((seg) => Object.values(seg.paths))
          .find((p): p is string => !!p);
        const sourceFps = firstSource
          ? await detectSourceFps(firstSource)
          : null;
        effectiveReq = { ...req, fps: sourceFps ?? 30 };
        console.log(
          `[ComposeExport] source fps ${sourceFps ?? 'unknown'} → encoding at ${effectiveReq.fps}`,
        );
      }

      /** Run one encode attempt with the given encoder. */
      const runAttempt = async (
        encoder: string,
      ): Promise<ComposeExportResult> => {
        let prepared;
        try {
          prepared = prepareComposeExport(effectiveReq, filePath, {
            encoder,
            iconPath: req.player ? undefined : resolveOverlayIcon(),
          });
        } catch (e) {
          return { ok: false, error: errMsg(e) || 'Failed to prepare export' };
        }

        console.log(
          `[ComposeExport] (${encoder}) ${ffmpegPath} ${prepared.args.join(' ')}`,
        );

        const ffmpeg = spawn(ffmpegPath, prepared.args, {
          stdio: [req.player?.barHeight ? 'pipe' : 'ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });

        let stderr = '';
        // Bound memory to one PNG in flight. A hardware retry gets a new
        // port and starts the dashboard at frame zero again.
        let dashboardError = '';
        const input = ffmpeg.stdin;
        if (input && req.player?.barHeight) {
          const { port1, port2 } = new MessageChannelMain();
          let frame = 0;
          const total = Math.ceil(req.durationSeconds * DASHBOARD_FPS);
          let timeout: NodeJS.Timeout;
          let closed = false;
          const finish = () => {
            closed = true;
            clearTimeout(timeout);
            port1.close();
          };
          const fail = (reason: string) => {
            if (closed) return;
            dashboardError = reason;
            finish();
            ffmpeg.kill();
          };
          const requestFrame = () => {
            if (closed) return;
            if (frame >= total) {
              finish();
              input.end();
              return;
            }
            timeout = setTimeout(
              () => fail('Dashboard renderer timed out'),
              30000,
            );
            port1.postMessage(frame++ / DASHBOARD_FPS);
          };
          ffmpeg.once('close', finish);
          input.on('error', () => finish());
          port1.on('close', () => fail('Dashboard renderer disconnected'));
          port1.on('message', ({ data }) => {
            if (closed) return;
            clearTimeout(timeout);
            if (!(data instanceof ArrayBuffer)) return fail(String(data));
            input.write(Buffer.from(data), (error) =>
              error ? finish() : requestFrame(),
            );
          });
          port1.start();
          event.sender.postMessage('compose-dashboard', req.sessionId, [port2]);
          requestFrame();
        }
        ffmpeg.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
          if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });

        // Parse -progress pipe:1 for out_time_ms (misleadingly named: microseconds)
        let lastOutMs = 0;
        ffmpeg.stdout?.on('data', (chunk: Buffer) => {
          const text = chunk.toString();
          for (const line of text.split(/\r?\n/)) {
            if (line.startsWith('out_time_ms=')) {
              const ms = Number(line.slice('out_time_ms='.length));
              if (Number.isFinite(ms)) lastOutMs = ms;
            }
          }
          const pct = Math.min(
            99,
            (lastOutMs / 1e6 / Math.max(req.durationSeconds, 0.001)) * 100,
          );
          if (!event.sender.isDestroyed()) {
            event.sender.send('export-compose-progress', {
              sessionId: req.sessionId,
              progress: pct,
              outTimeSec: lastOutMs / 1e6,
            });
          }
        });

        composeSessions.set(req.sessionId, {
          outputPath: filePath,
          canceled: false,
          process: ffmpeg,
          durationSeconds: req.durationSeconds,
          fps: prepared.fps,
        });

        try {
          const code = await new Promise<number | null>((resolve, reject) => {
            ffmpeg.on('error', reject);
            ffmpeg.on('close', (c) => resolve(c));
          });

          const session = composeSessions.get(req.sessionId);
          composeSessions.delete(req.sessionId);

          if (session?.canceled) {
            try {
              await fsPromises.rm(filePath, { force: true });
            } catch {
              /* ignore */
            }
            return { ok: false, canceled: true };
          }

          if (code !== 0 || dashboardError) {
            return {
              ok: false,
              error:
                dashboardError || stderr || `FFmpeg exited with code ${code}`,
            };
          }

          const stat = await fsPromises.stat(filePath);
          if (stat.size < 1000) {
            return { ok: false, error: 'Output file too small' };
          }

          return {
            ok: true,
            filePath,
            width: prepared.width,
            height: prepared.height,
            fps: prepared.fps,
            encoder: prepared.encoder,
          };
        } catch (e) {
          composeSessions.delete(req.sessionId);
          return { ok: false, error: errMsg(e) };
        } finally {
          if (prepared.tmpDir) {
            try {
              await fsPromises.rm(prepared.tmpDir, {
                recursive: true,
                force: true,
              });
            } catch {
              /* ignore */
            }
          }
        }
      };

      const hwEncoder =
        req.useHardware !== false ? await detectHwEncoder() : null;

      let result = await runAttempt(hwEncoder ?? 'libx264');

      // The tiny probe can pass while a full-resolution encode fails
      // (driver/GPU limits) — retry once on software before reporting failure.
      if (!result.ok && !result.canceled && hwEncoder) {
        console.warn(
          `[ComposeExport] ${hwEncoder} failed, retrying with libx264:`,
          result.error?.slice(-300),
        );
        result = await runAttempt('libx264');
      }

      return result;
    },
  );

  ipcMain.on(
    'export-compose-cancel',
    (_event, { sessionId }: { sessionId: string }) => {
      const session = composeSessions.get(sessionId);
      if (!session) return;
      session.canceled = true;
      try {
        if (!session.process.killed) session.process.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    },
  );

  // ── Legacy FFmpeg Video Export (stream raw RGBA frames) ──

  ipcMain.handle(
    'export-start',
    async (
      event,
      {
        sessionId,
        fileName,
        width,
        height,
        fps,
      }: {
        sessionId: string;
        fileName: string;
        width: number;
        height: number;
        fps: number;
      },
    ) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) return { ok: false, error: 'No window' };

      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: fileName,
        filters: [
          { name: 'MP4 Video', extensions: ['mp4'] },
          { name: 'All', extensions: ['*'] },
        ],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };

      // Ensure even dimensions for H.264
      const w = width % 2 === 0 ? width : width + 1;
      const h = height % 2 === 0 ? height : height + 1;
      const ffmpegPath = getFFmpegPath();
      const args = [
        '-y',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s:v',
        `${w}x${h}`,
        '-r',
        String(fps),
        '-i',
        'pipe:0',
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-threads',
        '0',
        filePath,
      ];

      console.log(`[Export] Spawning FFmpeg: ${ffmpegPath} ${args.join(' ')}`);
      const ffmpeg = spawn(ffmpegPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const completion = new Promise<void>((resolve, reject) => {
        let stderr = '';
        ffmpeg.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
          if (stderr.length > 4000) {
            stderr = stderr.slice(-4000);
          }
        });

        ffmpeg.on('error', (error) => {
          reject(error);
        });

        ffmpeg.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(stderr || `FFmpeg exited with code ${code}`));
          }
        });
      });

      exportSessions.set(sessionId, {
        outputPath: filePath,
        frameCount: 0,
        width: w,
        height: h,
        fps,
        canceled: false,
        process: ffmpeg,
        completion,
      });

      console.log(
        `[Export] Session ${sessionId}: ${w}x${h} @ ${fps}fps → ${filePath}`,
      );
      return { ok: true, filePath };
    },
  );

  ipcMain.handle(
    'export-frame',
    async (
      _event,
      { sessionId, frameData }: { sessionId: string; frameData: Uint8Array },
    ) => {
      const session = exportSessions.get(sessionId);
      if (!session || session.canceled) return { ok: false };

      const frameNum = session.frameCount;

      try {
        const chunk = Buffer.from(frameData);
        await new Promise<void>((resolve, reject) => {
          const stdin = session.process.stdin;
          if (stdin.destroyed || !stdin.writable) {
            reject(new Error('FFmpeg input is closed'));
            return;
          }

          const cleanup = () => {
            stdin.off('error', onError);
            stdin.off('drain', onDrain);
          };
          const onError = (error: Error) => {
            cleanup();
            reject(error);
          };
          const onDrain = () => {
            cleanup();
            resolve();
          };

          stdin.once('error', onError);
          const canContinue = stdin.write(chunk, (error) => {
            if (error) {
              cleanup();
              reject(error);
              return;
            }
            if (canContinue) {
              cleanup();
              resolve();
            }
          });

          if (!canContinue) {
            stdin.once('drain', onDrain);
          }
        });
        session.frameCount++;
        return { ok: true, frameNum };
      } catch (e) {
        console.error(`[Export] Failed to write frame ${frameNum}:`, errMsg(e));
        return { ok: false, error: errMsg(e) };
      }
    },
  );

  ipcMain.handle(
    'export-finish',
    async (_event, { sessionId }: { sessionId: string }) => {
      const session = exportSessions.get(sessionId);
      if (!session) return { ok: false, error: 'No session found' };

      if (session.canceled) {
        await cleanupSession(sessionId);
        return { ok: false, error: 'Canceled' };
      }

      if (session.frameCount === 0) {
        await cleanupSession(sessionId);
        return { ok: false, error: 'No frames captured' };
      }

      try {
        console.log(
          `[Export] Finalizing ${session.frameCount} streamed frames with FFmpeg...`,
        );
        session.process.stdin.end();
        // Guard against a hung FFmpeg process — a stalled encode used to keep
        // the export "finalizing" forever with no way to recover.
        let finalizeTimeout: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            session.completion,
            new Promise<never>((_, reject) => {
              finalizeTimeout = setTimeout(
                () => reject(new Error('FFmpeg timed out during finalization')),
                120000,
              );
            }),
          ]);
        } finally {
          clearTimeout(finalizeTimeout);
        }

        const stat = await fsPromises.stat(session.outputPath);
        console.log(`[Export] Output file: ${stat.size} bytes`);

        if (stat.size < 1000) {
          await cleanupSession(sessionId);
          return {
            ok: false,
            error: 'Output file too small',
            frameCount: session.frameCount,
          };
        }

        await cleanupSession(sessionId);
        return {
          ok: true,
          filePath: session.outputPath,
          frameCount: session.frameCount,
        };
      } catch (e) {
        console.error('[Export] FFmpeg encoding failed:', errMsg(e));
        await cleanupSession(sessionId);
        return { ok: false, error: errMsg(e), frameCount: session.frameCount };
      }
    },
  );

  ipcMain.on(
    'export-cancel',
    async (_event, { sessionId }: { sessionId: string }) => {
      const session = exportSessions.get(sessionId);
      if (session) {
        session.canceled = true;
        await cleanupSession(sessionId);
      }
    },
  );
});

async function cleanupSession(sessionId: string) {
  const session = exportSessions.get(sessionId);
  if (!session) return;
  exportSessions.delete(sessionId);
  try {
    if (!session.process.killed) {
      session.process.kill('SIGKILL');
    }
  } catch (e) {
    console.warn(`[Export] Cleanup failed:`, errMsg(e));
  }
}

app.on('window-all-closed', () => {
  for (const [id] of exportSessions) {
    cleanupSession(id);
  }
  for (const [id, session] of composeSessions) {
    session.canceled = true;
    try {
      if (!session.process.killed) session.process.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    composeSessions.delete(id);
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
