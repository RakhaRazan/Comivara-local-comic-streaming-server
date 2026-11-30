#include "server/opds_router.hpp"

#include <httplib.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <sstream>
#include <string>
#include <vector>

#include "db/database.hpp"
#include "formats/reader_session.hpp"
#include "utils/json_helpers.hpp"
#include "utils/string_utils.hpp"

namespace koma::server {

namespace {

constexpr const char* kOpdsNavMime = "application/atom+xml;profile=opds-catalog;kind=navigation;charset=utf-8";
constexpr const char* kOpdsAcqMime = "application/atom+xml;profile=opds-catalog;kind=acquisition;charset=utf-8";

std::string xml_escape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 16);
    for (char c : s) {
        switch (c) {
            case '&':  out += "&amp;"; break;
            case '<':  out += "&lt;"; break;
            case '>':  out += "&gt;"; break;
            case '"':  out += "&quot;"; break;
            case '\'': out += "&apos;"; break;
            default:   out.push_back(c); break;
        }
    }
    return out;
}

std::string url_encode(const std::string& s) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(s.size() * 3);
    for (unsigned char c : s) {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
            (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') {
            out.push_back(static_cast<char>(c));
        } else {
            out.push_back('%');
            out.push_back(kHex[(c >> 4) & 0x0F]);
            out.push_back(kHex[c & 0x0F]);
        }
    }
    return out;
}

std::string rfc3339_utc(int64_t unix_sec = 0) {
    std::time_t t = unix_sec > 0
                        ? static_cast<std::time_t>(unix_sec)
                        : std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
    std::tm tm_utc{};
    gmtime_s(&tm_utc, &t);
    char buf[32]{};
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02dZ",
                  tm_utc.tm_year + 1900, tm_utc.tm_mon + 1, tm_utc.tm_mday,
                  tm_utc.tm_hour, tm_utc.tm_min, tm_utc.tm_sec);
    return buf;
}

std::wstring resolve_effective_path(const ComicRecord& rec) {
    if (rec.is_offline_pinned && !rec.offline_path.empty()) {
        std::error_code ec;
        const std::wstring off_w = utf8_to_wide(rec.offline_path);
        if (std::filesystem::exists(off_w, ec)) {
            return off_w;
        }
    }
    return utf8_to_wide(rec.path);
}

void append_comic_entry(std::ostringstream& xml, const ComicRecord& c) {
    const std::string updated = rfc3339_utc(c.last_read_at > 0 ? c.last_read_at : c.added_at);
    const std::string author = c.author.empty() ? "Unknown" : c.author;
    const int page_count = c.page_count > 0 ? c.page_count : 0;

    xml << "  <entry>\n"
        << "    <id>urn:comivara:book:" << c.id << "</id>\n"
        << "    <title>" << xml_escape(c.title) << "</title>\n"
        << "    <updated>" << updated << "</updated>\n"
        << "    <author><name>" << xml_escape(author) << "</name></author>\n";
    if (!c.series.empty()) {
        xml << "    <summary type=\"text\">" << xml_escape(c.series) << "</summary>\n";
    }
    xml << "    <link rel=\"http://opds-spec.org/image\" href=\"/api/covers/" << c.id
        << "\" type=\"image/jpeg\"/>\n"
        << "    <link rel=\"http://opds-spec.org/image/thumbnail\" href=\"/api/covers/" << c.id
        << "\" type=\"image/jpeg\"/>\n"
        << "    <link rel=\"http://vaemendis.net/opds-pse/stream\" "
        << "href=\"/opds/v1.2/books/" << c.id << "/page/{pageNumber}\" "
        << "type=\"image/webp\" "
        << "pse:count=\"" << page_count << "\" "
        << "pse:lastRead=\"" << std::max(0, c.current_page) << "\"/>\n"
        << "  </entry>\n";
}

