import { useEffect, useRef, useState } from 'react';
import { MdClose, MdPause, MdPlayArrow } from 'react-icons/md';

import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { EvidencePlayer } from '../EvidencePlayer';
import { clockAt, type Edit } from './model';
import type { ReviewMedia } from './reviewMedia';

// Replay exactly the edit bounds without creating a second encoded copy.
export function ClipPreview({
  timeline,
  media,
  edit,
  zh,
  close,
}: {
  timeline: EvidenceTimeline;
  media: ReviewMedia;
  edit: Edit;
  zh: boolean;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [playing, setPlaying] = useState(true);
  const [seek, setSeek] = useState({ seconds: edit.from });
  const [time, setTime] = useState(edit.from);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function jump(seconds: number) {
    setError('');
    setTime(seconds);
    setSeek({ seconds });
  }
  function toggle() {
    if (error || (!playing && time >= edit.to - 0.04)) jump(edit.from);
    setPlaying(!playing);
  }
  const title = zh ? '片段预览' : 'Clip preview';
  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        if (e.code === 'Space') {
          e.preventDefault();
          if (!e.repeat) toggle();
        }
      }}
      className="m-auto h-[88vh] w-[92vw] overflow-hidden rounded-xl border border-white/15 bg-neutral-900 text-white backdrop:bg-black/85"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-3 px-4 py-2 text-sm">
          <strong>{title}</strong>
          <span className="font-mono text-neutral-400">
            {clockAt(timeline, edit.from)} – {clockAt(timeline, edit.to)}
          </span>
          <span className="text-xs text-emerald-200">
            {zh ? '原速 · 前摄全景' : '1× · Full frame'}
          </span>
          <button
            className="ml-auto rounded p-1 hover:bg-white/10"
            aria-label={zh ? '关闭预览' : 'Close preview'}
            onClick={close}
          >
            <MdClose size={19} />
          </button>
        </header>
        <div className="relative min-h-0 flex-1">
          <EvidencePlayer
            {...{ timeline, seek, playing, media }}
            rate={1}
            follow={false}
            onFollow={() => {}}
            onTime={(s) => {
              if (s >= edit.to) jump(edit.from);
              else setTime(Math.max(s, edit.from));
            }}
            onEnded={() => jump(edit.from)}
            onError={(message) => {
              setPlaying(false);
              setError(message);
            }}
          />
          {error && (
            <span className="absolute bottom-1 left-1/2 -translate-x-1/2 bg-black/80 p-2 text-amber-200">
              {error}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 px-4 py-2">
          <button
            type="button"
            className="rounded-full bg-white p-1.5 text-black"
            onClick={toggle}
            aria-label={zh ? '播放或暂停预览' : 'Play or pause'}
          >
            {playing ? <MdPause size={18} /> : <MdPlayArrow size={18} />}
          </button>
          <span className="w-24 font-mono">{clockAt(timeline, time)}</span>
          <input
            type="range"
            className="flex-1 accent-emerald-400"
            min={edit.from}
            max={edit.to - 0.001}
            step="any"
            value={time}
            aria-label={zh ? '片段进度' : 'Clip progress'}
            onChange={(e) => {
              setPlaying(false);
              jump(+e.target.value);
            }}
          />
          <span>{(edit.to - edit.from).toFixed(1)} s</span>
          <button
            className="rounded bg-white/10 px-2.5 py-1.5 hover:bg-white/20"
            onClick={close}
          >
            {zh ? '返回复核' : 'Back to review'} · Esc
          </button>
        </div>
      </div>
    </dialog>
  );
}
