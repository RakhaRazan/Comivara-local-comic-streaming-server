#include <winsock2.h>
#include <windows.h>
#include <shellapi.h>

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include <httplib.h>
#include <nlohmann/json.hpp>

#include "api/library_routes.hpp"
#include "api/reader_routes.hpp"
#include "covers/cover_manager.hpp"
#include "db/database.hpp"
#include "formats/reader_session.hpp"
#include "portable_paths.hpp"
#include "server/auth.hpp"
#include "server/opds_router.hpp"
#include "server/server_settings.hpp"
#include "tray/tray_host.hpp"
#include "utils/string_utils.hpp"
#include "utils/win_system.hpp"
#include "watcher/library_scanner.hpp"

namespace {

bool starts_with(const std::string& s, const char* prefix) {
    const size_t n = std::char_traits<char>::length(prefix);
    return s.size() >= n && s.compare(0, n, prefix) == 0;
}

bool is_destructive_or_admin_route(const std::string& method, const std::string& path) {
    if (method == "DELETE" && starts_with(path, "/api/library/comic/")) return true;
    if (path == "/api/library/import-folder") return true;
    if (method == "DELETE" && starts_with(path, "/api/library/folders/")) return true;
    if (path == "/api/covers/build" || path == "/api/covers/purge" ||
        path == "/api/covers/pack/build" || path == "/api/covers/pack/purge" ||
        path == "/api/covers/pack/rebuild") {
        return true;
    }
    if (starts_with(path, "/api/system/")) return true;
    if (path == "/api/storage/clear-unpinned-cache" ||
        path == "/api/library/pin-offline-batch") {
        return true;
    }
    if (path == "/api/settings" && method != "GET") return true;
    return false;
}

bool is_linked_mode_blocked_route(const std::string& method, const std::string& path) {
    if (method == "DELETE" && starts_with(path, "/api/library/comic/")) return true;
    if (path == "/api/library/import-folder") return true;
    if (method == "DELETE" && starts_with(path, "/api/library/folders/")) return true;
    if (path == "/api/covers/build" || path == "/api/covers/purge" ||
        path == "/api/covers/pack/build" || path == "/api/covers/pack/purge" ||
        path == "/api/covers/pack/rebuild") {
        return true;
    }
    return false;
}

bool write_server_state_file(const std::filesystem::path& path,
                             DWORD pid,
                             int port,
                             const std::string& bind_host,
                             const std::string& lan_ip,
                             const std::string& lan_url,
                             const std::string& opds_url,
                             bool linked_library_mode) {
    std::error_code ec;
    if (path.has_parent_path()) {
        std::filesystem::create_directories(path.parent_path(), ec);
    }
    const nlohmann::json state{
        {"pid", static_cast<uint64_t>(pid)},
        {"port", port},
        {"bind_host", bind_host},
        {"lan_ip", lan_ip},
        {"lan_url", lan_url},
        {"opds_url", opds_url},
        {"linked_library_mode", linked_library_mode}
    };
    std::filesystem::path tmp = path;
    tmp += L".tmp";
    {
        std::ofstream ofs(tmp, std::ios::binary | std::ios::trunc);
        if (!ofs.is_open()) return false;
        ofs << state.dump(2) << "\n";
        ofs.flush();
        if (!ofs.good()) return false;
    }
    if (!MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        std::filesystem::rename(tmp, path, ec);
        if (ec) return false;
    }
    return true;
}

} // namespace

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE /*hPrevInstance*/, PWSTR lpCmdLine, int /*nCmdShow*/) {
    // Enforce single instance across user sessions
    HANDLE single_mutex = CreateMutexW(nullptr, TRUE, L"Global\\Comivara_SingleInstance_Mutex");
    if (!single_mutex || GetLastError() == ERROR_ALREADY_EXISTS) {
        if (single_mutex) CloseHandle(single_mutex);
        return 0;
    }
    struct MutexGuard {
        HANDLE h;
        ~MutexGuard() {
            if (h) {
                ReleaseMutex(h);
                CloseHandle(h);
            }
        }
    } mutex_guard{single_mutex};

    koma::PortablePaths paths;
    paths.ensure_directories();
    SetDllDirectoryW(paths.runtime_dir().c_str());

    // Load server settings (./data/server_settings.json)
    const koma::ServerSettings server_cfg = koma::ServerSettings::load_or_create(paths.server_settings_json());

    // Determine Linked Library Mode vs standalone library
    bool linked_library_mode = false;
    std::filesystem::path effective_library_db = paths.library_db();
    std::filesystem::path effective_covers_pack = paths.covers_pack();
    if (!server_cfg.external_incuna_data_dir.empty()) {
        std::error_code ec;
        const std::filesystem::path ext_dir(koma::utf8_to_wide(server_cfg.external_incuna_data_dir));
        const std::filesystem::path ext_db = ext_dir / L"library.db";
        if (std::filesystem::exists(ext_db, ec)) {
            linked_library_mode = true;
            effective_library_db = ext_db;
            effective_covers_pack = ext_dir / L"covers.pack";
        }
    }

    std::mutex startup_mutex;
    koma::api::StartupLaunch startup = koma::api::parse_startup_args(lpCmdLine);

    koma::Database db;
    const bool db_ok = db.open(effective_library_db, linked_library_mode);

    koma::server::AuthManager auth;
    auth.open(paths.server_db(), server_cfg.auth_enabled);

    koma::SettingsManager settings(paths.settings_json());
    settings.load_or_create();

    koma::ReaderSession reader_session(paths.stream_cache_dir());
    koma::LRUSessionPool session_pool(paths.stream_cache_dir(), koma::LRUSessionPool::kMaxConcurrentReaders);

    koma::CoverManager cover_manager(db, settings, effective_covers_pack, paths.stream_cache_dir());
    cover_manager.set_read_only_pack(linked_library_mode);
    cover_manager.start();

    koma::LibraryScanner scanner(db, paths.exe_dir(), &cover_manager, &settings);
    if (!linked_library_mode) {
        scanner.set_on_scan_complete([&]() {
            auto cfg = settings.get();
            if (cfg.value("cover_mode", "persistent_pack") == "persistent_pack") {
                cover_manager.start_pack_build();
            }
        });
        if (db_ok) {
            scanner.auto_remap_drives();
            scanner.start_watching_all();
        }
    }

    httplib::Server server;
    const unsigned int pool_threads = (std::max)(16u, std::thread::hardware_concurrency() * 2u);
    server.new_task_queue = [pool_threads]() { return new httplib::ThreadPool(pool_threads); };

    // Pre-routing security middleware: Strict Read-Only Guard + LAN Auth + OPDS Basic Auth
    server.set_pre_routing_handler([&auth, linked_library_mode](const httplib::Request& req, httplib::Response& res) {
        const bool is_local = koma::server::AuthManager::is_localhost_ip(req.remote_addr);

        // 1. Block disk-destructive and admin routes for any non-localhost IP
        if (!is_local && is_destructive_or_admin_route(req.method, req.path)) {
            res.status = 403;
            res.set_content(
                R"({"error":"Forbidden: destructive or admin operation restricted to localhost"})",
                "application/json; charset=utf-8");
            return httplib::Server::HandlerResponse::Handled;
        }

        // 2. In Linked Library Mode, never allow disk scanning/pruning/cover-pack mutations
        if (linked_library_mode && is_linked_mode_blocked_route(req.method, req.path)) {
            res.status = 403;
            res.set_content(
                R"({"error":"Forbidden: library mutation disabled in Linked Library Mode"})",
                "application/json; charset=utf-8");
            return httplib::Server::HandlerResponse::Handled;
        }

        // 3. Public endpoints
        if (req.path == "/api/health" ||
            req.path == "/api/auth/me" ||
            req.path == "/api/auth/login" ||
            req.path == "/api/auth/logout" ||
            req.path == "/api/auth/register" ||
            req.path == "/api/auth/clue" ||
            req.path == "/api/auth/reset-password") {
            return httplib::Server::HandlerResponse::Unhandled;
        }

        // 4. OPDS routes: protect with HTTP Basic Auth
        if (req.path == "/opds" || starts_with(req.path, "/opds/")) {
            if (auth.auth_enabled()) {
                koma::server::AuthUser user;
                if (!auth.authenticate_basic(req, user)) {
                    res.status = 401;
                    res.set_header("WWW-Authenticate", "Basic realm=\"Comivara\"");
                    res.set_content("Unauthorized", "text/plain; charset=utf-8");
                    return httplib::Server::HandlerResponse::Handled;
                }
            }
            return httplib::Server::HandlerResponse::Unhandled;
        }

        // 5. Protected /api/* routes: session cookie / Bearer / Basic auth
        if (starts_with(req.path, "/api/")) {
            if (auth.auth_enabled()) {
                koma::server::AuthUser user;
                if (!auth.authenticate_request(req, user)) {
                    res.status = 401;
                    res.set_content(
                        R"({"error":"Unauthorized"})",
                        "application/json; charset=utf-8");
                    return httplib::Server::HandlerResponse::Handled;
                }
            }
        }

        return httplib::Server::HandlerResponse::Unhandled;
    });

    // Serve built Web UI static assets from ./runtime/web_reader/ with SPA fallback to index.html
    const auto web_dir = paths.web_reader_dir();
    const auto index_html_path = web_dir / L"index.html";
    std::error_code ec;
    if (std::filesystem::is_directory(web_dir, ec)) {
        server.set_mount_point("/", koma::wide_to_utf8(web_dir.wstring()));
    }

    server.set_error_handler([index_html_path](const httplib::Request& req, httplib::Response& res) {
        if (res.status == 404 && req.method == "GET" &&
            !starts_with(req.path, "/api/") &&
            req.path != "/opds" && !starts_with(req.path, "/opds/")) {
            std::error_code fec;
            if (std::filesystem::is_regular_file(index_html_path, fec)) {
                std::ifstream ifs(index_html_path, std::ios::binary);
                if (ifs.is_open()) {
                    std::ostringstream ss;
                    ss << ifs.rdbuf();
                    res.status = 200;
                    res.set_content(ss.str(), "text/html; charset=utf-8");
                }
            }
        }
    });

    // Register all routes
    auth.register_routes(server);
    koma::api::register_library_routes(server, {
        db, scanner, cover_manager, reader_session, paths
    });
    koma::api::register_reader_routes(server, {
        db, db_ok, linked_library_mode, koma::wide_to_utf8(effective_library_db.wstring()),
        settings, reader_session, session_pool,
        cover_manager, scanner, paths, startup, startup_mutex,
        [](bool active) { return koma::set_thread_keep_awake(active); }
    });
    koma::server::register_opds_routes(server, {db, session_pool});

    // Bind HTTP server to configured bind_host:port (default 0.0.0.0:8080)
    if (!server.bind_to_port(server_cfg.bind_host, server_cfg.port)) {
        const std::wstring msg = koma::utf8_to_wide(
            "Failed to bind Comivara HTTP server on " + server_cfg.bind_host + ":" +
            std::to_string(server_cfg.port) + ".");
        MessageBoxW(nullptr, msg.c_str(), L"Comivara", MB_ICONERROR);
        return 1;
    }

    const std::string lan_ip = koma::tray::detect_lan_ipv4();
    const std::string lan_url = "http://" + lan_ip + ":" + std::to_string(server_cfg.port);
    const std::string opds_url = lan_url + "/opds/v1.2/catalog";

    const auto state_path = paths.server_state_json();
    write_server_state_file(
        state_path, GetCurrentProcessId(), server_cfg.port,
        server_cfg.bind_host, lan_ip, lan_url, opds_url, linked_library_mode);
    struct StateFileGuard {
        std::filesystem::path p;
        ~StateFileGuard() {
            std::error_code rm_ec;
            std::filesystem::remove(p, rm_ec);
        }
    } state_guard{state_path};

    std::thread server_thread([&server]() { server.listen_after_bind(); });

    koma::tray::TrayHost tray({hInstance, lan_url, opds_url, paths.exe_path().wstring()});
    const int exit_code = tray.run();

    koma::set_thread_keep_awake(false);
    server.stop();
    if (server_thread.joinable()) server_thread.join();
    session_pool.close_all();
    scanner.stop_all_watchers();
    cover_manager.stop();
    reader_session.close();
    auth.close();
    db.close();
    return exit_code;
}
