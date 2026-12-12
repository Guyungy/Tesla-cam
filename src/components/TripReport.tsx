import clsx from 'clsx';
import { useMemo, useState } from 'react';
import {
  IoChevronDownOutline,
  IoChevronUpOutline,
  IoSpeedometerOutline,
} from 'react-icons/io5';

import { useI18n } from '../i18n';
import type { SEIDataPoint } from '../utils';
import { computeTripStats, formatDuration } from '../utils';

type Props = {
  /** Full SEI series for the clip (chronological) */
  data: SEIDataPoint[];
  /** Wall-clock (epoch ms) of the clip's first frame, when known */
  startTimeMs?: number;
};

function km(value: number): string {
  if (!Number.isFinite(value)) return '--';
  if (value >= 100) return value.toFixed(0);
  if (value >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function scoreColorClass(score: number | null): string {
  if (score === null) return 'text-neutral-500';
  if (score >= 85) return 'text-emerald-400';
  if (score >= 70) return 'text-amber-300';
  return 'text-brand-primary';
}

function scoreBarClass(score: number): string {
  if (score >= 85) return 'bg-emerald-500';
  if (score >= 70) return 'bg-amber-400';
  return 'bg-brand-primary';
}

/**
 * Compact-first trip summary bar: defaults to a slim single-line telemetry digest
 * to preserve vertical height for the 6-camera video stage, expanding on demand
 * to reveal all 10 metrics.
 */
export function TripReport({ data, startTimeMs }: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const stats = useMemo(
    () => computeTripStats(data, { startTimeMs }),
    [data, startTimeMs],
  );

  if (!stats || stats.spanSeconds < 1) return null;

  const cells: { label: string; value: string; alert?: boolean }[] = [
    { label: t('trip.distance'), value: `${km(stats.distanceKm)} km` },
    { label: t('trip.moving'), value: formatDuration(stats.movingSeconds) },
    {
      label: t('trip.avgSpeed'),
      value: `${Math.round(stats.avgSpeedKph)} km/h`,
    },
    {
      label: t('trip.maxSpeed'),
      value: `${Math.round(stats.maxSpeedKph)} km/h`,
    },
    {
      label: t('trip.hardBraking'),
      value: String(stats.hardBrakingCount),
      alert: stats.hardBrakingCount > 0,
    },
    {
      label: t('trip.harshSteering'),
      value: String(stats.harshSteeringCount),
      alert: stats.harshSteeringCount > 0,
    },
    {
      label: t('trip.maxSteering'),
      value: `${Math.round(stats.maxSteeringDeg)}°`,
    },
    { label: t('trip.gearChanges'), value: String(stats.gearChanges) },
  ];

  if (!expanded) {
    return (
      <div className="bg-surface-panel/90 mx-auto flex w-full max-w-6xl items-center justify-between gap-3 rounded-lg border border-white/[0.06] px-3 py-1 text-[11px]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-medium text-neutral-400">
            <IoSpeedometerOutline size={14} className="text-neutral-500" />
            <span>{t('trip.title')}</span>
          </span>
          <span className="text-neutral-500">
            {t('trip.distance')}{' '}
            <strong className="font-mono font-medium text-neutral-200 tabular-nums">
              {km(stats.distanceKm)} km
            </strong>
          </span>
          <span className="text-neutral-500">
            {t('trip.maxSpeed')}{' '}
            <strong className="font-mono font-medium text-neutral-200 tabular-nums">
              {Math.round(stats.maxSpeedKph)} km/h
            </strong>
          </span>
          {stats.hardBrakingCount > 0 && (
            <span className="text-amber-300/90">
              {t('trip.hardBraking')}{' '}
              <strong className="font-mono font-semibold tabular-nums">
                {stats.hardBrakingCount}
              </strong>
            </span>
          )}
          {stats.apSeconds > 0 && (
            <span className="text-sky-300/90">
              {t('trip.apUsage')}{' '}
              <strong className="font-mono font-medium tabular-nums">
                {km(stats.apDistanceKm)} km
              </strong>
            </span>
          )}
          {stats.driveScore !== null && (
            <span className="text-neutral-500">
              {t('trip.score')}{' '}
              <strong
                className={clsx(
                  'font-mono font-semibold tabular-nums',
                  scoreColorClass(stats.driveScore),
                )}
              >
                {stats.driveScore}
              </strong>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] text-neutral-400 transition-colors hover:bg-white/[0.06] hover:text-white"
        >
          <span>{t('trip.expand')}</span>
          <IoChevronDownOutline size={12} />
        </button>
      </div>
    );
  }

  return (
    <div className="bg-surface-panel/95 mx-auto flex w-full max-w-6xl items-center gap-4 overflow-hidden rounded-xl border border-white/[0.07] px-3.5 py-2">
      <div className="flex shrink-0 items-center gap-2 border-r border-white/[0.06] pr-3">
        <IoSpeedometerOutline className="text-neutral-400" size={15} />
        <span className="text-[11px] font-medium whitespace-nowrap text-neutral-300">
          {t('trip.title')}
        </span>
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="rounded p-1 text-neutral-500 transition-colors hover:bg-white/[0.06] hover:text-white"
          title={t('trip.hide')}
        >
          <IoChevronUpOutline size={12} />
        </button>
      </div>

      <div className="grid min-w-0 flex-1 grid-cols-5 gap-x-5 gap-y-1.5 lg:grid-cols-10">
        {cells.map((cell) => (
          <div key={cell.label} className="flex min-w-0 flex-col">
            <span className="truncate text-[10px] text-neutral-500">
              {cell.label}
            </span>
            <span
              className={clsx(
                'font-mono text-xs tabular-nums',
                cell.alert ? 'font-semibold text-amber-300' : 'text-white/90',
              )}
            >
              {cell.value}
            </span>
          </div>
        ))}

        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[10px] text-neutral-500">
            {t('trip.apUsage')}
          </span>
          <span className="font-mono text-xs text-sky-300 tabular-nums">
            {stats.apSeconds > 0
              ? `${formatDuration(stats.apSeconds)} · ${km(stats.apDistanceKm)} km`
              : t('trip.none')}
          </span>
        </div>
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-[10px] text-neutral-500">
            {t('trip.score')}
          </span>
          <span
            className={clsx(
              'font-mono text-xs font-semibold tabular-nums',
              scoreColorClass(stats.driveScore),
            )}
          >
            {stats.driveScore === null
              ? t('trip.scoreInsufficient')
              : stats.driveScore}
          </span>
          {stats.driveScore !== null && (
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/10">
              <div
                className={clsx('h-full', scoreBarClass(stats.driveScore))}
                style={{ width: `${stats.driveScore}%` }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
