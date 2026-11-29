import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, setUnauthorizedHandler } from './api/client';
import { useLibraryState } from './hooks/useLibraryState';
import { useLibraryShortcuts } from './hooks/useKeyboardShortcuts';
import TopNavBar from './components/TopNavBar';
import BottomDock from './components/BottomDock';
import HomeView from './components/HomeView';
import LibraryView from './components/LibraryView';
import SettingsView from './components/SettingsView';
import ContextMenu from './components/ContextMenu';
import ReaderView from './components/ReaderView';
import LoginView from './components/LoginView';

export default function App() {
  const { i18n } = useTranslation();
  const [authState, setAuthState] = useState({
    checked: false,
    authenticated: false,
    needsSetup: false,
    user: null,
  });

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthState({ checked: true, authenticated: false, needsSetup: false, user: null });
    });
    const controller = new AbortController();
    api
      .getAuthMe(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res?.needs_setup) {
          setAuthState({ checked: true, authenticated: false, needsSetup: true, user: null });
        } else if (res?.authenticated === false) {
          setAuthState({ checked: true, authenticated: false, needsSetup: false, user: null });
        } else {
          setAuthState({ checked: true, authenticated: true, needsSetup: false, user: res });
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err?.status === 401) {
          setAuthState({ checked: true, authenticated: false, needsSetup: false, user: null });
        } else {
          setAuthState({ checked: true, authenticated: true, needsSetup: false, user: null });
        }
      });
    return () => {
      controller.abort();
      setUnauthorizedHandler(null);
    };
  }, []);

  if (!authState.checked) {
    return (
      <div className="h-[100dvh] w-screen bg-[#090A0F] text-slate-300 flex items-center justify-center font-mono text-xs">
        Connecting to Comivara...
      </div>
    );
  }

  if (!authState.authenticated) {
    return (
      <LoginView
        initialMode={authState.needsSetup ? 'register' : 'login'}
        onAuthenticated={(user) => {
          setAuthState({ checked: true, authenticated: true, needsSetup: false, user });
        }}
      />
    );
  }

  return (
    <AuthenticatedShell
      i18n={i18n}
      authUser={authState.user}
      onUserUpdated={(updatedUser) => {
        setAuthState((prev) => ({
          ...prev,
          user: {
            ...(prev.user || {}),
            username: updatedUser?.username ?? prev.user?.username,
            role: updatedUser?.role ?? prev.user?.role,
            user: updatedUser,
          },
        }));
      }}
      onLoggedOut={() =>
        setAuthState({ checked: true, authenticated: false, needsSetup: false, user: null })
      }
    />
  );
}

