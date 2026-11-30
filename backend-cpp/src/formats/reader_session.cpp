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
        cache_bytes_ = 0;
        stop_worker_ = false;
        prefetch_center_ = -1;
        prefetch_prefer_webp_ = false;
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
        cache_bytes_ = 0;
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
    // Sliding RAM window: [center - 1, center, center + 1, center + 2, center + 3]
    const int min_page = center_page - 1;
    const int max_page = center_page + 3;
    for (auto it = cache_.begin(); it != cache_.end(); ) {
        if (it->first < min_page || it->first > max_page) {
            cache_bytes_ -= it->second.page.data.size();
            it = cache_.erase(it);
        } else {
            ++it;
        }
    }
}

void ReaderSession::enforce_cache_budget_locked(int keep_page) {
    while (cache_bytes_ > kMaxSessionCacheBytes && !cache_.empty()) {
        auto victim = cache_.end();
        int max_dist = -1;
        for (auto it = cache_.begin(); it != cache_.end(); ++it) {
            if (it->first == keep_page && cache_.size() > 1) continue;
            const int d = std::abs(it->first - keep_page);
            if (d > max_dist) {
                max_dist = d;
                victim = it;
            }
        }
        if (victim == cache_.end()) break;
        cache_bytes_ -= victim->second.page.data.size();
        cache_.erase(victim);
    }
}

RenderedPage ReaderSession::get_page(int index, int target_width, bool auto_crop, bool prefer_webp) {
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

    // 1. Check sliding RAM cache (0 ms hit)
    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        auto it = cache_.find(index);
        if (it != cache_.end() &&
            it->second.target_width == target_width &&
            it->second.auto_crop == auto_crop &&
            it->second.prefer_webp == prefer_webp &&
            it->second.page.valid()) {
            RenderedPage hit = it->second.page;
            evict_outside_window_locked(index);
            prefetch_center_ = index;
            prefetch_target_width_ = target_width;
            prefetch_auto_crop_ = auto_crop;
            prefetch_prefer_webp_ = prefer_webp;
            ++prefetch_generation_;
            worker_cv_.notify_one();
            return hit;
        }
    }

    // 2. Cache miss -> pause background lookahead & render requested page lock-free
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

    RenderedPage rendered = local_reader->render_page(index, target_width, auto_crop, prefer_webp);
    if (!rendered.valid()) {
        return {};
    }

    // 3. Store in RAM cache (capped at 96 MB) and schedule lookahead [current + 1, current + 2]
    {
        std::lock_guard<std::mutex> clock(cache_mutex_);
        if (rendered.data.size() <= kMaxSessionCacheBytes) {
            if (auto old = cache_.find(index); old != cache_.end()) {
                cache_bytes_ -= old->second.page.data.size();
            }
            CacheEntry entry;
            entry.target_width = target_width;
            entry.auto_crop = auto_crop;
            entry.prefer_webp = prefer_webp;
            entry.page = rendered;
            cache_bytes_ += entry.page.data.size();
            cache_[index] = std::move(entry);
            evict_outside_window_locked(index);
            enforce_cache_budget_locked(index);
        }

        prefetch_center_ = index;
        prefetch_target_width_ = target_width;
        prefetch_auto_crop_ = auto_crop;
        prefetch_prefer_webp_ = prefer_webp;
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
        bool prefer_webp = false;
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
            prefer_webp = prefetch_prefer_webp_;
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

        // Active-quality lookahead: [current + 1, current + 2]
        const std::array<int, 2> offsets = {1, 2};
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
                    it->second.prefer_webp == prefer_webp &&
                    it->second.page.valid()) {
                    continue;
                }
            }

            RenderedPage prefetched = local_reader->render_page(candidate, target_w, auto_crop, prefer_webp);
            if (!prefetched.valid()) continue;

            std::lock_guard<std::mutex> clock(cache_mutex_);
            if (stop_worker_ || prefetch_generation_ != gen) break;
            if (prefetched.data.size() > kMaxSessionCacheBytes) continue;

            if (auto old = cache_.find(candidate); old != cache_.end()) {
                cache_bytes_ -= old->second.page.data.size();
            }
            CacheEntry entry;
            entry.target_width = target_w;
            entry.auto_crop = auto_crop;
            entry.prefer_webp = prefer_webp;
            entry.page = std::move(prefetched);
            cache_bytes_ += entry.page.data.size();
            cache_[candidate] = std::move(entry);
            evict_outside_window_locked(center);
            enforce_cache_budget_locked(center);
        }
    }
}

