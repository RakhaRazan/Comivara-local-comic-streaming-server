import React, { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, Star, MoreVertical, Folder } from 'lucide-react';
import { formatBytes, formatDisplayTitle } from '../utils/format';

export function CoverImage({ comicId, coverVersion, title, deferCover = false, isFolder = false }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    }
    return () => {
      if (imgRef.current) {
        imgRef.current.src = '';
      }
    };
  }, [comicId, coverVersion]);

  if (!comicId) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-slate-200 dark:bg-[#090A0F]">
        <BookOpen className="w-7 h-7 text-slate-400 dark:text-slate-600" />
      </div>
    );
  }

  if (failed) {
    if (isFolder) {
      return (
        <div className="w-full h-full flex items-center justify-center bg-slate-200 dark:bg-[#090A0F]">
          <Folder className="w-10 h-10 text-[#F43F5E]/70" />
        </div>
      );
    }
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-200/80 dark:bg-[#131620] text-slate-500 p-3 text-center">
        <BookOpen className="w-7 h-7 mb-1.5 opacity-60" />
        <span className="text-[11px] line-clamp-2 leading-tight opacity-75">{title}</span>
      </div>
    );
  }

  const src = `/api/covers/${comicId}${coverVersion ? `?v=${coverVersion}` : ''}`;

  return (
    <>
      {!loaded && (
        <div className="absolute inset-0 bg-slate-200 dark:bg-[#131620] pointer-events-none" />
      )}
      <img
        ref={imgRef}
        src={src}
        alt=""
        loading={deferCover ? 'lazy' : 'eager'}
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className="relative z-10 w-full h-full object-cover opacity-100"
      />
    </>
  );
}

const ComicCard = memo(function ComicCard({
  comic,
  index,
  coverHeight,
  coverVersion,
  deferCover = false,
  circularProgressBar = true,
  smartRename = false,
  enableMetadataExtractor = true,
  onOpenComic,
  onContextMenu,
  onToggleFavorite,
  onFilterAuthor,
}) {
  const { t } = useTranslation();

  if (!comic) {
    return (
      <div className="w-full h-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden">
        <div style={{ height: `${coverHeight}px` }} className="w-full bg-[var(--bg-canvas)]" />
        <div className="p-2.5 space-y-2">
          <div className="h-3.5 bg-[var(--border-subtle)] rounded w-4/5" />
          <div className="h-2.5 bg-[var(--border-subtle)] rounded w-1/2" />
        </div>
      </div>
    );
  }

  const progressPct =
    comic.page_count > 0
      ? Math.min(100, Math.round((comic.current_page / comic.page_count) * 100))
      : comic.status === 'read'
        ? 100
        : 0;

  const statusBadge =
    comic.status === 'read'
      ? { label: t('card.read'), cls: 'bg-[#10B981] text-[#090A0F]' }
      : comic.status === 'reading'
        ? { label: t('card.reading'), cls: 'bg-[#F43F5E] text-white' }
        : null;

  const padNum = (n) => String(n).padStart(3, '0');
  const displayTitle = formatDisplayTitle(comic.title, smartRename);
  const ringRadius = 9;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - progressPct / 100);

  return (
    <div
      tabIndex={0}
      onClick={() => onOpenComic?.(comic)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu?.(e, comic);
      }}
      style={{ contain: 'layout paint style' }}
      className={`group relative w-full h-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[#F43F5E]/80 focus-visible:border-[#F43F5E] focus-visible:outline-none cursor-pointer overflow-hidden flex flex-col transition-colors ${
        comic.is_hidden ? 'opacity-65' : ''
      }`}
    >
      {/* Cover Art */}
      <div
        style={{ height: `${coverHeight}px` }}
        className="relative w-full bg-[var(--bg-canvas)] overflow-hidden shrink-0"
      >
        <CoverImage
          comicId={comic.id}
          coverVersion={coverVersion}
          title={comic.title}
          deferCover={deferCover}
        />

        {/* Bottom-left Status Badge */}
        {statusBadge && (
          <span
            className={`absolute bottom-2 left-2 z-20 px-1.5 py-0.5 rounded-md text-[10px] font-bold tracking-wide uppercase ${statusBadge.cls}`}
          >
            {statusBadge.label}
          </span>
        )}

        {/* Top-right Circular Progress & Favorite */}
        <div className="absolute top-2 right-2 z-20 flex items-center gap-1">
          {circularProgressBar && progressPct > 0 && (
            <div
              title={`${progressPct}%`}
              className="w-6 h-6 rounded-full bg-[#090A0F]/80 flex items-center justify-center"
            >
              <svg className="w-5 h-5 -rotate-90" viewBox="0 0 24 24">
                <circle
                  cx="12"
                  cy="12"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(255,255,255,0.22)"
                  strokeWidth="2.5"
                />
                <circle
                  cx="12"
                  cy="12"
                  r={ringRadius}
                  fill="none"
                  stroke={progressPct >= 100 ? '#10B981' : '#F43F5E'}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                />
              </svg>
            </div>
          )}

          <button
            type="button"
            title={t('card.favorite')}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite?.(e, comic, index);
            }}
            className={`p-1.5 rounded-lg transition-opacity ${
              comic.is_favorite
                ? 'bg-[#F59E0B] text-[#090A0F] opacity-100'
                : 'bg-[#090A0F]/80 text-white/80 opacity-0 group-hover:opacity-100 hover:bg-[#090A0F]'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${comic.is_favorite ? 'fill-current' : ''}`} />
          </button>
        </div>

        {/* Context menu button on hover */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onContextMenu?.(e, comic);
          }}
          className="absolute bottom-2 right-2 z-20 p-1 rounded-lg bg-[#090A0F]/80 text-white opacity-0 group-hover:opacity-100 hover:bg-[#090A0F]"
        >
          <MoreVertical className="w-3.5 h-3.5" />
        </button>

        {/* Reading Progress Bar */}
        {progressPct > 0 && (
          <div className="absolute bottom-0 inset-x-0 z-20 h-[3px] bg-black/40">
            <div
              className={`h-full ${progressPct >= 100 ? 'bg-[#10B981]' : 'bg-[#F43F5E]'}`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>

      {/* Card Metadata */}
      <div className="px-2.5 py-2 flex-1 flex flex-col justify-between min-w-0">
        <h4
          title={comic.title}
          className="text-xs font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug"
        >
          {displayTitle}
        </h4>
        <div className="flex items-center justify-between gap-1 text-[11px] font-mono tabular-nums text-[var(--text-secondary)] mt-1">
          {enableMetadataExtractor && comic.author ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onFilterAuthor?.(comic.author);
              }}
              title={`Filter by author: ${comic.author}`}
              className="truncate text-[10px] font-sans font-medium px-1.5 py-0.5 rounded bg-[#F43F5E]/10 dark:bg-[#F43F5E]/15 text-[#E11D48] dark:text-[#FB7185] hover:bg-[#F43F5E]/20 transition-colors"
            >
              {comic.author}
            </button>
          ) : (
            <span className="truncate">
              {comic.page_count > 0
                ? comic.current_page > 0
                  ? `${padNum(comic.current_page)} / ${padNum(comic.page_count)}`
                  : `${padNum(comic.page_count)} P`
                : t('card.noPages')}
            </span>
          )}
          <span className="uppercase font-medium text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0 ml-1">
            {comic.file_size_bytes > 0 ? formatBytes(comic.file_size_bytes) : comic.format}
          </span>
        </div>
      </div>
    </div>
  );
});

export default ComicCard;
