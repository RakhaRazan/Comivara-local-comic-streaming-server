#include "server/auth.hpp"

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <bcrypt.h>

#include <sqlite3.h>
#include <httplib.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cctype>
#include <vector>

#include "utils/json_helpers.hpp"
#include "utils/string_utils.hpp"

namespace koma::server {

namespace {

int64_t unix_now() {
    return std::chrono::duration_cast<std::chrono::seconds>(
               std::chrono::system_clock::now().time_since_epoch())
        .count();
}

std::string bytes_to_hex(const uint8_t* data, size_t len) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(len * 2);
    for (size_t i = 0; i < len; ++i) {
        out.push_back(kHex[(data[i] >> 4) & 0x0F]);
        out.push_back(kHex[data[i] & 0x0F]);
    }
    return out;
}

bool hex_to_bytes(const std::string& hex, std::vector<uint8_t>& out) {
    if (hex.size() % 2 != 0) return false;
    out.resize(hex.size() / 2);
    auto nib = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    for (size_t i = 0; i < out.size(); ++i) {
        int hi = nib(hex[i * 2]);
        int lo = nib(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    return true;
}

std::string col_text(sqlite3_stmt* stmt, int idx) {
    const unsigned char* p = sqlite3_column_text(stmt, idx);
    return p ? reinterpret_cast<const char*>(p) : "";
}

} // namespace

AuthManager::~AuthManager() {
    close();
}

bool AuthManager::open(const std::filesystem::path& db_path, bool auth_enabled) {
    std::lock_guard<std::mutex> lock(mutex_);
    auth_enabled_ = auth_enabled;
    if (db_) {
        sqlite3_close(db_);
        db_ = nullptr;
    }

    std::error_code ec;
    if (db_path.has_parent_path()) {
        std::filesystem::create_directories(db_path.parent_path(), ec);
    }

    const std::string utf8_path = wide_to_utf8(db_path.wstring());
    int rc = sqlite3_open_v2(
        utf8_path.c_str(),
        &db_,
        SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
        nullptr);
    if (rc != SQLITE_OK) {
        last_error_ = db_ ? sqlite3_errmsg(db_) : "Failed to open server.db";
        if (db_) {
            sqlite3_close(db_);
            db_ = nullptr;
        }
        return false;
    }

    sqlite3_busy_timeout(db_, 5000);
    sqlite3_exec(db_, "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;", nullptr, nullptr, nullptr);

    if (!init_schema_locked()) {
        return false;
    }
    prune_expired_sessions_locked();
    return true;
}

void AuthManager::close() {
    std::lock_guard<std::mutex> lock(mutex_);
    if (db_) {
        sqlite3_close(db_);
        db_ = nullptr;
    }
}

bool AuthManager::is_open() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return db_ != nullptr;
}

bool AuthManager::hasRegisteredUser() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return has_registered_user_locked();
}

std::string AuthManager::last_error() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return last_error_;
}

bool AuthManager::init_schema_locked() {
    static constexpr const char* kSql = R"SQL(
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'admin',
            created_at INTEGER NOT NULL,
            clue_question TEXT NOT NULL DEFAULT '',
            clue_answer_hash TEXT NOT NULL DEFAULT '',
            clue_answer_salt TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            username TEXT NOT NULL,
            role TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    )SQL";
    char* errmsg = nullptr;
    int rc = sqlite3_exec(db_, kSql, nullptr, nullptr, &errmsg);
    if (rc != SQLITE_OK) {
        last_error_ = errmsg ? errmsg : "Failed to initialize server.db schema";
        if (errmsg) sqlite3_free(errmsg);
        return false;
    }

    // Idempotent ALTER TABLE migration for existing users tables missing clue columns
    bool has_clue_question = false;
    bool has_clue_answer_hash = false;
    bool has_clue_answer_salt = false;
    sqlite3_stmt* info_stmt = nullptr;
    if (sqlite3_prepare_v2(db_, "PRAGMA table_info(users);", -1, &info_stmt, nullptr) == SQLITE_OK) {
        while (sqlite3_step(info_stmt) == SQLITE_ROW) {
            const std::string col = col_text(info_stmt, 1);
            if (col == "clue_question") has_clue_question = true;
            else if (col == "clue_answer_hash") has_clue_answer_hash = true;
            else if (col == "clue_answer_salt") has_clue_answer_salt = true;
        }
        sqlite3_finalize(info_stmt);
    }

    auto add_column = [&](const char* sql) -> bool {
        char* err = nullptr;
        const int r = sqlite3_exec(db_, sql, nullptr, nullptr, &err);
        if (r != SQLITE_OK) {
            last_error_ = err ? err : "Failed to migrate users table";
            if (err) sqlite3_free(err);
            return false;
        }
        return true;
    };

    if (!has_clue_question &&
        !add_column("ALTER TABLE users ADD COLUMN clue_question TEXT NOT NULL DEFAULT '';")) {
        return false;
    }
    if (!has_clue_answer_hash &&
        !add_column("ALTER TABLE users ADD COLUMN clue_answer_hash TEXT NOT NULL DEFAULT '';")) {
        return false;
    }
    if (!has_clue_answer_salt &&
        !add_column("ALTER TABLE users ADD COLUMN clue_answer_salt TEXT NOT NULL DEFAULT '';")) {
        return false;
    }
    return true;
}

