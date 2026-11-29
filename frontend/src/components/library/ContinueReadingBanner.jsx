import React from 'react';
import { Play, History } from 'lucide-react';
import { api } from '../../api/client';
import { formatDisplayTitle } from '../../utils/format';

const padNum = (n) => String(n).padStart(3, '0');

export default function ContinueReadingBanner({
  items,
  coverVersion,
  smartRename,
  onOpenComic,
}) {
  if (!items || items.length === 0) return null;

  const hero = items[0];
  const rest = items.slice(1);
  const heroPct =
    hero.page_count > 0
      ? Math.min(100, Math.round((hero.current_page / hero.page_count) * 100))
      : hero.status === 'read'
        ? 100
        : 0;

  return (
    <section className="shrink-0 px-3 sm:px-6 pt-3 pb-3 border-b border-[#1F2433] bg-[#090A0F]">
      {/* Featured Hero Continue Reading Banner */}
      <div className="relative overflow-hidden rounded-2xl bg-[#131620] border border-[#1F2433] p-3.5 sm:p-5 flex items-center gap-4">
        <div className="pointer-events-none absolute -right-12 -top-12 w-56 h-56 rounded-full bg-[#F43F5E]/10 blur-3xl" />

        <button
          type="button"
          onClick={() => onOpenComic?.(hero)}
          className="relative w-16 sm:w-20 aspect-[2/3] rounded-xl overflow-hidden bg-[#090A0F] border border-[#1F2433] shrink-0 shadow-xl"
        >
          <img
            src={api.getCoverUrl(hero.id, coverVersion)}
            alt={hero.title}
            loading="eager"
            decoding="async"
            className="w-full h-full object-cover"
          />
        </button>

        <div className="relative min-w-0 flex-1 flex flex-col justify-between gap-2">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-[#F43F5E]">
              <History className="w-3 h-3" />
              <span>Continue Reading</span>
            </div>
            <h2 className="mt-1 text-sm sm:text-lg font-bold text-white line-clamp-1">
              {formatDisplayTitle(hero.title, smartRename)}
            </h2>
            <p className="text-[11px] font-mono text-slate-400 tabular-nums mt-0.5">
              {hero.page_count > 0
                ? `Page ${padNum(hero.current_page)} of ${padNum(hero.page_count)} · ${heroPct}%`
                : hero.status}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex-1 max-w-xs h-1.5 rounded-full bg-[#090A0F] overflow-hidden">
              <div
                className="h-full bg-[#10B981] transition-all"
                style={{ width: `${heroPct}%` }}
              />
            </div>
            <button
              type="button"
              onClick={() => onOpenComic?.(hero)}
              className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] text-white text-xs font-semibold shadow-lg shadow-[#F43F5E]/25 transition-colors"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Resume</span>
            </button>
          </div>
        </div>
      </div>

      {/* Horizontal quick-resume strip for additional recent comics */}
      {rest.length > 0 && (
        <div className="mt-3 flex items-stretch gap-2.5 overflow-x-auto pb-1">
          {rest.map((item) => {
            const pct =
              item.page_count > 0
                ? Math.min(100, Math.round((item.current_page / item.page_count) * 100))
                : item.status === 'read'
                  ? 100
                  : 0;
            return (
              <button
                key={`cr-${item.id}`}
                type="button"
                onClick={() => onOpenComic?.(item)}
                className="group shrink-0 w-48 sm:w-52 flex items-center gap-2.5 p-2 rounded-xl bg-[#131620] border border-[#1F2433] hover:border-[#F43F5E]/70 transition-colors text-left"
              >
                <div className="relative w-10 h-14 rounded-lg overflow-hidden bg-[#090A0F] shrink-0">
                  <img
                    src={api.getCoverUrl(item.id, coverVersion)}
                    alt={item.title}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1 flex flex-col justify-between h-12">
                  <div className="text-xs font-semibold text-slate-100 line-clamp-1 group-hover:text-[#F43F5E]">
                    {formatDisplayTitle(item.title, smartRename)}
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400">
                      <span>
                        {item.page_count > 0
                          ? `${padNum(item.current_page)}/${padNum(item.page_count)}`
                          : item.status}
                      </span>
                      <span className="text-[#10B981]">{pct}%</span>
                    </div>
                    <div className="h-1 w-full rounded-full bg-[#090A0F] overflow-hidden">
                      <div className="h-full bg-[#10B981]" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