std::string build_acquisition_feed(const std::string& feed_id,
                                   const std::string& title,
                                   const std::string& self_href,
                                   const std::string& next_href,
                                   const std::string& prev_href,
                                   const std::vector<ComicRecord>& items) {
    const std::string now = rfc3339_utc();
    std::ostringstream xml;
    xml << "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
        << "<feed xmlns=\"http://www.w3.org/2005/Atom\" "
        << "xmlns:opds=\"http://opds-spec.org/2010/catalog\" "
        << "xmlns:pse=\"http://vaemendis.net/opds-pse/ns\">\n"
        << "  <id>" << xml_escape(feed_id) << "</id>\n"
        << "  <title>" << xml_escape(title) << "</title>\n"
        << "  <updated>" << now << "</updated>\n"
        << "  <author><name>Comivara</name></author>\n"
        << "  <link rel=\"self\" href=\"" << xml_escape(self_href)
        << "\" type=\"" << kOpdsAcqMime << "\"/>\n"
        << "  <link rel=\"start\" href=\"/opds/v1.2/catalog\" type=\"" << kOpdsNavMime << "\"/>\n"
        << "  <link rel=\"search\" href=\"/opds/v1.2/opensearch.xml\" type=\"application/opensearchdescription+xml\"/>\n";
    if (!prev_href.empty()) {
        xml << "  <link rel=\"previous\" href=\"" << xml_escape(prev_href)
            << "\" type=\"" << kOpdsAcqMime << "\"/>\n";
    }
    if (!next_href.empty()) {
        xml << "  <link rel=\"next\" href=\"" << xml_escape(next_href)
            << "\" type=\"" << kOpdsAcqMime << "\"/>\n";
    }
    for (const auto& c : items) {
        append_comic_entry(xml, c);
    }
    xml << "</feed>\n";
    return xml.str();
}

} // namespace