bool AuthManager::has_registered_user_locked() const {
    if (!db_) return false;
    sqlite3_stmt* stmt = nullptr;
    const char* sql =
        "SELECT 1 FROM users "
        "WHERE LENGTH(TRIM(password_hash)) > 0 AND LENGTH(TRIM(clue_question)) > 0 "
        "LIMIT 1;";
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK) {
        return false;
    }
    const bool exists = (sqlite3_step(stmt) == SQLITE_ROW);
    sqlite3_finalize(stmt);
    return exists;
}

void AuthManager::prune_expired_sessions_locked() {
    if (!db_) return;
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, "DELETE FROM sessions WHERE expires_at < ?1;", -1, &stmt, nullptr) == SQLITE_OK) {
        sqlite3_bind_int64(stmt, 1, unix_now());
        sqlite3_step(stmt);
        sqlite3_finalize(stmt);
    }
}

bool AuthManager::verify_credentials(const std::string& username, const std::string& password, AuthUser& out) {
    if (username.empty() || password.empty()) return false;

    int64_t user_id = 0;
    std::string stored_hash;
    std::string stored_salt;
    std::string role;
    std::string clue_question;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (!db_) return false;
        sqlite3_stmt* stmt = nullptr;
        const char* sql = "SELECT id, password_hash, salt, role, clue_question FROM users WHERE username = ?1;";
        if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK) return false;
        sqlite3_bind_text(stmt, 1, username.c_str(), -1, SQLITE_TRANSIENT);
        bool found = false;
        if (sqlite3_step(stmt) == SQLITE_ROW) {
            user_id = sqlite3_column_int64(stmt, 0);
            stored_hash = col_text(stmt, 1);
            stored_salt = col_text(stmt, 2);
            role = col_text(stmt, 3);
            clue_question = col_text(stmt, 4);
            found = true;
        }
        sqlite3_finalize(stmt);
        if (!found) return false;
    }

    std::string computed_hash;
    if (!pbkdf2_sha256_hex(password, stored_salt, computed_hash)) {
        return false;
    }
    if (!constant_time_equals(stored_hash, computed_hash)) {
        return false;
    }

    out.id = user_id;
    out.username = username;
    out.role = role;
    out.clue_question = clue_question;
    return true;
}

std::string AuthManager::create_session(const AuthUser& user) {
    const std::string token = generate_random_hex(32);
    const int64_t now = unix_now();
    const int64_t expires = now + kSessionTtlSeconds;

    std::lock_guard<std::mutex> lock(mutex_);
    if (!db_) return {};
    sqlite3_stmt* stmt = nullptr;
    const char* sql =
        "INSERT INTO sessions (token, user_id, username, role, expires_at, created_at) "
        "VALUES (?1, ?2, ?3, ?4, ?5, ?6);";
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK) return {};
    sqlite3_bind_text(stmt, 1, token.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_int64(stmt, 2, user.id);
    sqlite3_bind_text(stmt, 3, user.username.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(stmt, 4, user.role.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_int64(stmt, 5, expires);
    sqlite3_bind_int64(stmt, 6, now);
    int rc = sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    return (rc == SQLITE_DONE) ? token : std::string{};
}

bool AuthManager::validate_session_token(const std::string& token, AuthUser& out) {
    if (token.size() < 32) return false;
    std::lock_guard<std::mutex> lock(mutex_);
    if (!db_) return false;
    sqlite3_stmt* stmt = nullptr;
    const char* sql =
        "SELECT s.user_id, u.username, u.role, u.clue_question, s.expires_at "
        "FROM sessions s "
        "JOIN users u ON u.id = s.user_id "
        "WHERE s.token = ?1;";
    if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) != SQLITE_OK) return false;
    sqlite3_bind_text(stmt, 1, token.c_str(), -1, SQLITE_TRANSIENT);
    bool valid = false;
    if (sqlite3_step(stmt) == SQLITE_ROW) {
        const int64_t exp = sqlite3_column_int64(stmt, 4);
        if (exp >= unix_now()) {
            out.id = sqlite3_column_int64(stmt, 0);
            out.username = col_text(stmt, 1);
            out.role = col_text(stmt, 2);
            out.clue_question = col_text(stmt, 3);
            valid = true;
        }
    }
    sqlite3_finalize(stmt);
    return valid;
}

