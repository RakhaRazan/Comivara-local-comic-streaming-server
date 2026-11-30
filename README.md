# Comivara

**Comivara** is a portable, zero-bloat C++17 comic, manga, and PDF server for Windows. It runs as a lightweight System Tray app with a built-in Web Reader (PWA), adaptive image transcoding, mDNS `.local` discovery, and an OPDS 1.2 + OPDS-PSE v1.1 feed for mobile and tablet readers.

---

## Comivara Feature:

| Feature                       | Comivara                                                         |
| ----------------------------- | ---------------------------------------------------------------- |
| **Runtime & Footprint**       | Single native C++17 `.exe` (~5 MB + `pdfium.dll`), zero JVM/.NET |
| **Install & Portability**     | Unzip & run anywhere, portable `data/` beside `.exe`             |
| **System Tray & QR Pairing**  | Built-in Win32 tray icon, QR code popup, Windows auto-start      |
| **Incuna Reader Integration** | Optional Linked Mode shares `Incuna Reader` library & progress   |
| **Formats**                   | CBZ/ZIP, CBR/RAR5, CB7/7z, PDF, EPUB, image folders              |
| **Mobile & OPDS**             | Mobile PWA + OPDS 1.2 + OPDS-PSE v1.1 page streaming             |

---

## User Tutorial & Setup Guide

### 1. Quick Start & First-Time Registration

