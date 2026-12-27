import { supplementalReview } from '../../../electron/laneTrackAt';
import type { LaneCandidate } from '../../../electron/laneTypes';

export function signalLabel(c: LaneCandidate, zh: boolean) {
  const risk = c.signal.details?.risk;
  if (risk === 'opposite-glint') return zh ? '对侧微亮' : 'Opposite glint';
  if (risk === 'late') return zh ? '疑似迟闪' : 'Possibly late';
  if (risk === 'bilateral') return zh ? '双侧变化' : 'Both sides';
  if (risk === 'hidden') return zh ? '灯光不清' : 'Obscured';
  if (supplementalReview(c)) return zh ? '灯光待确认' : 'Check lights';
  const { status } = c.signal;
  return zh
    ? { suspect: '疑似未打灯', unclear: '无法判断', flashing: '可见闪烁' }[
        status
      ]
    : {
        suspect: 'No flash seen',
        unclear: 'Unclear',
        flashing: 'Blink detected',
      }[status];
}
export function signalColor(c: LaneCandidate) {
  if (supplementalReview(c)) return 'text-sky-300';
  const { status } = c.signal;
  return {
    suspect: 'text-amber-300',
    unclear: 'text-neutral-400',
    flashing: 'text-emerald-300',
  }[status];
}
