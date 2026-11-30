import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';

function readThumbSize() {
  const raw = Number(localStorage.getItem('comivara_thumb_size'));
  if (Number.isFinite(raw) && raw >= 120 && raw <= 280) return raw;
  return 180;
}

function readMobileCols() {
  const raw = Number(localStorage.getItem('comivara_mobile_cols'));
  if (raw === 2 || raw === 3 || raw === 4) return raw;
  return 3;
}

function readTheme() {
  const saved = localStorage.getItem('comivara_theme');
  if (saved === 'dark' || saved === 'oled' || saved === 'light') return saved;
  return 'dark';
}

export function useLibraryState(i18n) {
  const [health, setHealth] = useState(null);
  const [settings, setSettings] = useState(null);
  const [shelves, setShelves] = useState([]);
  const [scanStatus, setScanStatus] = useState(null);
  const [activeComic, setActiveComic] = useState(null);

  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'reading' | 'unread' | 'read'
  const [authorFilter, setAuthorFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sort, setSort] = useState('title_asc');
  const [thumbSize, setThumbSizeState] = useState(readThumbSize);
  const [mobileCols, setMobileColsState] = useState(readMobileCols);
  const [theme, setThemeState] = useState(readTheme);
  const [language, setLanguageState] = useState(() => i18n.language || 'en');
  const [visibleCount, setVisibleCount] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const [coverVersion, setCoverVersion] = useState(0);

  const metadataControllerRef = useRef(null);
  const wasScanningRef = useRef(false);

  const setThumbSize = useCallback((val) => {
    const clamped = Math.max(120, Math.min(280, Number(val) || 180));
    setThumbSizeState(clamped);
    localStorage.setItem('comivara_thumb_size', String(clamped));
  }, []);

  const setMobileCols = useCallback((cols) => {
    const valid = cols === 2 || cols === 3 || cols === 4 ? cols : 3;
    setMobileColsState(valid);
    localStorage.setItem('comivara_mobile_cols', String(valid));
  }, []);

  const setTheme = useCallback((nextTheme) => {
    const valid = nextTheme === 'light' || nextTheme === 'oled' ? nextTheme : 'dark';
    setThemeState(valid);
    localStorage.setItem('comivara_theme', valid);
    if (valid === 'oled') {
      localStorage.setItem('comivara_reader_bg', '#000000');
    } else if (valid === 'dark') {
      localStorage.setItem('comivara_reader_bg', '#090A0F');
    }
  }, []);

  const toggleDarkLight = useCallback(() => {
    setThemeState((prev) => {
      const next = prev === 'light' ? 'dark' : 'light';
      localStorage.setItem('comivara_theme', next);
      return next;
    });
  }, []);

  const setLanguage = useCallback(
    (lng) => {
      const valid = ['en', 'id', 'ja'].includes(lng) ? lng : 'en';
      setLanguageState(valid);
      i18n.changeLanguage(valid);
      localStorage.setItem('comivara_lang', valid);
    },
    [i18n]
  );

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light') {
      root.classList.remove('dark');
      root.dataset.theme = 'light';
    } else {
      root.classList.add('dark');
      root.dataset.theme = theme === 'oled' ? 'oled' : 'midnight';
    }
  }, [theme]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchInput), 150);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadMetadata = useCallback(async () => {
    if (metadataControllerRef.current) {
      metadataControllerRef.current.abort();
    }
    const controller = new AbortController();
    metadataControllerRef.current = controller;
    try {
      const [h, s, sh] = await Promise.all([
        api.getHealth(controller.signal),
        api.getSettings(controller.signal),
        api.getShelves(controller.signal),
      ]);
      if (controller.signal.aborted) return;
      setHealth(h);
      setSettings(s);
      setShelves(sh || []);

      if (s?.language && !localStorage.getItem('comivara_lang') && ['en', 'id', 'ja'].includes(s.language)) {
        setLanguageState(s.language);
        i18n.changeLanguage(s.language);
      }
    } catch {
      // ignore initial offline/startup or aborted errors
    } finally {
      if (metadataControllerRef.current === controller) {
        metadataControllerRef.current = null;
      }
    }
  }, [i18n]);

  useEffect(() => {
    loadMetadata();
    return () => {
      if (metadataControllerRef.current) {
        metadataControllerRef.current.abort();
      }
    };
  }, [loadMetadata]);

  useEffect(() => {
    api
      .getStartupFile()
      .then((sf) => {
        if (sf?.has_file && sf.path) {
          const filename = sf.path.split(/[\\/]/).pop() || sf.path;
          setActiveComic({
            id: sf.comic_id || 0,
            path: sf.path,
            title: sf.title || filename,
            current_page: sf.page || 0,
          });
          api.clearStartupFile().catch(() => {});
        }
      })
      .catch(() => {});
  }, []);

  const triggerRefresh = useCallback(() => setRefreshToken((v) => v + 1), []);
  const triggerCoverRefresh = useCallback(() => setCoverVersion((v) => v + 1), []);

  // Poll only while an active standalone scan is running
  const isScanning = Boolean(scanStatus?.scanning) && !health?.linked_library_mode;
  useEffect(() => {
    if (!isScanning || activeComic) return;
    let active = true;
    const controller = new AbortController();

    const timer = setInterval(async () => {
      try {
        const st = await api.getScanStatus(controller.signal);
        if (!active || controller.signal.aborted) return;
        setScanStatus(st);
        if (wasScanningRef.current && !st?.scanning) {
          loadMetadata();
          triggerRefresh();
        }
        wasScanningRef.current = Boolean(st?.scanning);
      } catch {
        // ignore transient errors
      }
    }, 1500);

    return () => {
      active = false;
      clearInterval(timer);
      controller.abort();
    };
  }, [isScanning, activeComic, loadMetadata, triggerRefresh]);

  const handleToggleFavorite = async (comic) => {
    await api.updateProgress(comic.id, { is_favorite: !comic.is_favorite });
    triggerRefresh();
  };

  const handleSetStatus = async (comic, status) => {
    await api.updateProgress(comic.id, { status });
    triggerRefresh();
  };

  const handleToggleOfflinePin = async (comic) => {
    await api.pinOffline(comic.id, !comic.is_offline_pinned);
    triggerRefresh();
  };

  const handleToggleHidden = async (comic) => {
    await api.setComicHidden(comic.id, !comic.is_hidden);
    triggerRefresh();
  };

  const handleAssignShelf = async (shelfId, comicId) => {
    await api.addComicToShelf(shelfId, comicId);
    setShelves(await api.getShelves());
  };

  const handleRemoveFromShelf = async (shelfId, comicId) => {
    await api.removeComicFromShelf(shelfId, comicId);
    setShelves(await api.getShelves());
    triggerRefresh();
  };

  return {
    health,
    settings,
    setSettings,
    shelves,
    setShelves,
    scanStatus,
    activeComic,
    setActiveComic,
    statusFilter,
    setStatusFilter,
    authorFilter,
    setAuthorFilter,
    tagFilter,
    setTagFilter,
    searchInput,
    setSearchInput,
    debouncedSearch,
    sort,
    setSort,
    thumbSize,
    setThumbSize,
    mobileCols,
    setMobileCols,
    theme,
    setTheme,
    toggleDarkLight,
    language,
    setLanguage,
    visibleCount,
    setVisibleCount,
    refreshToken,
    coverVersion,
    loadMetadata,
    triggerRefresh,
    triggerCoverRefresh,
    handleToggleFavorite,
    handleSetStatus,
    handleToggleOfflinePin,
    handleToggleHidden,
    handleAssignShelf,
    handleRemoveFromShelf,
  };
}
