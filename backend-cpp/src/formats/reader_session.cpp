#include "formats/reader_session.hpp"

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <vector>

namespace koma {

ReaderSession::ReaderSession(std::filesystem::path stream_cache_dir)
    : stream_cache_dir_(std::move(stream_cache_dir)) {}

ReaderSession::~ReaderSession() {
    close();
}

bool ReaderSession::open(const std::wstring& path) {
    close();

    auto new_reader = create_comic_reader(path, stream_cache_dir_);
    if (!new_reader) {
        std::lock_guard<std::mutex> lock(state_mutex_);
        last_error_ = "Unsupported comic format";
        return false;
    }

    if (!new_reader->open(path)) {
        std::lock_guard<std::mutex> lock(state_mutex_);
        last_error_ = new_reader->last_error();
        return false;
    }

    {
        std::lock_guard<std::mutex> lock(state_mutex_);
        reader_ = std::shared_ptr<ComicReader>(std::move(new_reader));
        current_path_ = path;
        const auto now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count();
        session_id_ = "sess_" + std::to_string(now_ms);
        last_error_.clear();
    }

    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        cache_.clear();
        stop_worker_ = false;
        prefetch_center_ = -1;
        prefetch_generation_ = 0;
    }

    worker_thread_ = std::thread(&ReaderSession::worker_loop, this);
    return true;
}

void ReaderSession::close() {
    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        stop_worker_ = true;
        ++prefetch_generation_;
    }
    worker_cv_.notify_all();

    if (worker_thread_.joinable()) {
        worker_thread_.join();
    }

    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        cache_.clear();
        prefetch_center_ = -1;
    }

    std::shared_ptr<ComicReader> old_reader;
    {
        std::lock_guard<std::mutex> lock(state_mutex_);
        old_reader = std::move(reader_);
        current_path_.clear();
        session_id_.clear();
    }
    if (old_reader) {
        old_reader->close();
    }
}

bool ReaderSession::is_open() const {
    std::lock_guard<std::mutex> lock(state_mutex_);
    return reader_ && reader_->is_open();
}

int ReaderSession::page_count() const {
    std::lock_guard<std::mutex> lock(state_mutex_);
    return reader_ ? reader_->page_count() : 0;
}

int64_t ReaderSession::file_size() const {
    std::lock_guard<std::mutex> lock(state_mutex_);
    return reader_ ? reader_->file_size() : 0;
}

ComicFormat ReaderSession::format() const {
    std::lock_guard<std::mutex> lock(state_mutex_);
    return reader_ ? reader_->format() : ComicFormat::Unknown;
}

std::string ReaderSession::session_id() const {
    std::lock_guard<std::mutex> lock(state_mutex_);
    return session_id_;
}

std::wstring ReaderSession::current_path() const {
    std::lock_guard<std::mutex> lock(state_mutex_);
    return current_path_;
}

std::string ReaderSession::last_error() const {
    std::lock_guard<std::mutex> lock(state_mutex_);
    return last_error_;
}

size_t ReaderSession::cached_page_count() const {
    std::lock_guard<std::mutex> clock(cache_mutex_);
    return cache_.size();
}

void ReaderSession::evict_outside_window_locked(int center_page) {
    // Sliding 5-page RAM window: [center - 1, center, center + 1, center + 2, center + 3]
    const int min_page = center_page - 1;
    const int max_page = center_page + 3;
    for (auto it = cache_.begin(); it != cache_.end(); ) {
        if (it->first < min_page || it->first > max_page) {
            it = cache_.erase(it);
        } else {
            ++it;
        }
    }
}

