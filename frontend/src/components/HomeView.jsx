import React, { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Play, Sparkles, Clock, BookOpen, ChevronRight } from 'lucide-react';
import { api } from '../api/client';
import { formatDisplayTitle } from '../utils/format';
import { CoverImage } from './ComicCard';

const padNum = (n) => String(n).padStart(3, '0');

const SwimlaneCard = memo(function SwimlaneCard({
  comic,
  coverVersion,
  smartRename,
  onOpenComic,
  onContextMenu,
}) {
  const progressPct =
    comic.page_count > 0
      ? Math.min(100, Math.round((comic.current_page / comic.page_count) * 100))
      : comic.status === 'read'
        ? 100
        : 0;

  return (
    <div
      tabIndex={0}
      onClick={() => onOpenComic?.(comic)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu?.(e, comic);
      }}
      style={{ contain: 'layout paint style' }}
      className="group shrink-0 w-36 sm:w-44 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[#F43F5E]/80 overflow-hidden cursor-pointer flex flex-col transition-colors"
    >
      <div className="relative w-full aspect-[2/3] bg-[var(--bg-canvas)] overflow-hidden">
        <CoverImage
          comicId={comic.id}
          coverVersion={coverVersion}
          title={comic.title}
        />
        {progressPct > 0 && (
          <div className="absolute bottom-0 inset-x-0 z-20 h-[3px] bg-black/50">
            <div
              className={`h-full ${progressPct >= 100 ? 'bg-[#10B981]' : 'bg-[#F43F5E]'}`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </div>
      <div className="p-2.5 flex-1 flex flex-col justify-between gap-1">
        <h4 className="text-xs font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug group-hover:text-[#F43F5E]">
          {formatDisplayTitle(comic.title, smartRename)}
        </h4>
        <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[var(--text-secondary)]">
          <span>
            {comic.page_count > 0
              ? comic.current_page > 0
                ? `${padNum(comic.current_page)}/${padNum(comic.page_count)}`
                : `${padNum(comic.page_count)} P`
              : comic.format?.toUpperCase()}
          </span>
          {progressPct > 0 && (
            <span className="text-[#10B981] font-semibold">{progressPct}%</span>
          )}
        </div>
      </div>
    </div>
  );
});

function Swimlane({
  title,
  icon: Icon,
  accentClass = 'text-[#F43F5E]',
  items,
  coverVersion,
  smartRename,
  onOpenComic,
  onContextMenu,
  onSeeAll,
  seeAllLabel,
}) {
  if (!items || items.length === 0) return null;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-2">
          <Icon className={`w-4 h-4 ${accentClass}`} />
          <h3 className="text-sm sm:text-base font-bold tracking-tight text-[var(--text-primary)]">{title}</h3>
        </div>
        {onSeeAll && (
          <button
            type="button"
            onClick={onSeeAll}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--text-secondary)] hover:text-[#F43F5E] transition-colors"
          >
            <span>{seeAllLabel}</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="flex items-stretch gap-3 sm:gap-4 overflow-x-auto px-4 sm:px-6 pb-2">
        {items.map((item) => (
          <SwimlaneCard
            key={item.id}
            comic={item}
            coverVersion={coverVersion}
            smartRename={smartRename}
            onOpenComic={onOpenComic}
            onContextMenu={onContextMenu}
          />
        ))}
      </div>
    </section>
  );
}

export default function HomeView({
  coverVersion,
  settings,
  refreshToken,
  onOpenComic,
  onContextMenu,
  onBrowseLibrary,
}) {
  const { t } = useTranslation();
  const [continueItems, setContinueItems] = useState([]);
  const [recentItems, setRecentItems] = useState([]);
  const [unreadItems, setUnreadItems] = useState([]);
  const [loading, setLoading] = useState(true);

  const includeHidden = Boolean(settings?.show_hidden_elements);
  const smartRename = Boolean(settings?.smart_rename);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);

    Promise.all([
      api.getContinueReading(15, includeHidden, controller.signal).catch(() => ({ items: [] })),
      api
        .queryLibrary({ sort: 'added_desc', limit: 18, includeHidden }, controller.signal)
        .catch(() => ({ items: [] })),
      api
        .queryLibrary(
          { smartview: 'unread', sort: 'title_asc', limit: 18, includeHidden },
          controller.signal
        )
        .catch(() => ({ items: [] })),
    ])
      .then(([crRes, recRes, unRes]) => {
        if (controller.signal.aborted) return;
        setContinueItems(crRes?.items || []);
        setRecentItems(recRes?.items || []);
        setUnreadItems(unRes?.items || []);
        setLoading(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [includeHidden, refreshToken]);

  const hero = continueItems[0] || recentItems[0] || null;
  const heroPct = hero
    ? hero.page_count > 0
      ? Math.min(100, Math.round((hero.current_page / hero.page_count) * 100))
      : hero.status === 'read'
        ? 100
        : 0
    : 0;

  return (
    <main className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-canvas)] pb-8">
      <div className="max-w-[1800px] mx-auto space-y-7 pt-4 sm:pt-5">
        {/* Full-Bleed Hero Continue Reading Spotlight */}
        {hero ? (
          <section className="px-4 sm:px-6">
            <div className="relative overflow-hidden rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] min-h-[200px] sm:min-h-[250px] flex items-center">
              {/* Subtle ambient cover backdrop */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 opacity-20 scale-110 bg-cover bg-center"
                style={{ backgroundImage: `url(${api.getCoverUrl(hero.id, coverVersion)})` }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#090A0F] via-[#090A0F]/90 to-[#090A0F]/45"
              />

              <div className="relative z-10 w-full p-4 sm:p-7 flex items-center gap-4 sm:gap-7">
                <button
                  type="button"
                  onClick={() => onOpenComic?.(hero)}
                  className="relative w-24 sm:w-32 aspect-[2/3] rounded-xl overflow-hidden bg-[#090A0F] border border-[#1F2433] shrink-0"
                >
                  <CoverImage
                    comicId={hero.id}
                    coverVersion={coverVersion}
                    title={hero.title}
                  />
                </button>

                <div className="min-w-0 flex-1 space-y-3">
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F43F5E]/15 border border-[#F43F5E]/30 text-[10px] font-bold uppercase tracking-widest text-[#F43F5E]">
                    <span>{continueItems.length > 0 ? t('home.continueReading') : t('home.spotlight')}</span>
                  </div>

                  <div>
                    <h2 className="text-lg sm:text-2xl font-bold tracking-tight text-white line-clamp-2">
                      {formatDisplayTitle(hero.title, smartRename)}
                    </h2>
                    <p className="text-xs font-mono text-slate-300 tabular-nums mt-1">
                      {hero.page_count > 0
                        ? t('home.pageOf', {
                            current: padNum(hero.current_page || 1),
                            total: padNum(hero.page_count),
                            pct: heroPct,
                          })
                        : hero.format?.toUpperCase()}
                      {hero.author ? ` · ${hero.author}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <div className="w-40 sm:w-56 h-1.5 rounded-full bg-[#1F2433] overflow-hidden">
                      <div
                        className="h-full bg-[#10B981] transition-all"
                        style={{ width: `${heroPct}%` }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenComic?.(hero)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] text-white text-xs sm:text-sm font-semibold transition-colors"
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>{t('home.resumeReading')}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        ) : loading ? (
          <div className="px-6 py-16 text-center font-mono text-xs text-[var(--text-secondary)]">
            {t('home.loadingSpotlight')}
          </div>
        ) : (
          <div className="px-6 py-16 text-center space-y-3">
            <img src="/logo.svg" alt="Comivara" className="w-14 h-14 mx-auto" />
            <p className="text-sm font-semibold text-[var(--text-primary)]">{t('home.libraryReady')}</p>
            <button
              type="button"
              onClick={onBrowseLibrary}
              className="px-4 py-2 rounded-xl bg-[#F43F5E] text-white text-xs font-semibold"
            >
              {t('home.openLibrary')}
            </button>
          </div>
        )}

        {/* Horizontal Streaming Swimlanes */}
        <Swimlane
          title={t('home.continueReading')}
          icon={Clock}
          accentClass="text-[#F43F5E]"
          items={continueItems}
          coverVersion={coverVersion}
          smartRename={smartRename}
          onOpenComic={onOpenComic}
          onContextMenu={onContextMenu}
          onSeeAll={onBrowseLibrary}
          seeAllLabel={t('home.seeAll')}
        />

        <Swimlane
          title={t('home.recentlyAdded')}
          icon={Sparkles}
          accentClass="text-[#10B981]"
          items={recentItems}
          coverVersion={coverVersion}
          smartRename={smartRename}
          onOpenComic={onOpenComic}
          onContextMenu={onContextMenu}
          onSeeAll={onBrowseLibrary}
          seeAllLabel={t('home.seeAll')}
        />

        <Swimlane
          title={t('home.unreadGems')}
          icon={BookOpen}
          accentClass="text-amber-400"
          items={unreadItems}
          coverVersion={coverVersion}
          smartRename={smartRename}
          onOpenComic={onOpenComic}
          onContextMenu={onContextMenu}
          onSeeAll={onBrowseLibrary}
          seeAllLabel={t('home.seeAll')}
        />
      </div>
    </main>
  );
}
