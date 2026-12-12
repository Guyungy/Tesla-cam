import clsx from 'clsx';

import { useI18n } from '../i18n';
import type { CamClip } from '../utils';

export function ClipType({ clip }: { clip: CamClip }) {
  const { t } = useI18n();

  const base =
    'shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-tight font-medium whitespace-nowrap ring-1 ring-inset';

  if (clip.saveType === 'manual') {
    return (
      <span
        className={clsx(
          base,
          'bg-emerald-500/15 text-emerald-300 ring-emerald-400/25',
        )}
      >
        {t('clipType.manual')}
      </span>
    );
  }
  if (clip.saveType === 'aeb') {
    return (
      <span
        className={clsx(base, 'bg-rose-500/20 text-rose-200 ring-rose-400/35')}
      >
        {t('clipType.aeb')}
      </span>
    );
  }

  if (clip.type === 'recent') {
    return (
      <span
        className={clsx(base, 'bg-sky-500/15 text-sky-300 ring-sky-400/25')}
      >
        {t('clipType.recent')}
      </span>
    );
  }
  if (clip.type === 'saved') {
    return (
      <span
        className={clsx(
          base,
          'bg-emerald-500/15 text-emerald-300 ring-emerald-400/25',
        )}
      >
        {t('clipType.saved')}
      </span>
    );
  }
  if (clip.type === 'sentry') {
    return (
      <span
        className={clsx(base, 'bg-red-500/15 text-red-300 ring-red-400/30')}
      >
        {t('clipType.sentry')}
      </span>
    );
  }

  return null;
}
