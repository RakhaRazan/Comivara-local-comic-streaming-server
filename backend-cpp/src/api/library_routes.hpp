#pragma once

namespace httplib {
class Server;
}

namespace koma {
class CoverManager;
class Database;
class LibraryScanner;
class PortablePaths;
class ReaderSession;
}

namespace koma::api {

struct LibraryRouteContext {
    Database& db;
    LibraryScanner& scanner;
    CoverManager& cover_manager;
    ReaderSession& reader_session;
    const PortablePaths& paths;
};

void register_library_routes(httplib::Server& server, LibraryRouteContext ctx);

} // namespace koma::api
