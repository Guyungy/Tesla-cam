// Run with Node 24: node --test tests/evidenceExport.node.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import ffmpeg from 'ffmpeg-static';

import { exportEvidence } from '../electron/evidenceExport.ts';
import type { EvidenceExportRequest } from '../electron/evidenceTypes.ts';

const request: EvidenceExportRequest = {
  timestamp: '2026-09-13_11-00-04',
  segments: [
    { path: path.resolve('2026-09-13_11-00-00-front.mp4'), from: 2, to: 4 },
    { path: path.resolve('2026-09-13_11-00-04-front.mp4'), from: 0, to: 4 },
  ],
  shots: [1.025, 2, 5.9999],
  location: '示例路',
  signalReview: '无法判断',
};

test('rejects invalid or discontinuous time ranges before encoding', async () => {
  const {
    segments: [a, b],
  } = request;
  const check = (params: Partial<EvidenceExportRequest>, message: RegExp) =>
    assert.rejects(
      exportEvidence(
        'unused',
        '',
        { ...request, ...params },
        new AbortController().signal,
      ),
      message,
    );
  await check({ timestamp: '../other' }, /时间/);
  await check({ shots: [0, 1, 6] }, /三帧/);
  await check({ shots: [2, 1, 3] }, /三帧/);
  await check({ shots: [1, NaN, 3] }, /三帧/);
  await check({ segments: [a] }, /时长/);
  await check({ segments: [{ ...a, to: 63 }] }, /时长/);
  await check({ segments: [a, a, a] }, /不连续/);
  await check(
    { segments: [{ ...a, path: a.path.replace('front.mp4', 'back.mp4') }] },
    /前摄/,
  );
  await check(
    { segments: [a, { ...b, path: b.path.replace('11-00-04', '11-01-04') }] },
    /不连续/,
  );
});

test('exports three exact original frames and a decodable clip across a file boundary', async (t) => {
  assert.ok(ffmpeg);
  const bin = ffmpeg;
  const run = (...args: string[]) =>
    execFileSync(bin, ['-nostdin', '-v', 'error', '-xerror', ...args], {
      windowsHide: true,
    });
  const scratch = path.resolve('test-results');
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(path.join(scratch, '变道 % '));
  t.after(async () => {
    assert.equal(path.dirname(root), scratch);
    await rm(root, { recursive: true, force: true });
  });
  const segments = request.segments.map((s) => ({
    ...s,
    path: path.join(root, path.basename(s.path)),
  }));
  for (const [i, s] of segments.entries()) {
    const source = i ? 'testsrc' : 'testsrc2';
    run(
      '-f',
      'lavfi',
      '-i',
      `${source}=r=20:s=320x180:d=${i ? 4 : 6}`,
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      s.path,
    );
  }
  const save = (segmentsToSave = segments) =>
    exportEvidence(
      bin,
      root,
      { ...request, segments: segmentsToSave },
      new AbortController().signal,
    );
  const dir = await save();
  const files = (await readdir(dir)).sort();
  assert.deepEqual(files, [
    '01_变道过程.mp4',
    '02_变道前.png',
    '03_变道中.png',
    '04_变道后.png',
    '事件信息.txt',
  ]);
  // Decode all exported frames, counting them with one byte per frame.
  const video = run(
    '-i',
    path.join(dir, files[0]),
    '-vf',
    'scale=1:1',
    '-pix_fmt',
    'gray',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    'pipe:1',
  );
  assert.equal(video.length, 120);
  // Between frames, exactly on the cut, and just before EOF.
  for (const [index, frame] of [60, 0, 79].entries()) {
    const rgb = [
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ];
    const raw = run(
      '-i',
      segments[index ? 1 : 0].path,
      '-vf',
      `select=eq(n\\,${frame})`,
      ...rgb,
    );
    const image = run('-i', path.join(dir, files[index + 1]), ...rgb);
    assert.ok(image.equals(raw));
  }
  const notes = await readFile(path.join(dir, files[4]), 'utf8');
  assert.match(notes, /无法判断/);
  assert.match(notes, /11-00-04-front\.mp4/);
  assert.ok(!notes.includes(root));
  const previous = await readdir(root);
  await assert.rejects(
    save([segments[0], { ...segments[1], to: 6 }]),
    /不完整/,
  );
  assert.deepEqual(await readdir(root), previous);
  const controller = new AbortController();
  const canceled = exportEvidence(
    bin,
    root,
    { ...request, segments },
    controller.signal,
  );
  controller.abort();
  await assert.rejects(canceled);
  assert.deepEqual(await readdir(root), previous);
  const single = await save([{ ...segments[0], from: 0, to: 6 }]);
  assert.notEqual(single, dir);
  assert.deepEqual((await readdir(single)).sort(), files);
});
