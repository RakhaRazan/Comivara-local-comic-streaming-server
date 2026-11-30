export const READER_STORAGE_KEYS = {
  streamQuality: 'comivara_stream_quality',
  layout: 'comivara_reader_layout',
  direction: 'comivara_reader_dir',
  fit: 'comivara_reader_fit',
  autoScrollSpeed: 'comivara_reader_autoscroll_speed',
  autoSplitSpread: 'comivara_auto_split_spread',
  tapZones: 'comivara_tap_zones',
  mangaEnhancer: 'comivara_reader_enhancer',
  doubleTapZoom: 'comivara_double_tap_zoom',
  pinchZoom: 'comivara_pinch_zoom',
  coverOffset: 'comivara_reader_cover_offset',
  verticalGap: 'comivara_reader_vertical_gap',
  bgColor: 'comivara_reader_bg',
  autoCrop: 'comivara_reader_crop',
  nightMode: 'comivara_reader_night',
};

export function normalizeFitMode(raw) {
  if (raw === 'fit-width' || raw === 'fitWidth') return 'fitWidth';
  if (raw === 'fit-height' || raw === 'fitHeight') return 'fitHeight';
  if (raw === 'fit-page' || raw === 'fitPage') return 'fitPage';
  if (raw === 'original') return 'original';
  return '';
}

export function normalizeStreamQuality(raw) {
  if (raw === '720' || raw === '1280' || raw === '2560' || raw === 'orig') {
    return raw;
  }
  if (raw === 'original' || raw === 'unscaled' || raw === '0') {
    return 'orig';
  }
  return '';
}

export function getDefaultStreamQuality() {
  const saved = normalizeStreamQuality(localStorage.getItem(READER_STORAGE_KEYS.streamQuality));
  if (saved) return saved;
  return typeof window !== 'undefined' && window.innerWidth < 768 ? '1280' : '2560';
}

export function getUnifiedReaderSettings(serverSettings = null) {
  const layoutRaw = localStorage.getItem(READER_STORAGE_KEYS.layout);
  const layout =
    layoutRaw === 'single' || layoutRaw === 'dual' || layoutRaw === 'vertical'
      ? layoutRaw
      : serverSettings?.stack_pages_vertically
        ? 'vertical'
        : 'single';

  const dirRaw = localStorage.getItem(READER_STORAGE_KEYS.direction);
  const direction =
    dirRaw === 'rtl' || dirRaw === 'ltr'
      ? dirRaw
      : typeof serverSettings?.default_manga_mode === 'boolean'
        ? serverSettings.default_manga_mode
          ? 'rtl'
          : 'ltr'
        : 'rtl';

  const fitRaw = normalizeFitMode(localStorage.getItem(READER_STORAGE_KEYS.fit));
  const fit = fitRaw || 'fitPage';

  const speedRaw = Number(localStorage.getItem(READER_STORAGE_KEYS.autoScrollSpeed));
  const autoScrollSpeed = speedRaw >= 1 && speedRaw <= 5 ? speedRaw : 2;

  const autoSplitRaw = localStorage.getItem(READER_STORAGE_KEYS.autoSplitSpread);
  const autoSplitSpread = autoSplitRaw === null ? true : autoSplitRaw !== '0';

  const tapZonesRaw = localStorage.getItem(READER_STORAGE_KEYS.tapZones);
  const tapZones = tapZonesRaw === null ? true : tapZonesRaw !== '0';

  const enhancerRaw = localStorage.getItem(READER_STORAGE_KEYS.mangaEnhancer);
  const mangaEnhancer = enhancerRaw === '1';

  const doubleTapRaw = localStorage.getItem(READER_STORAGE_KEYS.doubleTapZoom);
  const doubleTapZoom = doubleTapRaw === null ? true : doubleTapRaw !== '0';

  const pinchRaw = localStorage.getItem(READER_STORAGE_KEYS.pinchZoom);
  const pinchZoom = pinchRaw === null ? true : pinchRaw !== '0';

  const cropRaw = localStorage.getItem(READER_STORAGE_KEYS.autoCrop);
  const autoCrop =
    cropRaw !== null ? cropRaw === '1' : Boolean(serverSettings?.auto_detect_borders);

  return {
    streamQuality: getDefaultStreamQuality(),
    layout,
    direction,
    fit,
    autoScrollSpeed,
    autoSplitSpread,
    tapZones,
    mangaEnhancer,
    doubleTapZoom,
    pinchZoom,
    coverOffset: localStorage.getItem(READER_STORAGE_KEYS.coverOffset) !== '0',
    verticalGap: localStorage.getItem(READER_STORAGE_KEYS.verticalGap) === '1',
    bgColor: localStorage.getItem(READER_STORAGE_KEYS.bgColor) || '#090A0F',
    autoCrop,
    nightMode: localStorage.getItem(READER_STORAGE_KEYS.nightMode) === '1',
  };
}

export function setUnifiedReaderSetting(key, value) {
  const storageKey = READER_STORAGE_KEYS[key];
  if (!storageKey) return;
  let normalized = value;
  if (key === 'streamQuality') {
    normalized = normalizeStreamQuality(String(value));
    if (!normalized) return;
  }
  if (typeof normalized === 'boolean') {
    localStorage.setItem(storageKey, normalized ? '1' : '0');
  } else {
    localStorage.setItem(storageKey, String(normalized));
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('comivara:reader-setting-changed', {
        detail: { key, value: normalized },
      })
    );
  }
}
