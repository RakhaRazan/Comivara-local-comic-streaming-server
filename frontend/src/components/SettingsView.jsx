import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Palette,
  Wifi,
  Server,
  Copy,
  Check,
  RefreshCw,
  LogOut,
  Database,
  Shield,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  FolderOpen,
  Plus,
  Trash2,
  ScanLine,
} from 'lucide-react';
import { api, isAbortError } from '../api/client';
import {
  getUnifiedReaderSettings,
  normalizeStreamQuality,
  setUnifiedReaderSetting,
} from '../utils/readerSettings';
import FolderBrowserModal from './FolderBrowserModal';

const THEME_OPTIONS = [
  { id: 'dark', labelKey: 'settings.themeMidnight', swatch: 'bg-[#090A0F] border-[#1F2433]' },
  { id: 'oled', labelKey: 'settings.themeOled', swatch: 'bg-black border-slate-700' },
  { id: 'light', labelKey: 'settings.themeLight', swatch: 'bg-[#EEF2F6] border-[#CBD5E1]' },
];

const LANG_OPTIONS = [
  { code: 'en', label: 'English' },
  { code: 'id', label: 'Bahasa Indonesia' },
  { code: 'ja', label: '日本語' },
];

const QUALITY_OPTIONS = [
  { value: '720', label: '720p', descKey: 'settings.qualityDataSaver' },
  { value: '1280', label: '1280p', descKey: 'settings.qualityBalanced' },
  { value: '2560', label: '2560p', descKey: 'settings.quality2k' },
  { value: 'orig', labelKey: 'settings.qualityOriginal', descKey: 'settings.qualityOriginal' },
];

const LAYOUT_OPTIONS = [
  { value: 'single', labelKey: 'settings.layoutSingle' },
  { value: 'dual', labelKey: 'settings.layoutDual' },
  { value: 'vertical', labelKey: 'settings.layoutVertical' },
];

const DIR_OPTIONS = [
  { value: 'rtl', labelKey: 'settings.dirRtl' },
  { value: 'ltr', labelKey: 'settings.dirLtr' },
];

const FIT_OPTIONS = [
  { value: 'fitWidth', labelKey: 'settings.fitWidth' },
  { value: 'fitHeight', labelKey: 'settings.fitHeight' },
  { value: 'fitPage', labelKey: 'settings.fitPage' },
];

function SwitchRow({ title, desc, checked, onChange }) {
  return (
    <div className="py-3 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-sm font-semibold text-[var(--text-primary)]">{title}</div>
        {desc && <div className="text-xs text-[var(--text-secondary)] mt-0.5">{desc}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onChange}
        className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
          checked ? 'bg-[#F43F5E]' : 'bg-[var(--border-subtle)]'
        }`}
      >
        <span
          className={`block w-4 h-4 rounded-full bg-white transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}

