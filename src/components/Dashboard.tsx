import { useLayoutEffect, useRef, useState } from 'react';

import { DASHBOARD_HEIGHT } from '../../electron/playerLayout';
import { type DashboardFrame, drawDashboard } from './viewer/playerGraphics';

export function Dashboard({ data, timeText, locationText }: DashboardFrame) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const resize = () => setWidth(canvas.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    if (!width) return;
    const scale = window.devicePixelRatio;
    const w = Math.round(width * scale);
    const h = Math.round(DASHBOARD_HEIGHT * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(w / width, 0, 0, h / DASHBOARD_HEIGHT, 0, 0);
    drawDashboard(ctx, width, DASHBOARD_HEIGHT, {
      data,
      timeText,
      locationText,
    });
  }, [width, data, timeText, locationText]);
  const metrics = data
    ? [
        Math.round(data.speedKph) + ' km/h',
        data.gear,
        Math.round(data.steeringAngleDeg) + '°',
        'THR ' + Math.round(data.throttlePct) + '%',
        'BRK ' + Math.round(data.brakePct) + '%',
      ]
    : [];
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={[timeText, locationText, ...metrics]
        .filter(Boolean)
        .join(' ')}
      className="pointer-events-none w-full shrink-0"
      style={{ height: DASHBOARD_HEIGHT }}
    />
  );
}
