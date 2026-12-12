/**
 * Compose-export pipeline tests: argument construction for every layout,
 * plus real FFmpeg smoke runs that assert the output decodes AND that the
 * overlay text actually rendered (the historical failure mode was
 * "exit 0 but blank drawtext", so pixel-luma assertions are the point).
 */
import { expect, test } from '@playwright/test';
import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';

import { DASHBOARD_FPS, prepareComposeExport } from '../electron/composeExport';
import type {
  ComposeExportRequest,
  ComposeViewType,
} from '../electron/composeTypes';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static') as string;

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teslacam-test-'));

function makeSource(name: string, filter: string, seconds: number): string {
  const out = path.join(tmpRoot, name);
  const r = spawnSync(
    ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `${filter}=s=320x240:d=${seconds}:r=24`,
      out,
    ],
    { encoding: 'utf8' },
  );
  expect(r.status, `generate ${name}: ${r.stderr}`).toBe(0);
  return out;
}

let front: string;
let back: string;

test.beforeAll(() => {
  front = makeSource('front.mp4', 'testsrc2', 4);
  back = makeSource('back.mp4', 'smptebars', 4);
});

test.afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function makeRequest(
  viewType: ComposeViewType,
  overrides: Partial<ComposeExportRequest> = {},
): ComposeExportRequest {
  return {
    sessionId: 'test',
    fileName: 'out.mp4',
    viewType,
    startSeconds: 0.5,
    durationSeconds: 2,
    segments: [
      {
        name: 's0',
        startSeconds: 0,
        duration: 4,
        paths: { front, back },
      },
    ],
    labels: { front: 'Front', back: 'Rear' },
    overlay: {
      showTime: true,
      showLocation: true,
      showDriveData: true,
      locationText: "O'Brien St, 100% Xi'an 深圳测试路",
      baseTimestampLabel: '2026-07-26 18:00:00',
      baseTimestampEpoch: 1785060000,
      // Without this the "brand line" assertion below samples an empty stretch
      // of bar — the brand drawtext only renders when brandText is set.
      brandText: 'TESLA CINEMA',
      driveWindows: [
        { start: 0, end: 1, text: '45 km/h  D  AP' },
        { start: 1, end: 2, text: '0 km/h  P  OFF' },
      ],
    },
    fps: 24,
    ...overrides,
  };
}

/** Read a drawtext textfile, tolerating a filter that has none. */
function readOr(file?: string): string {
  if (!file) return '';
  try {
    return fs.readFileSync(file.replace(/\\:/g, ':'), 'utf8');
  } catch {
    return '';
  }
}

/**
 * signalstats metric of a cropped region at a given time.
 * - YAVG: average luma — used for "nothing spilled out of the bar" checks.
 * - YMAX: brightest pixel — the right signal for "text actually rendered":
 *   white/green glyphs hit 130–240, while the dark 0x111111 bar sits at ~31,
 *   so YMAX cleanly separates text from a blank overlay (YAVG alone cannot —
 *   the bar's 31 exceeds the old 18 threshold and text regions average only
 *   44–58 over a mostly-background crop).
 */
function regionLuma(
  file: string,
  crop: string,
  at: number,
  metric: 'YAVG' | 'YMAX' = 'YAVG',
): number {
  const r = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(at),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      `crop=${crop},signalstats,metadata=print:file=-`,
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8' },
  );
  const m = (r.stdout || '').match(
    new RegExp(`signalstats\\.${metric}=([\\d.]+)`),
  );
  expect(m, `signalstats output for crop ${crop}`).toBeTruthy();
  return Number(m![1]);
}