export default function SettingsView({
  health,
  settings,
  onSettingsUpdated,
  theme,
  onThemeChange,
  language,
  onLanguageChange,
  thumbSize,
  onThumbSizeChange,
  authUser,
  onUserUpdated,
  onRefreshLibrary,
  onLogout,
}) {
  const { t } = useTranslation();

  // Appearance local toggles (also syncs to backend settings when available)
  const [smartRename, setSmartRename] = useState(() => {
    const saved = localStorage.getItem('comivara_smart_rename');
    return saved !== null ? saved === '1' : Boolean(settings?.smart_rename);
  });
  const [circularProgress, setCircularProgress] = useState(() => {
    const saved = localStorage.getItem('comivara_circular_progress');
    return saved !== null ? saved === '1' : (settings?.circular_progress_bar ?? true);
  });
  const [showHidden, setShowHidden] = useState(() => {
    const saved = localStorage.getItem('comivara_show_hidden');
    return saved !== null ? saved === '1' : Boolean(settings?.show_hidden_elements);
  });

  // Streaming & Reader unified local preferences
  const initialReader = getUnifiedReaderSettings(settings);
  const [streamQuality, setStreamQuality] = useState(() => initialReader.streamQuality);
  const [readerLayout, setReaderLayout] = useState(() => initialReader.layout);
  const [readerDir, setReaderDir] = useState(() => initialReader.direction);
  const [readerFit, setReaderFit] = useState(() => initialReader.fit);
  const [autoSplitSpread, setAutoSplitSpread] = useState(() => initialReader.autoSplitSpread);
  const [tapZones, setTapZones] = useState(() => initialReader.tapZones);
  const [doubleTapZoom, setDoubleTapZoom] = useState(() => initialReader.doubleTapZoom);
  const [pinchZoom, setPinchZoom] = useState(() => initialReader.pinchZoom);
  const [autoScrollSpeed, setAutoScrollSpeed] = useState(() => initialReader.autoScrollSpeed);
  const [mangaEnhancer, setMangaEnhancer] = useState(() => initialReader.mangaEnhancer);

  // Library & Server Config state
  const [libConfig, setLibConfig] = useState({
    mode: health?.linked_library_mode ? 'linked' : 'standalone',
    external_incuna_data_dir: '',
    watched_folders: [],
  });
  const [libBusy, setLibBusy] = useState(false);
  const [libError, setLibError] = useState('');
  const [libSuccess, setLibSuccess] = useState('');
  const [browserModal, setBrowserModal] = useState(null); // null | { purpose: 'linked' | 'watched' }

  const loadLibraryConfig = useCallback(async (signal) => {
    try {
      const cfg = await api.getLibraryConfig(signal);
      if (signal?.aborted || !cfg) return;
      setLibConfig({
        mode: cfg.mode || 'standalone',
        external_incuna_data_dir: cfg.external_incuna_data_dir || '',
        watched_folders: Array.isArray(cfg.watched_folders) ? cfg.watched_folders : [],
      });
    } catch (err) {
      if (!isAbortError(err)) {
        // ignore if server older
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadLibraryConfig(controller.signal);
    return () => controller.abort();
  }, [loadLibraryConfig]);

  const [copiedKey, setCopiedKey] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  // Account & Security management state (100% English-only per design spec)
  const [securityOpen, setSecurityOpen] = useState(false);
  const [secPassword, setSecPassword] = useState('');
  const [secConfirmPassword, setSecConfirmPassword] = useState('');
  const [secClueQuestion, setSecClueQuestion] = useState('');
  const [secClueAnswer, setSecClueAnswer] = useState('');
  const [secBusy, setSecBusy] = useState(false);
  const [secError, setSecError] = useState('');
  const [secSuccess, setSecSuccess] = useState('');

  const currentUsername = authUser?.user?.username || authUser?.username || '';
  const currentClueQuestion = authUser?.user?.clue_question || authUser?.clue_question || '';

  const handleUpdateSecurity = async (e) => {
    e.preventDefault();
    setSecError('');
    setSecSuccess('');

    const hasPw = secPassword.length > 0 || secConfirmPassword.length > 0;
    const hasClue = secClueQuestion.trim().length > 0 || secClueAnswer.trim().length > 0;

    if (!hasPw && !hasClue) {
      setSecError('Enter a new password and/or a new security clue & answer.');
      return;
    }
    if (hasPw) {
      if (secPassword.length < 4) {
        setSecError('New password must be at least 4 characters.');
        return;
      }
      if (secPassword !== secConfirmPassword) {
        setSecError('Passwords do not match.');
        return;
      }
    }
    if (hasClue && (!secClueQuestion.trim() || !secClueAnswer.trim())) {
      setSecError('Both security clue and answer are required.');
      return;
    }

    const payload = {};
    if (hasPw) payload.password = secPassword;
    if (hasClue) {
      payload.clue_question = secClueQuestion.trim();
      payload.clue_answer = secClueAnswer;
    }

    setSecBusy(true);
    try {
      const res = await api.updateSecurity(payload);
      if (res?.user) {
        onUserUpdated?.(res.user);
      }
      setSecPassword('');
      setSecConfirmPassword('');
      setSecClueQuestion('');
      setSecClueAnswer('');
      setSecSuccess('Account security updated.');
    } catch (err) {
      setSecError(err?.message || 'Failed to update security settings.');
    } finally {
      setSecBusy(false);
    }
  };

  const lanUrl = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8080';
  const opdsUrl = `${lanUrl}/opds/v1.2/catalog`;
  const isLinkedMode = libConfig.mode === 'linked';

  const handleSwitchLibraryMode = async (nextMode, extDir = libConfig.external_incuna_data_dir) => {
    if (libBusy) return;
    setLibError('');
    setLibSuccess('');
    if (nextMode === 'linked' && !extDir) {
      setBrowserModal({ purpose: 'linked' });
      return;
    }
    setLibBusy(true);
    try {
      const res = await api.updateLibraryConfig({
        mode: nextMode,
        external_incuna_data_dir: nextMode === 'linked' ? extDir : '',
      });
      await loadLibraryConfig();
      await onRefreshLibrary?.();
      setLibSuccess(
        nextMode === 'linked'
          ? `Linked to Incuna library (${res?.comic_count ?? 0} comics).`
          : `Switched to Standalone mode (${res?.comic_count ?? 0} comics).`
      );
    } catch (err) {
      setLibError(err?.message || 'Failed to update library mode.');
    } finally {
      setLibBusy(false);
    }
  };

  const handleFolderSelected = async (selectedPath) => {
    const purpose = browserModal?.purpose;
    setBrowserModal(null);
    if (!selectedPath) return;
    if (purpose === 'linked') {
      await handleSwitchLibraryMode('linked', selectedPath);
    } else if (purpose === 'watched') {
      setLibBusy(true);
      setLibError('');
      setLibSuccess('');
      try {
        await api.addLibraryFolder(selectedPath);
        await loadLibraryConfig();
        await onRefreshLibrary?.();
        setLibSuccess(`Added folder and started scan: ${selectedPath}`);
      } catch (err) {
        setLibError(err?.message || 'Failed to add watched folder.');
      } finally {
        setLibBusy(false);
      }
    }
  };

  const handleRemoveWatchedFolder = async (folderId) => {
    if (libBusy) return;
    setLibBusy(true);
    setLibError('');
    setLibSuccess('');
    try {
      await api.deleteFolder(folderId);
      await loadLibraryConfig();
      await onRefreshLibrary?.();
      setLibSuccess('Removed watched folder.');
    } catch (err) {
      setLibError(err?.message || 'Failed to remove watched folder.');
    } finally {
      setLibBusy(false);
    }
  };

  const handleScanLibraryNow = async () => {
    if (libBusy) return;
    setLibBusy(true);
    setLibError('');
    setLibSuccess('');
    try {
      const res = await api.scanLibrary();
      await onRefreshLibrary?.();
      setLibSuccess(
        res?.started
          ? `Library scan started (${res.queued || 0} folder(s) queued).`
          : 'No watched folders to scan.'
      );
    } catch (err) {
      setLibError(err?.message || 'Failed to start library scan.');
    } finally {
      setLibBusy(false);
    }
  };

  const persistSettingPatch = async (key, value) => {
    try {
      const updated = await api.updateSettings({ [key]: value });
      onSettingsUpdated?.(updated);
    } catch {
      // LAN read-only clients keep local preference cleanly
    }
  };

  const handleCopy = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshLibrary?.();
    } finally {
      setTimeout(() => setRefreshing(false), 400);
    }
  };

  const segBtn = (active) =>
    `px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
      active
        ? 'bg-[#F43F5E] border-[#F43F5E] text-white'
        : 'bg-[var(--bg-input)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[#F43F5E]/50'
    }`;

  return (
    <main className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--border-subtle)]">
          <div>
            <h1 className="text-xl font-bold text-[var(--text-primary)] tracking-tight">
              {t('settings.title')}
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {t('settings.subtitle')}
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${
              isLinkedMode
                ? 'bg-[#10B981]/15 border-[#10B981]/35 text-[#059669] dark:text-[#10B981]'
                : 'bg-[#F43F5E]/15 border-[#F43F5E]/35 text-[#E11D48] dark:text-[#F43F5E]'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>{isLinkedMode ? t('settings.linkedMode') : t('settings.standalone')}</span>
          </span>
        </div>

        {/* Section 1 - Appearance & Interface */}
        <section className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-5">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Palette className="w-4 h-4 text-[#F43F5E]" />
            <span>{t('settings.sectionAppearance')}</span>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              {t('settings.theme')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onThemeChange?.(opt.id)}
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-colors ${
                    theme === opt.id
                      ? 'bg-[#F43F5E]/15 border-[#F43F5E] text-[var(--text-primary)]'
                      : 'bg-[var(--bg-input)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className={`w-4 h-4 rounded-full border shrink-0 ${opt.swatch}`} />
                  <span>{t(opt.labelKey)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              {t('settings.language')}
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {LANG_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => onLanguageChange?.(opt.code)}
                  className={segBtn(language === opt.code)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)]">
              <span>{t('settings.thumbSize')}</span>
              <span className="font-mono text-[#F43F5E]">{thumbSize}px</span>
            </div>
            <input
              type="range"
              min={120}
              max={280}
              step={4}
              value={thumbSize}
              onChange={(e) => onThumbSizeChange?.(Number(e.target.value))}
              className="w-full accent-[#F43F5E] cursor-pointer"
            />
          </div>

          <div className="divide-y divide-[var(--border-subtle)]">
            <SwitchRow
              title={t('settings.smartRename')}
              desc={t('settings.smartRenameDesc')}
              checked={smartRename}
              onChange={() => {
                const next = !smartRename;
                setSmartRename(next);
                localStorage.setItem('comivara_smart_rename', next ? '1' : '0');
                persistSettingPatch('smart_rename', next);
              }}
            />
            <SwitchRow
              title={t('settings.circularProgress')}
              desc={t('settings.circularProgressDesc')}
              checked={circularProgress}
              onChange={() => {
                const next = !circularProgress;
                setCircularProgress(next);
                localStorage.setItem('comivara_circular_progress', next ? '1' : '0');
                persistSettingPatch('circular_progress_bar', next);
              }}
            />
            <SwitchRow
              title={t('settings.showHidden')}
              desc={t('settings.showHiddenDesc')}
              checked={showHidden}
              onChange={() => {
                const next = !showHidden;
                setShowHidden(next);
                localStorage.setItem('comivara_show_hidden', next ? '1' : '0');
                persistSettingPatch('show_hidden_elements', next);
              }}
            />
          </div>
        </section>

        {/* Section 2 - Streaming & Reader */}
        <section className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-5">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Wifi className="w-4 h-4 text-[#F43F5E]" />
            <span>{t('settings.sectionStreaming')}</span>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              {t('settings.streamQuality')}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {QUALITY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    const nextQuality = normalizeStreamQuality(opt.value) || '1280';
                    setStreamQuality(nextQuality);
                    setUnifiedReaderSetting('streamQuality', nextQuality);
                  }}
                  className={segBtn(streamQuality === opt.value)}
                >
                  <div>{opt.labelKey ? t(opt.labelKey) : opt.label}</div>
                  <div className="text-[10px] opacity-75 font-normal">{t(opt.descKey)}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">
                {t('settings.defaultLayout')}
              </div>
              <div className="flex flex-col gap-1.5">
                {LAYOUT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setReaderLayout(opt.value);
                      setUnifiedReaderSetting('layout', opt.value);
                    }}
                    className={segBtn(readerLayout === opt.value)}
                  >
                    {t(opt.labelKey)}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">
                {t('settings.defaultDirection')}
              </div>
              <div className="flex flex-col gap-1.5">
                {DIR_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setReaderDir(opt.value);
                      setUnifiedReaderSetting('direction', opt.value);
                    }}
                    className={segBtn(readerDir === opt.value)}
                  >
                    {t(opt.labelKey)}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">
                {t('settings.defaultFit')}
              </div>
              <div className="flex flex-col gap-1.5">
                {FIT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setReaderFit(opt.value);
                      setUnifiedReaderSetting('fit', opt.value);
                    }}
                    className={segBtn(readerFit === opt.value)}
                  >
                    {t(opt.labelKey)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)]">
              <span>{t('settings.autoScrollSpeed')}</span>
              <span className="font-mono text-[#F43F5E]">{autoScrollSpeed}x</span>
            </div>
            <input
              type="range"
              min={1}
              max={5}
              step={1}
              value={autoScrollSpeed}
              onChange={(e) => {
                const v = Number(e.target.value);
                setAutoScrollSpeed(v);
                setUnifiedReaderSetting('autoScrollSpeed', v);
              }}
              className="w-full accent-[#F43F5E] cursor-pointer"
            />
          </div>

          <div className="divide-y divide-[var(--border-subtle)]">
            <SwitchRow
              title={t('settings.autoSplitSpread')}
              desc={t('settings.autoSplitSpreadDesc')}
              checked={autoSplitSpread}
              onChange={() => {
                const next = !autoSplitSpread;
                setAutoSplitSpread(next);
                setUnifiedReaderSetting('autoSplitSpread', next);
              }}
            />
            <SwitchRow
              title={t('settings.tapZones')}
              desc={t('settings.tapZonesDesc')}
              checked={tapZones}
              onChange={() => {
                const next = !tapZones;
                setTapZones(next);
                setUnifiedReaderSetting('tapZones', next);
              }}
            />
            <SwitchRow
              title="Double-Tap Zoom"
              desc="Double-tap on touchscreens to zoom 2.2x in/out."
              checked={doubleTapZoom}
              onChange={() => {
                const next = !doubleTapZoom;
                setDoubleTapZoom(next);
                setUnifiedReaderSetting('doubleTapZoom', next);
              }}
            />
            <SwitchRow
              title="Pinch-to-Zoom"
              desc="Use two-finger pinch gesture to zoom smoothly (1.0x–4.0x)."
              checked={pinchZoom}
              onChange={() => {
                const next = !pinchZoom;
                setPinchZoom(next);
                setUnifiedReaderSetting('pinchZoom', next);
              }}
            />
            <SwitchRow
              title={t('settings.mangaEnhancer')}
              desc={t('settings.mangaEnhancerDesc')}
              checked={mangaEnhancer}
              onChange={() => {
                const next = !mangaEnhancer;
                setMangaEnhancer(next);
                setUnifiedReaderSetting('mangaEnhancer', next);
              }}
            />
          </div>
        </section>

        {/* Section 3 - Server & Dual-Mode Info */}
        <section className="p-4 sm:p-5 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              <Server className="w-4 h-4 text-[#10B981]" />
              <span>{t('settings.sectionServer')}</span>
            </div>
            <span className="text-xs font-mono text-[var(--text-secondary)]">
              Comivara v{health?.version || '1.1.0'}
            </span>
          </div>

          {/* Web Library Mode Switcher & Folder Management */}
          <div className="p-3.5 rounded-xl bg-[var(--bg-input)] border border-[var(--border-subtle)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Library Mode
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={libBusy}
                  onClick={() => handleSwitchLibraryMode('standalone')}
                  className={segBtn(!isLinkedMode)}
                >
                  Standalone Mode
                </button>
                <button
                  type="button"
                  disabled={libBusy}
                  onClick={() => handleSwitchLibraryMode('linked')}
                  className={segBtn(isLinkedMode)}
                >
                  Linked Mode (Incuna)
                </button>
              </div>
            </div>

            {isLinkedMode ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    Linked Incuna Data Directory
                  </div>
                  <div className="text-xs font-mono text-[var(--text-primary)] truncate mt-0.5">
                    {libConfig.external_incuna_data_dir || 'Not configured'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={libBusy}
                  onClick={() => setBrowserModal({ purpose: 'linked' })}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[var(--bg-surface)] hover:border-[#F43F5E] border border-[var(--border-subtle)] text-xs font-semibold transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[#F43F5E]" />
                  <span>Browse Folder...</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                    Watched Comic Folders ({libConfig.watched_folders.length})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={libBusy}
                      onClick={() => setBrowserModal({ purpose: 'watched' })}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Folder (Browse)</span>
                    </button>
                    <button
                      type="button"
                      disabled={libBusy}
                      onClick={handleScanLibraryNow}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[var(--bg-surface)] hover:border-[#F43F5E] border border-[var(--border-subtle)] text-xs font-semibold transition-colors"
                    >
                      <ScanLine className="w-3.5 h-3.5 text-[#10B981]" />
                      <span>Scan Library Now</span>
                    </button>
                  </div>
                </div>

                {libConfig.watched_folders.length === 0 ? (
                  <div className="text-xs text-[var(--text-secondary)] py-2">
                    No watched folders configured yet. Click &ldquo;Add Folder (Browse)&rdquo; to add your manga directory.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {libConfig.watched_folders.map((f) => (
                      <div
                        key={f.id}
                        className="px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-mono text-[var(--text-primary)] truncate">
                            {f.path}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={libBusy}
                          onClick={() => handleRemoveWatchedFolder(f.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-[#F43F5E] hover:bg-[#F43F5E]/10 transition-colors shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remove</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {libError && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F43F5E]/10 border border-[#F43F5E]/30 text-xs text-[#E11D48] dark:text-[#FDA4AF]">
                <AlertCircle className="w-4 h-4 shrink-0 text-[#F43F5E]" />
                <span>{libError}</span>
              </div>
            )}
            {libSuccess && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#10B981]/10 border border-[#10B981]/30 text-xs text-[#059669] dark:text-[#10B981]">
                <Check className="w-4 h-4 shrink-0" />
                <span>{libSuccess}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3 rounded-xl bg-[var(--bg-input)] border border-[var(--border-subtle)] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  {t('settings.lanWebUrl')}
                </div>
                <div className="text-xs font-mono text-[var(--text-primary)] truncate">
                  {lanUrl}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('lan', lanUrl)}
                className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[#F43F5E]"
                title={t('settings.copyLanUrl')}
              >
                {copiedKey === 'lan' ? (
                  <Check className="w-3.5 h-3.5 text-[#10B981]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            <div className="p-3 rounded-xl bg-[var(--bg-input)] border border-[var(--border-subtle)] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  {t('settings.opdsCatalog')}
                </div>
                <div className="text-xs font-mono text-[var(--text-primary)] truncate">
                  {opdsUrl}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('opds', opdsUrl)}
                className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[#F43F5E]"
                title={t('settings.copyOpdsUrl')}
              >
                {copiedKey === 'opds' ? (
                  <Check className="w-3.5 h-3.5 text-[#10B981]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex items-center gap-2.5">
              <img src="/logo.svg" alt="Comivara" className="w-7 h-7 rounded-lg" />
              <span className="text-xs text-[var(--text-secondary)]">
                {authUser?.username
                  ? t('settings.signedInAs', { username: authUser.username })
                  : t('settings.localSession')}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--bg-input)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-primary)] transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>{t('settings.refreshLibrary')}</span>
              </button>

              {authUser?.auth_enabled && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F43F5E]/15 hover:bg-[#F43F5E] border border-[#F43F5E]/40 text-[#E11D48] dark:text-[#FDA4AF] hover:text-white text-xs font-semibold transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{t('settings.signOut')}</span>
                </button>
              )}
            </div>
          </div>

          {/* Account & Security Card — Strictly 100% English Only */}
          {authUser?.auth_enabled && currentUsername && (
            <div className="mt-2 pt-4 border-t border-[var(--border-subtle)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                    <Shield className="w-4 h-4 text-[#10B981]" />
                    <span>Account &amp; Security</span>
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    Username:{' '}
                    <span className="font-semibold text-[var(--text-primary)]">
                      {currentUsername}
                    </span>
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    Security Clue:{' '}
                    <span className="text-[var(--text-primary)]">
                      {currentClueQuestion || 'Not configured'}
                    </span>{' '}
                    <span className="text-[11px] opacity-75">(answer hidden)</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSecurityOpen((v) => !v);
                    setSecError('');
                    setSecSuccess('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[var(--bg-input)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-primary)] transition-colors"
                >
                  <span>Change Password &amp; Security Clue</span>
                  {securityOpen ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              {securityOpen && (
                <form
                  onSubmit={handleUpdateSecurity}
                  className="p-4 rounded-xl bg-[var(--bg-input)] border border-[var(--border-subtle)] space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1">
                        New Password (optional)
                      </label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={secPassword}
                        onChange={(e) => setSecPassword(e.target.value)}
                        placeholder="Leave blank to keep current"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[#F43F5E] focus:outline-none text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1">
                        Confirm New Password
                      </label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={secConfirmPassword}
                        onChange={(e) => setSecConfirmPassword(e.target.value)}
                        placeholder="Repeat new password"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[#F43F5E] focus:outline-none text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1">
                        Security Clue (optional)
                      </label>
                      <input
                        type="text"
                        value={secClueQuestion}
                        onChange={(e) => setSecClueQuestion(e.target.value)}
                        placeholder="e.g. Name of my first pet?"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[#F43F5E] focus:outline-none text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1">
                        Clue Answer
                      </label>
                      <input
                        type="text"
                        value={secClueAnswer}
                        onChange={(e) => setSecClueAnswer(e.target.value)}
                        placeholder="Case-insensitive secret answer"
                        className="w-full px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[#F43F5E] focus:outline-none text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  </div>

                  {secError && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#F43F5E]/10 border border-[#F43F5E]/30 text-xs text-[#E11D48] dark:text-[#FDA4AF]">
                      <AlertCircle className="w-4 h-4 shrink-0 text-[#F43F5E]" />
                      <span>{secError}</span>
                    </div>
                  )}

                  {secSuccess && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#10B981]/10 border border-[#10B981]/30 text-xs text-[#059669] dark:text-[#10B981]">
                      <Check className="w-4 h-4 shrink-0" />
                      <span>{secSuccess}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={secBusy}
                      className="px-4 py-2 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] disabled:opacity-60 text-white text-xs font-semibold transition-colors"
                    >
                      {secBusy ? 'Saving...' : 'Save Security Changes'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </section>
      </div>

      <FolderBrowserModal
        open={Boolean(browserModal)}
        title={
          browserModal?.purpose === 'linked'
            ? 'Select Incuna Reader Data Folder (library.db)'
            : 'Select Comic / Manga Folder'
        }
        initialPath={
          browserModal?.purpose === 'linked' ? libConfig.external_incuna_data_dir : ''
        }
        requireIncunaDb={browserModal?.purpose === 'linked'}
        onSelect={handleFolderSelected}
        onClose={() => setBrowserModal(null)}
      />
    </main>
  );
}
