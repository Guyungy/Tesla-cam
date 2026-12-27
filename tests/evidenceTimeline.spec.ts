import { expect, test } from '@playwright/test';

import { stepEvidenceFrame } from '../src/utils/evidenceFrames';
import { buildEvidenceTimeline } from '../src/utils/evidenceTimeline';
import { parseEvent } from '../src/utils/readEvent';
import type { CamClip } from '../src/utils/types';

function box(kind: string, body: Buffer) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + body.length);
  header.write(kind, 4);
  return Buffer.concat([header, body]);
}

function video(stamp: string, duration: number, deltas: number[] = []) {
  const header = Buffer.alloc(20);
  header.writeUInt32BE(1000, 12);
  header.writeUInt32BE(Math.round(duration * 1000), 16);
  const handler = Buffer.alloc(12);
  handler.write('vide', 8);
  const times = Buffer.alloc(8 + deltas.length * 8);
  times.writeUInt32BE(deltas.length, 4);
  deltas.forEach((delta, i) => {
    times.writeUInt32BE(1, 8 + i * 8);
    times.writeUInt32BE(delta, 12 + i * 8);
  });
  const track = box(
    'trak',
    box(
      'mdia',
      Buffer.concat([
        box('mdhd', header),
        box('hdlr', handler),
        box('minf', box('stbl', box('stts', times))),
      ]),
    ),
  );
  const moov = box('moov', Buffer.concat([box('mvhd', header), track]));
  return new File([moov], '2026-01-01_' + stamp + '-front.mp4');
}

function manual(videos: File[]): CamClip {
  return {
    name: '2026-01-01_10-01-01',
    type: 'saved',
    saveType: 'manual',
    event: parseEvent({ timestamp: '2026-01-01T10:01:00' }),
    videos,
  };
}

test('front evidence uses measured seconds, deduplicates copies and joins recent files', async () => {
  const clip = manual([video('09-59-55', 59.7), video('10-00-56', 4.4)]);
  const recent: CamClip = {
    name: 'recent',
    type: 'recent',
    videos: [
      video('10-00-56', 45),
      video('10-01-01', 60),
      video('10-02-01', 60),
    ],
  };
  const signal = new AbortController().signal;
  const timeline = await buildEvidenceTimeline(clip, [recent, clip], signal);
  try {
    expect(timeline.hasContinuation).toBe(true);
    expect(timeline.savedSeconds).toBeCloseTo(63.7);
    expect(timeline.duration).toBeCloseTo(124.1);
    expect(timeline.segments.map((s) => s.file)).toEqual([
      ...clip.videos,
      recent.videos[1],
    ]);
    expect(timeline.segments[2].startSeconds).toBeCloseTo(64.1);
  } finally {
    timeline.dispose();
  }
});

test('missing, overlapping or unrelated recordings do not extend the save', async () => {
  const clip = manual([video('10-00-00', 60)]);
  clip.id = '1/f:/teslacam/savedclips/clip';
  for (const other of [
    { id: '1/f:/teslacam/recentclips', file: video('10-01-03', 50) },
    { id: '1/f:/teslacam/recentclips', file: video('10-00-57', 50) },
    { id: '1/g:/teslacam/recentclips', file: video('10-01-00', 50) },
  ]) {
    const recent: CamClip = {
      id: other.id,
      name: 'recent',
      type: 'recent',
      videos: [other.file],
    };
    const timeline = await buildEvidenceTimeline(
      clip,
      [recent],
      new AbortController().signal,
    );
    try {
      expect(timeline.duration).toBe(60);
      expect(timeline.hasContinuation).toBe(false);
    } finally {
      timeline.dispose();
    }
  }
});

test('frame stepping follows variable sample times, ignoring the terminal discard sample', async () => {
  const clip = manual([
    video('10-00-58', 1, [16, 30, 954, 1]),
    video('10-00-59', 1, [19, 34, 947, 1]),
  ]);
  const signal = new AbortController().signal;
  const t = await buildEvidenceTimeline(clip, [], signal);
  try {
    expect(await stepEvidenceFrame(t, 0.02, 1, signal)).toBeCloseTo(0.046, 6);
    expect(await stepEvidenceFrame(t, 0.046, 1, signal)).toBe(1);
    expect(await stepEvidenceFrame(t, 1, -1, signal)).toBeCloseTo(0.046, 6);
    expect(await stepEvidenceFrame(t, 1, 1, signal)).toBeCloseTo(1.019, 6);
    expect(await stepEvidenceFrame(t, 1.053, 1, signal)).toBeCloseTo(1.053, 6);
    expect(await stepEvidenceFrame(t, 0, -1, signal)).toBe(0);
  } finally {
    t.dispose();
  }
});
