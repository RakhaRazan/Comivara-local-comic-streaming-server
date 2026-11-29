import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import MangaPage from '../MangaPage';

const VerticalPageSlot = memo(function VerticalPageSlot({
  pageIndex,
  pageUrl,
  isMounted,
  mangaEnhancer,
  nightModeFilter,
  fit,
  zoom,
  onVisible,
}) {
  const slotRef = useRef(null);
  const [aspectRatio, setAspectRatio] = useState(0.707);

  useEffect(() => {
    const el = slotRef.current;
    if (!el) return;

    // Center-band active page tracker (handles tall Webtoon slices that exceed viewport height)
    const activeObserver = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onVisible(pageIndex);
        }
      },
      { rootMargin: '-45% 0px -45% 0px', threshold: 0 }
    );
    activeObserver.observe(el);

    return () => {
      activeObserver.disconnect();
    };
  }, [pageIndex, onVisible]);

  const handleLoad = useCallback((e) => {
    const img = e?.currentTarget;
    if (img?.naturalWidth && img?.naturalHeight) {
      setAspectRatio(img.naturalWidth / img.naturalHeight);
    }
  }, []);

  const widthStyle =
    fit === 'original'
      ? { width: 'auto', maxWidth: 'none' }
      : { width: `${Math.round(100 * zoom)}%`, maxWidth: zoom === 1 ? '820px' : 'none' };

  const placeholderStyle =
    fit === 'original'
      ? { width: 'min(720px, 90vw)', aspectRatio: String(aspectRatio), contain: 'strict' }
      : { ...widthStyle, aspectRatio: String(aspectRatio), contain: 'strict' };

  return (
    <div
      ref={slotRef}
      data-page-index={pageIndex}
      className="w-full flex justify-center min-h-[360px]"
    >
      {isMounted ? (
        <MangaPage
          src={pageUrl}
          alt={`Page ${pageIndex + 1}`}
          enhanced={mangaEnhancer}
          onLoad={handleLoad}
          style={{
            ...widthStyle,
            filter: nightModeFilter,
          }}
          className="h-auto object-contain select-none"
        />
      ) : (
        <div style={placeholderStyle} className="bg-[#131620] rounded" />
      )}
    </div>
  );
});

export default VerticalPageSlot;
