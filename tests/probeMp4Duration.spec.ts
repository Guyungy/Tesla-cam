import { expect, test } from '@playwright/test';

import { genFootage, revokeFootage } from '../src/utils/genFootage';
import { probeMp4DurationFromFile } from '../src/utils/probeMp4Duration';

function box(type: string, body: Buffer, extended = false) {
  const header = Buffer.alloc(extended ? 16 : 8);
  const size = header.length + body.length;
  header.writeUInt32BE(extended ? 1 : size);
  header.write(type, 4);
  if (extended) header.writeBigUInt64BE(BigInt(size), 8);
  return Buffer.concat([header, body]);
}

function movie(version = 0, padding = 0) {
  const body = Buffer.alloc(version ? 32 : 20);
  body[0] = version;
  body.writeUInt32BE(1000, version ? 20 : 12);
  if (version) body.writeBigUInt64BE(60500n, 24);
  else body.writeUInt32BE(60500, 16);
  return box(
    'moov',
    Buffer.concat([
      box('free', Buffer.alloc(padding)),
      box('mvhd', body, version === 1),
      box('trak', Buffer.alloc(256 * 1024)),
    ]),
    version === 1,
  );
}

class MeasuredFile extends File {
  reads = 0;
  bytes = 0;
  override slice(start?: number, end?: number) {
    const chunk = super.slice(start, end);
    this.reads++;
    this.bytes += chunk.size;
    return chunk;
  }
}

const ftyp = box('ftyp', Buffer.alloc(24));
const mdat = box('mdat', Buffer.alloc(128 * 1024));

test('fast start reads one window and trailing moov reads two', async () => {
  for (const trailing of [false, true]) {
    const moov = movie();
    const file = new MeasuredFile(
      trailing ? [ftyp, mdat, moov] : [ftyp, moov, mdat],
      'front.mp4',
    );
    expect(await probeMp4DurationFromFile(file)).toBe(60.5);
    expect(file.reads).toBe(trailing ? 2 : 1);
    expect(file.bytes).toBeLessThanOrEqual(trailing ? 8192 : 4096);
  }
});

test('extended mvhd after large padding needs only the headers', async () => {
  const file = new MeasuredFile([ftyp, movie(1, 600 * 1024)], 'front.mp4');
  expect(await probeMp4DurationFromFile(file)).toBe(60.5);
  expect(file.reads).toBe(2);
});

test('malformed boxes and invalid durations return zero for metadata fallback', async () => {
  for (const data of [
    movie().subarray(0, 40),
    box('moov', box('mvhd', Buffer.alloc(1))),
    box('moov', box('mvhd', Buffer.alloc(20))),
    box('moov', box('mvhd', Buffer.alloc(20, 255))),
    Buffer.alloc(0),
  ])
    expect(await probeMp4DurationFromFile(new File([data], 'bad.mp4'))).toBe(0);
});

test('switching clips stops queued duration reads', async () => {
  const controller = new AbortController();
  const data = movie();
  const files = Array.from(
    { length: 30 },
    (_, i) =>
      new MeasuredFile(
        [data],
        '2026-01-01_12-00-' + String(i).padStart(2, '0') + '-front.mp4',
      ),
  );
  const footage = await genFootage(
    files,
    () => controller.abort(),
    controller.signal,
  );
  revokeFootage(footage);
  expect(files.filter((file) => file.reads)).toHaveLength(6);
});