test('player export uses the supplied badges and a changing dashboard without legacy text', () => {
  const png = (source: string) => {
    const result = spawnSync(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      source,
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      'pipe:1',
    ]);
    expect(result.status, result.stderr.toString()).toBe(0);
    return result.stdout;
  };
  const badges = png(
    'color=black@0:size=960x480,format=rgba,drawbox=x=8:y=8:w=48:h=24:color=white:t=fill:replace=1',
  );
  const start = png('color=white:size=960x64');
  const end = png('color=black:size=960x64');
  const out = path.join(tmpRoot, 'player.mp4');
  const prepared = prepareComposeExport(
    makeRequest('grid6', {
      player: {
        width: 960,
        videoHeight: 480,
        barHeight: 64,
        height: 544,
        labelsPng: Uint8Array.from(badges).buffer,
      },
    }),
    out,
  );
  try {
    expect(graphOf(prepared)).not.toContain('drawtext');
    const input = Buffer.concat(
      Array.from({ length: 2 * DASHBOARD_FPS }, (_, i) =>
        i < DASHBOARD_FPS ? start : end,
      ),
    );
    const result = spawnSync(ffmpeg, prepared.args, { input });
    expect(result.status, result.stderr.toString()).toBe(0);
    expect(regionLuma(out, '32:12:16:14', 1.5)).toBeGreaterThan(200);
    expect(regionLuma(out, '960:64:0:480', 0.5)).toBeGreaterThan(200);
    expect(regionLuma(out, '960:64:0:480', 1.5)).toBeLessThan(30);
  } finally {
    if (prepared.tmpDir)
      fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
  }
});

// ── Argument construction (fast, no encoding) ──

const LAYOUT_WIDTHS: Record<string, number> = {
  grid6: 2880,
  grid4: 1920,
  grid4old: 2880,
  front: 1920,
};

/** The graph now lives in a file; read it back to assert on its contents. */
function graphOf(prepared: { args: string[] }): string {
  const i = prepared.args.indexOf('-filter_complex_script');
  expect(i, 'filtergraph must be passed as a script file').toBeGreaterThan(-1);
  return fs.readFileSync(prepared.args[i + 1], 'utf8');
}

for (const viewType of ['grid6', 'grid4', 'grid4old', 'front'] as const) {
  test(`prepare args: ${viewType}`, () => {
    const prepared = prepareComposeExport(
      makeRequest(viewType),
      path.join(tmpRoot, 'x.mp4'),
    );
    expect(prepared.width).toBe(LAYOUT_WIDTHS[viewType]);
    expect(prepared.width % 2).toBe(0);
    expect(prepared.height % 2).toBe(0);
    // The info bar is derived from its contents, so it must leave room for the
    // timestamp rather than being a fixed 60px the text overflows.
    expect(prepared.height).toBeGreaterThan(1080);

    const fc = graphOf(prepared);
    if (viewType === 'grid6') expect(fc).toContain('xstack=inputs=6');
    if (viewType === 'grid4') expect(fc).toContain('xstack=inputs=4');
    if (viewType === 'grid4old') expect(fc).toContain('hstack=inputs=3');
    // Missing cams must become black placeholders, never dropped inputs
    if (viewType !== 'front') expect(fc).toContain('color=c=black');
    // Overlay chain: clock via pts expansion, literals via textfiles
    expect(fc).toContain('pts\\:localtime');
    expect(fc).toContain('textfile=');
    expect(fc).toContain('expansion=none');
    // Info bar is painted, not left as bare padding
    expect(fc).toContain('drawbox=');
    if (prepared.tmpDir)
      fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
  });
}

test('throws when no source files overlap the export range', () => {
  expect(() =>
    prepareComposeExport(
      makeRequest('grid4', {
        segments: [{ name: 's0', startSeconds: 0, duration: 4, paths: {} }],
      }),
      path.join(tmpRoot, 'x.mp4'),
    ),
  ).toThrow();
});