void AuthManager::revoke_session(const std::string& token) {
    if (token.empty()) return;
    std::lock_guard<std::mutex> lock(mutex_);
    if (!db_) return;
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, "DELETE FROM sessions WHERE token = ?1;", -1, &stmt, nullptr) == SQLITE_OK) {
        sqlite3_bind_text(stmt, 1, token.c_str(), -1, SQLITE_TRANSIENT);
        sqlite3_step(stmt);
        sqlite3_finalize(stmt);
    }
}

void AuthManager::revoke_user_sessions(int64_t user_id) {
    if (user_id <= 0) return;
    std::lock_guard<std::mutex> lock(mutex_);
    if (!db_) return;
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db_, "DELETE FROM sessions WHERE user_id = ?1;", -1, &stmt, nullptr) == SQLITE_OK) {
        sqlite3_bind_int64(stmt, 1, user_id);
        sqlite3_step(stmt);
        sqlite3_finalize(stmt);
    }
}

bool AuthManager::check_rate_limit(const std::string& bucket, const std::string& ip) {
    const std::string key = bucket + "|" + (ip.empty() ? "unknown" : ip);
    const int64_t now = unix_now();
    const int64_t cutoff = now - kRateLimitWindowSeconds;

    std::lock_guard<std::mutex> lock(rate_limit_mutex_);
    auto& dq = rate_limit_buckets_[key];
    while (!dq.empty() && dq.front() < cutoff) {
        dq.pop_front();
    }
    if (dq.size() >= kRateLimitMaxAttempts) {
        return false;
    }
    dq.push_back(now);
    return true;
}

void AuthManager::set_session_cookie(httplib::Response& res, const std::string& token) const {
    // HttpOnly; SameSite=Lax WITHOUT Secure flag so plain http://192.168.x.x LAN sessions persist
    const std::string cookie = std::string(kSessionCookieName) + "=" + token +
                               "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
                               std::to_string(kSessionTtlSeconds);
    res.set_header("Set-Cookie", cookie);
}

std::string AuthManager::normalize_clue_answer(const std::string& answer) {
    std::string s = trim_ascii(answer);
    for (char& c : s) {
        if (c >= 'A' && c <= 'Z') {
            c = static_cast<char>(c - 'A' + 'a');
        }
    }
    return s;
}

std::string AuthManager::extract_session_token(const httplib::Request& req) {
    if (req.has_header("Authorization")) {
        const std::string auth = req.get_header_value("Authorization");
        if (auth.size() > 7 && _strnicmp(auth.c_str(), "Bearer ", 7) == 0) {
            return trim_ascii(auth.substr(7));
        }
    }
    if (req.has_header("Cookie")) {
        const std::string val = parse_cookie_value(req.get_header_value("Cookie"), kSessionCookieName);
        if (!val.empty()) return val;
    }
    return {};
}

bool AuthManager::authenticate_basic(const httplib::Request& req, AuthUser& out) {
    if (!req.has_header("Authorization")) return false;
    const std::string auth = req.get_header_value("Authorization");
    if (auth.size() <= 6 || _strnicmp(auth.c_str(), "Basic ", 6) != 0) {
        return false;
    }
    std::string decoded;
    if (!decode_base64(trim_ascii(auth.substr(6)), decoded)) {
        return false;
    }
    const size_t colon = decoded.find(':');
    if (colon == std::string::npos) return false;
    const std::string user = decoded.substr(0, colon);
    const std::string pass = decoded.substr(colon + 1);
    return verify_credentials(user, pass, out);
}

