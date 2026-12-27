import { useEffect, useRef, useState } from 'react';
import { MdCenterFocusStrong, MdClose } from 'react-icons/md';

import type { PickedVehicle } from '../../../electron/laneTypes';
import type { EvidenceTimeline } from '../../utils/evidenceTimeline';
import { vehicleCrop } from './framePreview';
import { clockAt, scanRequest } from './model';

type Props = {
  timeline: EvidenceTimeline;
  frozen?: HTMLCanvasElement;
  seconds: number;
  zh: boolean;
  choose: (vehicle: PickedVehicle) => void;
  close: () => void;
};

function cropFrame(frame: HTMLCanvasElement, vehicle: PickedVehicle) {
  const { x, y, width, height } = vehicleCrop(
    vehicle.box,
    frame.width,
    frame.height,
  );
  const canvas = document.createElement('canvas');
  canvas.width = 240;
  canvas.height = 160;
  canvas
    .getContext('2d')!
    .drawImage(frame, x, y, width, height, 0, 0, 240, 160);
  return canvas.toDataURL('image/jpeg', 0.92);
}

export function VehiclePicker({
  timeline,
  frozen,
  seconds,
  zh,
  choose,
  close,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [cars, setCars] =
    useState<{ vehicle: PickedVehicle; image: string }[]>();
  const [highlight, setHighlight] = useState(-1);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useEffect(() => {
    const api = window.electronAPI!;
    const canvas = frame.current!,
      holder = stage.current!;
    const control = new AbortController();
    const signal = control.signal;
    const resize = () =>
      setWidth(
        Math.min(
          holder.clientWidth,
          (holder.clientHeight * canvas.width) / canvas.height,
        ),
      );
    const observer = new ResizeObserver(resize);
    observer.observe(holder);
    let pending = true;
    function showFrame(picture: HTMLCanvasElement | ImageBitmap) {
      canvas.width = picture.width;
      canvas.height = picture.height;
      canvas.getContext('2d')!.drawImage(picture, 0, 0);
      resize();
    }
    async function load() {
      try {
        if (frozen) showFrame(frozen);
        const detected = await api
          .vehiclesAtFrame({
            ...scanRequest(timeline),
            seconds,
            needFrame: !frozen,
          })
          .finally(() => {
            pending = false;
          });
        if (signal.aborted) return;
        if (!detected.ok) throw new Error(detected.error);
        if (!frozen) {
          if (!detected.still) throw new Error('Frame unavailable');
          const picture = await createImageBitmap(
            new Blob([detected.still], { type: 'image/jpeg' }),
          );
          try {
            if (signal.aborted) return;
            showFrame(picture);
          } finally {
            picture.close();
          }
        }
        setCars(
          detected.vehicles.map((vehicle) => ({
            vehicle,
            image: cropFrame(canvas, vehicle),
          })),
        );
      } catch (e) {
        if (!signal.aborted) {
          if (pending) api.cancelVehiclePick();
          const text = e instanceof Error ? e.message : String(e);
          setError(
            zh && text.startsWith('Frame ')
              ? '暂时无法读取当前帧，请重试或换一帧。'
              : text,
          );
        }
      }
    }
    void load();
    return () => {
      observer.disconnect();
      control.abort();
      if (pending) api.cancelVehiclePick();
    };
  }, [timeline, seconds, frozen, attempt, zh]);
  const prompt = zh
    ? '点击画面中的车框或右侧车辆，按当前时刻预选三帧'
    : 'Pick a box or a thumbnail to preview three frames around this time';
  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={zh ? '选车跟踪' : 'Track a vehicle'}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      className="m-auto h-[88vh] max-h-[1024px] w-[94vw] max-w-[1680px] overflow-hidden rounded-xl border border-white/15 bg-neutral-950 p-0 text-neutral-100 shadow-2xl backdrop:bg-black/75"
    >
      <div className="flex h-full flex-col text-sm">
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          <MdCenterFocusStrong className="text-emerald-300" size={22} />
          <strong>{zh ? '选车跟踪' : 'Track a vehicle'}</strong>
          <span className="font-mono text-emerald-300">
            {clockAt(timeline, seconds)}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-neutral-400">
            {prompt}
          </span>
          <button
            type="button"
            aria-label={zh ? '取消选车' : 'Cancel'}
            onClick={close}
            className="rounded p-1 hover:bg-white/15"
          >
            <MdClose size={20} />
          </button>
        </div>
        <div className="flex min-h-0 flex-1">
          <div
            ref={stage}
            className="flex min-w-0 flex-1 items-center justify-center overflow-hidden bg-black"
          >
            <div style={{ width }} className="relative">
              <canvas ref={frame} className="block h-auto w-full" />
              {cars?.map(({ vehicle: { box }, vehicle }, i) => (
                <button
                  key={i}
                  aria-label={(zh ? '跟踪车辆 ' : 'Track vehicle ') + (i + 1)}
                  type="button"
                  className="absolute cursor-pointer rounded-sm border-2 border-emerald-300 bg-emerald-300/5 shadow-[0_0_3px_black] data-[lit=true]:border-amber-300 data-[lit=true]:bg-amber-300/10"
                  data-lit={highlight === i}
                  onMouseEnter={() => setHighlight(i)}
                  onMouseLeave={() => setHighlight(-1)}
                  onFocus={() => setHighlight(i)}
                  onBlur={() => setHighlight(-1)}
                  style={{
                    left: box.x * 100 + '%',
                    top: box.y * 100 + '%',
                    width: box.width * 100 + '%',
                    height: box.height * 100 + '%',
                    zIndex: highlight === i ? 20 : i + 1,
                  }}
                  onClick={() => choose(vehicle)}
                >
                  <span
                    className={`absolute left-[-2px] rounded-t px-1.5 py-0.5 text-[11px] font-bold text-black ${highlight === i ? 'bg-amber-300' : 'bg-emerald-300'} ${box.y > 0.07 ? 'bottom-full' : 'top-0'}`}
                  >
                    {i + 1}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex w-[218px] shrink-0 flex-col border-l border-white/10 bg-neutral-900 xl:w-[254px]">
            <div className="px-4 pt-4 pb-2 text-xs font-medium text-neutral-300">
              {zh ? '画面中的车辆' : 'Vehicles in frame'}
              {cars ? ' · ' + cars.length : ''}
            </div>
            <div className="min-h-0 flex-1 space-y-1.5 overflow-auto p-2">
              {error ? (
                <div role="alert" className="p-2 text-xs text-amber-200">
                  {error}
                  <button
                    type="button"
                    className="mt-3 block rounded-md bg-white/10 px-3 py-1.5 text-white hover:bg-white/20"
                    onClick={() => {
                      setError('');
                      setAttempt((n) => n + 1);
                    }}
                  >
                    {zh ? '重新识别' : 'Retry'}
                  </button>
                </div>
              ) : !cars ? (
                <div className="flex items-center gap-2 p-2 text-xs text-neutral-400">
                  <span className="size-3 animate-spin rounded-full border-2 border-emerald-300 border-t-transparent" />
                  {zh ? '正在识别并跟踪…' : 'Finding vehicles…'}
                </div>
              ) : cars.length === 0 ? (
                <p className="p-2 text-xs text-neutral-300">
                  {zh
                    ? '当前帧未识别到稳定车辆，试着前后移动 1 秒再选。'
                    : 'No stable tracks. Try moving a second and picking again.'}
                </p>
              ) : (
                cars.map(({ vehicle, image }, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => choose(vehicle)}
                    onMouseEnter={() => setHighlight(i)}
                    onMouseLeave={() => setHighlight(-1)}
                    onFocus={() => setHighlight(i)}
                    onBlur={() => setHighlight(-1)}
                    data-lit={highlight === i}
                    className="flex w-full items-center gap-3 rounded-lg border border-white/5 bg-white/[0.035] p-2 text-left data-[lit=true]:border-amber-300/60 data-[lit=true]:bg-amber-300/10"
                  >
                    <img alt="" src={image} className="w-[48%] rounded" />
                    <span className="text-xs">
                      <span className="block font-medium">
                        {zh ? '车辆 ' : 'Car '}
                        {i + 1}
                      </span>
                      <span className="mt-1 block text-[11px] text-neutral-400">
                        {zh ? '跟踪' : 'Track'}{' '}
                        {(
                          vehicle.track[vehicle.track.length - 1].seconds -
                          vehicle.track[0].seconds
                        ).toFixed(1)}{' '}
                        s
                      </span>
                    </span>
                  </button>
                ))
              )}
            </div>
            <p className="border-t border-white/10 p-3 text-[11px] leading-relaxed text-neutral-400">
              {zh
                ? '自选车辆单独保存到「手动保存」。请在回放中确认压线时刻和灯光。'
                : 'Picks are saved under Manual. Verify the crossing and lights on replay.'}
            </p>
          </div>
        </div>
      </div>
    </dialog>
  );
}
