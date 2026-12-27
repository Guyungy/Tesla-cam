import clsx from 'clsx';
import dayjs from 'dayjs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FaFilter, FaSearch } from 'react-icons/fa';
import { MdFolderOpen, MdOutlineVideoLibrary } from 'react-icons/md';
import { VscClose } from 'react-icons/vsc';

import { useI18n } from '../i18n';
import type { CamClip, ClipType } from '../utils';
import {
  clipIdentity,
  formatEventReason,
  layoutRows,
  manualSaveTime,
  parseTime,
  rowIndexAt,
  visibleRange,
} from '../utils';
import { Clip } from './Clip';

type Props = {
  items: CamClip[];
  activeClip?: CamClip;
  currentFolder?: string | null;
  onSelect: (clip: CamClip) => void;
  onOpenFolder: () => void;
  onEvidence?: () => void;
  evidenceCount?: number;
  onVisibleItemsChange?: (items: CamClip[]) => void;
};

type FilterType = ClipType | 'all';

const SIDEBAR_WIDTH_KEY = 'tesla-cam-sidebar-width';

type DateGroup = {
  /** `YYYY-MM-DD` — stable identity, unlike the localized label */
  key: string;
  label: string;
  clips: CamClip[];
};

const HEADER_H = 28; // h-7
const CLIP_H = 72; // p-2 (16) + h-14 thumbnail (56)
const CLIP_GAP = 4; // gap-1
const GROUP_GAP = 8; // mb-2
const OVERSCAN = 6;
const FALLBACK_VIEWPORT_H = 800;

type Row =
  | { kind: 'header'; key: string; label: string; count: number }
  | { kind: 'clip'; key: string; clip: CamClip };

type HeaderSpan = {
  top: number;
  height: number;
  label: string;
  count: number;
};

