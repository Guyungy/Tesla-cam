import type { TranslationKey } from '../i18n';
import type { CamClip, CamName } from './types';

type TranslateFn = (
  key: TranslationKey,
  params?: Record<string, string | number>,
) => string;

/**
 * Translate raw TeslaCam `event.json` reason codes into concise user-facing labels.
 */
export function formatEventReason(
  reason: string | undefined,
  t: TranslateFn,
): string | undefined {
  if (!reason) return undefined;
  const r = reason.trim().toLowerCase();
  if (!r) return undefined;

  if (r === 'user_interaction_honk') return t('reason.honk');
  if (r === 'user_interaction_dashcam_icon_tapped')
    return t('reason.manualIcon');
  if (
    r === 'user_interaction_dashcam_launcher_action_tapped' ||
    r === 'user_interaction_dashcam_panel_save'
  ) {
    return t('reason.manualLauncher');
  }
  if (r === 'user_interaction_dashcam_multifunction_selected') {
    return t('reason.manualMultifunction');
  }
  if (r.startsWith('user_interaction_dashcam')) {
    return t('clipType.manual');
  }
  if (r === 'vehicle_auto_emergency_braking') return t('reason.aeb');
  if (r === 'sentry_aware_object_detection') return t('reason.sentryObject');
  if (r.startsWith('sentry_aware_accel') || r.startsWith('sentry_accel')) {
    return t('reason.sentryAccel');
  }
  if (r.startsWith('sentry')) return t('reason.sentryOther');
  if (r.includes('accel') || r.includes('collision') || r.includes('crash')) {
    return t('reason.accel');
  }

  return reason.replace(/_/g, ' ');
}

/**
 * Map TeslaCam `event.json` numeric camera IDs to internal camera names.
 */
export function parseEventCamera(camera?: string): CamName | undefined {
  const map: Record<string, CamName> = {
    '0': 'front',
    '3': 'left',
    '4': 'right',
    '5': 'back',
    '6': 'left_pillar',
    '7': 'right_pillar',
  };
  return camera ? map[camera] : undefined;
}

/**
 * Estimate clip duration from unique 1-minute segment timestamps in `clip.videos`
 * without performing extra disk I/O for offscreen virtualized cards.
 */
export function estimateClipMinutes(clip: CamClip): number {
  const stamps = new Set<string>();
  for (const v of clip.videos) {
    if (v.name.length >= 19) stamps.add(v.name.slice(0, 19));
  }
  return Math.max(1, stamps.size);
}
