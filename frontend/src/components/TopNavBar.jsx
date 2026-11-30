import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Home,
  Library,
  FolderTree,
  Settings,
  Search,
  Dices,
  X,
  LogOut,
} from 'lucide-react';

export default function TopNavBar({
  activeNav,
  onSelectNav,
  search,
  onSearchChange,
  visibleCount,
  randomBusy,
  onRandomComic,
  authUser,
  onLogout,
}) {
  const { t } = useTranslation();

  const navBtnCls = (id) =>
    `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
      activeNav === id
        ? 'bg-[#F43F5E] text-white shadow-sm'
        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]'
    }`;

  return (
    <header className="shrink-0 z-30 bg-[var(--bg-canvas)]/90 backdrop-blur-xl border-b border-[var(--border-subtle)]">
      <div className="flex items-center justify-between gap-3 h-14 px-3 sm:px-5 max-w-[1600px] mx-auto lg:grid lg:grid-cols-[1fr_auto_1fr]">
        {/* Left: Brand + Library Total Count Pill */}
        <div className="flex items-center gap-2.5 shrink-0 lg:justify-self-start">
          <img
            src="/logo.svg"
            alt="Comivara"
            className="w-7 h-7 rounded-lg shrink-0"
          />
          <span className="text-sm font-bold tracking-tight text-[var(--text-primary)]">
            {t('app.title')}
          </span>
          {typeof visibleCount === 'number' && (
            <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full text-[11px] font-mono bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] tabular-nums">
              {visibleCount.toLocaleString()}
            </span>
          )}
        </div>

        {/* Center: Navigation Pill (Dead-center on desktop >= 1024px) */}
        <nav className="hidden md:flex items-center gap-1 p-1 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] lg:justify-self-center">
          <button type="button" onClick={() => onSelectNav('home')} className={navBtnCls('home')}>
            <Home className="w-3.5 h-3.5" />
            <span>{t('nav.home')}</span>
          </button>
          <button type="button" onClick={() => onSelectNav('library')} className={navBtnCls('library')}>
            <Library className="w-3.5 h-3.5" />
            <span>{t('nav.library')}</span>
          </button>
          <button type="button" onClick={() => onSelectNav('folders')} className={navBtnCls('folders')}>
            <FolderTree className="w-3.5 h-3.5" />
            <span>{t('nav.folders')}</span>
          </button>
          <button type="button" onClick={() => onSelectNav('settings')} className={navBtnCls('settings')}>
            <Settings className="w-3.5 h-3.5" />
            <span>{t('nav.settings')}</span>
          </button>
        </nav>

        {/* Right: Compact Search + Random + Sign Out */}
        <div className="flex items-center gap-2 flex-1 md:flex-initial justify-end lg:justify-self-end">
          <div className="relative flex-1 sm:flex-initial sm:w-56 xl:w-64">
            <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={t('nav.searchPlaceholder')}
              className="w-full pl-8 pr-7 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[#F43F5E] focus:outline-none text-xs text-[var(--text-primary)] placeholder-[var(--text-secondary)] transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                aria-label={t('nav.clearSearch')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onRandomComic}
            disabled={randomBusy}
            title={t('nav.randomTitle')}
            className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-primary)] transition-colors disabled:opacity-50 shrink-0"
          >
            <Dices className="w-3.5 h-3.5 text-[#F43F5E]" />
            <span className="hidden xl:inline">{t('nav.random')}</span>
          </button>

          {authUser?.auth_enabled && (
            <button
              type="button"
              onClick={onLogout}
              title={`${t('nav.signOut')} (${authUser.username || 'admin'})`}
              className="p-1.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[#F43F5E] transition-colors shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