test('a camera missing in a middle segment is black-filled, not truncated', () => {
  // `back` exists only in the first of two segments. Without a gap fill its
  // concat would end at 4s, and since xstack stops at the shortest input the
  // whole export would silently truncate to half the requested window.
  const out = path.join(tmpRoot, 'gap.mp4');
  const prepared = prepareComposeExport(
    makeRequest('grid4', {
      startSeconds: 0,
      durationSeconds: 8,
      segments: [
        { name: 's0', startSeconds: 0, duration: 4, paths: { front, back } },
        { name: 's1', startSeconds: 4, duration: 4, paths: { front } },
      ],
    }),
    out,
  );
  const fc = graphOf(prepared);
  // A black fill is generated for the missing second half of `back`.
  expect(fc).toMatch(/\[gap\d+_[^\]]+\]/);
  // And the encode is the full 8s, not the 4s the missing camera would impose.
  const r = spawnSync(ffmpeg, prepared.args, {
    encoding: 'utf8',
    maxBuffer: 1 << 24,
  });
  expect(r.status, (r.stderr || '').slice(-800)).toBe(0);
  const dur = spawnSync(ffmpeg, ['-i', out, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  const m = (dur.stderr || '').match(/Duration: (\d+):(\d+):([\d.]+)/);
  const seconds = m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
  expect(seconds).toBeGreaterThan(7);
  if (prepared.tmpDir)
    fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
});

// ── Full FFmpeg smoke per layout ──

/**
 * Explicit geometry so the overlay's positions are known in the assertions —
 * this is also the path the app takes, since the renderer always sends layout.
 */
function testLayout(viewType: string) {
  return {
    width: LAYOUT_WIDTHS[viewType],
    videoHeight: 1080,
    barHeight: 120,
    height: 1200,
    scale: 2,
    padding: 16,
    brandSize: 22,
    titleSize: 56,
    subSize: 30,
    gap: 8,
    iconSize: 60,
    hPad: 44,
    leftTextX: 136,
  };
}

for (const viewType of ['grid6', 'grid4', 'grid4old', 'front'] as const) {
  test(`ffmpeg smoke: ${viewType}`, () => {
    const out = path.join(tmpRoot, `smoke-${viewType}.mp4`);
    const prepared = prepareComposeExport(
      makeRequest(viewType, { layout: testLayout(viewType) }),
      out,
    );

    const r = spawnSync(ffmpeg, prepared.args, {
      encoding: 'utf8',
      maxBuffer: 1 << 24,
    });
    expect(
      r.status,
      `ffmpeg stderr tail:\n${(r.stderr || '').slice(-2000)}`,
    ).toBe(0);
    expect(fs.statSync(out).size).toBeGreaterThan(1000);

    // Output must decode cleanly end to end
    const dec = spawnSync(
      ffmpeg,
      ['-v', 'error', '-i', out, '-f', 'null', '-'],
      { encoding: 'utf8' },
    );
    expect(dec.status).toBe(0);
    expect(dec.stderr.trim()).toBe('');

    const L = testLayout(viewType);
    const barY = L.videoHeight;
    const brandY = barY + L.padding;
    const titleY = brandY + L.brandSize + L.gap;
    // Brand line, then the timestamp beneath it — both inside the bar.
    // YMAX > 100 distinguishes rendered glyphs (white ≈ 230) from the dark
    // 0x111111 bar (YMAX ≈ 31); the old YAVG > 18 passed on empty bar.
    expect(
      regionLuma(out, `300:${L.brandSize}:${L.leftTextX}:${brandY}`, 1, 'YMAX'),
    ).toBeGreaterThan(100);
    expect(
      regionLuma(out, `700:${L.titleSize}:${L.leftTextX}:${titleY}`, 1, 'YMAX'),
    ).toBeGreaterThan(100);
    // Location is right-aligned (apostrophe / % / CJK text)
    const locBand = 400;
    expect(
      regionLuma(
        out,
        `${locBand}:${L.subSize}:${L.width - locBand - L.hPad}:${brandY}`,
        1,
        'YMAX',
      ),
    ).toBeGreaterThan(100);
    // Nothing may spill out of the bar onto the video above it
    expect(regionLuma(out, `${L.width}:8:0:${barY - 10}`, 1)).toBeLessThan(200);

    if (prepared.tmpDir)
      fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
  });
}

test('drive window text switches over time', () => {
  const out = path.join(tmpRoot, 'smoke-drive.mp4');
  const L = testLayout('front');
  const prepared = prepareComposeExport(
    makeRequest('front', { layout: L }),
    out,
  );
  const r = spawnSync(ffmpeg, prepared.args, {
    encoding: 'utf8',
    maxBuffer: 1 << 24,
  });
  expect(r.status).toBe(0);

  // Drive text is right-aligned on the bar's lower row
  const y = L.videoHeight + L.barHeight - L.subSize - L.padding;
  const crop = `420:${L.subSize}:${L.width - 420 - L.hPad}:${y}`;
  const early = regionLuma(out, crop, 0.5, 'YMAX');
  const late = regionLuma(out, crop, 1.5, 'YMAX');
  // Both windows have text (green glyphs ≈ 138); the bare bar is ~31
  expect(early).toBeGreaterThan(100);
  expect(late).toBeGreaterThan(100);
  if (prepared.tmpDir)
    fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
});

test('an unreadable overlay icon is dropped, not handed to ffmpeg', () => {
  // A packaged build resolved the icon inside app.asar: fs.statSync could read
  // it, ffmpeg could not, and the entire export failed with
  // "Error opening input file …app.asar\dist\tesla-icon.png".
  const missing = path.join(tmpRoot, 'does-not-exist.png');
  const prepared = prepareComposeExport(
    makeRequest('front', { layout: testLayout('front') }),
    path.join(tmpRoot, 'noicon.mp4'),
    { iconPath: missing },
  );

  expect(prepared.args).not.toContain(missing);
  expect(graphOf(prepared)).not.toContain('teslaicon');

  // And it still encodes.
  const r = spawnSync(ffmpeg, prepared.args, {
    encoding: 'utf8',
    maxBuffer: 1 << 24,
  });
  expect(r.status, (r.stderr || '').slice(-800)).toBe(0);
  if (prepared.tmpDir)
    fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
});

test('a real overlay icon is added as the last input', () => {
  const icon = path.join(process.cwd(), 'public', 'tesla-icon.png');
  const prepared = prepareComposeExport(
    makeRequest('front', { layout: testLayout('front') }),
    path.join(tmpRoot, 'icon.mp4'),
    { iconPath: icon },
  );
  const inputs = prepared.args.filter((a) => a === '-i').length;
  expect(prepared.args[prepared.args.lastIndexOf('-i') + 1]).toBe(icon);
  expect(graphOf(prepared)).toContain(`[${inputs - 1}:v]scale=`);
  if (prepared.tmpDir)
    fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
});

/**
 * CJK text must land on a face that actually has the glyphs.
 *
 * The luma assertions above are blind to the failure this guards against: a
 * tofu box is just as bright as a real glyph. macOS dropped PingFang from the
 * fixed `/System/Library/Fonts/PingFang.ttc` path on some releases, the
 * resolver fell through to Arial, and every 年/月/日 and Chinese place name in
 * the exported bar rendered as boxes while the tests stayed green.
 */
test('CJK overlay text resolves to a CJK-capable font, not a Latin fallback', () => {
  const prepared = prepareComposeExport(
    makeRequest('front', { layout: testLayout('front') }),
    path.join(tmpRoot, 'font.mp4'),
  );
  const cjkFaceRe =
    /(PingFang|Hiragino.?Sans|Heiti|Songti|Kaiti|YaHei|msyh|SimSun|SimHei|NotoSansCJK|NotoSerifCJK|SourceHanSans|WenQuanYi|Arial.?Unicode)/i;

  let checked = 0;
  for (const filter of graphOf(prepared).split(';')) {
    if (!filter.includes('drawtext=')) continue;
    const textFile = filter.match(/textfile='([^']+)'/)?.[1];
    if (!textFile) continue;
    const text = fs.readFileSync(textFile.replace(/\\:/g, ':'), 'utf8');
    if (!/[\u3000-\u9fff]/.test(text)) continue;

    checked++;
    const font = filter.match(/fontfile='([^']+)'/)?.[1];
    expect(font, `no fontfile for CJK text ${text}`).toBeTruthy();
    const fontPath = font!.replace(/\\:/g, ':');
    expect(fs.existsSync(fontPath), `${fontPath} must exist`).toBe(true);
    expect(
      path.basename(fontPath),
      `"${text}" needs a CJK-capable face`,
    ).toMatch(cjkFaceRe);
  }
  expect(checked, 'the request must exercise CJK overlay text').toBeGreaterThan(
    0,
  );

  if (prepared.tmpDir)
    fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
});