export function Sidebar({
  items,
  activeClip,
  currentFolder,
  onSelect,
  onOpenFolder,
  onEvidence,
  evidenceCount,
  onVisibleItemsChange,
}: Props) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<FilterType>('all');
  const [search, setSearch] = useState('');

  // ── Resize Handle (width persisted across sessions) ──
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= 240 && saved <= 600) return saved;
    } catch {
      /* ignore */
    }
    return 320;
  });
  const isResizing = useRef(false);

  const handleResizeStart = useCallback((e: React.PointerEvent) => {
    isResizing.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  const handleResizeMove = useCallback((e: React.PointerEvent) => {
    if (!isResizing.current) return;
    const newWidth = Math.max(240, Math.min(600, e.clientX));
    setSidebarWidth(newWidth);
  }, []);

  const handleResizeEnd = useCallback(
    (e: React.PointerEvent) => {
      if (!isResizing.current) return;
      isResizing.current = false;
      e.currentTarget.releasePointerCapture(e.pointerId);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
      } catch {
        /* ignore */
      }
    },
    [sidebarWidth],
  );

  const filteredItems = useMemo(() => {
    const searchLower = search.trim().toLowerCase();
    return items.filter((item) => {
      const matchType = filter === 'all' || item.type === filter;
      if (!matchType) return false;
      if (!searchLower) return true;
      const name = item.name.toLowerCase();
      const city = item.event?.city?.toLowerCase() || '';
      const street = item.event?.street?.toLowerCase() || '';
      const reason = item.event?.reason?.toLowerCase() || '';
      const localizedReason =
        formatEventReason(item.event?.reason, t)?.toLowerCase() || '';
      const formattedName = name.replace(/_/g, ' ').replace(/-/g, ':');
      return (
        name.includes(searchLower) ||
        formattedName.includes(searchLower) ||
        !!manualSaveTime(item)
          ?.format('MM/DD HH:mm:ss')
          .includes(searchLower) ||
        city.includes(searchLower) ||
        street.includes(searchLower) ||
        reason.includes(searchLower) ||
        localizedReason.includes(searchLower)
      );
    });
  }, [items, filter, search, t]);

  useEffect(() => {
    onVisibleItemsChange?.(filteredItems);
  }, [filteredItems, onVisibleItemsChange]);

  // Group filtered items by date
  const dateGroups = useMemo<DateGroup[]>(() => {
    const today = dayjs().startOf('day');
    const yesterday = today.subtract(1, 'day');
    const dateFmt = t('format.dateGroup');

    const groupMap = new Map<string, DateGroup & { sortKey: string }>();

    for (const clip of filteredItems) {
      const d = manualSaveTime(clip) ?? dayjs(parseTime(clip.name));
      const dayStart = d.startOf('day');
      const dateKey = d.format('YYYY-MM-DD');

      let label: string;
      if (dayStart.isSame(today)) {
        label = t('sidebar.today');
      } else if (dayStart.isSame(yesterday)) {
        label = t('sidebar.yesterday');
      } else {
        label = d.format(dateFmt);
      }

      const existing = groupMap.get(dateKey);
      if (existing) {
        existing.clips.push(clip);
      } else {
        groupMap.set(dateKey, {
          key: dateKey,
          label,
          clips: [clip],
          sortKey: dateKey,
        });
      }
    }

    return Array.from(groupMap.values()).sort((a, b) =>
      b.sortKey.localeCompare(a.sortKey),
    );
  }, [filteredItems, t]);

  // Per-type counts for tab badges
  const typeCounts = useMemo(() => {
    const counts: Record<FilterType, number> = {
      all: items.length,
      recent: 0,
      sentry: 0,
      saved: 0,
    };
    for (const item of items) {
      if (item.type) counts[item.type]++;
    }
    return counts;
  }, [items]);

  const tabs = [
    { id: 'all', label: t('sidebar.all') },
    { id: 'recent', label: t('sidebar.recent') },
    { id: 'sentry', label: t('sidebar.sentry') },
    { id: 'saved', label: t('sidebar.saved') },
  ] as const;

  // ── Virtualized list ──
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const group of dateGroups) {
      out.push({
        kind: 'header',
        key: `h:${group.key}`,
        label: group.label,
        count: group.clips.length,
      });
      for (const clip of group.clips) {
        out.push({ kind: 'clip', key: `c:${clipIdentity(clip)}`, clip });
      }
    }
    return out;
  }, [dateGroups]);

  const { spans, totalHeight } = useMemo(
    () =>
      layoutRows(
        rows.map((row) =>
          row.kind === 'header'
            ? { height: HEADER_H, gap: GROUP_GAP }
            : { height: CLIP_H, gap: CLIP_GAP },
        ),
      ),
    [rows],
  );

  const headerSpans = useMemo(() => {
    const out: HeaderSpan[] = [];
    rows.forEach((row, index) => {
      if (row.kind !== 'header') return;
      const span = spans[index];
      if (span) out.push({ ...span, label: row.label, count: row.count });
    });
    return out;
  }, [rows, spans]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => setScrollTop(el.scrollTop);
    const measure = () => setViewportHeight(el.clientHeight);

    el.addEventListener('scroll', onScroll, { passive: true });
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = 0;
    setScrollTop(0);
  }, [items, filter, search]);

  useEffect(() => {
    if (!activeClip) return;
    const el = scrollRef.current;
    if (!el) return;
    const index = rows.findIndex(
      (row) =>
        row.kind === 'clip' &&
        clipIdentity(row.clip) === clipIdentity(activeClip),
    );
    const span = spans[index];
    if (!span) return;

    const viewTop = el.scrollTop;
    const viewBottom = viewTop + el.clientHeight;
    if (span.top >= viewTop && span.top + span.height <= viewBottom) return;
    el.scrollTo({ top: Math.max(0, span.top - HEADER_H), behavior: 'smooth' });
  }, [activeClip, rows, spans]);

  const range = useMemo(
    () =>
      visibleRange(
        spans,
        scrollTop,
        viewportHeight || FALLBACK_VIEWPORT_H,
        OVERSCAN,
      ),
    [spans, scrollTop, viewportHeight],
  );

  const pinnedHeader = useMemo(() => {
    const index = rowIndexAt(headerSpans, scrollTop);
    return index >= 0 ? headerSpans[index] : null;
  }, [headerSpans, scrollTop]);

  return (
    <div
      className="bg-surface-panel relative flex shrink-0 flex-col border-r border-white/[0.06]"
      style={{ width: sidebarWidth }}
    >
      {/* Header Area */}
      <div className="flex flex-col gap-2.5 p-3 pb-2">
        {/* Compact Folder Source Bar */}
        <button
          onClick={onOpenFolder}
          className="group flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2.5 py-1.5 text-left transition-colors hover:border-white/15 hover:bg-white/[0.06]"
          title={currentFolder || t('sidebar.selectFolder')}
        >
          <span className="flex min-w-0 items-center gap-2 text-xs text-neutral-300">
            <MdFolderOpen
              size={15}
              className="text-brand-primary/85 shrink-0"
            />
            <span className="truncate font-medium">
              {currentFolder && items.length > 0
                ? currentFolder
                : t('sidebar.selectFolder')}
            </span>
          </span>
          {items.length > 0 && (
            <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-neutral-400 transition-colors group-hover:bg-white/10 group-hover:text-white">
              {t('sidebar.switchFolder')}
            </span>
          )}
        </button>

        {!!evidenceCount && (
          <button
            type="button"
            disabled={!onEvidence}
            onClick={onEvidence}
            className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 ring-1 ring-emerald-400/20 hover:bg-emerald-500/20 disabled:opacity-50"
          >
            <MdOutlineVideoLibrary size={16} />
            {locale === 'zh-CN' ? '变道取证' : 'Lane review'}
            <span className="ml-auto text-[11px] tabular-nums">
              {locale === 'zh-CN' ? '手动保存' : 'Manual'} · {evidenceCount}
            </span>
          </button>
        )}

        {/* Search Input with Instant Clear */}
        <div className="relative">
          <FaSearch
            size={12}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-neutral-500"
          />
          <input
            type="text"
            placeholder={t('sidebar.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="focus:ring-brand-primary/50 w-full rounded-lg bg-white/[0.045] py-1.5 pr-7 pl-8 text-xs text-gray-200 ring-1 ring-white/[0.05] transition-all outline-none placeholder:text-neutral-500 focus:bg-white/[0.08]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label={t('sidebar.clearSearch')}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-neutral-500 transition-colors hover:text-neutral-200"
            >
              <VscClose size={14} />
            </button>
          )}
        </div>

        {/* Single-line Segmented Filter Bar — never wraps vertically */}
        <div className="grid grid-cols-4 gap-1 rounded-lg bg-black/40 p-1 ring-1 ring-white/[0.04]">
          {tabs.map((tab) => {
            const active = filter === tab.id;
            const count = typeCounts[tab.id];
            return (
              <button
                key={tab.id}
                onClick={() => setFilter(tab.id as FilterType)}
                className={clsx(
                  'flex min-w-0 items-center justify-center gap-1 rounded-md px-1 py-1.5 text-[11px] font-medium whitespace-nowrap transition-all',
                  active
                    ? 'bg-surface-elevated text-white shadow-xs ring-1 ring-white/10'
                    : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200',
                )}
              >
                <span className="truncate">{tab.label}</span>
                {count > 0 && (
                  <span
                    className={clsx(
                      'rounded-full px-1 text-[9px] leading-3.5 font-semibold tabular-nums',
                      active
                        ? 'bg-brand-primary/20 text-brand-primary'
                        : 'bg-white/[0.07] text-neutral-500',
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* List Area with Date Groups */}
      <div className="relative flex-1 overflow-hidden">
        <div ref={scrollRef} className="h-full overflow-y-auto px-2 pb-4">
          {rows.length === 0 ? (
            <div className="mt-12 flex flex-col items-center gap-2 px-4 text-center text-neutral-500">
              <FaFilter size={20} className="opacity-60" />
              <span className="text-xs">{t('sidebar.noResults')}</span>
            </div>
          ) : (
            <div className="relative" style={{ height: totalHeight }}>
              {rows.slice(range.start, range.end).map((row, offset) => {
                const span = spans[range.start + offset];
                if (!span) return null;
                return (
                  <div
                    key={row.key}
                    className="absolute inset-x-0"
                    style={{ top: span.top, height: span.height }}
                  >
                    {row.kind === 'header' ? (
                      <div className="flex h-full items-center justify-between px-2 text-[10px] font-semibold tracking-wider text-neutral-500">
                        <span>{row.label}</span>
                        <span className="font-mono text-neutral-600 tabular-nums">
                          {row.count}
                        </span>
                      </div>
                    ) : (
                      <Clip
                        item={row.clip}
                        active={
                          !!activeClip &&
                          clipIdentity(row.clip) === clipIdentity(activeClip)
                        }
                        onClick={() => onSelect(row.clip)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Pinned date label */}
        {pinnedHeader && (
          <div className="bg-surface-panel/95 pointer-events-none absolute inset-x-2 top-0 z-10 flex h-7 items-center justify-between border-b border-white/[0.04] px-2 text-[10px] font-semibold tracking-wider text-neutral-400 backdrop-blur-md">
            <span>{pinnedHeader.label}</span>
            <span className="font-mono text-neutral-500 tabular-nums">
              {pinnedHeader.count}
            </span>
          </div>
        )}
      </div>

      {/* Footer Info */}
      <div className="border-t border-white/[0.05] px-3 py-1.5 text-center text-[10px] text-neutral-500 tabular-nums">
        {t('sidebar.clipCount', {
          total: items.length,
          shown: filteredItems.length,
        })}
      </div>

      {/* Resize handle */}
      <div
        className="absolute top-0 -right-1 z-30 h-full w-2 cursor-col-resize touch-none opacity-0 transition-opacity hover:opacity-100"
        onPointerDown={handleResizeStart}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
      >
        <div className="bg-brand-primary/50 mx-auto h-full w-0.5" />
      </div>
    </div>
  );
}
