package api

import (
	"sync"
	"time"
)

const defaultMaxRateLimitEntries = 16_384

// rateLimiter is an in-memory sliding-window-counter limiter keyed by
// bucket and client IP. Memory is bounded by periodic sweeping of idle keys
// and a hard maxEntries cap.
type rateLimiter struct {
	mu         sync.Mutex
	limit      int64
	window     time.Duration
	maxEntries int
	entries    map[string]*rlEntry
	now        func() time.Time
	sweptAt    time.Time
}

type rlEntry struct {
	start      time.Time // start of the current fixed window
	lastSeen   time.Time
	prev, curr int64
}

func newRateLimiter(limit int, window time.Duration) *rateLimiter {
	return &rateLimiter{
		limit:      int64(limit),
		window:     window,
		maxEntries: defaultMaxRateLimitEntries,
		entries:    map[string]*rlEntry{},
		now:        time.Now,
	}
}

func (l *rateLimiter) sweepLocked(now time.Time) {
	for k, e := range l.entries {
		if now.Sub(e.start) >= 2*l.window {
			delete(l.entries, k)
		}
	}
	l.sweptAt = now
}

// evictOldestLocked drops the least-recently-seen entry when the table is at
// capacity even after sweeping expired keys (e.g. a distributed IP flood).
func (l *rateLimiter) evictOldestLocked() {
	var oldestKey string
	var oldest time.Time
	first := true
	for k, e := range l.entries {
		if first || e.lastSeen.Before(oldest) {
			oldestKey, oldest, first = k, e.lastSeen, false
		}
	}
	if !first {
		delete(l.entries, oldestKey)
	}
}

// allow records a request for key and reports whether it is within the
// limit; if not, it returns how long until another request is allowed.
func (l *rateLimiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if now.Sub(l.sweptAt) > l.window {
		l.sweepLocked(now)
	}
	e := l.entries[key]
	if e == nil {
		if l.maxEntries > 0 && len(l.entries) >= l.maxEntries {
			l.sweepLocked(now)
			if len(l.entries) >= l.maxEntries {
				l.evictOldestLocked()
			}
		}
		e = &rlEntry{start: now.Truncate(l.window), lastSeen: now}
		l.entries[key] = e
	} else {
		e.lastSeen = now
	}
	if elapsed := now.Sub(e.start); elapsed >= l.window {
		n := int64(elapsed / l.window)
		if n == 1 {
			e.prev = e.curr
		} else {
			e.prev = 0
		}
		e.curr = 0
		e.start = e.start.Add(time.Duration(n) * l.window)
	}
	// Weighted count: previous window's share still inside the sliding window.
	elapsed := now.Sub(e.start)
	weighted := e.prev*int64(l.window-elapsed)/int64(l.window) + e.curr
	if weighted >= l.limit {
		return false, l.window - elapsed
	}
	e.curr++
	return true, 0
}
