#pragma once

namespace httplib {
class Server;
}

namespace koma {
class Database;
class LRUSessionPool;
}

namespace koma::server {

struct OpdsRouteContext {
    Database& db;
    LRUSessionPool& session_pool;
};

// Registers OPDS 1.2 + OPDS-PSE routes:
//   GET /opds
//   GET /opds/v1.2/catalog
//   GET /opds/v1.2/opensearch.xml
//   GET /opds/v1.2/all
//   GET /opds/v1.2/folders
//   GET /opds/v1.2/search
//   GET /opds/v1.2/books/{id}/page/{n}
void register_opds_routes(httplib::Server& server, OpdsRouteContext ctx);

} // namespace koma::server