// ---- LRUSessionPool ----

LRUSessionPool::LRUSessionPool(std::filesystem::path stream_cache_dir, size_t max_readers)
    : stream_cache_dir_(std::move(stream_cache_dir)),
      max_readers_(max_readers > 0 ? max_readers : kMaxConcurrentReaders) {
    janitor_thread_ = std::thread(&LRUSessionPool::janitor_loop, this);
    prefetch_thread_ = std::thread(&LRUSessionPool::prefetch_loop, this);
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
        for (auto& s : evicted) {
            if (s) {
                std::lock_guard<std::mutex> slock(s->cache_mutex);
                total_cache_bytes_.fetch_sub(s->cached_bytes, std::memory_order_relaxed);
                s->cached_bytes = 0;
                s->page_cache.clear();
            }
        }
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
    if (!evicted.empty()) {
        for (auto& s : evicted) {
            if (s) {
                std::lock_guard<std::mutex> slock(s->cache_mutex);
                total_cache_bytes_.fetch_sub(s->cached_bytes, std::memory_order_relaxed);
                s->cached_bytes = 0;
                s->page_cache.clear();
            }
        }
        evicted.clear();
    }
    return slot;
}

std::shared_ptr<ComicReader> LRUSessionPool::acquire(int64_t comic_id,
                                                     const std::wstring& path,
                                                     int64_t& out_mtime,
                                                     std::string& out_error) {
    auto slot = acquire_slot(comic_id, path, out_mtime, out_error);
    return slot ? slot->reader : nullptr;
}

void LRUSessionPool::evict_global_cache_to_budget(const Slot* preferred_keep) {
    if (total_cache_bytes_.load(std::memory_order_acquire) <= kMaxGlobalPoolCacheBytes) {
        return;
    }

    std::vector<std::shared_ptr<Slot>> snapshot;
    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        // Walk from least-recently-used (back) to most-recently-used (front)
        snapshot.reserve(lru_list_.size());
        for (auto it = lru_list_.rbegin(); it != lru_list_.rend(); ++it) {
            if (it->get() != preferred_keep) {
                snapshot.push_back(*it);
            }
        }
        if (preferred_keep) {
            for (const auto& s : lru_list_) {
                if (s.get() == preferred_keep) {
                    snapshot.push_back(s);
                    break;
                }
            }
        }
    }

    for (const auto& victim_slot : snapshot) {
        if (total_cache_bytes_.load(std::memory_order_acquire) <= kMaxGlobalPoolCacheBytes) {
            break;
        }
        std::lock_guard<std::mutex> slock(victim_slot->cache_mutex);
        while (!victim_slot->page_cache.empty() &&
               total_cache_bytes_.load(std::memory_order_acquire) > kMaxGlobalPoolCacheBytes) {
            const size_t bytes = victim_slot->page_cache.back().page.data.size();
            victim_slot->page_cache.pop_back();
            victim_slot->cached_bytes -= bytes;
            total_cache_bytes_.fetch_sub(bytes, std::memory_order_relaxed);
        }
    }
}

