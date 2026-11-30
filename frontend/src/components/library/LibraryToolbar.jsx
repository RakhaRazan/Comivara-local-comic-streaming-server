import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight,
  User,
  Tag,
  X,
  ZoomIn,
  ZoomOut,
  ArrowUpDown,
} from 'lucide-react';

const STATUS_PILLS = [
  { id: 'all', key: 'library.all' },
  { id: 'reading', key: 'library.reading' },
  { id: 'unread', key: 'library.unread' },
  { id: 'read', key: 'library.done' },
];

export default function LibraryToolbar({
  viewMode,
  statusFilter = 'all',
  onStatusFilterChange,
  sort = 'title_asc',
  onSortChange,
  thumbSize = 180,
  onThumbSizeChange,
  mobileCols = 3,
  onMobileColsChange,
  folderPrefix,
  folderTrail,
  authorFilter,
  tagFilter,
  onResetToFolderRoot,
  onSelectBreadcrumb,
  onClearAuthor,
  onClearTag,
}) {
  const { t } = useTranslation();

  return (
    <div className="shrink-0 px-3 sm:px-6 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-2.5 flex-wrap">
      {/* Left: Status Filter Pills (Library) OR Folder Breadcrumb (Folders) */}
      {viewMode === 'folders' ? (
        <nav
          aria-label="Folder breadcrumb"
          className="flex items-center gap-1 text-xs font-mono overflow-x-auto py-0.5"
        >
          <button
            type="button"
            onClick={onResetToFolderRoot}
            className={`px-2.5 py-1 rounded-lg transition-colors shrink-0 ${
              folderPrefix === ''
                ? 'bg-[#F43F5E]/15 text-[#F43F5E] font-semibold'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]'
            }`}
          >
            {t('library.folders')}
          </button>
          {folderTrail.map((seg, idx) => {
            const isLast = idx === folderTrail.length - 1;
            return (
              <React.Fragment key={seg.path}>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                <button
                  type="button"
                  onClick={() => onSelectBreadcrumb(seg.path, idx)}
                  className={`px-2.5 py-1 rounded-lg transition-colors shrink-0 ${
                    isLast
                      ? 'bg-[#F43F5E]/15 text-[#F43F5E] font-semibold'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]'
                  }`}
                >
                  {seg.name}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      ) : (
        <div className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          {STATUS_PILLS.map((pill) => {
            const active = statusFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => onStatusFilterChange?.(pill.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[#F43F5E] text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {t(pill.key)}
              </button>
            );
          })}
        </div>
      )}

      {/* Active Author / Tag Filter Pills */}
      {(authorFilter || tagFilter) && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {authorFilter && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[#F43F5E]/15 text-[#F43F5E] border border-[#F43F5E]/30">
              <User className="w-3 h-3 shrink-0" />
              <span className="truncate max-w-[160px]">{authorFilter}</span>
              <button
                type="button"
                onClick={() => onClearAuthor?.()}
                className="hover:opacity-75"
                title={t('library.clearAuthor')}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          {tagFilter && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)]">
              <Tag className="w-3 h-3 shrink-0 text-[#10B981]" />
              <span className="truncate max-w-[160px]">{tagFilter}</span>
              <button
                type="button"
                onClick={() => onClearTag?.()}
                className="hover:opacity-75"
                title={t('library.clearTag')}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
        </div>
      )}

      {/* Right: Sort + Thumbnail Size Slider (PC) / Columns Toggle (Mobile) */}
      <div className="flex items-center gap-2 ml-auto">
        <div className="flex items-center gap-1 px-2 py-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          <ArrowUpDown className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
          <select
            value={sort}
            onChange={(e) => onSortChange?.(e.target.value)}
            className="bg-transparent text-xs text-[var(--text-primary)] focus:outline-none cursor-pointer"
            aria-label={t('topbar.sortBy')}
          >
            <option value="title_asc" className="bg-[var(--bg-surface)] text-[var(--text-primary)]">
              {t('library.sortTitleAsc')}
            </option>
            <option value="title_desc" className="bg-[var(--bg-surface)] text-[var(--text-primary)]">
              {t('library.sortTitleDesc')}
            </option>
            <option value="added_desc" className="bg-[var(--bg-surface)] text-[var(--text-primary)]">
              {t('library.sortAddedDesc')}
            </option>
            <option value="last_read_desc" className="bg-[var(--bg-surface)] text-[var(--text-primary)]">
              {t('library.sortLastReadDesc')}
            </option>
          </select>
        </div>

        <div className="hidden md:flex items-center gap-2 px-2.5 py-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => onThumbSizeChange?.(Math.max(120, thumbSize - 20))}
            className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            title={t('library.smallerThumbs')}
            aria-label={t('library.smallerThumbs')}
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={120}
            max={280}
            step={4}
            value={thumbSize}
            onChange={(e) => onThumbSizeChange?.(Number(e.target.value))}
            className="w-24 accent-[#F43F5E] cursor-pointer"
            aria-label="Thumbnail size"
          />
          <button
            type="button"
            onClick={() => onThumbSizeChange?.(Math.min(280, thumbSize + 20))}
            className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            title={t('library.largerThumbs')}
            aria-label={t('library.largerThumbs')}
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex md:hidden items-center p-0.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
          {[2, 3, 4].map((cols) => (
            <button
              key={cols}
              type="button"
              onClick={() => onMobileColsChange?.(cols)}
              className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold transition-colors ${
                mobileCols === cols
                  ? 'bg-[#F43F5E] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {cols}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