void register_opds_routes(httplib::Server& server, OpdsRouteContext ctx) {
    auto handle_catalog = [](const httplib::Request&, httplib::Response& res) {
        const std::string now = rfc3339_utc();
        std::ostringstream xml;
        xml << "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            << "<feed xmlns=\"http://www.w3.org/2005/Atom\" "
            << "xmlns:opds=\"http://opds-spec.org/2010/catalog\">\n"
            << "  <id>urn:comivara:catalog</id>\n"
            << "  <title>Comivara Library</title>\n"
            << "  <updated>" << now << "</updated>\n"
            << "  <author><name>Comivara</name></author>\n"
            << "  <link rel=\"self\" href=\"/opds/v1.2/catalog\" type=\"" << kOpdsNavMime << "\"/>\n"
            << "  <link rel=\"start\" href=\"/opds/v1.2/catalog\" type=\"" << kOpdsNavMime << "\"/>\n"
            << "  <link rel=\"search\" href=\"/opds/v1.2/opensearch.xml\" type=\"application/opensearchdescription+xml\"/>\n"
            << "  <entry>\n"
            << "    <id>urn:comivara:nav:all</id>\n"
            << "    <title>All Comics</title>\n"
            << "    <updated>" << now << "</updated>\n"
            << "    <content type=\"text\">Browse every comic in the library</content>\n"
            << "    <link rel=\"subsection\" href=\"/opds/v1.2/all\" type=\"" << kOpdsAcqMime << "\"/>\n"
            << "  </entry>\n"
            << "  <entry>\n"
            << "    <id>urn:comivara:nav:folders</id>\n"
            << "    <title>Folders</title>\n"
            << "    <updated>" << now << "</updated>\n"
            << "    <content type=\"text\">Browse library by folder</content>\n"
            << "    <link rel=\"subsection\" href=\"/opds/v1.2/folders\" type=\"" << kOpdsNavMime << "\"/>\n"
            << "  </entry>\n"
            << "</feed>\n";
        res.set_content(xml.str(), kOpdsNavMime);
    };

    server.Get("/opds", handle_catalog);
    server.Get("/opds/v1.2/catalog", handle_catalog);

    server.Get("/opds/v1.2/opensearch.xml", [](const httplib::Request&, httplib::Response& res) {
        static constexpr const char* kXml =
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            "<OpenSearchDescription xmlns=\"http://a9.com/-/spec/opensearch/1.1/\">\n"
            "  <ShortName>Comivara</ShortName>\n"
            "  <Description>Search Comivara comic library</Description>\n"
            "  <InputEncoding>UTF-8</InputEncoding>\n"
            "  <OutputEncoding>UTF-8</OutputEncoding>\n"
            "  <Url type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\" "
            "template=\"/opds/v1.2/search?q={searchTerms}\"/>\n"
            "</OpenSearchDescription>\n";
        res.set_content(kXml, "application/opensearchdescription+xml; charset=utf-8");
    });

    server.Get("/opds/v1.2/all", [ctx](const httplib::Request& req, httplib::Response& res) {
        const int page = std::max(1, api::query_int(req, "page", 1));
        const int limit = std::clamp(api::query_int(req, "limit", 50), 1, 200);
        const std::string folder = req.has_param("folder") ? req.get_param_value("folder") : "";

        LibraryQuery q;
        q.folder_prefix = folder;
        q.sort = "title_asc";
        q.offset = (page - 1) * limit;
        q.limit = limit;
        q.include_hidden = false;

        auto result = ctx.db.query_library(q);

        auto build_url = [&](int p) {
            std::string u = "/opds/v1.2/all?page=" + std::to_string(p) + "&limit=" + std::to_string(limit);
            if (!folder.empty()) u += "&folder=" + url_encode(folder);
            return u;
        };

        const std::string prev_href = page > 1 ? build_url(page - 1) : "";
        const std::string next_href = (static_cast<int64_t>(page) * limit < result.total_count) ? build_url(page + 1) : "";
        const std::string title = folder.empty() ? "All Comics" : ("Folder: " + folder);

        res.set_content(
            build_acquisition_feed("urn:comivara:all", title, build_url(page), next_href, prev_href, result.items),
            kOpdsAcqMime);
    });

    server.Get("/opds/v1.2/folders", [ctx](const httplib::Request& req, httplib::Response& res) {
        const std::string prefix = req.has_param("prefix") ? req.get_param_value("prefix") : "";
        const auto folders = ctx.db.get_library_folders(prefix, false);
        const std::string now = rfc3339_utc();

        std::ostringstream xml;
        xml << "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            << "<feed xmlns=\"http://www.w3.org/2005/Atom\" "
            << "xmlns:opds=\"http://opds-spec.org/2010/catalog\">\n"
            << "  <id>urn:comivara:folders</id>\n"
            << "  <title>Folders</title>\n"
            << "  <updated>" << now << "</updated>\n"
            << "  <author><name>Comivara</name></author>\n"
            << "  <link rel=\"self\" href=\"/opds/v1.2/folders\" type=\"" << kOpdsNavMime << "\"/>\n"
            << "  <link rel=\"start\" href=\"/opds/v1.2/catalog\" type=\"" << kOpdsNavMime << "\"/>\n";

        for (size_t i = 0; i < folders.size(); ++i) {
            const auto& f = folders[i];
            xml << "  <entry>\n"
                << "    <id>urn:comivara:folder:" << i << "</id>\n"
                << "    <title>" << xml_escape(f.name) << "</title>\n"
                << "    <updated>" << now << "</updated>\n"
                << "    <content type=\"text\">" << f.comic_count << " comics</content>\n"
                << "    <link rel=\"subsection\" href=\"/opds/v1.2/all?folder="
                << xml_escape(url_encode(f.path)) << "\" type=\"" << kOpdsAcqMime << "\"/>\n";
            if (f.preview_comic_id > 0) {
                xml << "    <link rel=\"http://opds-spec.org/image/thumbnail\" href=\"/api/covers/"
                    << f.preview_comic_id << "\" type=\"image/jpeg\"/>\n";
            }
            xml << "  </entry>\n";
        }
        xml << "</feed>\n";
        res.set_content(xml.str(), kOpdsNavMime);
    });

    server.Get("/opds/v1.2/search", [ctx](const httplib::Request& req, httplib::Response& res) {
        const std::string query = req.has_param("q") ? trim_ascii(req.get_param_value("q")) : "";
        const int page = std::max(1, api::query_int(req, "page", 1));
        const int limit = std::clamp(api::query_int(req, "limit", 50), 1, 200);

        LibraryQuery q;
        q.search = query;
        q.sort = "title_asc";
        q.offset = (page - 1) * limit;
        q.limit = limit;
        q.include_hidden = false;

        auto result = ctx.db.query_library(q);
        auto build_url = [&](int p) {
            return "/opds/v1.2/search?q=" + url_encode(query) + "&page=" + std::to_string(p) +
                   "&limit=" + std::to_string(limit);
        };
        const std::string prev_href = page > 1 ? build_url(page - 1) : "";
        const std::string next_href = (static_cast<int64_t>(page) * limit < result.total_count) ? build_url(page + 1) : "";

        res.set_content(
            build_acquisition_feed("urn:comivara:search", "Search: " + query,
                                   build_url(page), next_href, prev_href, result.items),
            kOpdsAcqMime);
    });

    // OPDS Page Streaming Extension (OPDS-PSE): 0-based page index
    server.Get(R"(/opds/v1.2/books/(\d+)/page/(\d+))", [ctx](const httplib::Request& req, httplib::Response& res) {
        int64_t comic_id = 0;
        int page_index = -1;
        if (!api::match_int64(req, 1, comic_id) || !api::match_int(req, 2, page_index)) {
            res.status = 400;
            res.set_content("Invalid book id or page number", "text/plain");
            return;
        }

        ComicRecord rec;
        if (!ctx.db.get_comic(comic_id, rec)) {
            res.status = 404;
            res.set_content("Comic not found", "text/plain");
            return;
        }

        int target_width = 0;
        if (req.has_param("width")) {
            target_width = std::clamp(api::query_int(req, "width", 0), 0, 4096);
        } else if (req.has_param("w")) {
            const std::string v = to_lower_ascii(trim_ascii(req.get_param_value("w")));
            if (v != "orig" && v != "original") {
                try { target_width = std::clamp(std::stoi(v), 0, 4096); } catch (...) {}
            }
        }

        const std::wstring effective_path = resolve_effective_path(rec);
        const int64_t mtime = LRUSessionPool::query_file_mtime(effective_path);
        const std::string etag = "\"cv-opds-" + std::to_string(comic_id) + "-" +
                                 std::to_string(mtime) + "-" +
                                 std::to_string(page_index) + "-" +
                                 std::to_string(target_width) + "\"";
        if (req.has_header("If-None-Match") && req.get_header_value("If-None-Match") == etag) {
            res.set_header("ETag", etag);
            res.set_header("Cache-Control", "private, max-age=3600");
            res.status = 304;
            return;
        }

        int64_t used_mtime = mtime;
        std::string err;
        auto rendered = ctx.session_pool.get_page(
            comic_id, effective_path, page_index, target_width, /*auto_crop=*/false, /*prefer_webp=*/false, used_mtime, err);
        if (!rendered.valid()) {
            res.status = 404;
            res.set_content(err.empty() ? "Page unavailable" : err, "text/plain");
            return;
        }

        res.set_header("ETag", etag);
        res.set_header("Cache-Control", "private, max-age=3600");
        res.set_content(
            reinterpret_cast<const char*>(rendered.data.data()),
            rendered.data.size(),
            rendered.mime_type);
    });
}

} // namespace koma::server
