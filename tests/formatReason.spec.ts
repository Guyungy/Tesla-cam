import { expect, test } from '@playwright/test';

import { locales } from '../src/i18n/locales';
import {
  estimateClipMinutes,
  formatEventReason,
  parseEventCamera,
} from '../src/utils/formatReason';
import type { CamClip, FileLike } from '../src/utils/types';

const tZh = (key: keyof (typeof locales)['zh-CN']) => locales['zh-CN'][key];
const tEn = (key: keyof (typeof locales)['en']) => locales['en'][key];

test('formatEventReason maps TeslaCam snake_case reason codes into localized copy', () => {
  expect(formatEventReason('user_interaction_honk', tZh)).toBe('鸣笛保存');
  expect(
    formatEventReason('user_interaction_dashcam_launcher_action_tapped', tZh),
  ).toBe('快捷栏手动保存');
  expect(formatEventReason('sentry_aware_object_detection', tZh)).toBe(
    '哨兵移动检测',
  );
  expect(formatEventReason('sentry_aware_accel_0.582', tZh)).toBe(
    '哨兵震动告警',
  );
  expect(formatEventReason('vehicle_auto_emergency_braking', tEn)).toBe(
    'Auto emergency braking',
  );
  expect(formatEventReason('custom_future_trigger', tEn)).toBe(
    'custom future trigger',
  );
  expect(formatEventReason(undefined, tZh)).toBeUndefined();
});

test('parseEventCamera resolves Tesla numeric camera IDs', () => {
  expect(parseEventCamera('0')).toBe('front');
  expect(parseEventCamera('3')).toBe('left');
  expect(parseEventCamera('4')).toBe('right');
  expect(parseEventCamera('5')).toBe('back');
  expect(parseEventCamera('99')).toBeUndefined();
});

test('estimateClipMinutes counts unique 1-minute segment timestamps across cameras', () => {
  const stub = (name: string): FileLike => ({
    name,
    size: 0,
    type: 'video/mp4',
    slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }),
    arrayBuffer: async () => new ArrayBuffer(0),
    text: async () => '',
  });
  const clip: CamClip = {
    name: '2026-07-26_17-22-00',
    videos: [
      stub('2026-07-26_17-21-00-front.mp4'),
      stub('2026-07-26_17-21-00-back.mp4'),
      stub('2026-07-26_17-22-00-front.mp4'),
      stub('2026-07-26_17-22-00-left_repeater.mp4'),
    ],
  };
  expect(estimateClipMinutes(clip)).toBe(2);
});