function AuthenticatedShell({ i18n, authUser, onUserUpdated, onLoggedOut }) {
  const lib = useLibraryState(i18n);

  const [activeNav, setActiveNav] = useState('home'); // 'home' | 'library' | 'folders' | 'settings'
  const [contextMenu, setContextMenu] = useState(null);
  const [randomBusy, setRandomBusy] = useState(false);

  useLibraryShortcuts({
    enabled: !lib.activeComic,
    shortcuts: lib.settings?.shortcuts,
    onFocusSearch: () => {
      document.querySelector('input[type="text"]')?.focus();
    },
    onEscape: () => {
      if (contextMenu) setContextMenu(null);
    },
  });

  // Automatically switch to Library view when user types a search query
  useEffect(() => {
    if (lib.debouncedSearch && activeNav === 'home') {
      setActiveNav('library');
    }
  }, [lib.debouncedSearch, activeNav]);

  const handleRandomComic = async () => {
    if (randomBusy) return;
    setRandomBusy(true);
    try {
      const res = await api.getRandomComic({
        smartview: lib.statusFilter !== 'all' ? lib.statusFilter : '',
        author: lib.authorFilter,
        tag: lib.tagFilter,
        includeHidden: Boolean(lib.settings?.show_hidden_elements),
      });
      if (res?.comic) {
        lib.setActiveComic(res.comic);
      }
    } catch {
      // No unread comics matched
    } finally {
      setRandomBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    onLoggedOut();
  };

  return (
    <div className="h-[100dvh] w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <TopNavBar
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        search={lib.searchInput}
        onSearchChange={lib.setSearchInput}
        visibleCount={
          activeNav === 'library' || activeNav === 'folders'
            ? lib.visibleCount
            : (lib.health?.total_comics ?? (lib.visibleCount > 0 ? lib.visibleCount : null))
        }
        randomBusy={randomBusy}
        onRandomComic={handleRandomComic}
        authUser={authUser}
        onLogout={handleLogout}
      />

      {activeNav === 'settings' ? (
        <SettingsView
          health={lib.health}
          settings={lib.settings}
          onSettingsUpdated={lib.setSettings}
          theme={lib.theme}
          onThemeChange={lib.setTheme}
          language={lib.language}
          onLanguageChange={lib.setLanguage}
          thumbSize={lib.thumbSize}
          onThumbSizeChange={lib.setThumbSize}
          authUser={authUser}
          onUserUpdated={onUserUpdated}
          onRefreshLibrary={async () => {
            await lib.loadMetadata();
            lib.triggerRefresh();
          }}
          onLogout={handleLogout}
        />
      ) : activeNav === 'home' ? (
        <HomeView
          coverVersion={lib.coverVersion}
          settings={lib.settings}
          refreshToken={lib.refreshToken}
          onOpenComic={(comic) => lib.setActiveComic(comic)}
          onContextMenu={(e, comic) => setContextMenu({ comic, x: e.clientX, y: e.clientY })}
          onBrowseLibrary={() => setActiveNav('library')}
        />
      ) : (
        <LibraryView
          search={lib.debouncedSearch}
          statusFilter={lib.statusFilter}
          onStatusFilterChange={lib.setStatusFilter}
          authorFilter={lib.authorFilter}
          tagFilter={lib.tagFilter}
          sort={lib.sort}
          onSortChange={lib.setSort}
          thumbSize={lib.thumbSize}
          onThumbSizeChange={lib.setThumbSize}
          mobileCols={lib.mobileCols}
          onMobileColsChange={lib.setMobileCols}
          externalViewMode={activeNav === 'folders' ? 'folders' : 'grid'}
          refreshToken={lib.refreshToken}
          coverVersion={lib.coverVersion}
          settings={lib.settings}
          onTotalChange={(total) => lib.setVisibleCount(total)}
          onFilterAuthor={(author) => {
            lib.setAuthorFilter(author);
            setActiveNav('library');
          }}
          onClearAuthor={() => lib.setAuthorFilter('')}
          onClearTag={() => lib.setTagFilter('')}
          onOpenComic={(comic) => lib.setActiveComic(comic)}
          onContextMenu={(e, comic) => setContextMenu({ comic, x: e.clientX, y: e.clientY })}
        />
      )}

      <BottomDock
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        onRandomComic={handleRandomComic}
        randomBusy={randomBusy}
      />

      <ContextMenu
        menu={contextMenu}
        shelves={lib.shelves}
        activeShelfId={0}
        enableMetadataExtractor={lib.settings?.enable_metadata_extractor ?? true}
        onClose={() => setContextMenu(null)}
        onOpenComic={(comic) => lib.setActiveComic(comic)}
        onToggleFavorite={lib.handleToggleFavorite}
        onSetStatus={lib.handleSetStatus}
        onToggleOfflinePin={lib.handleToggleOfflinePin}
        onToggleHidden={lib.handleToggleHidden}
        onAssignShelf={lib.handleAssignShelf}
        onRemoveFromShelf={lib.handleRemoveFromShelf}
        onFilterAuthor={(author) => {
          lib.setAuthorFilter(author);
          setActiveNav('library');
        }}
        onFilterTag={(tag) => {
          lib.setTagFilter(tag);
          setActiveNav('library');
        }}
      />

      {lib.activeComic && (
        <ReaderView
          comic={lib.activeComic}
          activeShelfId={0}
          settings={lib.settings}
          onOpenComic={(nextComic) => lib.setActiveComic(nextComic)}
          onClose={() => {
            lib.setActiveComic(null);
            lib.triggerRefresh();
          }}
          onProgressSaved={lib.triggerRefresh}
        />
      )}
    </div>
  );
}
