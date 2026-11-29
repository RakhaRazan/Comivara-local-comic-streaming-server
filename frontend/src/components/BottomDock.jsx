import React from 'react';
import { useTranslation } from 'react-i18next';
import { Home, Library, FolderTree, Dices, Settings } from 'lucide-react';

export default function BottomDock({ activeNav, onSelectNav, onRandomComic, randomBusy }) {
  const { t } = useTranslation();

  const itemCls = (active) =>
    `flex-1 flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-semibold transition-colors ${
      active ? 'text-[#F43F5E]' : 'text-[var(--text-secondary)] active:text-[var(--text-primary)]'
    }`;

  return (
    <nav className="md:hidden shrink-0 z-30 bg-[var(--bg-surface)]/95 backdrop-blur-xl border-t border-[var(--border-subtle)] pb-safe">
      <div className="flex items-stretch justify-around px-1">
        <button type="button" onClick={() => onSelectNav('home')} className={itemCls(activeNav === 'home')}>
          <Home className="w-5 h-5" />
          <span>{t('nav.home')}</span>
        </button>
        <button type="button" onClick={() => onSelectNav('library')} className={itemCls(activeNav === 'library')}>
          <Library className="w-5 h-5" />
          <span>{t('nav.library')}</span>
        </button>
        <button type="button" onClick={() => onSelectNav('folders')} className={itemCls(activeNav === 'folders')}>
          <FolderTree className="w-5 h-5" />
          <span>{t('nav.folders')}</span>
        </button>
        <button
          type="button"
          onClick={onRandomComic}
          disabled={randomBusy}
          className={itemCls(false)}
        >
          <Dices className="w-5 h-5" />
          <span>{t('nav.random')}</span>
        </button>
        <button type="button" onClick={() => onSelectNav('settings')} className={itemCls(activeNav === 'settings')}>
          <Settings className="w-5 h-5" />
          <span>{t('nav.settings')}</span>
        </button>
      </div>
    </nav>
  );
}
