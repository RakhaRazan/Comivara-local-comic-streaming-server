#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <list>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>

#include "formats/comic_reader.hpp"

namespace koma {

// Active comic reader session with a 5-page sliding RAM lookahead cache:
//   window = [current - 1, current, current + 1, current + 2, current + 3]
// Background worker pre-renders adjacent pages so SATA 3 HDD page flips take 0 ms.
class ReaderSession {
public:
    explicit ReaderSession(std::filesystem::path stream_cache_dir = {});
    ~ReaderSession();

    ReaderSession(const ReaderSession&) = delete;
    ReaderSession& operator=(const ReaderSession&) = delete;

    bool open(const std::wstring& path);
    void close();

    bool is_open() const;
    int page_count() const;
    int64_t file_size() const;
    ComicFormat format() const;
    std::string session_id() const;
    std::wstring current_path() const;
    std::string last_error() const;

    static constexpr size_t kMaxSessionCacheBytes = 96ULL * 1024ULL * 1024ULL;

    // Fetches page from sliding RAM cache (0 ms hit) or renders on demand,
    // then updates sliding window and wakes background lookahead worker.
    RenderedPage get_page(int index, int target_width = 0, bool auto_crop = false, bool prefer_webp = false);

    // Extracts cover thumbnail from page 0.
    RenderedPage extract_cover(int max_w, int max_h);

    // Diagnostics for testing/telemetry
    size_t cached_page_count() const;

private:
    struct CacheEntry {
        int target_width = 0;
        bool auto_crop = false;
        bool prefer_webp = false;
        RenderedPage page;
    };

    void evict_outside_window_locked(int center_page);
    void enforce_cache_budget_locked(int keep_page);
    void worker_loop();

    std::filesystem::path stream_cache_dir_;

    mutable std::mutex state_mutex_;
    std::shared_ptr<ComicReader> reader_;
    std::wstring current_path_;
    std::string session_id_;
    std::string last_error_;

    // Sliding RAM cache keyed by page_index (capped at 96 MB)
    mutable std::mutex cache_mutex_;
    std::unordered_map<int, CacheEntry> cache_;
    size_t cache_bytes_ = 0;
    std::condition_variable worker_cv_;
    std::thread worker_thread_;
    bool stop_worker_ = false;
    int prefetch_center_ = -1;
    int prefetch_target_width_ = 0;
    bool prefetch_auto_crop_ = false;
    bool prefetch_prefer_webp_ = false;
    uint64_t prefetch_generation_ = 0;
    std::atomic<int> active_foreground_requests_{0};
};

// Multi-client thread-safe LRU session pool holding up to 6 concurrent ComicReader
// instances keyed by (comic_id, file_mtime) with 5-minute idle eviction.
class LRUSessionPool {
public:
    static constexpr size_t kMaxConcurrentReaders = 6;
    static constexpr int kIdleEvictSeconds = 300; // 5 minutes
    static constexpr size_t kPerBookPageCacheMax = 8;
    static constexpr size_t kMaxSessionCacheBytes = 96ULL * 1024ULL * 1024ULL;
    static constexpr size_t kMaxGlobalPoolCacheBytes = 192ULL * 1024ULL * 1024ULL;

    explicit LRUSessionPool(std::filesystem::path stream_cache_dir = {},
                            size_t max_readers = kMaxConcurrentReaders);
    ~LRUSessionPool();

    LRUSessionPool(const LRUSessionPool&) = delete;
    LRUSessionPool& operator=(const LRUSessionPool&) = delete;

    // Fast Win32 file last-write timestamp (0 if file not found).
    static int64_t query_file_mtime(const std::wstring& path);

    // Acquires (or opens) a shared ComicReader keyed by (comic_id, file_mtime).
    std::shared_ptr<ComicReader> acquire(int64_t comic_id,
                                         const std::wstring& path,
                                         int64_t& out_mtime,
                                         std::string& out_error);

    // Renders (or serves from per-book RAM cache) a single page at target_width (0 = orig).
    RenderedPage get_page(int64_t comic_id,
                          const std::wstring& path,
                          int page_index,
                          int target_width,
                          bool auto_crop,
                          bool prefer_webp,
                          int64_t& out_mtime,
                          std::string& out_error);

    void evict_comic(int64_t comic_id);
    void evict_idle();
    void close_all();

    size_t active_count() const;

private:
    struct PoolKey {
        int64_t comic_id = 0;
        int64_t file_mtime = 0;
        bool operator==(const PoolKey& other) const {
            return comic_id == other.comic_id && file_mtime == other.file_mtime;
        }
    };

    struct PoolKeyHash {
        size_t operator()(const PoolKey& k) const noexcept {
            const size_t h1 = std::hash<int64_t>{}(k.comic_id);
            const size_t h2 = std::hash<int64_t>{}(k.file_mtime);
            return h1 ^ (h2 * 0x9e3779b97f4a7c15ULL + 0x9e3779b9 + (h1 << 6) + (h1 >> 2));
        }
    };

    struct CachedPage {
        int page_index = -1;
        int target_width = 0;
        bool auto_crop = false;
        bool prefer_webp = false;
        RenderedPage page;
    };

    struct Slot {
        PoolKey key;
        std::wstring path;
        std::shared_ptr<ComicReader> reader;
        std::chrono::steady_clock::time_point last_used;

        std::mutex cache_mutex;
        std::list<CachedPage> page_cache;
        size_t cached_bytes = 0;
        int active_page = -1;
        int active_target_width = 0;
        bool active_auto_crop = false;
        bool active_prefer_webp = false;
        uint64_t prefetch_gen = 0;
    };

    std::shared_ptr<Slot> acquire_slot(int64_t comic_id,
                                       const std::wstring& path,
                                       int64_t& out_mtime,
                                       std::string& out_error);
    void store_page_in_slot(const std::shared_ptr<Slot>& slot, CachedPage entry);
    void evict_global_cache_to_budget(const Slot* preferred_keep);
    void evict_idle_locked(std::chrono::steady_clock::time_point now,
                           std::vector<std::shared_ptr<Slot>>& evicted);
    void janitor_loop();
    void prefetch_loop();

    std::filesystem::path stream_cache_dir_;
    size_t max_readers_ = kMaxConcurrentReaders;

    mutable std::mutex pool_mutex_;
    std::list<std::shared_ptr<Slot>> lru_list_;
    std::unordered_map<PoolKey, std::list<std::shared_ptr<Slot>>::iterator, PoolKeyHash> slot_map_;
    std::atomic<size_t> total_cache_bytes_{0};
    std::atomic<int> active_foreground_requests_{0};

    std::condition_variable janitor_cv_;
    std::thread janitor_thread_;
    bool stop_janitor_ = false;

    std::mutex prefetch_mutex_;
    std::condition_variable prefetch_cv_;
    std::thread prefetch_thread_;
    bool stop_prefetch_ = false;
    std::shared_ptr<Slot> pending_prefetch_slot_;
    uint64_t pending_prefetch_gen_ = 0;
};

} // namespace koma
