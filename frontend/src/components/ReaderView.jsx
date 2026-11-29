import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronLeft,
  ChevronRight,
  ArrowRight,
  SlidersHorizontal,
  X,
  Columns2,
  FileText,
  AlignVerticalJustifyStart,
  Moon,
  Scissors,
} from 'lucide-react';
import { api, isAbortError } from '../api/client';
import { formatDisplayTitle } from '../utils/format';
import { releaseEnhancerMemory } from '../utils/webglMangaEnhancer';
import { useReaderShortcuts } from '../hooks/useKeyboardShortcuts';
import ReaderToolbar from './ReaderToolbar';
import BookmarksDrawer from './BookmarksDrawer';
import MangaPage from './MangaPage';
import VerticalPageSlot from './reader/VerticalPageSlot';

const AUTO_SCROLL_SPEEDS = [0, 45, 90, 150, 230, 340]; // px/sec for 1x..5x

const NIGHT_MODE_FILTER =
  'invert(0.92) hue-rotate(180deg) sepia(0.18) brightness(0.95) contrast(1.05)';

function normalizeFitMode(raw) {
  if (raw === 'fit-width' || raw === 'fitWidth') return 'fitWidth';
  if (raw === 'fit-height' || raw === 'fitHeight') return 'fitHeight';
  if (raw === 'original') return 'original';
  if (raw === 'fitPage') return 'fitPage';
  return '';
}

function getDefaultStreamQuality() {
  const saved = localStorage.getItem('comivara_stream_quality');
  if (saved === '720' || saved === '1280' || saved === '2560' || saved === 'orig') {
    return saved;
  }
  return typeof window !== 'undefined' && window.innerWidth < 768 ? '1280' : '2560';
}

