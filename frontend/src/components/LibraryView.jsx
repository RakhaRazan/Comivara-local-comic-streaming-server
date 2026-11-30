import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isAbortError } from '../api/client';
import ComicCard from './ComicCard';
import LibraryToolbar from './library/LibraryToolbar';
import FolderCard from './library/FolderCard';

const PAGE_SIZE = 150;
const META_HEIGHT = 72;
const COVER_ASPECT = 1.42;

export default function LibraryView({
  search,
  statusFilter = 'all',
  onStatusFilterChange,
  authorFilter = '',
  tagFilter = '',
  sort,
  onSortChange,
  thumbSize = 180,
  onThumbSizeChange,
  mobileCols = 3,
  onMobileColsChange,
  externalViewMode = 'grid',
  refreshToken,
  coverVersion,
  settings = null,
  onTotalChange,
  onFilterAuthor,
  onClearAuthor,
  onClearTag,
  onOpenComic,
  onContextMenu,
}) {
  const { t } = useTranslation();
  const containerRef = useRef(null);

  const [viewport, setViewport] = useState({ width: 1024, height: 768 });
  const [scrollTop, setScrollTop] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);

  const viewMode = externalViewMode; // 'grid' | 'folders'
  const [folderPrefix, setFolderPrefix] = useState('');
  const [folderTrail, setFolderTrail] = useState([]);
  const [subfolders, setSubfolders] = useState([]);
  const [foldersLoading, setFoldersLoading] = useState(false);

  // Scroll state (rAF-throttled position + 90ms idle debounce for deferred cover image mounting)
  const [isScrolling, setIsScrolling] = useState(false);
  const scrollIdleTimerRef = useRef(null);
  const isScrollingRef = useRef(false);
  const rafRef = useRef(null);

  // Stable callback refs so React.memo on ComicCard is never defeated
  const onOpenComicRef = useRef(onOpenComic);
  onOpenComicRef.current = onOpenComic;
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;
  const stableOpenComic = useCallback((comic) => onOpenComicRef.current?.(comic), []);
  const stableContextMenu = useCallback((e, comic) => onContextMenuRef.current?.(e, comic), []);

  // Sparse chunked cache: index -> comic object
  const itemsRef = useRef(new Map());
  const loadedPagesRef = useRef(new Set());
  const loadingPagesRef = useRef(new Set());
  const fetchGenRef = useRef(0);
  const scrollFetchControllerRef = useRef(null);
  const [, setCacheTick] = useState(0);

  const foldersFirst = settings?.display_folders_before_files ?? true;
  const smartRename =
    localStorage.getItem('comivara_smart_rename') !== null
      ? localStorage.getItem('comivara_smart_rename') === '1'
      : Boolean(settings?.smart_rename);
  const circularProgressBar =
    localStorage.getItem('comivara_circular_progress') !== null
      ? localStorage.getItem('comivara_circular_progress') === '1'
      : (settings?.circular_progress_bar ?? true);
  const includeHidden =
    localStorage.getItem('comivara_show_hidden') !== null
      ? localStorage.getItem('comivara_show_hidden') === '1'
      : Boolean(settings?.show_hidden_elements);
  const enableMetadataExtractor = settings?.enable_metadata_extractor ?? true;

  const smartview = viewMode === 'grid' && statusFilter !== 'all' ? statusFilter : '';
  const activeFolderPrefix = viewMode === 'folders' ? folderPrefix : '';
  const isFolderRoot = viewMode === 'folders' && folderPrefix === '';
  const filterKey = `${search}|${smartview}|${authorFilter}|${tagFilter}|${viewMode}|${activeFolderPrefix}|${sort}|${includeHidden ? 1 : 0}`;
  const prevFilterKeyRef = useRef(filterKey);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      setViewport({ width: el.clientWidth, height: el.clientHeight });
    };
    updateSize();

    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fetch subfolders when in Folders view
  useEffect(() => {
    if (viewMode !== 'folders') {
      setSubfolders([]);
      setFoldersLoading(false);
      return;
    }
    const controller = new AbortController();
    setFoldersLoading(true);
    api
      .getLibraryFolders(folderPrefix, controller.signal, includeHidden)
      .then((res) => {
        if (controller.signal.aborted) return;
        const nextFolders = res?.folders || [];
        setSubfolders(nextFolders);
        setFoldersLoading(false);
        if (folderPrefix === '') {
          onTotalChange?.(nextFolders.length);
        }
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setSubfolders([]);
        setFoldersLoading(false);
      });
    return () => controller.abort();
  }, [viewMode, folderPrefix, refreshToken, includeHidden]);

  // Initial / Filter / Refresh query
  useEffect(() => {
    if (scrollFetchControllerRef.current) {
      scrollFetchControllerRef.current.abort();
      scrollFetchControllerRef.current = null;
    }

    const gen = ++fetchGenRef.current;
    const isFilterChange = prevFilterKeyRef.current !== filterKey;
    prevFilterKeyRef.current = filterKey;

    if (isFolderRoot) {
      itemsRef.current = new Map();
      loadedPagesRef.current = new Set();
      loadingPagesRef.current = new Set();
      setTotalCount(0);
      setInitialLoading(false);
      if (isFilterChange) {
        if (containerRef.current) containerRef.current.scrollTop = 0;
        setScrollTop(0);
      }
      setCacheTick((v) => v + 1);
      return;
    }

    const controller = new AbortController();

    if (isFilterChange) {
      itemsRef.current = new Map();
      loadedPagesRef.current = new Set();
      loadingPagesRef.current = new Set();
      setTotalCount(0);
      setInitialLoading(true);
      setCacheTick((v) => v + 1);
      if (containerRef.current) containerRef.current.scrollTop = 0;
      setScrollTop(0);
    }

    const pagesToFetch = new Set([0]);
    const pageList = Array.from(pagesToFetch);
    const nextLoaded = new Set();
    loadingPagesRef.current = new Set(pageList);

    Promise.all(
      pageList.map((page) => {
        const offset = page * PAGE_SIZE;
        return api
          .queryLibrary(
            {
              search,
              smartview,
              folderPrefix: activeFolderPrefix,
              author: authorFilter,
              tag: tagFilter,
              sort,
              includeHidden,
              offset,
              limit: PAGE_SIZE,
            },
            controller.signal
          )
          .then((res) => ({ page, offset, res }));
      })
    )
      .then((results) => {
        if (controller.signal.aborted || fetchGenRef.current !== gen) return;
        const nextItems = new Map();
        let nextTotal = totalCount;

        for (const { page, offset, res } of results) {
          if (page === 0) nextTotal = res.total ?? 0;
          (res.items || []).forEach((item, idx) => {
            nextItems.set(offset + idx, item);
          });
          nextLoaded.add(page);
        }

        itemsRef.current = nextItems;
        loadedPagesRef.current = nextLoaded;
        loadingPagesRef.current = new Set();
        setTotalCount(nextTotal);
        onTotalChange?.(viewMode === 'folders' ? subfolders.length + nextTotal : nextTotal);
        setInitialLoading(false);
        setCacheTick((v) => v + 1);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted || fetchGenRef.current !== gen) return;
        loadingPagesRef.current = new Set();
        setInitialLoading(false);
      });

    return () => controller.abort();
  }, [filterKey, refreshToken]);

  const folderCount = viewMode === 'folders' ? subfolders.length : 0;
  const comicCount = isFolderRoot ? 0 : totalCount;
  const unifiedTotal = folderCount + comicCount;

  const layout = useMemo(() => {
    const isMobile = viewport.width < 768;
    const isDesktop = viewport.width >= 1024;
    const padding = isMobile ? 12 : isDesktop ? 24 : 16;
    const gap = isMobile ? 10 : isDesktop ? 16 : 14;
    const metaHeight = isMobile ? 64 : META_HEIGHT;
    const aspect = isMobile ? 1.48 : COVER_ASPECT;
    const availWidth = Math.max(220, viewport.width - padding * 2);

    const columns = isMobile
      ? mobileCols
      : Math.max(2, Math.min(12, Math.floor((availWidth + gap) / (thumbSize + gap))));

    const cardWidth = Math.floor((availWidth - gap * (columns - 1)) / columns);
    const coverHeight = Math.round(cardWidth * aspect);
    const cardHeight = coverHeight + metaHeight;
    const rowHeight = cardHeight + gap;
    const totalRows = Math.ceil(unifiedTotal / columns);
    const totalHeight = totalRows > 0 ? padding * 2 + totalRows * rowHeight - gap : 0;

    return { columns, cardWidth, coverHeight, cardHeight, rowHeight, totalRows, totalHeight, padding, gap };
  }, [viewport.width, thumbSize, mobileCols, unifiedTotal]);

  const visibleRange = useMemo(() => {
    if (unifiedTotal === 0 || layout.totalRows === 0) {
      return { startRow: 0, endRow: -1, startIndex: 0, endIndex: -1 };
    }
    const effectiveScroll = Math.max(0, scrollTop - layout.padding);
    const startRow = Math.max(0, Math.floor(effectiveScroll / layout.rowHeight) - 1);
    const endRow = Math.min(
      layout.totalRows - 1,
      Math.ceil((scrollTop + viewport.height - layout.padding) / layout.rowHeight)
    );
    const startIndex = startRow * layout.columns;
    const endIndex = Math.min(unifiedTotal - 1, (endRow + 1) * layout.columns - 1);
    return { startRow, endRow, startIndex, endIndex };
  }, [scrollTop, viewport.height, layout, unifiedTotal]);

  // Lazy-fetch sparse chunks as user scrolls through 18,611+ items
  useEffect(() => {
    if (isFolderRoot) return;
    const comicStartOffset = foldersFirst ? folderCount : 0;
    const comicMaxEnd = foldersFirst ? visibleRange.endIndex : Math.min(visibleRange.endIndex, comicCount - 1);
    if (comicMaxEnd < comicStartOffset) return;

    const comicStart = Math.max(0, visibleRange.startIndex - comicStartOffset);
    const comicEnd = comicMaxEnd - comicStartOffset;
    if (comicEnd < comicStart) return;

    const gen = fetchGenRef.current;
    const controller = new AbortController();
    scrollFetchControllerRef.current = controller;

    const firstPage = Math.floor(comicStart / PAGE_SIZE);
    const lastPage = Math.floor(comicEnd / PAGE_SIZE);

    for (let page = firstPage; page <= lastPage; page++) {
      if (loadedPagesRef.current.has(page) || loadingPagesRef.current.has(page)) {
        continue;
      }
      loadingPagesRef.current.add(page);
      const offset = page * PAGE_SIZE;

      api
        .queryLibrary(
          {
            search,
            smartview,
            folderPrefix: activeFolderPrefix,
            author: authorFilter,
            tag: tagFilter,
            sort,
            includeHidden,
            offset,
            limit: PAGE_SIZE,
          },
          controller.signal
        )
        .then((res) => {
          if (controller.signal.aborted || fetchGenRef.current !== gen) return;
          (res.items || []).forEach((item, idx) => {
            itemsRef.current.set(offset + idx, item);
          });
          loadedPagesRef.current.add(page);
          loadingPagesRef.current.delete(page);
          setCacheTick((v) => v + 1);
        })
        .catch(() => {
          loadingPagesRef.current.delete(page);
        });
    }

    return () => {
      controller.abort();
      if (scrollFetchControllerRef.current === controller) {
        scrollFetchControllerRef.current = null;
      }
    };
  }, [
    isFolderRoot,
    foldersFirst,
    folderCount,
    comicCount,
    visibleRange.startIndex,
    visibleRange.endIndex,
    search,
    smartview,
    activeFolderPrefix,
    authorFilter,
    tagFilter,
    sort,
    includeHidden,
  ]);

  const handleScroll = useCallback(() => {
    if (!isScrollingRef.current) {
      isScrollingRef.current = true;
      setIsScrolling(true);
    }
    if (scrollIdleTimerRef.current) {
      clearTimeout(scrollIdleTimerRef.current);
    }
    scrollIdleTimerRef.current = setTimeout(() => {
      scrollIdleTimerRef.current = null;
      isScrollingRef.current = false;
      setIsScrolling(false);
    }, 90);

    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (containerRef.current) {
        setScrollTop(containerRef.current.scrollTop);
      }
    });
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', handleScroll);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current);
    };
  }, [handleScroll]);

  const handleToggleFavorite = useCallback(async (e, comic, index) => {
    e.stopPropagation();
    const nextFav = !comic.is_favorite;
    const optimistic = { ...comic, is_favorite: nextFav };
    itemsRef.current.set(index, optimistic);
    setCacheTick((v) => v + 1);
    try {
      const updated = await api.updateProgress(comic.id, { is_favorite: nextFav });
      if (updated?.id) {
        itemsRef.current.set(index, updated);
        setCacheTick((v) => v + 1);
      }
    } catch {
      itemsRef.current.set(index, comic);
      setCacheTick((v) => v + 1);
    }
  }, []);

  const handleEnterFolder = useCallback((folder) => {
    setFolderPrefix(folder.path);
    setFolderTrail((prev) => [...prev, { name: folder.name, path: folder.path }]);
  }, []);

  const handleResetToFolderRoot = useCallback(() => {
    setFolderPrefix('');
    setFolderTrail([]);
  }, []);

  const visibleItems = [];
  for (let i = visibleRange.startIndex; i <= visibleRange.endIndex; i++) {
    if (foldersFirst) {
      if (i < folderCount) {
        visibleItems.push({ index: i, kind: 'folder', folder: subfolders[i] });
      } else {
        const comicIndex = i - folderCount;
        visibleItems.push({
          index: i,
          kind: 'comic',
          comicIndex,
          comic: itemsRef.current.get(comicIndex) || null,
        });
      }
    } else {
      if (i < comicCount) {
        visibleItems.push({
          index: i,
          kind: 'comic',
          comicIndex: i,
          comic: itemsRef.current.get(i) || null,
        });
      } else {
        const folderIdx = i - comicCount;
        visibleItems.push({ index: i, kind: 'folder', folder: subfolders[folderIdx] });
      }
    }
  }

  const isLoadingEmpty = unifiedTotal === 0 && (isFolderRoot ? foldersLoading : initialLoading);

  return (
    <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden bg-[var(--bg-canvas)]">
      <LibraryToolbar
        viewMode={viewMode}
        statusFilter={statusFilter}
        onStatusFilterChange={onStatusFilterChange}
        sort={sort}
        onSortChange={onSortChange}
        thumbSize={thumbSize}
        onThumbSizeChange={onThumbSizeChange}
        mobileCols={mobileCols}
        onMobileColsChange={onMobileColsChange}
        folderPrefix={folderPrefix}
        folderTrail={folderTrail}
        authorFilter={authorFilter}
        tagFilter={tagFilter}
        onResetToFolderRoot={handleResetToFolderRoot}
        onSelectBreadcrumb={(path, idx) => {
          setFolderPrefix(path);
          setFolderTrail((prev) => prev.slice(0, idx + 1));
        }}
        onClearAuthor={onClearAuthor}
        onClearTag={onClearTag}
      />

      {/* 60 FPS Virtualized Grid */}
      <div ref={containerRef} className="relative flex-1 overflow-y-auto">
        {isLoadingEmpty ? (
          <div className="h-full flex items-center justify-center font-mono text-xs text-[var(--text-secondary)]">
            {t('app.loading')}
          </div>
        ) : unifiedTotal === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6">
            <img src="/logo.svg" alt="Comivara" className="w-14 h-14 mb-4" />
            <h3 className="text-base font-bold tracking-tight text-[var(--text-primary)]">
              {t('app.emptyTitle')}
            </h3>
            <p className="mt-1.5 text-xs text-[var(--text-secondary)] max-w-md leading-relaxed">
              {t('app.emptySubtitle')}
            </p>
          </div>
        ) : (
          <div style={{ height: `${layout.totalHeight}px` }} className="relative w-full">
            {visibleItems.map((entry) => {
              const row = Math.floor(entry.index / layout.columns);
              const col = entry.index % layout.columns;
              const top = layout.padding + row * layout.rowHeight;
              const left = layout.padding + col * (layout.cardWidth + layout.gap);

              if (entry.kind === 'folder') {
                const folder = entry.folder;
                return (
                  <div
                    key={`folder-${folder.path}`}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      transform: `translate3d(${left}px, ${top}px, 0)`,
                      width: `${layout.cardWidth}px`,
                      height: `${layout.cardHeight}px`,
                      contain: 'layout paint style',
                    }}
                  >
                    <FolderCard
                      folder={folder}
                      coverHeight={layout.coverHeight}
                      coverVersion={coverVersion}
                      deferCover={isScrolling}
                      smartRename={smartRename}
                      onEnterFolder={handleEnterFolder}
                    />
                  </div>
                );
              }

              const comic = entry.comic;
              return (
                <div
                  key={comic ? `comic-${comic.id}` : `skeleton-${entry.comicIndex}`}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    transform: `translate3d(${left}px, ${top}px, 0)`,
                    width: `${layout.cardWidth}px`,
                    height: `${layout.cardHeight}px`,
                    contain: 'layout paint style',
                  }}
                >
                  <ComicCard
                    comic={comic}
                    index={entry.comicIndex}
                    coverHeight={layout.coverHeight}
                    coverVersion={coverVersion}
                    deferCover={isScrolling}
                    circularProgressBar={circularProgressBar}
                    smartRename={smartRename}
                    enableMetadataExtractor={enableMetadataExtractor}
                    onOpenComic={stableOpenComic}
                    onContextMenu={stableContextMenu}
                    onToggleFavorite={handleToggleFavorite}
                    onFilterAuthor={onFilterAuthor}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
