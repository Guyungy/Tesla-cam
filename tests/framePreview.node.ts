import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  capturePicture,
  drawPictures,
} from '../src/components/evidence/framePreview.ts';

const box = { x: 0.4, y: 0.55, width: 0.12, height: 0.15 };

// Exercise scheduling and media events without opening a browser or a drive.
function setup(t: TestContext) {
  const requests: string[] = [];
  const draws: string[] = [];
  const released: string[] = [];
  class Decoder extends EventTarget {
    currentTime = 0;
    readyState = 0;
    videoWidth = 2896;
    videoHeight = 1876;
    url = '';
    set src(url: string) {
      const retry = requests.includes(url);
      requests.push(url);
      this.url = url;
      this.dispatchEvent(new Event('loadedmetadata'));
      if (!retry && url === 'stall') return;
      if (url === 'broken' || (!retry && url === 'transient')) {
        this.dispatchEvent(new Event('error'));
        return;
      }
      this.readyState = 2;
      if (url === 'wrong-time') this.currentTime = 0;
      this.dispatchEvent(new Event('timeupdate'));
    }
    removeAttribute() {}
    load() {
      released.push(this.url);
    }
  }
  const canvas = () =>
    ({
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: (video: Decoder) => draws.push(video.url),
      }),
      toDataURL: () => 'data:image/jpeg,test',
    }) as unknown as HTMLCanvasElement;
  const document = {
    createElement: (tag: string) =>
      tag === 'video' ? new Decoder() : canvas(),
  };
  const window = { setTimeout: (fn: () => void) => setTimeout(fn, 1) };
  Object.assign(globalThis, { document, window });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'window');
  });
  return { requests, draws, released, canvas };
}

test('a stalled thumbnail retries behind other visible vehicles', async (t) => {
  const { requests, draws, released } = setup(t);
  const { signal } = new AbortController();
  await Promise.all([
    capturePicture('stall', 1, signal, box),
    capturePicture('next', 2, signal, box),
  ]);
  assert.deepEqual(requests, ['stall', 'next', 'stall']);
  assert.deepEqual(released, requests);
  assert.deepEqual(draws, ['next', 'stall']);
});

test('a broken thumbnail gives up after one retry and leaves the queue usable', async (t) => {
  const { requests, draws, released } = setup(t);
  const { signal } = new AbortController();
  await assert.rejects(
    capturePicture('broken', 1, signal, box),
    /decode failed/,
  );
  await capturePicture('next', 2, signal, box);
  assert.deepEqual(requests, ['broken', 'broken', 'next']);
  assert.deepEqual(released, requests);
  assert.deepEqual(draws, ['next']);
});

test('switching the filter cancels active and queued work without stale photos', async (t) => {
  const { requests, draws, released } = setup(t);
  const old = new AbortController();
  const first = capturePicture('stall', 1, old.signal, box);
  const queued = capturePicture('obsolete', 1, old.signal, box);
  await Promise.resolve();
  old.abort();
  await Promise.all([
    assert.rejects(first, { name: 'AbortError' }),
    assert.rejects(queued, { name: 'AbortError' }),
    capturePicture('current', 1, new AbortController().signal, box),
  ]);
  assert.deepEqual(requests, ['stall', 'current']);
  assert.deepEqual(released, requests);
  assert.deepEqual(draws, ['current']);
});

test('scene and detail retry together and reject a frame at the wrong timestamp', async (t) => {
  const { requests, draws, released, canvas } = setup(t);
  const { signal } = new AbortController();
  const scene = canvas();
  const detail = canvas();
  const views = [
    { canvas: scene, width: 960 },
    { canvas: detail, width: 540, box, rearOnly: true },
  ];
  await drawPictures('transient', 1, signal, views);
  await assert.rejects(drawPictures('wrong-time', 3, signal, views), /timeout/);
  assert.deepEqual(requests, [
    'transient',
    'transient',
    'wrong-time',
    'wrong-time',
  ]);
  assert.deepEqual(released, requests);
  assert.deepEqual(draws, ['transient', 'transient']);
  assert.deepEqual([scene.width, detail.width, detail.height], [960, 540, 360]);
});