RenderedPage ReaderSession::get_page(int index, int target_width, bool auto_crop) {
    std::shared_ptr<ComicReader> local_reader;
    int total_pages = 0;
    {
        std::lock_guard<std::mutex> lock(state_mutex_);
        if (!reader_ || !reader_->is_open()) return {};
        local_reader = reader_;
        total_pages = reader_->page_count();
    }

    if (index < 0 || index >= total_pages) {
        return {};
    }

    // 1. Check 5-page RAM cache (0 ms hit)
    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        auto it = cache_.find(index);
        if (it != cache_.end() &&
            it->second.target_width == target_width &&
            it->second.auto_crop == auto_crop &&
            it->second.page.valid()) {
            RenderedPage hit = it->second.page;
            evict_outside_window_locked(index);
            prefetch_center_ = index;
            prefetch_target_width_ = target_width;
            prefetch_auto_crop_ = auto_crop;
            ++prefetch_generation_;
            worker_cv_.notify_one();
            return hit;
        }
    }

    // 2. Cache miss -> pause background lookahead & render requested page immediately
    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        ++prefetch_generation_;
    }
    active_foreground_requests_.fetch_add(1, std::memory_order_acq_rel);
    struct ForegroundGuard {
        std::atomic<int>& counter;
        std::condition_variable& cv;
        ~ForegroundGuard() {
            if (counter.fetch_sub(1, std::memory_order_acq_rel) == 1) {
                cv.notify_one();
            }
        }
    } fg_guard{active_foreground_requests_, worker_cv_};

    RenderedPage rendered = local_reader->render_page(index, target_width, auto_crop);
    if (!rendered.valid()) {
        return {};
    }

    // 3. Store in 5-page RAM cache and schedule lookahead (+1, +2, +3, -1)
    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        CacheEntry entry;
        entry.target_width = target_width;
        entry.auto_crop = auto_crop;
        entry.page = rendered;
        cache_[index] = std::move(entry);
        evict_outside_window_locked(index);

        prefetch_center_ = index;
        prefetch_target_width_ = target_width;
        prefetch_auto_crop_ = auto_crop;
        ++prefetch_generation_;
    }
    worker_cv_.notify_one();

    return rendered;
}

RenderedPage ReaderSession::extract_cover(int max_w, int max_h) {
    std::shared_ptr<ComicReader> local_reader;
    {
        std::lock_guard<std::mutex> lock(state_mutex_);
        if (!reader_ || !reader_->is_open()) return {};
        local_reader = reader_;
    }
    return local_reader->extract_cover(max_w, max_h);
}

void ReaderSession::worker_loop() {
    // Keep background 5-page lookahead below normal priority so active HTTP page fetches
    // and thumbnail checks always preempt it on SATA 3 HDDs.
    SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);

    uint64_t last_handled_gen = 0;

    while (true) {
        int center = -1;
        int target_w = 0;
        bool auto_crop = false;
        uint64_t gen = 0;

        {
            std::unique_lock<std::mutex> clock(cache_mutex_);
            worker_cv_.wait(clock, [&]() {
                return stop_worker_ ||
                       (active_foreground_requests_.load(std::memory_order_acquire) == 0 &&
                        prefetch_generation_ != last_handled_gen &&
                        prefetch_center_ >= 0);
            });
            if (stop_worker_) return;

            center = prefetch_center_;
            target_w = prefetch_target_width_;
            auto_crop = prefetch_auto_crop_;
            gen = prefetch_generation_;
            last_handled_gen = gen;
        }

        std::shared_ptr<ComicReader> local_reader;
        int total_pages = 0;
        {
            std::lock_guard<std::mutex> lock(state_mutex_);
            if (!reader_ || !reader_->is_open()) continue;
            local_reader = reader_;
            total_pages = reader_->page_count();
        }

        // Priority lookahead order: +1, +2, +3, -1 (completing [center-1 .. center+3])
        const std::array<int, 4> offsets = {1, 2, 3, -1};
        for (int off : offsets) {
            const int candidate = center + off;
            if (candidate < 0 || candidate >= total_pages) continue;

            {
                std::unique_lock<std::mutex> clock(cache_mutex_);
                if (stop_worker_ || prefetch_generation_ != gen) break;
                if (active_foreground_requests_.load(std::memory_order_acquire) > 0) {
                    worker_cv_.wait(clock, [&]() {
                        return stop_worker_ ||
                               prefetch_generation_ != gen ||
                               active_foreground_requests_.load(std::memory_order_acquire) == 0;
                    });
                    if (stop_worker_ || prefetch_generation_ != gen) break;
                }
                auto it = cache_.find(candidate);
                if (it != cache_.end() &&
                    it->second.target_width == target_w &&
                    it->second.auto_crop == auto_crop &&
                    it->second.page.valid()) {
                    continue;
                }
            }

            RenderedPage prefetched = local_reader->render_page(candidate, target_w, auto_crop);
            if (!prefetched.valid()) continue;

            std::lock_guard<std::mutex> clock(cache_mutex_);
            if (stop_worker_ || prefetch_generation_ != gen) break;

            CacheEntry entry;
            entry.target_width = target_w;
            entry.auto_crop = auto_crop;
            entry.page = std::move(prefetched);
            cache_[candidate] = std::move(entry);
            evict_outside_window_locked(center);
        }
    }
}

