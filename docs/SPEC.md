# Comivara Architecture Spec

## 1. Target & Runtime Constraints
- Binary: Single Windows x64 `Comivara.exe` (C++17, MSVC, Win32 System Tray)
- Dependencies: Zero Docker, zero Java, zero .NET
- Memory Budget: Idle < 60 MB RAM, Active < 200 MB RAM

## 2. Portable Layout
- `./Comivara.exe` - Main server & tray executable
- `./runtime/pdfium.dll` - PDFium x64 dynamic library
- `./runtime/web_reader/` - Pre-built static PWA assets
- `./data/server.db` - Server-local auth, sessions, audit/config state
- `./data/server_settings.json` - User & server configuration
- `./data/server_state.json` - Runtime state & bound LAN URL/port

## 3. Dual Library Modes
- Standalone (default):
  - DB: `./data/library.db` (SQLite WAL + FTS5)
  - Covers: `./data/covers.pack`
  - Indexing: Built-in background scanner + Unplugged Drive Guard
- Linked Library (optional):
  - Trigger: `external_incuna_data_dir` set in `server_settings.json`
  - DB: Reads/syncs reading progress directly against `<external_incuna_data_dir>/library.db` (`WAL`, `busy_timeout=5000`)
  - Covers: `<external_incuna_data_dir>/covers.pack` (`FILE_SHARE_READ|FILE_SHARE_WRITE`, 64-bit `OVERLAPPED`)
  - Indexing: Disables built-in disk watcher

## 4. Core Backend Modules (`backend-cpp/src/`)
- `core/` - `LRUSessionPool`: max 6 open archive/PDF readers, 5-min idle eviction
- `formats/` - Unified reader interface:
  - `ZIP64`: O(1) central directory lookup
  - `libarchive`: RAR/CBR/7z/TAR with UTF-8 CJK filename normalization
  - `PDFium`: 64-bit stream-backed page rendering via `pdfium.dll`
  - `Folder`: Direct filesystem image directory reader
- `imaging/` - `TranscodePipeline`:
  - Query: `?w=720|1280|2560|orig&fmt=webp&q=80`
  - Negotiation: Auto JPEG fallback via `Accept` header
  - Optimization: Zero-reencode passthrough when target matches source
  - Caching: `ETag` + `304 Not Modified`
- `server/` - HTTP server & `AuthMiddleware`:
  - `/opds/*`: HTTP Basic Auth
  - `/api/*`: HttpOnly Cookie or Bearer token
  - Admin guard: `403 Forbidden` for destructive/admin routes from non-localhost
- `db/` - SQLite WAL/FTS5 access, Linked Library sync, `covers.pack` 64-bit `OVERLAPPED` reader
- `tray/` - Win32 System Tray icon, status menu, QR/LAN URL launcher

## 5. Endpoints
### OPDS 1.2 + PSE
- `GET /opds/v1.2/catalog` - Root OPDS catalog feed
- `GET /opds/v1.2/all` - All comics acquisition feed
- `GET /opds/v1.2/folders` - Folder hierarchy feed
- `GET /opds/v1.2/search` - OpenSearch / FTS5 query feed
- `GET /opds/v1.2/books/{id}/page/{n}` - OPDS Page Streaming Extension (PSE) page image

### Web REST API
- `GET /api/health` - Liveness & server mode status
- `POST /api/auth/login` - Authenticate & issue HttpOnly Cookie / Bearer
- `GET /api/auth/me` - Current authenticated user info
- `GET /api/library/home` - Continue reading, recent, stats
- `GET /api/library/comics` - Paginated/filtered/FTS5 comic list
- `GET /api/library/folders` - Folder tree & items
- `GET /api/library/random` - Random comic selection
- `GET /api/covers/{id}` - Cover thumbnail from `covers.pack`
- `GET /api/books/{id}/meta` - Comic metadata, page count, dimensions, progress
- `GET /api/books/{id}/pages/{n}` - Transcoded/passthrough page image
- `POST /api/books/{id}/progress` - Save reading page & completion state
- `* /api/admin/*` - Localhost-only administrative & destructive endpoints (`403` remote)

## 6. Web Reader PWA (`frontend/`)
- Stack: React + Vite + Tailwind CSS
- Theme: Tactical Neo-Editorial (`#0B0D10` bg, `#12151B` surface, `#22D3EE` cyan accent, `#F59E0B` amber accent)
- Viewport: `100dvh` + `env(safe-area-inset-bottom)`
- Mobile (`<768px`):
  - Bottom Nav
  - 3-col library grid (`aspect-[2/3]`)
  - Tap Zones navigation
  - Pinch & Double-Tap Zoom
  - Optional Auto-Split wide spreads
  - Webtoon vertical mode (`0px` gap)
- Desktop (`>=1024px`):
  - Left Sidebar navigation
  - 5-8 col responsive library grid
  - Dual-Page Spread reader mode
  - Keyboard Shortcuts
