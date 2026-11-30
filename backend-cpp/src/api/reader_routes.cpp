#include "api/reader_routes.hpp"

#include <shellapi.h>

#include <algorithm>
#include <filesystem>
#include <string>
#include <vector>

#include <httplib.h>
#include <nlohmann/json.hpp>

#include "covers/cover_manager.hpp"
#include "db/database.hpp"
#include "formats/reader_session.hpp"
#include "portable_paths.hpp"
#include "utils/json_helpers.hpp"
#include "utils/natural_sort.hpp"
#include "utils/string_utils.hpp"
#include "utils/win_system.hpp"
#include "watcher/library_scanner.hpp"

namespace koma::api {

StartupLaunch parse_startup_args(PWSTR lpCmdLine) {
    StartupLaunch result;
    if (!lpCmdLine || lpCmdLine[0] == L'\0') return result;

    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(lpCmdLine, &argc);
    if (!argv || argc <= 0) {
        if (argv) LocalFree(argv);
        return result;
    }

    std::wstring candidate;
    for (int i = 0; i < argc; ++i) {
        if (!argv[i] || argv[i][0] == L'\0') continue;
        std::wstring arg = argv[i];
        if (arg == L"--page" || arg == L"-p") {
            if (i + 1 < argc && argv[i + 1]) {
                try { result.page = std::stoi(argv[++i]); } catch (...) {}
            }
        } else if (arg.rfind(L"--page=", 0) == 0) {
            try { result.page = std::stoi(arg.substr(7)); } catch (...) {}
        } else if (arg[0] != L'-' && candidate.empty()) {
            candidate = arg;
        }
    }
    LocalFree(argv);

    if (candidate.empty()) return result;

    std::error_code ec;
    std::filesystem::path p(candidate);
    if (std::filesystem::exists(p, ec)) {
        p = std::filesystem::weakly_canonical(p, ec);
    }
    result.file_path = wide_to_utf8(p.wstring());
    return result;
}

void register_reader_routes(httplib::Server& server, ReaderRouteContext ctx) {
    // ---- Cached Lightweight Health Endpoint (<0.2ms, zero per-request SQLite queries) ----
    nlohmann::json health_snapshot{
        {"status", ctx.db_ok ? "ok" : "degraded"},
        {"server", "Comivara"},
        {"version", "1.1.0"},
        {"portable_root", ctx.paths.exe_dir_utf8()},
        {"db_path", ctx.effective_db_path.empty() ? ctx.paths.library_db_utf8() : ctx.effective_db_path},
        {"db_open", ctx.db.is_open()},
        {"linked_library_mode", ctx.linked_library_mode},
        {"fts5", ctx.db_ok ? ctx.db.verify_fts5_available() : false}
    };
    if (!ctx.db_ok) {
        health_snapshot["db_error"] = ctx.db.last_error();
    }
    const std::string cached_health_json = health_snapshot.dump();

    server.Get("/api/health", [cached_health_json](const httplib::Request&, httplib::Response& res) {
        res.status = 200;
        res.set_header("Cache-Control", "no-store");
        res.set_content(cached_health_json, "application/json; charset=utf-8");
    });

    server.Get("/api/settings", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        send_json(res, ctx.settings.get());
    }));

    auto handle_settings_update = guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        nlohmann::json patch;
        if (!parse_json_object(req, patch, res)) return;
        const auto prev = ctx.settings.get();
        const std::string prev_mode = prev.value("cover_mode", "persistent_pack");
        auto updated = ctx.settings.update(patch);
        const std::string new_mode = updated.value("cover_mode", "persistent_pack");

        // Clean revert: switching from persistent_pack back to ram_only purges covers.pack
        if (prev_mode == "persistent_pack" && new_mode == "ram_only") {
            ctx.cover_manager.purge_pack();
        }
        send_json(res, updated);
    });
    server.Post("/api/settings", handle_settings_update);
    server.Put("/api/settings", handle_settings_update);
    server.Patch("/api/settings", handle_settings_update);

    server.Get("/api/startup-file", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(ctx.startup_mutex);
        ComicRecord rec;
        const bool in_db = !ctx.startup.file_path.empty() && ctx.db_ok &&
                           ctx.db.get_comic_by_path(ctx.startup.file_path, rec);
        const int page = ctx.startup.page > 0 ? ctx.startup.page : (in_db ? rec.current_page : 0);
        send_json(res, {
            {"path", ctx.startup.file_path},
            {"has_file", !ctx.startup.file_path.empty()},
            {"page", page},
            {"comic_id", in_db ? rec.id : 0},
            {"title", in_db ? rec.title : ""}
        });
    }));

    server.Delete("/api/startup-file", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        std::lock_guard<std::mutex> lock(ctx.startup_mutex);
        ctx.startup.file_path.clear();
        ctx.startup.page = 0;
        send_json(res, {{"cleared", true}});
    }));

    // ---- 2-Mode Cover Thumbnail Endpoints ----
    server.Get(R"(/api/covers/(\d+))", guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        int64_t comic_id = 0;
        if (!match_int64(req, 1, comic_id)) {
            send_error(res, "Invalid comic id", 400);
            return;
        }
        const std::string if_none_match =
            req.has_header("If-None-Match") ? req.get_header_value("If-None-Match") : std::string{};
        auto cover = ctx.cover_manager.get_cover(comic_id, if_none_match);
        if (cover.not_modified) {
            res.set_header("ETag", cover.etag);
            res.set_header("Cache-Control", "public, max-age=604800, immutable");
            res.status = 304;
            return;
        }
        if (cover.cancelled) {
            res.set_header("Retry-After", "1");
            res.set_header("Cache-Control", "no-store");
            send_error(res, "Cover extraction busy, retry shortly", 503);
            return;
        }
        if (!cover.found || cover.data.empty()) {
            res.set_header("Cache-Control", "no-store");
            send_error(res, "Cover unavailable", 404);
            return;
        }
        if (!cover.etag.empty()) {
            res.set_header("ETag", cover.etag);
        }
        res.set_header("X-Cover-Source", cover.source);
        res.set_header("Cache-Control", "public, max-age=604800, immutable");
        res.set_content(
            reinterpret_cast<const char*>(cover.data.data()),
            cover.data.size(),
            cover.mime_type);
    }));

    server.Post("/api/covers/cancel", guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        nlohmann::json body;
        if (!parse_json_body(req, body, res)) return;
        std::vector<int64_t> ids;
        if (body.is_object() && body.contains("ids") && body["ids"].is_array()) {
            for (const auto& v : body["ids"]) {
                if (v.is_number_integer()) ids.push_back(v.get<int64_t>());
            }
        } else if (body.is_array()) {
            for (const auto& v : body) {
                if (v.is_number_integer()) ids.push_back(v.get<int64_t>());
            }
        }
        ctx.cover_manager.cancel_ids(ids);
        send_json(res, {{"cancelled", ids.size()}});
    }));

    server.Post("/api/covers/viewport", guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        nlohmann::json body;
        if (!parse_json_body(req, body, res)) return;
        std::vector<int64_t> ids;
        if (body.is_object() && body.contains("visible_ids") && body["visible_ids"].is_array()) {
            ids.reserve(body["visible_ids"].size());
            for (const auto& v : body["visible_ids"]) {
                if (v.is_number_integer()) ids.push_back(v.get<int64_t>());
            }
        } else if (body.is_array()) {
            ids.reserve(body.size());
            for (const auto& v : body) {
                if (v.is_number_integer()) ids.push_back(v.get<int64_t>());
            }
        }
        ctx.cover_manager.set_active_viewport(ids);
        send_json(res, {{"active_count", ids.size()}});
    }));

    server.Post("/api/covers/pack/build", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        const bool started = ctx.cover_manager.start_pack_build();
        auto st = ctx.cover_manager.get_pack_status();
        send_json(res, {
            {"started", started},
            {"building", st.building},
            {"total", st.total},
            {"processed", st.processed},
            {"succeeded", st.succeeded},
            {"failed", st.failed},
            {"pack_size_bytes", st.pack_size_bytes}
        }, started ? 202 : 200);
    }));

    server.Get("/api/covers/pack/status", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        auto st = ctx.cover_manager.get_pack_status();
        send_json(res, {
            {"building", st.building},
            {"total", st.total},
            {"processed", st.processed},
            {"succeeded", st.succeeded},
            {"failed", st.failed},
            {"pack_size_bytes", st.pack_size_bytes}
        });
    }));

    server.Post("/api/covers/pack/purge", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        const bool ok = ctx.cover_manager.purge_pack();
        send_json(res, {{"purged", ok}});
    }));

    server.Post("/api/covers/pack/rebuild", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        const bool started = ctx.cover_manager.rebuild_pack();
        auto st = ctx.cover_manager.get_pack_status();
        send_json(res, {
            {"rebuilt", true},
            {"started", started},
            {"building", st.building},
            {"total", st.total},
            {"processed", st.processed},
            {"succeeded", st.succeeded},
            {"failed", st.failed},
            {"pack_size_bytes", st.pack_size_bytes}
        }, started ? 202 : 200);
    }));

    // ---- Reader Session Endpoints ----
    server.Post("/api/reader/open", guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        nlohmann::json body;
        if (!parse_json_body(req, body, res)) return;
        std::string utf8_path;
        int64_t comic_id = 0;

        if (body.is_object() && body.contains("comic_id") && body["comic_id"].is_number_integer()) {
            comic_id = body["comic_id"].get<int64_t>();
            ComicRecord rec;
            if (ctx.db.get_comic(comic_id, rec)) {
                utf8_path = rec.path;
                // Transparently serve from local offline_cache if pinned and available
                if (rec.is_offline_pinned && !rec.offline_path.empty()) {
                    std::error_code of_ec;
                    if (std::filesystem::exists(utf8_to_wide(rec.offline_path), of_ec)) {
                        utf8_path = rec.offline_path;
                    }
                }
            }
        }

        if (utf8_path.empty() && body.is_object() && body.contains("path") && body["path"].is_string()) {
            utf8_path = body["path"].get<std::string>();
            ComicRecord rec;
            if (ctx.db.get_comic_by_path(utf8_path, rec) && rec.is_offline_pinned && !rec.offline_path.empty()) {
                std::error_code of_ec;
                if (!std::filesystem::exists(utf8_to_wide(utf8_path), of_ec) &&
                    std::filesystem::exists(utf8_to_wide(rec.offline_path), of_ec)) {
                    utf8_path = rec.offline_path;
                }
            }
        }

        if (utf8_path.empty()) {
            send_error(res, "Missing 'path' or valid 'comic_id'", 400);
            return;
        }

        const std::wstring wide_path = utf8_to_wide(utf8_path);
        if (!ctx.reader_session.open(wide_path)) {
            send_json(res, {{"error", ctx.reader_session.last_error()}, {"path", utf8_path}}, 422);
            return;
        }

        if (comic_id > 0) {
            ctx.db.update_comic_progress(comic_id, -1, ctx.reader_session.page_count(), "", -1);
        }

        send_json(res, {
            {"session_id", ctx.reader_session.session_id()},
            {"path", utf8_path},
            {"format", format_to_string(ctx.reader_session.format())},
            {"page_count", ctx.reader_session.page_count()},
            {"file_size", ctx.reader_session.file_size()}
        });
    }));

    // ---- Stateless Multi-Client Per-Book Streaming Endpoints ----
    auto parse_target_width = [](const httplib::Request& req, int default_w) -> int {
        if (req.has_param("w")) {
            const std::string v = to_lower_ascii(trim_ascii(req.get_param_value("w")));
            if (v == "orig" || v == "original" || v == "unscaled" || v == "0") return 0;
            try {
                const int parsed = std::stoi(v);
                return parsed <= 0 ? 0 : std::clamp(parsed, 160, 4096);
            } catch (...) {
                return default_w;
            }
        }
        if (req.has_param("max_width")) {
            const int parsed = query_int(req, "max_width", default_w);
            return parsed <= 0 ? 0 : std::clamp(parsed, 160, 4096);
        }
        if (req.has_param("width")) {
            const int parsed = query_int(req, "width", default_w);
            return parsed <= 0 ? 0 : std::clamp(parsed, 160, 4096);
        }
        if (req.has_param("target_width")) {
            const int parsed = query_int(req, "target_width", default_w);
            return parsed <= 0 ? 0 : std::clamp(parsed, 160, 4096);
        }
        return default_w;
    };

    auto resolve_comic_path = [](const ComicRecord& rec) -> std::wstring {
        if (rec.is_offline_pinned && !rec.offline_path.empty()) {
            std::error_code ec;
            const std::wstring off_w = utf8_to_wide(rec.offline_path);
            if (std::filesystem::exists(off_w, ec)) {
                return off_w;
            }
        }
        return utf8_to_wide(rec.path);
    };

    auto serve_pooled_book_page = [ctx, parse_target_width, resolve_comic_path](
                                      int64_t comic_id,
                                      int page_index,
                                      const httplib::Request& req,
                                      httplib::Response& res) {
        ComicRecord rec;
        if (!ctx.db.get_comic(comic_id, rec)) {
            send_error(res, "Comic not found", 404);
            return;
        }
        const std::wstring effective_path = resolve_comic_path(rec);
        int target_width = parse_target_width(req, 0);
        const bool auto_crop = query_bool(req, "auto_crop", false);

        bool prefer_webp = false;
        if (req.has_param("fmt")) {
            const std::string fmt = to_lower_ascii(trim_ascii(req.get_param_value("fmt")));
            if (fmt == "webp") {
                prefer_webp = true;
            } else if (fmt == "orig" || fmt == "original" || fmt == "unscaled") {
                prefer_webp = false;
                target_width = 0;
            } else {
                prefer_webp = false;
            }
        } else if ((target_width > 0 || to_lower_ascii(rec.format) == "pdf") && req.has_header("Accept")) {
            const std::string accept = to_lower_ascii(req.get_header_value("Accept"));
            prefer_webp = (accept.find("image/webp") != std::string::npos);
        }

        const int64_t mtime = LRUSessionPool::query_file_mtime(effective_path);
        const std::string quality_token = (target_width <= 0) ? "orig" : std::to_string(target_width);
        const std::string etag = "\"cv-" + std::to_string(comic_id) + "-" +
                                 std::to_string(mtime) + "-" +
                                 std::to_string(page_index) + "-" +
                                 quality_token + "-" +
                                 (auto_crop ? "1" : "0") + "-" +
                                 (prefer_webp ? "webp" : "jpeg") + "\"";

        if (req.has_header("If-None-Match") &&
            req.get_header_value("If-None-Match").find(etag) != std::string::npos) {
            res.set_header("ETag", etag);
            res.set_header("Cache-Control", "private, max-age=604800, immutable");
            res.status = 304;
            return;
        }

        int64_t used_mtime = mtime;
        std::string err;
        auto rendered = ctx.session_pool.get_page(
            comic_id, effective_path, page_index, target_width, auto_crop, prefer_webp, used_mtime, err);
        if (!rendered.valid()) {
            send_error(res, err.empty() ? "Failed to render requested page" : err, 404);
            return;
        }

        res.set_header("ETag", etag);
        res.set_header("Cache-Control", "private, max-age=604800, immutable");
        res.set_header("X-Book-Id", std::to_string(comic_id));
        res.set_header("X-Page-Index", std::to_string(rendered.page_index));
        res.set_header("X-Page-Width", std::to_string(rendered.width));
        res.set_header("X-Page-Height", std::to_string(rendered.height));
        res.set_header("X-Original-Width", std::to_string(rendered.original_width));
        res.set_header("X-Original-Height", std::to_string(rendered.original_height));
        res.set_content(
            reinterpret_cast<const char*>(rendered.data.data()),
            rendered.data.size(),
            rendered.mime_type);
    };

    server.Get(R"(/api/books/(\d+)/meta)", guarded([ctx, resolve_comic_path](const httplib::Request& req, httplib::Response& res) {
        int64_t comic_id = 0;
        if (!match_int64(req, 1, comic_id)) {
            send_error(res, "Invalid comic id", 400);
            return;
        }
        ComicRecord rec;
        if (!ctx.db.get_comic(comic_id, rec)) {
            send_error(res, "Comic not found", 404);
            return;
        }
        int page_count = rec.page_count;
        if (page_count <= 0) {
            int64_t mtime = 0;
            std::string err;
            auto reader = ctx.session_pool.acquire(comic_id, resolve_comic_path(rec), mtime, err);
            if (reader && reader->is_open()) {
                page_count = reader->page_count();
                if (page_count > 0) {
                    ctx.db.update_comic_progress(comic_id, -1, page_count, "", -1);
                }
            }
        }
        send_json(res, {
            {"id", rec.id},
            {"title", rec.title},
            {"page_count", page_count},
            {"current_page", rec.current_page},
            {"status", rec.status},
            {"reading_mode", rec.reading_mode},
            {"reading_dir", rec.reading_dir},
            {"fit_mode", rec.fit_mode},
            {"format", rec.format},
            {"series", rec.series},
            {"author", rec.author},
            {"is_favorite", rec.is_favorite}
        });
    }));

    server.Get(R"(/api/books/(\d+)/pages/(\d+))", guarded([serve_pooled_book_page](const httplib::Request& req, httplib::Response& res) {
        int64_t comic_id = 0;
        int page_index = -1;
        if (!match_int64(req, 1, comic_id) || !match_int(req, 2, page_index)) {
            send_error(res, "Invalid book id or page index", 400);
            return;
        }
        serve_pooled_book_page(comic_id, page_index, req, res);
    }));

    server.Get(R"(/api/reader/page/(\d+))", guarded([ctx, parse_target_width, serve_pooled_book_page](const httplib::Request& req, httplib::Response& res) {
        int page_index = -1;
        if (!match_int(req, 1, page_index)) {
            send_error(res, "Invalid page index", 400);
            return;
        }

        // Stateless multi-client path when ?book_id={id} is provided
        if (req.has_param("book_id")) {
            const int64_t book_id = query_int64(req, "book_id", 0);
            if (book_id <= 0) {
                send_error(res, "Invalid book_id", 400);
                return;
            }
            serve_pooled_book_page(book_id, page_index, req, res);
            return;
        }

        if (!ctx.reader_session.is_open()) {
            send_error(res, "No active reader session", 404);
            return;
        }

        int target_width = parse_target_width(req, 0);
        const bool auto_crop = query_bool(req, "auto_crop", false);

        bool prefer_webp = false;
        if (req.has_param("fmt")) {
            const std::string fmt = to_lower_ascii(trim_ascii(req.get_param_value("fmt")));
            if (fmt == "webp") {
                prefer_webp = true;
            } else if (fmt == "orig" || fmt == "original" || fmt == "unscaled") {
                prefer_webp = false;
                target_width = 0;
            }
        } else if ((target_width > 0 || ctx.reader_session.format() == ComicFormat::Pdf) && req.has_header("Accept")) {
            const std::string accept = to_lower_ascii(req.get_header_value("Accept"));
            prefer_webp = (accept.find("image/webp") != std::string::npos);
        }

        auto rendered = ctx.reader_session.get_page(page_index, target_width, auto_crop, prefer_webp);
        if (!rendered.valid()) {
            send_error(res, "Failed to render requested page", 404);
            return;
        }

        res.set_header("X-Page-Index", std::to_string(rendered.page_index));
        res.set_header("X-Page-Width", std::to_string(rendered.width));
        res.set_header("X-Page-Height", std::to_string(rendered.height));
        res.set_header("X-Original-Width", std::to_string(rendered.original_width));
        res.set_header("X-Original-Height", std::to_string(rendered.original_height));
        res.set_header("Cache-Control", "no-store");
        res.set_content(
            reinterpret_cast<const char*>(rendered.data.data()),
            rendered.data.size(),
            rendered.mime_type);
    }));

    server.Post("/api/reader/close", guarded([ctx](const httplib::Request&, httplib::Response& res) {
        ctx.reader_session.close();
        send_json(res, {{"closed", true}});
    }));

    // ---- Adjacent Volume Lookup (Natural Sort within Folder or Shelf) ----
    server.Get(R"(/api/comics/(\d+)/adjacent)", guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        int64_t comic_id = 0;
        if (!match_int64(req, 1, comic_id)) {
            send_error(res, "Invalid comic id", 400);
            return;
        }
        ComicRecord target;
        if (!ctx.db.get_comic(comic_id, target)) {
            send_error(res, "Comic not found", 404);
            return;
        }

        const int64_t shelf_id = query_int64(req, "shelf_id", 0);

        std::vector<ComicRecord> candidates;
        if (shelf_id > 0) {
            candidates = ctx.db.get_adjacent_candidates(shelf_id, "");
        } else {
            const std::filesystem::path target_parent =
                std::filesystem::path(utf8_to_wide(target.path)).parent_path().lexically_normal();
            const std::wstring target_parent_lower = to_lower_wide(target_parent.wstring());
            const std::string parent_utf8 = wide_to_utf8(target_parent.wstring());

            auto raw = ctx.db.get_adjacent_candidates(0, parent_utf8);
            candidates.reserve(raw.size());
            for (auto& c : raw) {
                const std::filesystem::path p =
                    std::filesystem::path(utf8_to_wide(c.path)).parent_path().lexically_normal();
                if (to_lower_wide(p.wstring()) == target_parent_lower) {
                    candidates.push_back(std::move(c));
                }
            }
        }

        std::sort(candidates.begin(), candidates.end(), [](const ComicRecord& a, const ComicRecord& b) {
            if (natural_less(a.title, b.title)) return true;
            if (natural_less(b.title, a.title)) return false;
            if (natural_less(a.path, b.path)) return true;
            if (natural_less(b.path, a.path)) return false;
            return a.id < b.id;
        });

        int64_t prev_id = 0;
        int64_t next_id = 0;
        nlohmann::json prev_json = nullptr;
        nlohmann::json next_json = nullptr;

        for (size_t i = 0; i < candidates.size(); ++i) {
            if (candidates[i].id == comic_id) {
                if (i > 0) {
                    prev_id = candidates[i - 1].id;
                    prev_json = {
                        {"id", candidates[i - 1].id},
                        {"title", candidates[i - 1].title},
                        {"path", candidates[i - 1].path},
                        {"current_page", candidates[i - 1].current_page},
                        {"page_count", candidates[i - 1].page_count}
                    };
                }
                if (i + 1 < candidates.size()) {
                    next_id = candidates[i + 1].id;
                    next_json = {
                        {"id", candidates[i + 1].id},
                        {"title", candidates[i + 1].title},
                        {"path", candidates[i + 1].path},
                        {"current_page", candidates[i + 1].current_page},
                        {"page_count", candidates[i + 1].page_count}
                    };
                }
                break;
            }
        }

        send_json(res, {
            {"comic_id", comic_id},
            {"shelf_id", shelf_id},
            {"prev_id", prev_id > 0 ? nlohmann::json(prev_id) : nlohmann::json(nullptr)},
            {"next_id", next_id > 0 ? nlohmann::json(next_id) : nlohmann::json(nullptr)},
            {"prev", prev_json},
            {"next", next_json}
        });
    }));

    // ---- Per-User HKCU File Type Association (Zero UAC Required) ----
    server.Post("/api/system/register-file-types", guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        bool include_pdf = false;
        if (!req.body.empty()) {
            try {
                auto body = nlohmann::json::parse(req.body);
                if (body.is_object() && body.contains("include_pdf") && body["include_pdf"].is_boolean()) {
                    include_pdf = body["include_pdf"].get<bool>();
                }
            } catch (...) {}
        }

        const std::wstring exe_w = ctx.paths.exe_path().wstring();
        std::vector<std::string> registered_exts;
        std::string err;
        if (!register_file_type_associations(exe_w, include_pdf, registered_exts, err)) {
            send_error(res, err, 500);
            return;
        }

        send_json(res, {
            {"registered", true},
            {"exe_path", wide_to_utf8(exe_w)},
            {"extensions", registered_exts},
            {"include_pdf", include_pdf}
        });
    }));

    // ---- Win32 Keep Screen Active ----
    server.Post("/api/system/keep-awake", guarded([ctx](const httplib::Request& req, httplib::Response& res) {
        nlohmann::json body;
        if (!parse_json_object(req, body, res)) return;
        if (!body.contains("active") || !body["active"].is_boolean()) {
            send_error(res, "Missing boolean 'active' field", 400);
            return;
        }
        const bool active = body["active"].get<bool>();
        const bool applied = ctx.set_keep_awake ? ctx.set_keep_awake(active) : set_thread_keep_awake(active);
        send_json(res, {{"active", active}, {"applied", applied}});
    }));
}

} // namespace koma::api
