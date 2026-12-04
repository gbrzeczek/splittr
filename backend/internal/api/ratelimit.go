package api

import (
	"sync"
	"time"
)

// rateLimiter is an in-memory sliding-window-counter limiter keyed by
// bucket and client IP. Memory is bounded by periodic sweeping of idle keys.
type rateLimiter struct {
	mu      sync.Mutex
	limit   int64
	window  time.Duration
	entries map[string]*rlEntry
	now     func() time.Time
	sweptAt time.Time
}

type rlEntry struct {
	start      time.Time // start of the current fixed window
	prev, curr int64
}

func newRateLimiter(limit int, window time.Duration) *rateLimiter {
	return &rateLimiter{limit: int64(limit), window: window, entries: map[string]*rlEntry{}, now: time.Now}
}

// allow records a request for key and reports whether it is within the
// limit; if not, it returns how long until another request is allowed.
func (l *rateLimiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if now.Sub(l.sweptAt) > l.window {
		for k, e := range l.entries {
			if now.Sub(e.start) >= 2*l.window {
				delete(l.entries, k)
			}
		}
		l.sweptAt = now
	}
	e := l.entries[key]
	if e == nil {
		e = &rlEntry{start: now.Truncate(l.window)}
		l.entries[key] = e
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