void LRUSessionPool::store_page_in_slot(const std::shared_ptr<Slot>& slot, CachedPage entry) {
    if (!slot || !entry.page.valid()) return;
    const size_t entry_bytes = entry.page.data.size();
    if (entry_bytes > kMaxSessionCacheBytes) return;

    {
        std::lock_guard<std::mutex> slock(slot->cache_mutex);
        for (auto it = slot->page_cache.begin(); it != slot->page_cache.end(); ++it) {
            if (it->page_index == entry.page_index &&
                it->target_width == entry.target_width &&
                it->auto_crop == entry.auto_crop &&
                it->prefer_webp == entry.prefer_webp) {
                slot->page_cache.splice(slot->page_cache.begin(), slot->page_cache, it);
                return;
            }
        }

        while (!slot->page_cache.empty() &&
               (slot->page_cache.size() >= kPerBookPageCacheMax ||
                slot->cached_bytes + entry_bytes > kMaxSessionCacheBytes)) {
            const size_t old_bytes = slot->page_cache.back().page.data.size();
            slot->page_cache.pop_back();
            slot->cached_bytes -= old_bytes;
            total_cache_bytes_.fetch_sub(old_bytes, std::memory_order_relaxed);
        }

        slot->page_cache.push_front(std::move(entry));
        slot->cached_bytes += entry_bytes;
        total_cache_bytes_.fetch_add(entry_bytes, std::memory_order_relaxed);
    }

    evict_global_cache_to_budget(slot.get());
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

    // 1. Check per-book RAM cache (0 ms hit)
    {
        std::lock_guard<std::mutex> slock(slot->cache_mutex);
        for (auto it = slot->page_cache.begin(); it != slot->page_cache.end(); ++it) {
            if (it->page_index == page_index &&
                it->target_width == target_width &&
                it->auto_crop == auto_crop &&
                it->prefer_webp == prefer_webp &&
                it->page.valid()) {
                slot->page_cache.splice(slot->page_cache.begin(), slot->page_cache, it);
                RenderedPage hit = it->page;

                slot->active_page = page_index;
                slot->active_target_width = target_width;
                slot->active_auto_crop = auto_crop;
                slot->active_prefer_webp = prefer_webp;
                const uint64_t gen = ++slot->prefetch_gen;

                {
                    std::lock_guard<std::mutex> plock(prefetch_mutex_);
                    pending_prefetch_slot_ = slot;
                    pending_prefetch_gen_ = gen;
                }
                prefetch_cv_.notify_one();
                return hit;
            }
        }
    }

    // 2. Cache miss -> pause background prefetch & render lock-free
    active_foreground_requests_.fetch_add(1, std::memory_order_acq_rel);
    struct ForegroundGuard {
        std::atomic<int>& counter;
        std::condition_variable& cv;
        ~ForegroundGuard() {
            if (counter.fetch_sub(1, std::memory_order_acq_rel) == 1) {
                cv.notify_one();
            }
        }
    } fg_guard{active_foreground_requests_, prefetch_cv_};

    RenderedPage rendered = slot->reader->render_page(page_index, target_width, auto_crop, prefer_webp);
    if (!rendered.valid()) {
        out_error = "Failed to render requested page";
        return {};
    }

    // 3. Store in cache (respecting 96 MB / 192 MB caps) & trigger [current+1, current+2] lookahead
    CachedPage entry;
    entry.page_index = page_index;
    entry.target_width = target_width;
    entry.auto_crop = auto_crop;
    entry.prefer_webp = prefer_webp;
    entry.page = rendered;
    store_page_in_slot(slot, std::move(entry));

    uint64_t gen = 0;
    {
        std::lock_guard<std::mutex> slock(slot->cache_mutex);
        slot->active_page = page_index;
        slot->active_target_width = target_width;
        slot->active_auto_crop = auto_crop;
        slot->active_prefer_webp = prefer_webp;
        gen = ++slot->prefetch_gen;
    }
    {
        std::lock_guard<std::mutex> plock(prefetch_mutex_);
        pending_prefetch_slot_ = slot;
        pending_prefetch_gen_ = gen;
    }
    prefetch_cv_.notify_one();

    return rendered;
}

