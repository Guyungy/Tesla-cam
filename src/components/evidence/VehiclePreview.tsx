import { useEffect, useRef, useState } from 'react';
import { MdDirectionsCar } from 'react-icons/md';

import { mediaUrlFor } from '../../utils/teslaFile';
import { capturePicture } from './framePreview';
import type { LaneHit } from './useLaneScan';

type Preview = Pick<LaneHit, 'thumbnail'>;
type Thumbnail = NonNullable<Preview['thumbnail']>;

// A manual review update rebuilds the list rows, but keeps the original box.
// Never use a previous row's photo for a different frame or vehicle.
type Photo = Thumbnail & { src: string };
const previews = new WeakMap<Thumbnail['box'], Photo>();
async function decode({ file, local, box }: Thumbnail, signal: AbortSignal) {
  const url = mediaUrlFor(file);
  try {
    const src = await capturePicture(url, local, signal, box);
    signal.throwIfAborted();
    const photo = { file, local, box, src };
    previews.set(box, photo);
    return photo;
  } finally {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
}

export function VehiclePreview({ hit, zh }: { hit: Preview; zh: boolean }) {
  const holder = useRef<HTMLSpanElement>(null);
  const { file, local, box } = hit.thumbnail ?? {};
  const [result, setResult] = useState<Photo>();
  const photo = box && (result?.box === box ? result : previews.get(box));
  const src =
    photo && photo.file === file && photo.local === local
      ? photo.src
      : undefined;
  const loaded = !!src;
  useEffect(() => {
    if (loaded || !file || !box || local === undefined) return;
    let disposed = false;
    let controller: AbortController | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (disposed) return;
        // Fast scrolling can batch both entering and leaving the viewport.
        if (!entries.at(-1)?.isIntersecting) {
          controller?.abort();
          controller = undefined;
          return;
        }
        if (controller) return;
        controller = new AbortController();
        const { signal } = controller;
        void decode({ file, local, box }, signal)
          .then((value) => {
            if (!signal.aborted) setResult(value);
          })
          .catch(() => {
            // A failed photo can be tried again when the row comes back.
            if (!signal.aborted) setResult({ file, local, box, src: '' });
          });
      },
      { rootMargin: '72px' },
    );
    observer.observe(holder.current!);
    return () => {
      disposed = true;
      observer.disconnect();
      controller?.abort();
    };
  }, [file, local, box, loaded]);
  return (
    <span
      ref={holder}
      className="relative flex aspect-[3/2] w-[76px] shrink-0 items-center justify-center overflow-hidden rounded-md bg-white/5 ring-1 ring-white/10 ring-inset xl:w-[96px] 2xl:w-[108px]"
    >
      {src ? (
        <img
          className="h-full w-full object-contain"
          draggable={false}
          alt={zh ? '目标车辆' : 'Target vehicle'}
          src={src}
        />
      ) : (
        <MdDirectionsCar
          size={24}
          className={
            src === '' || !hit.thumbnail
              ? 'text-neutral-500'
              : 'animate-pulse text-neutral-400'
          }
        />
      )}
    </span>
  );
}
