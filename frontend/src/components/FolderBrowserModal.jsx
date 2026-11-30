import React, { useEffect, useState, useCallback } from 'react';
import {
  Folder,
  HardDrive,
  ArrowUp,
  X,
  Database,
  Check,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { api, isAbortError } from '../api/client';

export default function FolderBrowserModal({
  open,
  title = 'Browse Server Folder',
  initialPath = '',
  requireIncunaDb = false,
  onSelect,
  onClose,
}) {
  const [currentPath, setCurrentPath] = useState('');
  const [parentPath, setParentPath] = useState('');
  const [hasIncunaDb, setHasIncunaDb] = useState(false);
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadPath = useCallback(async (targetPath, signal) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.browseFs(targetPath || '', signal);
      if (signal?.aborted) return;
      setCurrentPath(res?.current_path || '');
      setParentPath(res?.parent_path || '');
      setHasIncunaDb(Boolean(res?.has_incuna_db));
      setEntries(Array.isArray(res?.entries) ? res.entries : []);
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) return;
      setError(err?.message || 'Failed to browse directory');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    loadPath(initialPath || '', controller.signal);
    return () => controller.abort();
  }, [open, initialPath, loadPath]);

  if (!open) return null;

  const canSelect =
    Boolean(currentPath) && (!requireIncunaDb || hasIncunaDb);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[85dvh] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden text-[var(--text-primary)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Folder className="w-4 h-4 text-[#F43F5E] shrink-0" />
            <h2 className="text-sm font-bold truncate">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-input)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Breadcrumb / Navigation Bar */}
        <div className="px-4 py-2.5 bg-[var(--bg-input)] border-b border-[var(--border-subtle)] flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadPath('')}
            title="Show Drives"
            className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[#F43F5E]/50 transition-colors shrink-0"
          >
            <HardDrive className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!currentPath}
            onClick={() => loadPath(parentPath)}
            title="Up One Level"
            className="p-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[#F43F5E]/50 disabled:opacity-40 transition-colors shrink-0"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <div className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-mono truncate">
            {currentPath || 'This PC (Drives)'}
          </div>
          {currentPath && hasIncunaDb && (
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-[#10B981]/15 border border-[#10B981]/40 text-[#059669] dark:text-[#10B981] text-[10px] font-bold shrink-0">
              <Database className="w-3 h-3" />
              <span>Incuna DB</span>
            </span>
          )}
        </div>

        {/* Directory Listing */}
        <div className="flex-1 min-h-[240px] overflow-y-auto p-2 space-y-1">
          {loading ? (
            <div className="h-48 flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)] font-mono">
              <Loader2 className="w-4 h-4 animate-spin text-[#F43F5E]" />
              <span>Loading folders...</span>
            </div>
          ) : error ? (
            <div className="m-2 p-3 rounded-xl bg-[#F43F5E]/10 border border-[#F43F5E]/30 flex items-center gap-2 text-xs text-[#E11D48] dark:text-[#FDA4AF]">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#F43F5E]" />
              <span>{error}</span>
            </div>
          ) : entries.length === 0 ? (
            <div className="h-40 flex items-center justify-center text-xs text-[var(--text-secondary)]">
              No subfolders found in this directory.
            </div>
          ) : (
            entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                onClick={() => loadPath(entry.path)}
                className="w-full px-3 py-2 rounded-xl hover:bg-[var(--bg-input)] border border-transparent hover:border-[var(--border-subtle)] flex items-center justify-between gap-2 text-left transition-colors group"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {currentPath ? (
                    <Folder className="w-4 h-4 text-[#F43F5E] shrink-0" />
                  ) : (
                    <HardDrive className="w-4 h-4 text-sky-400 shrink-0" />
                  )}
                  <span className="text-xs font-medium truncate group-hover:text-[var(--text-primary)]">
                    {entry.name}
                  </span>
                </div>
                {entry.has_incuna_db && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#10B981]/15 border border-[#10B981]/35 text-[#059669] dark:text-[#10B981] text-[10px] font-semibold shrink-0">
                    <Database className="w-2.5 h-2.5" />
                    <span>Incuna DB</span>
                  </span>
                )}
              </button>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-input)] flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[var(--text-secondary)]">
            {requireIncunaDb && currentPath && !hasIncunaDb
              ? 'Navigate into a folder containing library.db'
              : currentPath
                ? 'Ready to select this folder'
                : 'Choose a drive to browse'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSelect}
              onClick={() => onSelect?.(currentPath)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#F43F5E] hover:bg-[#E11D48] disabled:opacity-45 text-white text-xs font-semibold transition-colors"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Select This Folder</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
