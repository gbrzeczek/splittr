package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"
)

// Live nudges (SPEC §5.1): GET /api/events is a Server-Sent Events stream
// that tells a signed-in client "group X changed up to seq N" so it pulls
// right away. The payload never carries data, only the nudge.

const (
	sseKeepAlive        = 25 * time.Second
	sseRecheckSession   = 5 * time.Minute
	maxStreamsPerUser   = 8
	sseSubscriberBuffer = 16
)

type nudge struct {
	GroupID string `json:"group_id"`
	Seq     int64  `json:"seq"`
}

// hub fans nudges out to each user's open streams. Memory is a few bytes per
// open stream; nothing is kept for offline users.
type hub struct {
	mu     sync.Mutex
	subs   map[string]map[chan nudge]struct{}
	closed chan struct{}
	once   sync.Once
}

func newHub() *hub {
	return &hub{subs: map[string]map[chan nudge]struct{}{}, closed: make(chan struct{})}
}

func (h *hub) subscribe(userID string) (chan nudge, func(), bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.subs[userID]) >= maxStreamsPerUser {
		return nil, nil, false
	}
	ch := make(chan nudge, sseSubscriberBuffer)
	if h.subs[userID] == nil {
		h.subs[userID] = map[chan nudge]struct{}{}
	}
	h.subs[userID][ch] = struct{}{}
	return ch, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.subs[userID], ch)
		if len(h.subs[userID]) == 0 {
			delete(h.subs, userID)
		}
	}, true
}

// publish sends without blocking. A full buffer drops the nudge: that client
// is already behind and pulls everything on its next nudge or reconnect.
func (h *hub) publish(userIDs []string, n nudge) {
	h.mu.Lock()
	defer h.mu.Unlock()
	seen := map[string]bool{}
	for _, u := range userIDs {
		if seen[u] {
			continue
		}
		seen[u] = true
		for ch := range h.subs[u] {
			select {
			case ch <- n:
			default:
			}
		}
	}
}

// close ends every open stream (server shutdown).
func (h *hub) close() { h.once.Do(func() { close(h.closed) }) }

// notifyGroup is wired as groups.Service.Notify.
func (s *Server) notifyGroup(groupID string, seq int64, extra []string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	users, err := s.groups.ActiveMemberUserIDs(ctx, groupID)
	if err != nil {
		s.log.Warn("nudge recipients", "err", err)
		return
	}
	s.hub.publish(append(users, extra...), nudge{GroupID: groupID, Seq: seq})
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	si := current(r)
	ch, unsubscribe, ok := s.hub.subscribe(si.user.ID)
	if !ok {
		writeError(w, http.StatusTooManyRequests, "too_many_streams", "Too many open connections.")
		return
	}
	defer unsubscribe()

	rc := http.NewResponseController(w)
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	// Ask the browser to reconnect after 5 s if the stream drops.
	fmt.Fprint(w, "retry: 5000\n: connected\n\n")
	if err := rc.Flush(); err != nil {
		return
	}

	token := s.sessionToken(r)
	keepAlive := time.NewTicker(sseKeepAlive)
	defer keepAlive.Stop()
	recheck := time.NewTicker(sseRecheckSession)
	defer recheck.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.hub.closed:
			return
		case n := <-ch:
			b, _ := json.Marshal(n)
			fmt.Fprintf(w, "event: change\ndata: %s\n\n", b)
		case <-keepAlive.C:
			fmt.Fprint(w, ": ping\n\n")
		case <-recheck.C:
			// Signed out (or expired) sessions stop receiving nudges.
			if _, _, err := s.auth.Authenticate(r.Context(), token); err != nil {
				return
			}
			continue
		}
		if err := rc.Flush(); err != nil {
			return
		}
	}
}
