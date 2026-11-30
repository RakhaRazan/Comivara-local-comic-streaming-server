#pragma once

#include <filesystem>
#include <fstream>
#include <string>

#include <nlohmann/json.hpp>

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

namespace koma {

struct ServerSettings {
    int port = 8080;
    std::string bind_host = "0.0.0.0";
    std::string external_incuna_data_dir;
    bool auth_enabled = true;

    nlohmann::json to_json() const {
        return nlohmann::json{
            {"port", port},
            {"bind_host", bind_host},
            {"external_incuna_data_dir", external_incuna_data_dir},
            {"auth_enabled", auth_enabled}
        };
    }

    static ServerSettings load_or_create(const std::filesystem::path& path) {
        ServerSettings s;
        std::error_code ec;
        bool loaded = false;

        if (std::filesystem::exists(path, ec)) {
            std::ifstream ifs(path, std::ios::binary);
            if (ifs.is_open()) {
                try {
                    nlohmann::json j;
                    ifs >> j;
                    if (j.is_object()) {
                        if (j.contains("port") && j["port"].is_number_integer()) {
                            int p = j["port"].get<int>();
                            if (p > 0 && p <= 65535) s.port = p;
                        }
                        if (j.contains("bind_host") && j["bind_host"].is_string()) {
                            std::string bh = j["bind_host"].get<std::string>();
                            if (!bh.empty()) s.bind_host = bh;
                        }
                        if (j.contains("external_incuna_data_dir") && j["external_incuna_data_dir"].is_string()) {
                            s.external_incuna_data_dir = j["external_incuna_data_dir"].get<std::string>();
                        }
                        if (j.contains("auth_enabled") && j["auth_enabled"].is_boolean()) {
                            s.auth_enabled = j["auth_enabled"].get<bool>();
                        }
                        loaded = true;
                    }
                } catch (...) {
                    // Fall back to defaults on malformed JSON
                }
            }
        }

        if (!loaded) {
            save(path, s);
        }
        return s;
    }

    static bool save(const std::filesystem::path& path, const ServerSettings& s) {
        std::error_code ec;
        if (path.has_parent_path()) {
            std::filesystem::create_directories(path.parent_path(), ec);
        }
        std::filesystem::path tmp = path;
        tmp += L".tmp";
        {
            std::ofstream ofs(tmp, std::ios::binary | std::ios::trunc);
            if (!ofs.is_open()) return false;
            ofs << s.to_json().dump(2) << "\n";
            ofs.flush();
            if (!ofs.good()) return false;
        }
        if (!MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
            std::filesystem::rename(tmp, path, ec);
            if (ec) return false;
        }
        return true;
    }
};

} // namespace koma