export default function ReaderView({
  comic,
  activeShelfId = 0,
  settings = null,
  onOpenComic,
  onClose,
  onProgressSaved,
}) {
  const { t } = useTranslation();

  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [currentPage, setCurrentPage] = useState(0);
  const [splitHalf, setSplitHalf] = useState(0); // 0 = first half, 1 = second half for wide spread on mobile

  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Per-device layout & streaming settings stored locally in localStorage (comivara_*)
  const [layout, setLayout] = useState(() => {
    const saved = localStorage.getItem('comivara_reader_layout');
    if (saved === 'dual' || saved === 'vertical' || saved === 'single') return saved;
    if (comic.reading_mode === 'single' || comic.reading_mode === 'dual' || comic.reading_mode === 'vertical') {
      return comic.reading_mode;
    }
    if (settings?.stack_pages_vertically) return 'vertical';
    return 'single';
  });
  const [coverOffset, setCoverOffset] = useState(
    () => localStorage.getItem('comivara_reader_cover_offset') !== '0'
  );
  const [verticalGap, setVerticalGap] = useState(
    () => localStorage.getItem('comivara_reader_vertical_gap') === '1'
  );
  const [direction, setDirection] = useState(() => {
    const saved = localStorage.getItem('comivara_reader_dir');
    if (saved === 'rtl' || saved === 'ltr') return saved;
    if (comic.reading_dir === 'rtl' || comic.reading_dir === 'ltr') return comic.reading_dir;
    if (settings && typeof settings.default_manga_mode === 'boolean') {
      return settings.default_manga_mode ? 'rtl' : 'ltr';
    }
    return 'rtl';
  });
  const [fit, setFit] = useState(() => {
    const saved = localStorage.getItem('comivara_reader_fit');
    if (saved) return saved;
    const storedFit = normalizeFitMode(comic.fit_mode);
    return storedFit || 'fitPage';
  });
  const [streamQuality, setStreamQuality] = useState(getDefaultStreamQuality);
  const [autoSplitSpread, setAutoSplitSpread] = useState(() => {
    const saved = localStorage.getItem('comivara_auto_split_spread');
    return saved === null ? true : saved === '1';
  });
  const [bgColor, setBgColor] = useState(
    () => localStorage.getItem('comivara_reader_bg') || '#090A0F'
  );
  const [autoCrop, setAutoCrop] = useState(() => {
    const saved = localStorage.getItem('comivara_reader_crop');
    if (saved !== null) return saved === '1';
    return Boolean(settings?.auto_detect_borders);
  });
  // Disabled by default on web/mobile clients; opt-in toggle for desktop only
  const [mangaEnhancer, setMangaEnhancer] = useState(
    () => localStorage.getItem('comivara_reader_enhancer') === '1'
  );
  const [nightMode, setNightMode] = useState(
    () => localStorage.getItem('comivara_reader_night') === '1'
  );
  const [autoScrollPlaying, setAutoScrollPlaying] = useState(false);
  const [autoScrollSpeed, setAutoScrollSpeed] = useState(() => {
    const saved = Number(localStorage.getItem('comivara_reader_autoscroll_speed'));
    return saved >= 1 && saved <= 5 ? saved : 2;
  });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [quickSheetOpen, setQuickSheetOpen] = useState(false);
  const [widePages, setWidePages] = useState(() => new Set());
  const autoDetectedWebtoonRef = useRef(false);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [bookmarks, setBookmarks] = useState([]);
  const [bookmarkName, setBookmarkName] = useState('');
  const [adjacent, setAdjacent] = useState(null);

  const viewportRef = useRef(null);
  const verticalContainerRef = useRef(null);
  const bookmarkInputRef = useRef(null);
  const dragRef = useRef({ active: false, startX: 0, startY: 0, origX: 0, origY: 0 });
  const touchRef = useRef({
    startX: 0,
    startY: 0,
    lastTap: 0,
    pinchDist: 0,
    startZoom: 1,
    wasPinch: false,
  });
  const pointerDownRef = useRef(false);

  useEffect(() => { localStorage.setItem('comivara_reader_layout', layout); }, [layout]);
  useEffect(() => { localStorage.setItem('comivara_reader_cover_offset', coverOffset ? '1' : '0'); }, [coverOffset]);
  useEffect(() => { localStorage.setItem('comivara_reader_vertical_gap', verticalGap ? '1' : '0'); }, [verticalGap]);
  useEffect(() => { localStorage.setItem('comivara_reader_dir', direction); }, [direction]);
  useEffect(() => { localStorage.setItem('comivara_reader_fit', fit); }, [fit]);
  useEffect(() => { localStorage.setItem('comivara_stream_quality', streamQuality); }, [streamQuality]);
  useEffect(() => { localStorage.setItem('comivara_auto_split_spread', autoSplitSpread ? '1' : '0'); }, [autoSplitSpread]);
  useEffect(() => { localStorage.setItem('comivara_reader_bg', bgColor); }, [bgColor]);
  useEffect(() => { localStorage.setItem('comivara_reader_crop', autoCrop ? '1' : '0'); }, [autoCrop]);
  useEffect(() => { localStorage.setItem('comivara_reader_enhancer', mangaEnhancer ? '1' : '0'); }, [mangaEnhancer]);
  useEffect(() => { localStorage.setItem('comivara_reader_night', nightMode ? '1' : '0'); }, [nightMode]);
  useEffect(() => { localStorage.setItem('comivara_reader_autoscroll_speed', String(autoScrollSpeed)); }, [autoScrollSpeed]);

  const handleLayoutChange = useCallback((nextLayout) => {
    setLayout(nextLayout);
    setSplitHalf(0);
  }, []);

  const handleToggleDirection = useCallback(() => {
    setDirection((d) => (d === 'rtl' ? 'ltr' : 'rtl'));
  }, []);

  const handleFitChange = useCallback((nextFit) => {
    setFit(nextFit);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const smartPageLayout = settings?.smart_page_layout ?? true;
  const autoScrollEnabled = settings?.enable_auto_scroll ?? true;

  // Load stateless book metadata (/api/books/{id}/meta) or fallback to legacy openReader
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setAdjacent(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSplitHalf(0);
    setBookmarksOpen(false);
    setAutoScrollPlaying(false);
    setWidePages(new Set());
    autoDetectedWebtoonRef.current = false;

    const loadBook = comic.id > 0
      ? api.getBookMeta(comic.id, controller.signal)
      : api.openReader({ path: comic.path }, controller.signal);

    loadBook
      .then((res) => {
        if (controller.signal.aborted) return;
        setSession(res);
        const total = res.page_count || 0;
        const resumePage = res.current_page ?? comic.current_page ?? 0;
        const startIdx =
          resumePage > 0 && total > 0
            ? Math.min(total - 1, Math.max(0, resumePage - 1))
            : 0;
        setCurrentPage(startIdx);
        setLoading(false);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setError(err.message || t('reader.error'));
        setLoading(false);
      });

    if (comic.id > 0) {
      api
        .getBookmarks(comic.id, controller.signal)
        .then((list) => {
          if (!controller.signal.aborted) setBookmarks(list || []);
        })
        .catch(() => {});
      api
        .getAdjacentComics(comic.id, activeShelfId, controller.signal)
        .then((adj) => {
          if (!controller.signal.aborted) setAdjacent(adj || null);
        })
        .catch(() => {});
    }

    return () => {
      controller.abort();
      if (!(comic.id > 0)) {
        api.closeReader().catch(() => {});
      }
      releaseEnhancerMemory();
    };
  }, [comic.id, comic.path, activeShelfId, t]);

  const pageCount = session?.page_count || 0;
  const effectiveStreamWidth =
    zoom > 1.3 && streamQuality !== 'orig' && streamQuality !== '2560'
      ? '2560'
      : streamQuality;

  const getPageUrl = useCallback(
    (idx) => {
      if (comic.id > 0) {
        return api.getBookPageUrl(comic.id, idx, {
          width: effectiveStreamWidth,
          autoCrop,
        });
      }
      const legacyWidth = effectiveStreamWidth === 'orig' ? 0 : Number(effectiveStreamWidth) || 1800;
      return api.getReaderPageUrl(idx, autoCrop, legacyWidth);
    },
    [comic.id, autoCrop, effectiveStreamWidth]
  );

  const markWidePageIfSpread = useCallback((idx, img) => {
    if (!img || !img.naturalWidth || !img.naturalHeight) return;
    if (
      idx === 0 &&
      !localStorage.getItem('comivara_reader_layout') &&
      !autoDetectedWebtoonRef.current &&
      img.naturalHeight / img.naturalWidth > 2.2
    ) {
      autoDetectedWebtoonRef.current = true;
      setLayout('vertical');
      setDirection('ltr');
      setFit('fitWidth');
    }
    if (img.naturalWidth > img.naturalHeight * 1.15) {
      setWidePages((prev) => {
        if (prev.has(idx)) return prev;
        const next = new Set(prev);
        next.add(idx);
        return next;
      });
    }
  }, []);

  useEffect(() => {
    if (!session || pageCount <= 0 || layout === 'vertical') return;
    [currentPage + 1, currentPage + 2, currentPage + 3, currentPage - 1].forEach((idx) => {
      if (idx >= 0 && idx < pageCount) {
        const img = new Image();
        img.onload = () => markWidePageIfSpread(idx, img);
        img.src = getPageUrl(idx);
      }
    });
  }, [session, pageCount, currentPage, layout, getPageUrl, markWidePageIfSpread]);

  const getDualPairStart = useCallback(
    (page) => {
      if (coverOffset) {
        if (page <= 0) return 0;
        return page % 2 === 1 ? page : page - 1;
      }
      return page % 2 === 0 ? page : page - 1;
    },
    [coverOffset]
  );

  const effectiveLayout = isMobile && layout === 'dual' ? 'single' : layout;

  const spreadPages = [];
  if (pageCount > 0 && effectiveLayout !== 'vertical') {
    if (effectiveLayout === 'dual') {
      if (coverOffset && currentPage === 0) {
        spreadPages.push(0);
      } else if (smartPageLayout) {
        if (widePages.has(currentPage) || (currentPage + 1 < pageCount && widePages.has(currentPage + 1))) {
          spreadPages.push(currentPage);
        } else if (currentPage + 1 < pageCount) {
          spreadPages.push(
            ...(direction === 'rtl' ? [currentPage + 1, currentPage] : [currentPage, currentPage + 1])
          );
        } else {
          spreadPages.push(currentPage);
        }
      } else {
        const pairStart = getDualPairStart(currentPage);
        if (pairStart + 1 < pageCount) {
          spreadPages.push(
            ...(direction === 'rtl' ? [pairStart + 1, pairStart] : [pairStart, pairStart + 1])
          );
        } else {
          spreadPages.push(pairStart);
        }
      }
    } else {
      spreadPages.push(currentPage);
    }
  }

  const isSplitActive =
    isMobile &&
    effectiveLayout === 'single' &&
    autoSplitSpread &&
    widePages.has(currentPage);

  const atFirstSpread =
    effectiveLayout === 'dual'
      ? coverOffset
        ? currentPage <= 0
        : getDualPairStart(currentPage) <= 0
      : currentPage <= 0 && (!isSplitActive || splitHalf === 0);

  const atLastSpread =
    pageCount <= 0
      ? true
      : effectiveLayout === 'dual'
        ? spreadPages.includes(pageCount - 1)
        : currentPage >= pageCount - 1 && (!isSplitActive || splitHalf === 1);

  const isAtLastPage = !loading && !error && pageCount > 0 && atLastSpread;

  // Sync reading progress to backend SQLite
  useEffect(() => {
    if (!session || !comic.id || pageCount <= 0) return;
    const maxVisible =
      effectiveLayout === 'dual' && spreadPages.length > 0 ? Math.max(...spreadPages) : currentPage;
    const oneBased = maxVisible + 1;
    const status = oneBased >= pageCount ? 'read' : 'reading';
    const timer = setTimeout(() => {
      api
        .updateProgress(comic.id, {
          current_page: oneBased,
          page_count: pageCount,
          status,
        })
        .then(() => onProgressSaved?.())
        .catch(() => {});
    }, 200);
    return () => clearTimeout(timer);
  }, [session, comic.id, currentPage, pageCount, effectiveLayout, spreadPages.join(','), onProgressSaved]);

  const handleVerticalScroll = useCallback(
    (e) => {
      if (pageCount <= 0) return;
      const el = e.currentTarget;
      if (el.scrollTop <= 2) {
        setCurrentPage(0);
      } else if (el.scrollTop + el.clientHeight >= el.scrollHeight - 4) {
        setCurrentPage(pageCount - 1);
      }
    },
    [pageCount]
  );

  const isFullscreenRef = useRef(false);
  isFullscreenRef.current = isFullscreen;

  const setNativeFullscreen = useCallback(async (enable) => {
    if (enable && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen?.().catch(() => {});
      setIsFullscreen(Boolean(document.fullscreenElement));
      if (document.fullscreenElement) setControlsVisible(false);
    } else if (!enable && document.fullscreenElement) {
      await document.exitFullscreen?.().catch(() => {});
      setIsFullscreen(false);
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    setNativeFullscreen(!isFullscreenRef.current);
  }, [setNativeFullscreen]);

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const zoomIn = useCallback(() => {
    setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))));
  }, []);

  const zoomOut = useCallback(() => {
    setZoom((z) => {
      const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const goToPage = useCallback(
    (target, half = 0) => {
      if (pageCount <= 0) return;
      const clamped = Math.max(0, Math.min(pageCount - 1, target));
      setCurrentPage(clamped);
      setSplitHalf(half);
      resetZoom();

      if (effectiveLayout === 'vertical' && verticalContainerRef.current) {
        const el = verticalContainerRef.current.querySelector(
          `[data-page-index="${clamped}"]`
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [pageCount, effectiveLayout, resetZoom]
  );

  const goNext = useCallback(() => {
    if (pageCount <= 0) return;
    if (isSplitActive && splitHalf === 0) {
      setSplitHalf(1);
      return;
    }
    if (effectiveLayout === 'dual') {
      if (coverOffset && currentPage === 0) {
        if (pageCount > 1) goToPage(1);
        return;
      }
      if (smartPageLayout) {
        const step = spreadPages.length === 2 ? 2 : 1;
        if (currentPage + step < pageCount) {
          goToPage(currentPage + step);
        }
        return;
      }
      const pairStart = getDualPairStart(currentPage);
      if (pairStart + 2 < pageCount) {
        goToPage(pairStart + 2);
      }
      return;
    }
    goToPage(currentPage + 1, 0);
  }, [
    pageCount,
    isSplitActive,
    splitHalf,
    effectiveLayout,
    coverOffset,
    smartPageLayout,
    spreadPages.length,
    currentPage,
    getDualPairStart,
    goToPage,
  ]);

  const goPrev = useCallback(() => {
    if (pageCount <= 0) return;
    if (isSplitActive && splitHalf === 1) {
      setSplitHalf(0);
      return;
    }
    if (effectiveLayout === 'dual') {
      if (coverOffset && currentPage === 0) return;
      if (smartPageLayout) {
        if (currentPage <= 0) return;
        if (
          (coverOffset && currentPage === 1) ||
          widePages.has(currentPage - 1) ||
          (currentPage >= 2 && widePages.has(currentPage - 2))
        ) {
          goToPage(currentPage - 1);
        } else {
          goToPage(Math.max(0, currentPage - 2));
        }
        return;
      }
      const pairStart = getDualPairStart(currentPage);
      if (coverOffset && pairStart <= 1) {
        goToPage(0);
      } else {
        goToPage(Math.max(0, pairStart - 2));
      }
      return;
    }
    const prevIdx = currentPage - 1;
    if (prevIdx >= 0) {
      const prevIsSplit =
        isMobile && effectiveLayout === 'single' && autoSplitSpread && widePages.has(prevIdx);
      goToPage(prevIdx, prevIsSplit ? 1 : 0);
    }
  }, [
    pageCount,
    isSplitActive,
    splitHalf,
    effectiveLayout,
    coverOffset,
    smartPageLayout,
    widePages,
    currentPage,
    getDualPairStart,
    goToPage,
    isMobile,
    autoSplitSpread,
  ]);

  const handleOpenNextVolume = useCallback(() => {
    if (isAtLastPage && adjacent?.next && onOpenComic) {
      onOpenComic(adjacent.next);
    }
  }, [isAtLastPage, adjacent, onOpenComic]);

  useReaderShortcuts({
    shortcuts: settings?.shortcuts,
    direction,
    layout: effectiveLayout,
    bookmarksOpen,
    onGoNext: goNext,
    onGoPrev: goPrev,
    onFirstPage: () => goToPage(0),
    onLastPage: () => goToPage(pageCount - 1),
    onNextBook: () => {
      if (adjacent?.next && onOpenComic) onOpenComic(adjacent.next);
    },
    onPrevBook: () => {
      if (adjacent?.prev && onOpenComic) onOpenComic(adjacent.prev);
    },
    onToggleFullscreen: toggleFullscreen,
    onToggleDirection: handleToggleDirection,
    onCycleLayout: () => {
      const next =
        layout === 'single' ? 'dual' : layout === 'dual' ? 'vertical' : 'single';
      handleLayoutChange(next);
    },
    onCycleFit: () => {
      const order = ['fitPage', 'fitWidth', 'fitHeight', 'original'];
      const next = order[(order.indexOf(fit) + 1) % order.length];
      handleFitChange(next);
    },
    onToggleNightMode: () => setNightMode((v) => !v),
    onToggleControls: () => setControlsVisible((v) => !v),
    onOpenBookmarks: () => {
      setBookmarksOpen(true);
      setTimeout(() => bookmarkInputRef.current?.focus(), 60);
    },
    onCloseBookmarks: () => setBookmarksOpen(false),
    onZoomIn: zoomIn,
    onZoomOut: zoomOut,
    onResetZoom: resetZoom,
    onNextVolume: isAtLastPage && adjacent?.next ? handleOpenNextVolume : undefined,
    onCloseReader: () => {
      if (isFullscreenRef.current) {
        setNativeFullscreen(false);
        return;
      }
      onClose?.();
    },
  });

  useEffect(() => {
    if (effectiveLayout !== 'vertical' || !autoScrollEnabled) {
      setAutoScrollPlaying(false);
    }
  }, [effectiveLayout, autoScrollEnabled]);

  useEffect(() => {
    if (!autoScrollPlaying || !autoScrollEnabled || effectiveLayout !== 'vertical') return;

    let rafId = 0;
    let lastTime = performance.now();
    let accum = 0;

    const tick = (now) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      const container = verticalContainerRef.current;
      const pausedByInteraction = pointerDownRef.current || bookmarksOpen || loading;

      if (container && !pausedByInteraction) {
        const pxPerSec = AUTO_SCROLL_SPEEDS[autoScrollSpeed] || AUTO_SCROLL_SPEEDS[2];
        accum += pxPerSec * dt;
        if (accum >= 1) {
          const step = Math.floor(accum);
          accum -= step;
          container.scrollTop += step;

          if (container.scrollTop + container.clientHeight >= container.scrollHeight - 1) {
            setAutoScrollPlaying(false);
            return;
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [autoScrollPlaying, autoScrollEnabled, autoScrollSpeed, effectiveLayout, bookmarksOpen, loading]);

  const handleWheel = (e) => {
    if (e.ctrlKey || e.metaKey || zoom > 1) {
      if (effectiveLayout === 'vertical' && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      setZoom((z) => {
        const next = Math.max(0.5, Math.min(4, Number((z + delta).toFixed(2))));
        if (next <= 1) setPan({ x: 0, y: 0 });
        return next;
      });
    }
  };

  const handleMouseDown = (e) => {
    pointerDownRef.current = true;
    if (e.button !== 0 || zoom <= 1 || effectiveLayout === 'vertical') return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handleMouseMove = (e) => {
    if (!dragRef.current.active) return;
    setPan({
      x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
    });
  };

  const handleMouseUp = () => {
    pointerDownRef.current = false;
    dragRef.current.active = false;
  };

  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      touchRef.current.pinchDist = Math.hypot(dx, dy);
      touchRef.current.startZoom = zoom;
      touchRef.current.wasPinch = true;
    } else if (e.touches.length === 1) {
      touchRef.current.wasPinch = false;
      const now = Date.now();
      if (now - touchRef.current.lastTap < 280) {
        // Double-tap 2.5x zoom
        zoom > 1 ? resetZoom() : setZoom(2.5);
      }
      touchRef.current.lastTap = now;
      touchRef.current.startX = e.touches[0].clientX;
      touchRef.current.startY = e.touches[0].clientY;
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length === 2 && touchRef.current.pinchDist > 0) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const nextZoom = Math.max(
        0.5,
        Math.min(4, Number((touchRef.current.startZoom * (dist / touchRef.current.pinchDist)).toFixed(2)))
      );
      setZoom(nextZoom);
    }
  };

  const handleTouchEnd = (e) => {
    if (
      !touchRef.current.wasPinch &&
      e.changedTouches.length === 1 &&
      zoom <= 1 &&
      effectiveLayout !== 'vertical'
    ) {
      const dx = e.changedTouches[0].clientX - touchRef.current.startX;
      const dy = e.changedTouches[0].clientY - touchRef.current.startY;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        if (dx < 0) {
          direction === 'rtl' ? goPrev() : goNext();
        } else {
          direction === 'rtl' ? goNext() : goPrev();
        }
      }
    }
    touchRef.current.pinchDist = 0;
  };

  // Mobile tap zones: left third / right third turn pages, center third toggles HUD
  const handleMobileTapZone = (zone) => {
    if (zoom > 1) return;
    if (zone === 'center') {
      setControlsVisible((v) => !v);
      return;
    }
    if (zone === 'left') {
      direction === 'rtl' ? goNext() : goPrev();
    } else if (zone === 'right') {
      direction === 'rtl' ? goPrev() : goNext();
    }
  };

  const handleAddBookmark = async (e) => {
    e.preventDefault();
    const label = bookmarkName.trim() || `Page ${currentPage + 1}`;
    const pageNum = currentPage + 1;

    if (comic.id > 0) {
      try {
        const created = await api.addBookmark(comic.id, pageNum, label);
        setBookmarks((prev) => [...prev, created]);
        setBookmarkName('');
      } catch {
        // ignore
      }
    } else {
      setBookmarks((prev) => [
        ...prev,
        { id: Date.now(), page_number: pageNum, name: label },
      ]);
      setBookmarkName('');
    }
  };

  const handleDeleteBookmark = async (bmId) => {
    if (comic.id > 0) {
      await api.deleteBookmark(comic.id, bmId).catch(() => {});
    }
    setBookmarks((prev) => prev.filter((b) => b.id !== bmId));
  };

  const getFitClass = () => {
    switch (fit) {
      case 'fitWidth':
        return 'w-full h-auto max-h-none';
      case 'fitHeight':
        return 'h-full w-auto max-w-none';
      case 'original':
        return 'w-auto h-auto max-w-none max-h-none';
      case 'fitPage':
      default:
        return 'max-w-full max-h-full w-auto h-auto object-contain';
    }
  };

  const rawTitle =
    comic.title ||
    (comic.path ? comic.path.split(/[\\/]/).pop() : 'Comivara');
  const title = formatDisplayTitle(rawTitle, Boolean(settings?.smart_rename));
  const isLightBg = bgColor === '#ffffff' || bgColor === '#f4ecd8';

  // Which half of a wide spread to show on portrait mobile
  const showRightHalf =
    isSplitActive && ((direction === 'rtl' && splitHalf === 0) || (direction === 'ltr' && splitHalf === 1));

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#090A0F] text-slate-100 select-none h-[100dvh]">
      {controlsVisible && (
        <ReaderToolbar
          title={title}
          layout={effectiveLayout}
          coverOffset={coverOffset}
          direction={direction}
          fit={fit}
          zoom={zoom}
          bgColor={bgColor}
          autoCrop={autoCrop}
          mangaEnhancer={mangaEnhancer}
          nightMode={nightMode}
          verticalGap={verticalGap}
          autoScrollEnabled={autoScrollEnabled}
          autoScrollPlaying={autoScrollPlaying}
          autoScrollSpeed={autoScrollSpeed}
          bookmarksOpen={bookmarksOpen}
          bookmarksCount={bookmarks.length}
          isFullscreen={isFullscreen}
          onClose={onClose}
          onLayoutChange={handleLayoutChange}
          onToggleCoverOffset={() => setCoverOffset((v) => !v)}
          onToggleDirection={handleToggleDirection}
          onToggleVerticalGap={() => setVerticalGap((v) => !v)}
          onFitChange={handleFitChange}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onResetZoom={resetZoom}
          onBgColorChange={setBgColor}
          onToggleAutoCrop={() => setAutoCrop((v) => !v)}
          onToggleMangaEnhancer={() => setMangaEnhancer((v) => !v)}
          onToggleNightMode={() => setNightMode((v) => !v)}
          onToggleAutoScroll={() => setAutoScrollPlaying((v) => !v)}
          onAutoScrollSpeedChange={(speed) => setAutoScrollSpeed(Math.max(1, Math.min(5, speed)))}
          onToggleBookmarks={() => setBookmarksOpen((v) => !v)}
          onToggleFullscreen={toggleFullscreen}
        />
      )}

      <div className="relative flex-1 flex overflow-hidden">
        <div
          ref={viewportRef}
          style={{ backgroundColor: bgColor }}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onDoubleClick={() => (zoom > 1 ? resetZoom() : setZoom(2.5))}
          className={`relative flex-1 h-full overflow-hidden flex items-center justify-center ${
            zoom > 1 && effectiveLayout !== 'vertical' ? 'cursor-grab active:cursor-grabbing' : ''
          }`}
        >
          {loading ? (
            <div className={`text-sm font-mono ${isLightBg ? 'text-slate-700' : 'text-slate-300'}`}>
              {t('reader.loading')}
            </div>
          ) : error ? (
            <div className="px-4 py-3 rounded-xl bg-[#F43F5E]/15 border border-[#F43F5E]/40 text-[#FDA4AF] text-sm">
              {error}
            </div>
          ) : effectiveLayout === 'vertical' ? (
            <div
              ref={verticalContainerRef}
              onScroll={handleVerticalScroll}
              onClick={() => isMobile && setControlsVisible((v) => !v)}
              className={`w-full h-full overflow-y-auto py-4 px-2 flex flex-col items-center ${
                verticalGap ? 'space-y-2' : 'gap-0'
              }`}
            >
              {Array.from({ length: pageCount }, (_, idx) => (
                <VerticalPageSlot
                  key={`${idx}-${autoCrop}-${effectiveStreamWidth}`}
                  pageIndex={idx}
                  pageUrl={getPageUrl(idx)}
                  isMounted={idx >= currentPage - 3 && idx <= currentPage + 4}
                  mangaEnhancer={mangaEnhancer}
                  nightModeFilter={nightMode ? NIGHT_MODE_FILTER : 'none'}
                  fit={fit}
                  zoom={zoom}
                  onVisible={setCurrentPage}
                />
              ))}
            </div>
          ) : (
            <>
              {zoom <= 1 && !isMobile && (
                <>
                  <button
                    type="button"
                    aria-label={direction === 'rtl' ? t('reader.nextPage') : t('reader.prevPage')}
                    onClick={direction === 'rtl' ? goNext : goPrev}
                    className="absolute left-0 top-0 bottom-0 w-1/5 z-10 opacity-0 hover:opacity-100 flex items-center justify-start pl-3 transition-opacity"
                  >
                    <span className="p-2 rounded-full bg-black/50 text-white backdrop-blur-sm">
                      <ChevronLeft className="w-5 h-5" />
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={direction === 'rtl' ? t('reader.prevPage') : t('reader.nextPage')}
                    onClick={direction === 'rtl' ? goPrev : goNext}
                    className="absolute right-0 top-0 bottom-0 w-1/5 z-10 opacity-0 hover:opacity-100 flex items-center justify-end pr-3 transition-opacity"
                  >
                    <span className="p-2 rounded-full bg-black/50 text-white backdrop-blur-sm">
                      <ChevronRight className="w-5 h-5" />
                    </span>
                  </button>
                </>
              )}

              {/* Mobile Portrait Tap Zones: Left 1/3 | Center 1/3 | Right 1/3 */}
              {zoom <= 1 && isMobile && (
                <div className="absolute inset-0 z-10 flex">
                  <div className="w-1/3 h-full" onClick={() => handleMobileTapZone('left')} />
                  <div className="w-1/3 h-full" onClick={() => handleMobileTapZone('center')} />
                  <div className="w-1/3 h-full" onClick={() => handleMobileTapZone('right')} />
                </div>
              )}

              <div
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  transition: dragRef.current.active ? 'none' : 'transform 120ms ease-out',
                }}
                className={`w-full h-full flex items-center justify-center gap-1.5 ${
                  isSplitActive ? 'p-0 overflow-hidden' : 'p-2'
                } ${
                  !isSplitActive && (fit === 'fitWidth' || fit === 'original')
                    ? 'overflow-auto'
                    : 'overflow-hidden'
                }`}
              >
                {isSplitActive ? (
                  <div className="w-full h-full overflow-hidden relative flex items-center">
                    <MangaPage
                      key={`${currentPage}-${autoCrop}-${effectiveStreamWidth}`}
                      src={getPageUrl(currentPage)}
                      alt={`Page ${currentPage + 1} (${showRightHalf ? 'Right' : 'Left'} Half)`}
                      enhanced={mangaEnhancer}
                      onLoad={(e) => markWidePageIfSpread(currentPage, e.currentTarget)}
                      style={{
                        width: '200%',
                        maxWidth: 'none',
                        height: '100%',
                        objectFit: 'contain',
                        transform: showRightHalf ? 'translateX(-50%)' : 'translateX(0%)',
                        filter: nightMode ? NIGHT_MODE_FILTER : 'none',
                      }}
                      className="select-none transition-transform duration-150 ease-out"
                    />
                  </div>
                ) : (
                  spreadPages.map((idx) => (
                    <MangaPage
                      key={`${idx}-${autoCrop}-${effectiveStreamWidth}`}
                      src={getPageUrl(idx)}
                      alt={`Page ${idx + 1}`}
                      enhanced={mangaEnhancer}
                      onLoad={(e) => markWidePageIfSpread(idx, e.currentTarget)}
                      style={{
                        filter: nightMode ? NIGHT_MODE_FILTER : 'none',
                        maxWidth:
                          effectiveLayout === 'dual' && spreadPages.length === 2 ? '49%' : undefined,
                      }}
                      className={`${getFitClass()} select-none shadow-2xl`}
                    />
                  ))
                )}
              </div>
            </>
          )}
        </div>

        <BookmarksDrawer
          open={bookmarksOpen}
          comicId={comic.id}
          currentPage={currentPage}
          bookmarks={bookmarks}
          bookmarkName={bookmarkName}
          bookmarkInputRef={bookmarkInputRef}
          onBookmarkNameChange={setBookmarkName}
          onAddBookmark={handleAddBookmark}
          onDeleteBookmark={handleDeleteBookmark}
          onJumpToPage={(idx) => goToPage(idx)}
          onClose={() => setBookmarksOpen(false)}
        />

        {isAtLastPage && adjacent?.next && onOpenComic && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4">
            <button
              type="button"
              onClick={handleOpenNextVolume}
              className="pointer-events-auto inline-flex items-center gap-2.5 px-4 py-2.5 rounded-full bg-[#131620]/95 hover:bg-[#F43F5E] text-slate-100 hover:text-white border border-[#1F2433] hover:border-[#F43F5E] shadow-2xl backdrop-blur-md text-xs font-semibold transition-all"
              title={adjacent.next.title}
            >
              <span>
                {t('reader.endOfVolumePrompt', {
                  defaultValue: 'End of Volume — Click for Next Volume',
                })}
              </span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>
        )}
      </div>

      {/* Mobile Bottom Sheet Quick Settings */}
      {quickSheetOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end justify-center"
          onClick={() => setQuickSheetOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-t-2xl bg-[#131620] border-t border-[#1F2433] p-5 pb-safe space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-white">Quick Reader Settings</span>
              <button
                type="button"
                onClick={() => setQuickSheetOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Layout */}
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'single', label: 'Single', icon: FileText },
                { id: 'dual', label: 'Dual', icon: Columns2 },
                { id: 'vertical', label: 'Webtoon', icon: AlignVerticalJustifyStart },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleLayoutChange(m.id)}
                  className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 ${
                    layout === m.id
                      ? 'bg-[#F43F5E]/15 border-[#F43F5E] text-white'
                      : 'bg-[#090A0F] border-[#1F2433] text-slate-300'
                  }`}
                >
                  <m.icon className="w-3.5 h-3.5" />
                  <span>{m.label}</span>
                </button>
              ))}
            </div>

            {/* Stream Quality */}
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                Stream Quality
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { id: '720', label: '720p' },
                  { id: '1280', label: '1280p' },
                  { id: '2560', label: '2560p' },
                  { id: 'orig', label: 'Orig' },
                ].map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setStreamQuality(q.id)}
                    className={`py-1.5 rounded-lg border text-xs font-mono ${
                      streamQuality === q.id
                        ? 'bg-[#F43F5E] border-[#F43F5E] text-white'
                        : 'bg-[#090A0F] border-[#1F2433] text-slate-300'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Direction, Auto-Split Spread, Night Mode */}
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={handleToggleDirection}
                className="py-2 px-2 rounded-xl bg-[#090A0F] border border-[#1F2433] text-xs font-semibold text-slate-200"
              >
                Dir: {direction.toUpperCase()}
              </button>
              <button
                type="button"
                onClick={() => setAutoSplitSpread((v) => !v)}
                className={`py-2 px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 ${
                  autoSplitSpread
                    ? 'bg-[#F43F5E]/15 border-[#F43F5E] text-white'
                    : 'bg-[#090A0F] border-[#1F2433] text-slate-400'
                }`}
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>Split</span>
              </button>
              <button
                type="button"
                onClick={() => setNightMode((v) => !v)}
                className={`py-2 px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 ${
                  nightMode
                    ? 'bg-[#F43F5E]/15 border-[#F43F5E] text-white'
                    : 'bg-[#090A0F] border-[#1F2433] text-slate-400'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Night</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Scrubber Bar (Direction-aware for RTL Manga vs LTR Western) */}
      {controlsVisible && (
        <footer className="min-h-11 px-3 sm:px-4 pb-safe bg-[#131620]/95 backdrop-blur-md border-t border-[#1F2433] flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={direction === 'rtl' ? goNext : goPrev}
            disabled={direction === 'rtl' ? atLastSpread : atFirstSpread}
            className="p-1.5 text-slate-300 hover:text-white disabled:opacity-30"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <input
            type="range"
            dir={direction === 'rtl' ? 'rtl' : 'ltr'}
            min={0}
            max={Math.max(0, pageCount - 1)}
            value={currentPage}
            onChange={(e) => goToPage(Number(e.target.value), 0)}
            className="flex-1 accent-[#F43F5E] cursor-pointer"
          />

          <button
            type="button"
            onClick={direction === 'rtl' ? goPrev : goNext}
            disabled={direction === 'rtl' ? atFirstSpread : atLastSpread}
            className="p-1.5 text-slate-300 hover:text-white disabled:opacity-30"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <span className="text-xs font-mono font-medium text-slate-300 tabular-nums shrink-0 min-w-[78px] text-right">
            {pageCount > 0
              ? `${String(currentPage + 1).padStart(3, '0')} / ${String(pageCount).padStart(3, '0')}`
              : '—'}
          </span>

          <button
            type="button"
            onClick={() => setQuickSheetOpen(true)}
            title="Quick Reader Settings"
            className="p-1.5 rounded-lg bg-[#090A0F] border border-[#1F2433] text-slate-300 hover:text-[#F43F5E]"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </footer>
      )}
    </div>
  );
}
