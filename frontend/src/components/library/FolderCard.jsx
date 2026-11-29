import React, { memo } from 'react';
import { Folder, ChevronRight } from 'lucide-react';
import { formatDisplayTitle } from '../../utils/format';
import { CoverImage } from '../ComicCard';

const FolderCard = memo(function FolderCard({
  folder,
  coverHeight,
  coverVersion,
  deferCover,
  smartRename,
  onEnterFolder,
}) {
  const coverId = folder.cover_comic_id || folder.preview_comic_id || 0;

  return (
    <button
      type="button"
      onClick={() => onEnterFolder(folder)}
      style={{ contain: 'layout paint style' }}
      className="group relative w-full h-full rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[#F43F5E]/80 overflow-hidden text-left flex flex-col cursor-pointer transition-colors"
    >
      <div
        style={{ height: `${coverHeight}px` }}
        className="relative w-full bg-[var(--bg-canvas)] overflow-hidden flex items-center justify-center shrink-0"
      >
        {coverId > 0 ? (
          <CoverImage
            comicId={coverId}
            coverVersion={coverVersion}
            title={folder.name}
            deferCover={deferCover}
            isFolder
          />
        ) : (
          <Folder className="w-12 h-12 text-[#F43F5E]/70" />
        )}
        <div className="absolute top-2 left-2 z-20 p-1.5 rounded-lg bg-[#090A0F]/85 border border-[#1F2433] text-[#F43F5E]">
          <Folder className="w-4 h-4" />
        </div>
        <span className="absolute bottom-2 right-2 z-20 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold tabular-nums bg-[#090A0F]/85 border border-[#1F2433] text-slate-100">
          {folder.comic_count.toLocaleString()}
        </span>
      </div>
      <div className="px-2.5 py-2 flex-1 flex items-center justify-between gap-2 min-w-0">
        <span
          title={folder.name}
          className="text-xs font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug"
        >
          {formatDisplayTitle(folder.name, smartRename)}
        </span>
        <ChevronRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#F43F5E] shrink-0" />
      </div>
    </button>
  );
});

export default FolderCard;
