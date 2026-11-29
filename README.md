# Comivara

**Comivara** is a portable, zero-bloat C++17 comic, manga, and PDF server for Windows. It runs as a lightweight System Tray app with a built-in Web Reader (PWA), adaptive image transcoding, mDNS `.local` discovery, and an OPDS 1.2 + OPDS-PSE v1.1 feed for mobile and tablet readers.

---

## Comivara vs Komga / Kavita

| Feature | Comivara | Komga | Kavita |
| --- | --- | --- | --- |
| **Runtime & Footprint** | Single native C++17 `.exe` (~5 MB + `pdfium.dll`), zero JVM/.NET | JVM (Java 17+), ~300-600 MB RAM | .NET Core, ~150-300 MB RAM |
| **Install & Portability** | Unzip & run anywhere, portable `data/` beside `.exe` | Docker / JAR + service setup | Docker / installer + service setup |
| **System Tray & QR Pairing** | Built-in Win32 tray icon, QR code popup, Windows auto-start | Web-only | Web-only |
| **Incuna Reader Integration** | Optional Linked Mode shares `Incuna Reader` library & progress | Standalone only | Standalone only |
| **Formats** | CBZ/ZIP, CBR/RAR5, CB7/7z, PDF, EPUB, image folders | CBZ, CBR, PDF, EPUB | CBZ, CBR, PDF, EPUB |
| **Mobile & OPDS** | Mobile PWA + OPDS 1.2 + OPDS-PSE v1.1 page streaming | OPDS 1.2 + OPDS-PSE | OPDS 1.2 + OPDS-PSE |

---

## Quick Start

### 1. Standalone Mode (Default)
1. Extract `Comivara-v1.0.0-Windows-x64.zip` to any folder (e.g. `D:\Comivara`).
2. Double-click `Comivara.exe`. It starts silently in the Windows System Tray.
3. Right-click the tray icon -> **Open Web UI** (or **Show QR Code** to scan from your phone).
4. On your first visit, create your administrator account and custom security clue directly in the Web UI.
5. Add your comic library folders in **Settings** and start reading.

### 2. Linked `Incuna Reader` Mode
If you already use **Incuna Reader**, Comivara can attach directly to its SQLite database so your series, reading progress, and bookmarks stay in sync:
1. Open `data\server_settings.json` (or use the Settings page in the Web UI).
2. Set `external_incuna_data_dir` to your Incuna Reader `data` directory path.
3. Restart Comivara from the tray icon.

---

## Mobile PWA & OPDS 1.2 + PSE Setup

- **Web Reader / PWA:** Open `http://<your-lan-ip>:8080` or `http://comivara.local:8080` in Safari (iOS) or Chrome (Android) and use **Add to Home Screen** for a full-screen reading experience with Webtoon vertical scroll, RTL/LTR paged modes, and double-page spread.
- **OPDS 1.2 + PSE URL:** `http://<your-lan-ip>:8080/opds/v1.2/catalog`
  - **Mihon (Android):** Add an OPDS source with the catalog URL and your Comivara username/password.
  - **Panels / Chunky (iOS / iPadOS):** Add an OPDS Server -> enter the catalog URL and Basic Auth credentials (supports OPDS-PSE page streaming without downloading the whole archive).
  - **KOReader (Kobo / Kindle / Android):** Add an OPDS Catalog with the catalog URL and credentials.

---

## Remote Access via Tailscale

Comivara binds to `0.0.0.0:8080` by default and includes per-IP login rate-limiting (`POST /api/auth/login`: max 10 failed attempts per 5 minutes -> `429 Too Many Requests`).
1. Install [Tailscale](https://tailscale.com/) on your Windows PC and your phone/tablet.
2. Connect from anywhere using your PC's Tailscale IP (`http://100.x.y.z:8080`) or MagicDNS hostname (`http://<pc-name>:8080`).
3. Keep `auth_enabled: true` when exposing Comivara over Tailscale.

---

## Build Instructions (Windows x64)

Prerequisites: Visual Studio 2022 (C++ Desktop workload), CMake 3.20+, Node.js 18+.

```powershell
# 1. Build frontend SPA into runtime/web_reader/
cd frontend
npm install
npm run build
cd ..

# 2. Build C++ backend & package cleanroom portable release
powershell -ExecutionPolicy Bypass -File packaging/deploy_windows.ps1
```

Outputs `release/Comivara-v1.0.0-Windows-x64.zip` and `release/SHA256SUMS.txt`.