// ---- LRUSessionPool ----

LRUSessionPool::LRUSessionPool(std::filesystem::path stream_cache_dir, size_t max_readers)
    : stream_cache_dir_(std::move(stream_cache_dir)),
      max_readers_(max_readers > 0 ? max_readers : kMaxConcurrentReaders) {
    janitor_thread_ = std::thread(&LRUSessionPool::janitor_loop, this);
}

LRUSessionPool::~LRUSessionPool() {
    close_all();
}

int64_t LRUSessionPool::query_file_mtime(const std::wstring& path) {
    if (path.empty()) return 0;
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &fad)) {
        return 0;
    }
    const uint64_t ticks = (static_cast<uint64_t>(fad.ftLastWriteTime.dwHighDateTime) << 32) |
                           static_cast<uint64_t>(fad.ftLastWriteTime.dwLowDateTime);
    return static_cast<int64_t>(ticks);
}

void LRUSessionPool::evict_idle_locked(std::chrono::steady_clock::time_point now,
                                       std::vector<std::shared_ptr<Slot>>& evicted) {
    const auto timeout = std::chrono::seconds(kIdleEvictSeconds);
    while (!lru_list_.empty()) {
        auto& back = lru_list_.back();
        if (now - back->last_used >= timeout) {
            slot_map_.erase(back->key);
            evicted.push_back(std::move(back));
            lru_list_.pop_back();
        } else {
            break; // lru_list_ is ordered most-recently-used at front
        }
    }
}

void LRUSessionPool::janitor_loop() {
    std::unique_lock<std::mutex> lock(pool_mutex_);
    while (!stop_janitor_) {
        janitor_cv_.wait_for(lock, std::chrono::seconds(30), [this]() { return stop_janitor_; });
        if (stop_janitor_) break;
        std::vector<std::shared_ptr<Slot>> evicted;
        evict_idle_locked(std::chrono::steady_clock::now(), evicted);
        lock.unlock();
        evicted.clear(); // Destroy evicted readers outside pool_mutex_
        lock.lock();
    }
}

std::shared_ptr<LRUSessionPool::Slot> LRUSessionPool::acquire_slot(int64_t comic_id,
                                                                   const std::wstring& path,
                                                                   int64_t& out_mtime,
                                                                   std::string& out_error) {
    out_mtime = query_file_mtime(path);
    const PoolKey key{comic_id, out_mtime};
    const auto now = std::chrono::steady_clock::now();

    std::vector<std::shared_ptr<Slot>> evicted;
    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        evict_idle_locked(now, evicted);
        auto it = slot_map_.find(key);
        if (it != slot_map_.end()) {
            auto slot = *(it->second);
            slot->last_used = now;
            lru_list_.splice(lru_list_.begin(), lru_list_, it->second);
            return slot;
        }
    }
    evicted.clear();

    // Open ComicReader outside pool_mutex_ so concurrent clients don't block each other
    auto new_reader = create_comic_reader(path, stream_cache_dir_);
    if (!new_reader) {
        out_error = "Unsupported comic format";
        return nullptr;
    }
    if (!new_reader->open(path)) {
        out_error = new_reader->last_error();
        return nullptr;
    }

    auto slot = std::make_shared<Slot>();
    slot->key = key;
    slot->path = path;
    slot->reader = std::shared_ptr<ComicReader>(std::move(new_reader));
    slot->last_used = std::chrono::steady_clock::now();

    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        // Check if another thread opened the same (comic_id, mtime) concurrently
        auto existing = slot_map_.find(key);
        if (existing != slot_map_.end()) {
            auto winner = *(existing->second);
            winner->last_used = std::chrono::steady_clock::now();
            lru_list_.splice(lru_list_.begin(), lru_list_, existing->second);
            return winner;
        }

        while (lru_list_.size() >= max_readers_) {
            auto& victim = lru_list_.back();
            slot_map_.erase(victim->key);
            evicted.push_back(std::move(victim));
            lru_list_.pop_back();
        }
        lru_list_.push_front(slot);
        slot_map_[key] = lru_list_.begin();
    }
    // evicted slots drop outside pool_mutex_
    return slot;
}

