import type { CamClip, CamClipEvent } from './types';

export function parseClipType(path?: string): CamClip['type'] {
  if (path === 'SavedClips') {
    return 'saved';
  }
  if (path === 'SentryClips') {
    return 'sentry';
  }
}

export function parseSaveType(event?: CamClipEvent): CamClip['saveType'] {
  if (typeof event?.reason !== 'string') {
    return;
  }
  if (event.reason === 'vehicle_auto_emergency_braking') {
    return 'aeb';
  }
  // Icon, launcher and multifunction button saves share this prefix.
  if (event.reason.startsWith('user_interaction_dashcam_')) {
    return 'manual';
  }
}