void LRUSessionPool::prefetch_loop() {
    SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);

    while (true) {
        std::shared_ptr<Slot> slot;
        uint64_t job_gen = 0;

        {
            std::unique_lock<std::mutex> plock(prefetch_mutex_);
            prefetch_cv_.wait(plock, [&]() {
                return stop_prefetch_ ||
                       (active_foreground_requests_.load(std::memory_order_acquire) == 0 &&
                        pending_prefetch_slot_ != nullptr);
            });
            if (stop_prefetch_) return;
            slot = std::move(pending_prefetch_slot_);
            job_gen = pending_prefetch_gen_;
        }

        if (!slot || !slot->reader) continue;

        int center = -1;
        int target_w = 0;
        bool auto_crop = false;
        bool prefer_webp = false;
        {
            std::lock_guard<std::mutex> slock(slot->cache_mutex);
            if (slot->prefetch_gen != job_gen) continue;
            center = slot->active_page;
            target_w = slot->active_target_width;
            auto_crop = slot->active_auto_crop;
            prefer_webp = slot->active_prefer_webp;
        }

        const int total_pages = slot->reader->page_count();
        const std::array<int, 2> offsets = {1, 2};
        for (int off : offsets) {
            const int candidate = center + off;
            if (candidate < 0 || candidate >= total_pages) continue;

            {
                std::unique_lock<std::mutex> plock(prefetch_mutex_);
                if (stop_prefetch_) return;
                if (active_foreground_requests_.load(std::memory_order_acquire) > 0) {
                    prefetch_cv_.wait(plock, [&]() {
                        return stop_prefetch_ ||
                               active_foreground_requests_.load(std::memory_order_acquire) == 0;
                    });
                    if (stop_prefetch_) return;
                }
            }

            bool already_cached = false;
            {
                std::lock_guard<std::mutex> slock(slot->cache_mutex);
                if (slot->prefetch_gen != job_gen) break;
                for (const auto& c : slot->page_cache) {
                    if (c.page_index == candidate &&
                        c.target_width == target_w &&
                        c.auto_crop == auto_crop &&
                        c.prefer_webp == prefer_webp &&
                        c.page.valid()) {
                        already_cached = true;
                        break;
                    }
                }
            }
            if (already_cached) continue;

            RenderedPage prefetched = slot->reader->render_page(candidate, target_w, auto_crop, prefer_webp);
            if (!prefetched.valid()) continue;

            {
                std::lock_guard<std::mutex> slock(slot->cache_mutex);
                if (slot->prefetch_gen != job_gen) break;
            }

            CachedPage entry;
            entry.page_index = candidate;
            entry.target_width = target_w;
            entry.auto_crop = auto_crop;
            entry.prefer_webp = prefer_webp;
            entry.page = std::move(prefetched);
            store_page_in_slot(slot, std::move(entry));
        }
    }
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
    for (auto& s : evicted) {
        if (s) {
            std::lock_guard<std::mutex> slock(s->cache_mutex);
            total_cache_bytes_.fetch_sub(s->cached_bytes, std::memory_order_relaxed);
            s->cached_bytes = 0;
            s->page_cache.clear();
        }
    }
}

void LRUSessionPool::evict_idle() {
    std::vector<std::shared_ptr<Slot>> evicted;
    {
        std::lock_guard<std::mutex> lock(pool_mutex_);
        evict_idle_locked(std::chrono::steady_clock::now(), evicted);
    }
    for (auto& s : evicted) {
        if (s) {
            std::lock_guard<std::mutex> slock(s->cache_mutex);
            total_cache_bytes_.fetch_sub(s->cached_bytes, std::memory_order_relaxed);
            s->cached_bytes = 0;
            s->page_cache.clear();
        }
    }
}

void LRUSessionPool::close_all() {
    {
        std::lock_guard<std::mutex> plock(prefetch_mutex_);
        stop_prefetch_ = true;
        pending_prefetch_slot_.reset();
    }
    prefetch_cv_.notify_all();
    if (prefetch_thread_.joinable()) {
        prefetch_thread_.join();
    }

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
        if (s) {
            {
                std::lock_guard<std::mutex> slock(s->cache_mutex);
                total_cache_bytes_.fetch_sub(s->cached_bytes, std::memory_order_relaxed);
                s->cached_bytes = 0;
                s->page_cache.clear();
            }
            if (s->reader) {
                s->reader->close();
            }
        }
    }
}

size_t LRUSessionPool::active_count() const {
    std::lock_guard<std::mutex> lock(pool_mutex_);
    return lru_list_.size();
}

} // namespace koma
