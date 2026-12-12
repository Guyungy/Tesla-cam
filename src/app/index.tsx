import { useCallback, useEffect, useRef, useState } from 'react';

import { useI18n } from '../i18n';
import {
  type CamClip,
  detectTeslacamDrives,
  type FileLike,
  genClips,
  loadTeslacamFiles,
  type TeslaDrive,
} from '../utils';
import { Home } from './Home';

const LAST_FOLDER_KEY = 'tesla-cam-last-folder';

/** Recursively read all files from a FileSystemDirectoryEntry */
async function readDirectoryFiles(
  entry: FileSystemDirectoryEntry,
): Promise<File[]> {
  const files: File[] = [];

  const readEntries = (
    dirReader: FileSystemDirectoryReader,
  ): Promise<FileSystemEntry[]> =>
    new Promise((resolve, reject) => dirReader.readEntries(resolve, reject));

  const processEntry = async (e: FileSystemEntry): Promise<void> => {
    if (e.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (e as FileSystemFileEntry).file(resolve, reject),
      );
      // Reconstruct webkitRelativePath from fullPath
      const relativePath = e.fullPath.replace(/^\//, '');
      Object.defineProperty(file, 'webkitRelativePath', {
        value: relativePath,
        writable: false,
      });
      files.push(file);
    } else if (e.isDirectory) {
      const reader = (e as FileSystemDirectoryEntry).createReader();
      let entries: FileSystemEntry[];
      // readEntries may return partial results, keep reading until empty
      do {
        entries = await readEntries(reader);
        for (const child of entries) {
          await processEntry(child);
        }
      } while (entries.length > 0);
    }
  };

  await processEntry(entry);
  return files;
}

