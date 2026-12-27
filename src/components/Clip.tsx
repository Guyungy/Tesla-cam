import clsx from 'clsx';
import dayjs from 'dayjs';
import { memo } from 'react';

import { type TranslationKey, useI18n } from '../i18n';
import {
  type CamClip,
  type CamName,
  estimateClipMinutes,
  footageCacheKey,
  formatEventReason,
  manualSaveTime,
  parseEventCamera,
  parseTime,
} from '../utils';
import { ClipType } from './ClipType';
import { Thumb } from './Thumb';

type Props = {
  item: CamClip;
  active: boolean;
  onClick: (clip: CamClip) => void;
};

const CAM_SHORT_KEYS: Record<CamName, TranslationKey> = {
  front: 'cam.front',
  back: 'cam.back',
  left: 'cam.left',
  right: 'cam.right',
  left_pillar: 'cam.left_pillar',
  right_pillar: 'cam.right_pillar',
};

export const Clip = memo(function Clip({ item, active, onClick }: Props) {
  const { t } = useI18n();
  const saved = manualSaveTime(item);
  const time = saved ?? dayjs(parseTime(item.name));
  const location = item.event
    ? [item.event.city, item.event.street].filter(Boolean).join(' ') ||
      t('sidebar.unknownLocation')
    : t('sidebar.unknownLocation');

  const reasonLabel = formatEventReason(item.event?.reason, t);
  const triggerCam = parseEventCamera(item.event?.camera);
  const approxMinutes = estimateClipMinutes(item);

  return (
    <button
      className={clsx(
        // Fixed 72px height (p-2 + h-14) matches Sidebar virtualized row geometry
        'group @container relative flex w-full gap-2.5 rounded-lg p-2 text-left transition-colors [contain-intrinsic-size:auto_72px] [content-visibility:auto]',
        active
          ? 'bg-brand-primary/[0.12] ring-brand-primary/35 ring-1'
          : 'hover:bg-white/[0.045]',
      )}
      onClick={() => onClick(item)}
    >
      {active && (
        <span className="bg-brand-primary absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full" />
      )}

      {/* Thumbnail — fixed 16:9 ratio */}
      <div className="relative h-14 w-24 flex-shrink-0 overflow-hidden rounded-md bg-neutral-800 ring-1 ring-white/[0.06] @max-[240px]:w-16">
        <Thumb
          file={item.thumb}
          videoFile={
            item.videos.find((v) => v.name.includes('-front')) ?? item.videos[0]
          }
          cacheKey={footageCacheKey(item)}
        />
        {triggerCam && (
          <span className="bg-brand-primary/85 pointer-events-none absolute bottom-1 left-1 rounded px-1 py-px text-[9px] leading-tight font-medium text-white shadow-sm backdrop-blur-xs">
            {t(CAM_SHORT_KEYS[triggerCam])}
          </span>
        )}
        <span className="pointer-events-none absolute right-1 bottom-1 rounded bg-black/75 px-1 py-px font-mono text-[9px] leading-tight text-white/90 tabular-nums backdrop-blur-xs">
          {approxMinutes}m
        </span>
      </div>

      {/* Info */}
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="truncate text-[13px] font-semibold text-neutral-100 tabular-nums">
            {saved ? (
              <>
                <span className="hidden @[275px]:inline">
                  {saved.format('MM/DD')}{' '}
                </span>
                {saved.format('HH:mm:ss')}
              </>
            ) : (
              time.format(t('format.clipDate'))
            )}
          </span>
          <ClipType clip={item} />
        </div>
        <span className="truncate text-xs text-neutral-400">{location}</span>
        {reasonLabel && (
          <span
            className="truncate text-[11px] text-neutral-500"
            title={item.event?.reason}
          >
            {reasonLabel}
          </span>
        )}
      </div>
    </button>
  );
});