std::shared_ptr<ComicReader> LRUSessionPool::acquire(int64_t comic_id,
                                                     const std::wstring& path,
                                                     int64_t& out_mtime,
                                                     std::string& out_error) {
    auto slot = acquire_slot(comic_id, path, out_mtime, out_error);
    return slot ? slot->reader : nullptr;
}

RenderedPage LRUSessionPool::get_page(int64_t comic_id,
                                      const std::wstring& path,
                                      int page_index,
                                      int target_width,
                                      bool auto_crop,
                                      bool prefer_webp,
                                      int64_t& out_mtime,
                                      std::string& out_error) {
    auto slot = acquire_slot(comic_id, path, out_mtime, out_error);
    if (!slot || !slot->reader) {
        return {};
    }
    if (page_index < 0 || page_index >= slot->reader->page_count()) {
        out_error = "Page index out of range";
        return {};
    }

    std::lock_guard<std::mutex> slock(slot->render_mutex);
    for (auto it = slot->page_cache.begin(); it != slot->page_cache.end(); ++it) {
        if (it->page_index == page_index &&
            it->target_width == target_width &&
            it->auto_crop == auto_crop &&
            it->prefer_webp == prefer_webp &&
            it->page.valid()) {
            slot->page_cache.splice(slot->page_cache.begin(), slot->page_cache, it);
            return it->page;
        }
    }

    RenderedPage rendered = slot->reader->render_page(page_index, target_width, auto_crop, prefer_webp);
    if (!rendered.valid()) {
        out_error = "Failed to render requested page";
        return {};
    }

    CachedPage entry;
    entry.page_index = page_index;
    entry.target_width = target_width;
    entry.auto_crop = auto_crop;
    entry.prefer_webp = prefer_webp;
    entry.page = rendered;
    slot->page_cache.push_front(std::move(entry));
    while (slot->page_cache.size() > kPerBookPageCacheMax) {
        slot->page_cache.pop_back();
    }
    return rendered;
}

void LRUSessionPool::evict_comic(int64_t comic_id) {
    std::vector<std::shared_ptr<Slot>> evicted;
    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        for (auto it = lru_list_.begin(); it != lru_list_.end(); ) {
            if ((*it)->key.comic_id == comic_id) {
                slot_map_.erase((*it)->key);
                evicted.push_back(std::move(*it));
                it = lru_list_.erase(it);
            } else {
                ++it;
            }
        }
    }
}

void LRUSessionPool::evict_idle() {
    std::vector<std::shared_ptr<Slot>> evicted;
    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        evict_idle_locked(std::chrono::steady_clock::now(), evicted);
    }
}

void LRUSessionPool::close_all() {
    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        stop_janitor_ = true;
    }
    janitor_cv_.notify_all();
    if (janitor_thread_.joinable()) {
        janitor_thread_.join();
    }

    std::vector<std::shared_ptr<Slot>> to_drop;
    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        for (auto& s : lru_list_) {
            to_drop.push_back(std::move(s));
        }
        lru_list_.clear();
        slot_map_.clear();
    }
    for (auto& s : to_drop) {
        if (s && s->reader) {
            s->reader->close();
        }
    }
}

size_t LRUSessionPool::active_count() const {
    std::lock_guard<std::mutex> lock(pool_mutex_);
    return lru_list_.size();
}

} // namespace koma
