#pragma once

#include <cstdint>
#include <deque>
#include <filesystem>
#include <mutex>
#include <string>
#include <unordered_map>

struct sqlite3;

namespace httplib {
struct Request;
struct Response;
class Server;
}

namespace koma::server {

struct AuthUser {
    int64_t id = 0;
    std::string username;
    std::string role;
    std::string clue_question;
};

class AuthManager {
public:
    static constexpr const char* kSessionCookieName = "comivara_session";
    static constexpr int64_t kSessionTtlSeconds = 30LL * 24LL * 3600LL; // 30 days
    static constexpr uint64_t kPbkdf2Iterations = 100000;
    static constexpr size_t kRateLimitMaxAttempts = 10;
    static constexpr int64_t kRateLimitWindowSeconds = 5LL * 60LL; // 5 minutes

    AuthManager() = default;
    ~AuthManager();

    AuthManager(const AuthManager&) = delete;
    AuthManager& operator=(const AuthManager&) = delete;

    // Opens ./data/server.db and initializes/migrates users & sessions tables.
    bool open(const std::filesystem::path& db_path, bool auth_enabled);
    void close();

    bool is_open() const;
    bool auth_enabled() const { return auth_enabled_; }
    bool hasRegisteredUser() const;
    std::string last_error() const;

    bool verify_credentials(const std::string& username, const std::string& password, AuthUser& out);
    std::string create_session(const AuthUser& user);
    bool validate_session_token(const std::string& token, AuthUser& out);
    void revoke_session(const std::string& token);
    void revoke_user_sessions(int64_t user_id);

    // Authenticates via Cookie (comivara_session), Authorization: Bearer <token>, or Authorization: Basic <b64>.
    bool authenticate_request(const httplib::Request& req, AuthUser& out);

    // Authenticates strictly via Authorization: Basic <b64> (for OPDS 1.2 clients).
    bool authenticate_basic(const httplib::Request& req, AuthUser& out);

    // Extracts token from Cookie or Authorization: Bearer header.
    static std::string extract_session_token(const httplib::Request& req);

    // Registers /api/auth/* routes.
    void register_routes(httplib::Server& server);

    // Returns true if remote_addr is localhost (127.0.0.1, ::1, ::ffff:127.0.0.1).
    static bool is_localhost_ip(const std::string& remote_addr);

private:
    bool init_schema_locked();
    bool has_registered_user_locked() const;
    void prune_expired_sessions_locked();
    bool check_rate_limit(const std::string& bucket, const std::string& ip);
    void set_session_cookie(httplib::Response& res, const std::string& token) const;

    static std::string normalize_clue_answer(const std::string& answer);
    static std::string generate_random_hex(size_t byte_count);
    static bool pbkdf2_sha256_hex(const std::string& password,
                                  const std::string& salt_hex,
                                  std::string& out_hash_hex);
    static bool constant_time_equals(const std::string& a, const std::string& b);
    static bool decode_base64(const std::string& input, std::string& output);
    static std::string parse_cookie_value(const std::string& cookie_header, const std::string& name);

    sqlite3* db_ = nullptr;
    mutable std::mutex mutex_;
    std::mutex rate_limit_mutex_;
    std::unordered_map<std::string, std::deque<int64_t>> rate_limit_buckets_;
    bool auth_enabled_ = true;
    std::string last_error_;
};

} // namespace koma::server
