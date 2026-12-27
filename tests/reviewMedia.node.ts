import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ReviewMedia } from '../src/components/evidence/reviewMedia.ts';

function segment(name: string) {
  return { url: 'teslacam://local/' + name, file: new File(['test'], name) };
}

test('short review and full preview reuse at most two complete original files', async (t) => {
  const cache = new ReviewMedia();
  const first = segment('first'),
    second = segment('second');
  const read = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('test', { headers: { 'Content-Length': '4' } }),
  );
  const revoke = t.mock.method(URL, 'revokeObjectURL');
  const [a, b, c] = await Promise.all([
    cache.prepare(first),
    cache.prepare(first),
    cache.prepare(second),
  ]);
  assert.ok(a && c && a !== c);
  assert.equal(a, b);
  assert.equal(cache.source(first), a);
  assert.equal(await cache.prepare(segment('third')), undefined);
  assert.equal(read.mock.callCount(), 2);
  cache.dispose();
  assert.equal(revoke.mock.callCount(), 2);
  assert.equal(cache.source(first), first.url);
});

test('a stale read or incomplete stream cannot replace the new vehicle source', async (t) => {
  const cache = new ReviewMedia();
  const part = segment('front');
  let signal: AbortSignal | null | undefined;
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, options: RequestInit) => {
      signal = options.signal;
      return new Response(signal?.aborted ? '' : 'test', {
        headers: { 'Content-Length': '4' },
      });
    },
  );
  const pending = cache.prepare(part);
  cache.dispose();
  assert.ok(signal?.aborted);
  assert.equal(await pending, undefined);
  assert.equal(cache.source(part), part.url);
  t.mock.restoreAll();
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('mp', { headers: { 'Content-Length': '4' } }),
  );
  assert.equal(await cache.prepare(part), undefined);
  assert.equal(cache.source(part), part.url);
  cache.dispose();
});
