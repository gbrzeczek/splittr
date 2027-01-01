package api

import (
	"errors"
	"net/http"

	"github.com/gbrzeczek/splittr/backend/internal/push"
)

// handlePushConfig tells the client whether Web Push is available and the
// VAPID key to subscribe with. Without keys, push is off for everyone.
func (s *Server) handlePushConfig(w http.ResponseWriter, r *http.Request) {
	if !s.push.Enabled() {
		writeJSON(w, http.StatusOK, map[string]any{"enabled": false})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"enabled": true, "public_key": s.push.PublicKey()})
}

// handlePushSubscribe registers this device's push subscription for the
// current session (idempotent; clients call it on every start).
func (s *Server) handlePushSubscribe(w http.ResponseWriter, r *http.Request) {
	if !s.push.Enabled() {
		writeError(w, http.StatusConflict, "push_disabled", "Notifications aren't set up on this server.")
		return
	}
	var sub push.Subscription
	if err := decodeJSON(w, r, &sub); err != nil {
		return
	}
	si := current(r)
	err := s.push.Subscribe(r.Context(), si.user.ID, si.session.ID, sub)
	if errors.Is(err, push.ErrInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "invalid", "This browser's push subscription can't be used.")
		return
	}
	if err != nil {
		s.internal(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handlePushUnsubscribe turns notifications off for one of the account's
// devices.
func (s *Server) handlePushUnsubscribe(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Endpoint string `json:"endpoint"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		return
	}
	if s.push != nil {
		if err := s.push.Unsubscribe(r.Context(), current(r).user.ID, body.Endpoint); err != nil {
			s.internal(w, r, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