/**
 * …and the resolved face must genuinely differ from a Latin-only one. A `.ttc`
 * opens on face 0, so a collection whose first face has no ideographs would
 * pass the name check above and still draw boxes.
 */
test('the resolved CJK font renders different pixels than a Latin face', () => {
  const latin = {
    darwin: '/System/Library/Fonts/Supplemental/Arial.ttf',
    win32: 'C:\\Windows\\Fonts\\arial.ttf',
  }[process.platform as string];
  test.skip(
    !latin || !fs.existsSync(latin),
    'no Latin-only reference font on this platform',
  );

  const prepared = prepareComposeExport(
    makeRequest('front', { layout: testLayout('front') }),
    path.join(tmpRoot, 'font-pixels.mp4'),
  );
  const cjk = graphOf(prepared)
    .split(';')
    .filter((f) => f.includes('drawtext='))
    .map((f) => ({
      font: f.match(/fontfile='([^']+)'/)?.[1],
      textFile: f.match(/textfile='([^']+)'/)?.[1],
    }))
    .find(
      (d) => d.font && d.textFile && /[\u3000-\u9fff]/.test(readOr(d.textFile)),
    );
  expect(cjk, 'a CJK drawtext must exist').toBeTruthy();

  const text = readOr(cjk!.textFile);
  const render = (font: string) => {
    const out = path.join(tmpRoot, `glyphs-${path.basename(font)}.png`);
    const r = spawnSync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=900x80:d=1',
        '-frames:v',
        '1',
        '-vf',
        `drawtext=fontfile='${font.replace(/\\/g, '/').replace(/:/g, '\\:')}':textfile='${cjk!.textFile}':expansion=none:fontcolor=white:fontsize=34:x=10:y=20`,
        out,
      ],
      { encoding: 'utf8' },
    );
    expect(r.status, `render with ${font}: ${r.stderr}`).toBe(0);
    return crypto
      .createHash('sha256')
      .update(fs.readFileSync(out))
      .digest('hex');
  };

  expect(
    render(cjk!.font!.replace(/\\:/g, ':')),
    `"${text}" rendered identically with the Latin font — the resolved face has no ideographs`,
  ).not.toBe(render(latin!));

  if (prepared.tmpDir)
    fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
});

test('a long export does not blow the command-line limit', () => {
  // One gated drawtext per second is ~240 chars. Past ~150 windows the
  // filtergraph exceeded Windows' 32767-char argv limit and ffmpeg never
  // spawned, so this has to travel as a script file.
  const windows = Array.from({ length: 600 }, (_, i) => ({
    start: i,
    end: i + 1,
    text: `2026年07月26日 周日 ${String(i % 24).padStart(2, '0')}:00:00`,
  }));
  const prepared = prepareComposeExport(
    makeRequest('front', {
      durationSeconds: 600,
      layout: testLayout('front'),
      overlay: {
        showTime: true,
        showLocation: true,
        showDriveData: true,
        locationText: '深圳 宝安公园路',
        timeWindows: windows,
        driveWindows: windows.map((w) => ({ ...w, text: '45 km/h  D  AP' })),
      },
    }),
    path.join(tmpRoot, 'long.mp4'),
  );

  const graph = graphOf(prepared);
  expect(graph.length).toBeGreaterThan(32767);
  for (const arg of prepared.args) expect(arg.length).toBeLessThan(32767);
  if (prepared.tmpDir)
    fs.rmSync(prepared.tmpDir, { recursive: true, force: true });
});