bool AuthManager::authenticate_request(const httplib::Request& req, AuthUser& out) {
    const std::string token = extract_session_token(req);
    if (!token.empty() && validate_session_token(token, out)) {
        return true;
    }
    return authenticate_basic(req, out);
}

void AuthManager::register_routes(httplib::Server& server) {
    server.Post("/api/auth/login", [this](const httplib::Request& req, httplib::Response& res) {
        if (!check_rate_limit("login", req.remote_addr)) {
            api::send_error(res, "Too many attempts. Please try again later.", 429);
            return;
        }

        nlohmann::json body;
        if (!api::parse_json_object(req, body, res)) return;

        const std::string username = body.contains("username") && body["username"].is_string()
                                         ? trim_ascii(body["username"].get<std::string>())
                                         : "";
        const std::string password = body.contains("password") && body["password"].is_string()
                                         ? body["password"].get<std::string>()
                                         : "";
        AuthUser user;
        if (!verify_credentials(username, password, user)) {
            api::send_error(res, "Invalid username or password", 401);
            return;
        }

        const std::string token = create_session(user);
        if (token.empty()) {
            api::send_error(res, "Failed to create session", 500);
            return;
        }

        set_session_cookie(res, token);

        api::send_json(res, {
            {"authenticated", true},
            {"username", user.username},
            {"role", user.role},
            {"token", token},
            {"user", {
                {"id", user.id},
                {"username", user.username},
                {"role", user.role},
                {"clue_question", user.clue_question}
            }}
        });
    });

    server.Post("/api/auth/logout", [this](const httplib::Request& req, httplib::Response& res) {
        const std::string token = extract_session_token(req);
        if (!token.empty()) {
            revoke_session(token);
        }
        res.set_header("Set-Cookie",
                       std::string(kSessionCookieName) + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
        api::send_json(res, {{"logged_out", true}});
    });

    server.Get("/api/auth/me", [this](const httplib::Request& req, httplib::Response& res) {
        if (!auth_enabled_) {
            api::send_json(res, {
                {"authenticated", true},
                {"auth_enabled", false},
                {"needs_setup", false},
                {"username", "guest"},
                {"role", "viewer"},
                {"is_localhost", is_localhost_ip(req.remote_addr)}
            });
            return;
        }
        if (!hasRegisteredUser()) {
            api::send_json(res, {
                {"authenticated", false},
                {"auth_enabled", true},
                {"needs_setup", true}
            });
            return;
        }
        AuthUser user;
        if (!authenticate_request(req, user)) {
            api::send_json(res, {
                {"authenticated", false},
                {"auth_enabled", true},
                {"needs_setup", false}
            }, 401);
            return;
        }
        api::send_json(res, {
            {"authenticated", true},
            {"auth_enabled", true},
            {"needs_setup", false},
            {"username", user.username},
            {"role", user.role},
            {"is_localhost", is_localhost_ip(req.remote_addr)},
            {"user", {
                {"id", user.id},
                {"username", user.username},
                {"role", user.role},
                {"clue_question", user.clue_question}
            }}
        });
    });

    server.Post("/api/auth/register", [this](const httplib::Request& req, httplib::Response& res) {
        if (hasRegisteredUser()) {
            api::send_error(res, "Setup already completed.", 403);
            return;
        }

        nlohmann::json body;
        if (!api::parse_json_object(req, body, res)) return;

        const std::string username = body.contains("username") && body["username"].is_string()
                                         ? trim_ascii(body["username"].get<std::string>())
                                         : "";
        const std::string password = body.contains("password") && body["password"].is_string()
                                         ? body["password"].get<std::string>()
                                         : "";
        const std::string clue_question = body.contains("clue_question") && body["clue_question"].is_string()
                                              ? trim_ascii(body["clue_question"].get<std::string>())
                                              : "";
        const std::string clue_answer_raw = body.contains("clue_answer") && body["clue_answer"].is_string()
                                                ? body["clue_answer"].get<std::string>()
                                                : "";
        const std::string clue_answer = normalize_clue_answer(clue_answer_raw);

        if (username.size() < 3 || username.size() > 32) {
            api::send_error(res, "Username must be between 3 and 32 characters.", 400);
            return;
        }
        if (password.size() < 4) {
            api::send_error(res, "Password must be at least 4 characters.", 400);
            return;
        }
        if (clue_question.empty()) {
            api::send_error(res, "Recovery clue question is required.", 400);
            return;
        }
        if (clue_answer.empty()) {
            api::send_error(res, "Recovery clue answer is required.", 400);
            return;
        }

        const std::string pass_salt = generate_random_hex(16);
        std::string pass_hash;
        if (!pbkdf2_sha256_hex(password, pass_salt, pass_hash)) {
            api::send_error(res, "Password hashing failed.", 500);
            return;
        }

        const std::string clue_salt = generate_random_hex(16);
        std::string clue_hash;
        if (!pbkdf2_sha256_hex(clue_answer, clue_salt, clue_hash)) {
            api::send_error(res, "Clue answer hashing failed.", 500);
            return;
        }

        AuthUser user;
        user.username = username;
        user.role = "admin";
        user.clue_question = clue_question;

        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!db_) {
                api::send_error(res, "Auth database is not available.", 500);
                return;
            }
            if (has_registered_user_locked()) {
                api::send_error(res, "Setup already completed.", 403);
                return;
            }

            // Clean up any legacy incomplete rows without clue_question before registering
            sqlite3_exec(
                db_,
                "DELETE FROM users WHERE LENGTH(TRIM(password_hash)) = 0 OR LENGTH(TRIM(clue_question)) = 0;",
                nullptr, nullptr, nullptr);

            sqlite3_stmt* ins = nullptr;
            const char* sql =
                "INSERT INTO users (username, password_hash, salt, role, created_at, "
                "clue_question, clue_answer_hash, clue_answer_salt) "
                "VALUES (?1, ?2, ?3, 'admin', ?4, ?5, ?6, ?7);";
            if (sqlite3_prepare_v2(db_, sql, -1, &ins, nullptr) != SQLITE_OK) {
                api::send_error(res, "Failed to prepare user registration.", 500);
                return;
            }
            sqlite3_bind_text(ins, 1, username.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(ins, 2, pass_hash.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(ins, 3, pass_salt.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_int64(ins, 4, unix_now());
            sqlite3_bind_text(ins, 5, clue_question.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(ins, 6, clue_hash.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(ins, 7, clue_salt.c_str(), -1, SQLITE_TRANSIENT);
            const int rc = sqlite3_step(ins);
            sqlite3_finalize(ins);
            if (rc != SQLITE_DONE) {
                api::send_error(res, "Failed to register user.", 500);
                return;
            }
            user.id = sqlite3_last_insert_rowid(db_);
        }

        const std::string token = create_session(user);
        if (token.empty()) {
            api::send_error(res, "Failed to create session.", 500);
            return;
        }

        set_session_cookie(res, token);
        api::send_json(res, {
            {"ok", true},
            {"authenticated", true},
            {"token", token},
            {"user", {
                {"id", user.id},
                {"username", user.username},
                {"role", user.role},
                {"clue_question", user.clue_question}
            }}
        });
    });

    server.Post("/api/auth/clue", [this](const httplib::Request& req, httplib::Response& res) {
        if (!check_rate_limit("login", req.remote_addr)) {
            api::send_error(res, "Too many attempts. Please try again later.", 429);
            return;
        }

        nlohmann::json body;
        if (!api::parse_json_object(req, body, res)) return;

        const std::string username = body.contains("username") && body["username"].is_string()
                                         ? trim_ascii(body["username"].get<std::string>())
                                         : "";
        if (username.empty()) {
            api::send_error(res, "Username is required.", 400);
            return;
        }

        std::string found_username;
        std::string clue_question;
        bool found = false;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!db_) {
                api::send_error(res, "Auth database is not available.", 500);
                return;
            }
            sqlite3_stmt* stmt = nullptr;
            const char* sql = "SELECT username, clue_question FROM users WHERE username = ?1;";
            if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK) {
                sqlite3_bind_text(stmt, 1, username.c_str(), -1, SQLITE_TRANSIENT);
                if (sqlite3_step(stmt) == SQLITE_ROW) {
                    found_username = col_text(stmt, 0);
                    clue_question = trim_ascii(col_text(stmt, 1));
                    found = !clue_question.empty();
                }
                sqlite3_finalize(stmt);
            }
        }

        if (!found) {
            api::send_error(res, "User not found or no recovery clue configured.", 404);
            return;
        }

        api::send_json(res, {
            {"ok", true},
            {"username", found_username},
            {"clue_question", clue_question}
        });
    });

    server.Post("/api/auth/reset-password", [this](const httplib::Request& req, httplib::Response& res) {
        if (!check_rate_limit("reset", req.remote_addr)) {
            api::send_error(res, "Too many attempts. Please try again later.", 429);
            return;
        }

        nlohmann::json body;
        if (!api::parse_json_object(req, body, res)) return;

        const std::string username = body.contains("username") && body["username"].is_string()
                                         ? trim_ascii(body["username"].get<std::string>())
                                         : "";
        const std::string clue_answer_raw = body.contains("clue_answer") && body["clue_answer"].is_string()
                                                ? body["clue_answer"].get<std::string>()
                                                : "";
        const std::string new_password = body.contains("new_password") && body["new_password"].is_string()
                                             ? body["new_password"].get<std::string>()
                                             : "";
        const std::string clue_answer = normalize_clue_answer(clue_answer_raw);

        if (username.empty()) {
            api::send_error(res, "Username is required.", 400);
            return;
        }
        if (clue_answer.empty()) {
            api::send_error(res, "Clue answer is required.", 400);
            return;
        }
        if (new_password.size() < 4) {
            api::send_error(res, "New password must be at least 4 characters.", 400);
            return;
        }

        AuthUser user;
        std::string stored_clue_hash;
        std::string stored_clue_salt;
        bool found = false;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!db_) {
                api::send_error(res, "Auth database is not available.", 500);
                return;
            }
            sqlite3_stmt* stmt = nullptr;
            const char* sql =
                "SELECT id, username, role, clue_question, clue_answer_hash, clue_answer_salt "
                "FROM users WHERE username = ?1;";
            if (sqlite3_prepare_v2(db_, sql, -1, &stmt, nullptr) == SQLITE_OK) {
                sqlite3_bind_text(stmt, 1, username.c_str(), -1, SQLITE_TRANSIENT);
                if (sqlite3_step(stmt) == SQLITE_ROW) {
                    user.id = sqlite3_column_int64(stmt, 0);
                    user.username = col_text(stmt, 1);
                    user.role = col_text(stmt, 2);
                    user.clue_question = col_text(stmt, 3);
                    stored_clue_hash = col_text(stmt, 4);
                    stored_clue_salt = col_text(stmt, 5);
                    found = true;
                }
                sqlite3_finalize(stmt);
            }
        }

        if (!found || stored_clue_hash.empty() || stored_clue_salt.empty()) {
            api::send_error(res, "Incorrect clue answer.", 401);
            return;
        }

        std::string computed_clue_hash;
        if (!pbkdf2_sha256_hex(clue_answer, stored_clue_salt, computed_clue_hash) ||
            !constant_time_equals(stored_clue_hash, computed_clue_hash)) {
            api::send_error(res, "Incorrect clue answer.", 401);
            return;
        }

        const std::string new_salt = generate_random_hex(16);
        std::string new_hash;
        if (!pbkdf2_sha256_hex(new_password, new_salt, new_hash)) {
            api::send_error(res, "Password hashing failed.", 500);
            return;
        }

        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!db_) {
                api::send_error(res, "Auth database is not available.", 500);
                return;
            }
            sqlite3_stmt* upd = nullptr;
            const char* sql = "UPDATE users SET password_hash = ?1, salt = ?2 WHERE id = ?3;";
            if (sqlite3_prepare_v2(db_, sql, -1, &upd, nullptr) != SQLITE_OK) {
                api::send_error(res, "Failed to update password.", 500);
                return;
            }
            sqlite3_bind_text(upd, 1, new_hash.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(upd, 2, new_salt.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_int64(upd, 3, user.id);
            const int rc = sqlite3_step(upd);
            sqlite3_finalize(upd);
            if (rc != SQLITE_DONE) {
                api::send_error(res, "Failed to update password.", 500);
                return;
            }

            sqlite3_stmt* del = nullptr;
            if (sqlite3_prepare_v2(db_, "DELETE FROM sessions WHERE user_id = ?1;", -1, &del, nullptr) == SQLITE_OK) {
                sqlite3_bind_int64(del, 1, user.id);
                sqlite3_step(del);
                sqlite3_finalize(del);
            }
        }

        const std::string token = create_session(user);
        if (token.empty()) {
            api::send_error(res, "Failed to create session.", 500);
            return;
        }

        set_session_cookie(res, token);
        api::send_json(res, {
            {"ok", true},
            {"token", token},
            {"user", {
                {"id", user.id},
                {"username", user.username},
                {"role", user.role},
                {"clue_question", user.clue_question}
            }}
        });
    });

    server.Post("/api/auth/update-security", [this](const httplib::Request& req, httplib::Response& res) {
        AuthUser user;
        if (!authenticate_request(req, user)) {
            api::send_error(res, "Unauthorized", 401);
            return;
        }

        nlohmann::json body;
        if (!api::parse_json_object(req, body, res)) return;

        if (body.contains("current_password") && body["current_password"].is_string()) {
            const std::string current_pw = body["current_password"].get<std::string>();
            if (!current_pw.empty()) {
                AuthUser verified;
                if (!verify_credentials(user.username, current_pw, verified)) {
                    api::send_error(res, "Current password is incorrect.", 401);
                    return;
                }
            }
        }

        std::string new_password;
        if (body.contains("password") && body["password"].is_string()) {
            new_password = body["password"].get<std::string>();
        } else if (body.contains("new_password") && body["new_password"].is_string()) {
            new_password = body["new_password"].get<std::string>();
        }

        const bool has_clue_q_field = body.contains("clue_question") && body["clue_question"].is_string();
        const bool has_clue_a_field = body.contains("clue_answer") && body["clue_answer"].is_string();
        const std::string new_clue_q = has_clue_q_field ? trim_ascii(body["clue_question"].get<std::string>()) : "";
        const std::string new_clue_a = has_clue_a_field ? normalize_clue_answer(body["clue_answer"].get<std::string>()) : "";

        const bool update_password = !new_password.empty();
        const bool update_clue = !new_clue_q.empty() || !new_clue_a.empty();

        if (!update_password && !update_clue) {
            api::send_error(res, "Provide password and/or clue_question + clue_answer to update.", 400);
            return;
        }

        if (update_password && new_password.size() < 4) {
            api::send_error(res, "Password must be at least 4 characters.", 400);
            return;
        }
        if (update_clue && (new_clue_q.empty() || new_clue_a.empty())) {
            api::send_error(res, "Both clue_question and clue_answer are required to update recovery clue.", 400);
            return;
        }

        std::string pass_salt;
        std::string pass_hash;
        if (update_password) {
            pass_salt = generate_random_hex(16);
            if (!pbkdf2_sha256_hex(new_password, pass_salt, pass_hash)) {
                api::send_error(res, "Password hashing failed.", 500);
                return;
            }
        }

        std::string clue_salt;
        std::string clue_hash;
        if (update_clue) {
            clue_salt = generate_random_hex(16);
            if (!pbkdf2_sha256_hex(new_clue_a, clue_salt, clue_hash)) {
                api::send_error(res, "Clue answer hashing failed.", 500);
                return;
            }
        }

        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!db_) {
                api::send_error(res, "Auth database is not available.", 500);
                return;
            }
            if (update_password) {
                sqlite3_stmt* upd = nullptr;
                const char* sql = "UPDATE users SET password_hash = ?1, salt = ?2 WHERE id = ?3;";
                if (sqlite3_prepare_v2(db_, sql, -1, &upd, nullptr) != SQLITE_OK) {
                    api::send_error(res, "Failed to update password.", 500);
                    return;
                }
                sqlite3_bind_text(upd, 1, pass_hash.c_str(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_text(upd, 2, pass_salt.c_str(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_int64(upd, 3, user.id);
                const int rc = sqlite3_step(upd);
                sqlite3_finalize(upd);
                if (rc != SQLITE_DONE) {
                    api::send_error(res, "Failed to update password.", 500);
                    return;
                }
            }
            if (update_clue) {
                sqlite3_stmt* upd = nullptr;
                const char* sql =
                    "UPDATE users SET clue_question = ?1, clue_answer_hash = ?2, clue_answer_salt = ?3 "
                    "WHERE id = ?4;";
                if (sqlite3_prepare_v2(db_, sql, -1, &upd, nullptr) != SQLITE_OK) {
                    api::send_error(res, "Failed to update recovery clue.", 500);
                    return;
                }
                sqlite3_bind_text(upd, 1, new_clue_q.c_str(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_text(upd, 2, clue_hash.c_str(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_text(upd, 3, clue_salt.c_str(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_int64(upd, 4, user.id);
                const int rc = sqlite3_step(upd);
                sqlite3_finalize(upd);
                if (rc != SQLITE_DONE) {
                    api::send_error(res, "Failed to update recovery clue.", 500);
                    return;
                }
                user.clue_question = new_clue_q;
            }
        }

        api::send_json(res, {
            {"ok", true},
            {"user", {
                {"id", user.id},
                {"username", user.username},
                {"role", user.role},
                {"clue_question", user.clue_question}
            }}
        });
    });
}

bool AuthManager::is_localhost_ip(const std::string& remote_addr) {
    return remote_addr == "127.0.0.1" ||
           remote_addr == "::1" ||
           remote_addr == "::ffff:127.0.0.1";
}

std::string AuthManager::generate_random_hex(size_t byte_count) {
    std::vector<uint8_t> buf(byte_count, 0);
    if (BCryptGenRandom(nullptr, buf.data(), static_cast<ULONG>(buf.size()),
                        BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) {
        const uint64_t seed = static_cast<uint64_t>(GetTickCount64()) ^
                              (static_cast<uint64_t>(GetCurrentProcessId()) << 17);
        for (size_t i = 0; i < buf.size(); ++i) {
            buf[i] = static_cast<uint8_t>((seed >> ((i % 8) * 8)) ^ (i * 131 + 17));
        }
    }
    return bytes_to_hex(buf.data(), buf.size());
}

bool AuthManager::pbkdf2_sha256_hex(const std::string& password,
                                    const std::string& salt_hex,
                                    std::string& out_hash_hex) {
    std::vector<uint8_t> salt;
    if (!hex_to_bytes(salt_hex, salt) || salt.empty()) return false;

    BCRYPT_ALG_HANDLE hAlg = nullptr;
    if (BCryptOpenAlgorithmProvider(&hAlg, BCRYPT_SHA256_ALGORITHM, nullptr,
                                    BCRYPT_ALG_HANDLE_HMAC_FLAG) != 0) {
        return false;
    }

    std::array<uint8_t, 32> derived{};
    NTSTATUS status = BCryptDeriveKeyPBKDF2(
        hAlg,
        reinterpret_cast<PUCHAR>(const_cast<char*>(password.data())),
        static_cast<ULONG>(password.size()),
        salt.data(),
        static_cast<ULONG>(salt.size()),
        kPbkdf2Iterations,
        derived.data(),
        static_cast<ULONG>(derived.size()),
        0);
    BCryptCloseAlgorithmProvider(hAlg, 0);
    if (status != 0) return false;

    out_hash_hex = bytes_to_hex(derived.data(), derived.size());
    return true;
}

bool AuthManager::constant_time_equals(const std::string& a, const std::string& b) {
    if (a.size() != b.size()) return false;
    unsigned char diff = 0;
    for (size_t i = 0; i < a.size(); ++i) {
        diff |= static_cast<unsigned char>(a[i]) ^ static_cast<unsigned char>(b[i]);
    }
    return diff == 0;
}

bool AuthManager::decode_base64(const std::string& input, std::string& output) {
    static const std::array<int8_t, 256> kTable = []() {
        std::array<int8_t, 256> t{};
        t.fill(-1);
        for (int i = 0; i < 26; ++i) {
            t[static_cast<size_t>('A' + i)] = static_cast<int8_t>(i);
            t[static_cast<size_t>('a' + i)] = static_cast<int8_t>(26 + i);
        }
        for (int i = 0; i < 10; ++i) {
            t[static_cast<size_t>('0' + i)] = static_cast<int8_t>(52 + i);
        }
        t[static_cast<size_t>('+')] = 62;
        t[static_cast<size_t>('/')] = 63;
        return t;
    }();

    output.clear();
    int val = 0;
    int valb = -8;
    for (unsigned char c : input) {
        if (c == '=' || std::isspace(c)) continue;
        const int8_t d = kTable[c];
        if (d == -1) return false;
        val = (val << 6) + d;
        valb += 6;
        if (valb >= 0) {
            output.push_back(static_cast<char>((val >> valb) & 0xFF));
            valb -= 8;
        }
    }
    return true;
}

std::string AuthManager::parse_cookie_value(const std::string& cookie_header, const std::string& name) {
    size_t pos = 0;
    while (pos < cookie_header.size()) {
        size_t semi = cookie_header.find(';', pos);
        if (semi == std::string::npos) semi = cookie_header.size();
        std::string pair = trim_ascii(cookie_header.substr(pos, semi - pos));
        size_t eq = pair.find('=');
        if (eq != std::string::npos) {
            std::string k = trim_ascii(pair.substr(0, eq));
            if (k == name) {
                return trim_ascii(pair.substr(eq + 1));
            }
        }
        pos = semi + 1;
    }
    return {};
}

} // namespace koma::server