1. **Download & Extract:** Download the portable release ZIP from **Releases** and extract it to any folder (e.g., `D:\Apps\Comivara\`). Keep `Comivara.exe` and the `runtime/` folder in the same directory.
2. **Launch the Server:** Double-click `Comivara.exe`. The server starts silently in the **Windows System Tray** (bottom-right taskbar) with zero console windows.
3. **Create Your Admin Account:** Open `http://127.0.0.1:8080` in your browser. On first launch, Comivara displays the **Create Account** screen:
   - Enter your **Username** and **Password**.
   - Create a custom **Security Clue** (a personal hint/question) and **Clue Answer**.
   - Credentials are hashed locally inside `./data/server.db`. Public registration automatically locks after the first admin account is created.
4. **Password Recovery:** If you ever forget your password, click **Forgot Password?** on the login screen, enter your username to reveal your custom security clue, and submit your answer to set a new password.

---

### 2. Choosing a Library Mode (No JSON Editing Required)

Open **Settings -> Library & Server** in the web interface and click **Browse Folder...** to configure your library visually:

| Aspect                | Standalone Mode                                                                                               | Linked Mode (Incuna Reader)                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Best For**          | Using Comivara independently as a standalone comic server                                                     | Existing **Incuna Reader** desktop users who want mobile streaming                                                                     |
| **Setup in Web UI**   | Select **Standalone Mode** -> click **+ Add Folder (Browse)** -> choose comic folders -> **Scan Library Now** | Select **Linked Mode** -> click **Browse Folder...** -> select your `IncunaReader/data` folder (marked with a green `Incuna DB` badge) |
| **Database & Covers** | Creates its own `./data/library.db` and serves thumbnails with `ETag` / `304` caching                         | Shares `library.db` (read/progress sync via SQLite WAL) and `covers.pack` directly                                                     |
| **Dual-App Safety**   | Full standalone library management                                                                            | Safe to run alongside `IncunaReader.exe` simultaneously with live reading-progress sync                                                |

---

### 3. Connecting Phones, Tablets & Remote Devices

| Connection Scenario                   | How to Connect                                                                                                                   | Address / Endpoint                                        |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **Local PC Browser**                  | Open directly on the host Windows PC                                                                                             | `http://127.0.0.1:8080`                                   |
| **Phone on Same Wi-Fi**               | Right-click the **Comivara** System Tray icon -> **Show QR Code** and scan with your phone camera, or enter the mDNS/LAN address | `http://comivara.local:8080` or `http://<PC-LAN-IP>:8080` |
| **OPDS Reader Apps (Mihon / Panels)** | Add a custom OPDS catalog using your Comivara username and password                                                              | `http://<PC-LAN-IP>:8080/opds/v1.2/catalog`               |
| **Outside Home Wi-Fi (4G/5G)**        | Install **Tailscale** on both your Windows PC and phone using the same account, then connect via your PC's Tailscale IP          | `http://100.x.y.z:8080`                                   |
| **Temporary Public HTTPS Link**       | Run `cloudflared tunnel --url http://127.0.0.1:8080` on the host PC                                                              | `https://<random-id>.trycloudflare.com`                   |

> **Tip for Mobile Devices:** Open the Comivara URL in Chrome (Android) or Safari (iOS) and tap **Add to Home Screen** to install it as a full-screen PWA without browser address bars.

---

### 4. Recommended Streaming & Reader Settings

Configure these options inside **Settings -> Streaming & Reader** to match your device and network speed:

| Device & Network               | Stream Quality                                        | Default Layout & Fit                   | Touch & Zoom Controls                                                |
| ------------------------------ | ----------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------- |
| **Desktop PC (Local / Wi-Fi)** | `Unscaled` (`orig` lossless pass-through)             | `Dual Spread` + `Fit Page` (Manga RTL) | Keyboard arrows, mouse wheel, or `WebGL Manga Enhancer`              |
| **Phone on Home Wi-Fi**        | `2560p` or `Unscaled`                                 | `Single Page` + `Fit Width`            | `Tap Zones` ON, `Mobile Auto-Split Wide Spread` ON                   |
| **Phone on 4G/5G (Tailscale)** | `1280p (Balanced)` or `720p (Data Saver)` (auto-WebP) | `Single Page` + `Fit Width`            | `Pinch-to-Zoom` ON (clamped `1.0x - 4.0x`), `Double-Tap Zoom` ON/OFF |
| **Long Vertical Webtoons**     | `1280p` or `2560p`                                    | `Vertical Webtoon` + `Fit Width`       | Virtualized infinite scroll + `Auto-Scroll Speed` (`1x - 5x`)        |

---

### 5. System Tray Controls & Host Tips

- **Open Web UI:** Launches `http://127.0.0.1:8080` in your default browser.
- **Show QR Code:** Displays a scannable LAN QR code for instant phone pairing.
- **Start with Windows:** Registers/unregisters Comivara in Windows startup (`HKCU\...\Run`) so your library is always online after rebooting.
- **Prevent Host Sleep:** If streaming to your phone while away from your PC, set **Windows Settings -> System -> Power & sleep -> Sleep** to **Never** when plugged in.

---

## High-Speed Streaming Pipeline (`1280p`, `2560p` & `Unscaled`)

Comivara is engineered to stream large, high-resolution manga and comic archives from mechanical SATA 3 HDDs to desktop and mobile browsers with near-instant page turns and strictly bounded RAM usage.

### Stream Quality Tiers

| Quality Mode | Query Param | Encoding & Pipeline | Ideal Use Case |
| --- | --- | --- | --- |
| **720p (Data Saver)** | `?w=720` | `1/4` DCT decode -> fast WebP (`q=82`) | Mobile 4G/5G cellular streaming (Tailscale) |
| **1280p (Balanced)** | `?w=1280` | `1/2` or `1/4` DCT decode -> fast WebP (`q=82`) | Everyday phone and tablet reading over Wi-Fi |
| **2560p (2K High)** | `?w=2560` | `1/2` DCT decode -> fast WebP (`q=82`) | Retina/2K tablets, laptops, and high-DPI PDFs |
| **Unscaled (Original)** | `?w=orig` | **Zero-reencode raw byte pass-through** (high-DPI fast WebP for `.pdf`) | Lossless desktop reading and deep zoom |

### How Comivara Keeps Page Turns Instant

* **Zero-Reencode Lossless Pass Through (`Unscaled`):** Image archives (`.cbz`, `.cbr`, `.cb7`, `.cbt`, `.epub`, and folders) stream original compressed image bytes directly from disk with zero pixel decoding or quality loss, while `.pdf` files render at native high resolution via PDFium.
* **Libjpeg-Turbo DCT Fractional Scaling (`1280p` & `2560p`):** Instead of decoding 18-megapixel scans at full size before shrinking, the C++17 backend decodes `1/2` or `1/4` DCT frequency blocks directly—cutting CPU decode and resize time by up to **65%**.
* **Fast Drawing-Tuned WebP Encoding:** Uses `WEBP_PRESET_DRAWING` with low-latency compression effort (`method = 1–2`) to preserve crisp manga ink lines and screentones at **3x-4x** the throughput of default WebP settings.
* **Lock-Free Transcoding & `128 KB` Sequential HDD I/O:** Session and PDFium locks are released before CPU resizing or WebP encoding so foreground page requests never stall behind background workers. Archive and PDF handles use `FILE_FLAG_SEQUENTIAL_SCAN` with `128 KB` read buffers and a sliding raw-entry cache window for solid `.cbr`/`.cb7` archives.
* **Active-Quality Lookahead Prefetch (`0 ms` Page Flips):**
  * **Server-Side:** A `BELOW_NORMAL` C++ worker prefetches `[N+1, N+2]` at your exact active stream quality inside a strict **96 MB** per-session RAM budget.
  * **Client-Side:** The React PWA pre-fetches and decodes the next 2 pages off the main thread (`img.decode()`) on the exact active URL so pages render immediately on tap or keypress.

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