export function App() {
  const { t } = useI18n();
  const [clips, setClips] = useState<CamClip[]>([]);
  const [dragging, setDragging] = useState(false);
  const [lastFolder, setLastFolder] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_FOLDER_KEY);
    } catch {
      return null;
    }
  });
  const inputEl = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const handleBusyChange = useCallback((busy: boolean) => {
    busyRef.current = busy;
  }, []);

  // Auto-detect / auto-import a connected TeslaCam drive.
  const [drives, setDrives] = useState<TeslaDrive[]>([]);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  const activeDrive = useRef<string | undefined>(undefined);
  const [libraryId, setLibraryId] = useState(0);
  const importing = useRef<{ root?: string } | null>(null);

  useEffect(() => {
    if (inputEl.current) {
      inputEl.current.setAttribute('webkitdirectory', '');
      inputEl.current.setAttribute('directory', '');
    }
  }, []);

  const loadClips = useCallback(
    async (
      source: FileLike[] | Promise<FileLike[]>,
      folderName?: string,
      root?: string,
    ) => {
      // Reserve the selection before awaiting a directory walk. A slow
      // auto-import must never overwrite a newer manual selection.
      const token = { root };
      importing.current = token;
      try {
        const files = await source;
        if (busyRef.current || !files.length || token !== importing.current)
          return;
        const name =
          folderName || files[0].webkitRelativePath?.split('/')[0] || 'Unknown';
        const newClips = await genClips(files);
        if (busyRef.current || !newClips.length || token !== importing.current)
          return;
        activeDrive.current = root;
        setLibraryId((id) => id + 1);
        setClips(newClips);
        setLastFolder(name);
        try {
          localStorage.setItem(LAST_FOLDER_KEY, name);
        } catch {
          /* localStorage unavailable — non-fatal */
        }
      } catch (error) {
        console.warn('Failed to import clips:', error);
      } finally {
        if (token === importing.current) importing.current = null;
      }
    },
    [],
  );

  const importFromDrive = useCallback(
    ({ root, label }: TeslaDrive) =>
      loadClips(loadTeslacamFiles(root), label, root),
    [loadClips],
  );

  // The main process polls for drives; auto-import the first detected one when nothing is loaded.
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      if (!window.electronAPI?.detectTeslacamDrives) return;
      let found: TeslaDrive[];
      try {
        found = await detectTeslacamDrives();
      } catch {
        return;
      }
      if (cancelled) return;
      setDrives(found);
      const disconnected = (root?: string) =>
        !!root && !found.some((drive) => drive.root === root);
      if (disconnected(importing.current?.root)) importing.current = null;
      const removed = disconnected(activeDrive.current);
      if (removed) {
        activeDrive.current = undefined;
        setClips([]);
        setLibraryId((id) => id + 1);
      }
      if (
        found.length &&
        (removed || !clipsRef.current.length) &&
        !importing.current
      ) {
        await importFromDrive(found[0]);
      }
    };
    void check();
    const unsub = window.electronAPI?.onTeslacamChanged?.(() => {
      void check();
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [importFromDrive]);

  // ── Drag & Drop ──
  const dragCountRef = useRef(0);

  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragCountRef.current++;
    if (dragCountRef.current === 1) setDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragCountRef.current--;
    if (dragCountRef.current === 0) setDragging(false);
  }, []);

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      e.preventDefault();
      dragCountRef.current = 0;
      setDragging(false);
      if (busyRef.current) return;

      const items = e.dataTransfer?.items;
      if (!items || items.length === 0) return;

      // DataTransfer is only readable synchronously during the drop event.
      const entry = Array.from(items)
        .map((item) => item.webkitGetAsEntry?.())
        .find((item) => item?.isDirectory);
      if (entry) {
        await loadClips(
          readDirectoryFiles(entry as FileSystemDirectoryEntry),
          entry.name,
        );
      } else if (e.dataTransfer?.files.length) {
        await loadClips(Array.from(e.dataTransfer.files));
      }
    },
    [loadClips],
  );

  useEffect(() => {
    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, [handleDragEnter, handleDragLeave, handleDragOver, handleDrop]);

  return (
    <>
      <Home
        key={libraryId}
        items={clips}
        lastFolder={lastFolder}
        onOpenFolder={() => {
          if (!busyRef.current) inputEl.current?.click();
        }}
        onDeleteClip={(clip, replacement) => {
          setClips((current) =>
            current.flatMap((item) =>
              item === clip ? (replacement ? [replacement] : []) : [item],
            ),
          );
        }}
        onBusyChange={handleBusyChange}
      />

      {/* Auto-imported drive indicator — hidden once its clips are loaded */}
      {drives.length > 0 &&
        !clips.some((c) =>
          (c.sourcePaths?.[0] ?? '').startsWith(drives[0].root),
        ) && (
          <button
            onClick={() => importFromDrive(drives[0])}
            className="glass-panel fixed top-12 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-full px-3 py-1.5 text-xs text-neutral-300 transition-colors hover:bg-white/10 hover:text-white"
            title={t('drive.reimport')}
          >
            <span className="h-2 w-2 animate-pulse rounded-full bg-green-500" />
            {t('drive.detected', { label: drives[0].label })}
          </button>
        )}

      {/* Hidden File Input */}
      <input
        id="teslacam-directory-input"
        className="hidden"
        style={{ display: 'none' }}
        ref={inputEl}
        type="file"
        multiple
        onChange={async (event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length) await loadClips(files);
        }}
      />

      {/* Drag overlay */}
      {dragging && (
        <div className="animate-fade-in fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="border-brand-primary flex flex-col items-center gap-4 rounded-2xl border-2 border-dashed p-16">
            <svg
              className="text-brand-primary h-16 w-16"
              fill="currentColor"
              viewBox="0 0 24 24"
            >
              <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l5-5 5 5h-3z" />
            </svg>
            <span className="text-lg font-medium tracking-wider text-white">
              {t('drop.hint')}
            </span>
          </div>
        </div>
      )}
    </>
  );
}
