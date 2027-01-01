package api

import (
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/gbrzeczek/splittr/backend/internal/ocr"
)

// handleOCRConfig reports whether on-demand native receipt OCR is available on
// this server. Without SPLITTR_OCR_BIN, OCR is cleanly off.
func (s *Server) handleOCRConfig(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"enabled": s.ocr.Enabled()})
}

// handleOCRScan scans a directly uploaded receipt photo for an active member of
// the group. The image is pre-processed in memory and passed to a short-lived
// native OCR CLI subprocess with concurrency = 1.
func (s *Server) handleOCRScan(w http.ResponseWriter, r *http.Request) {
	if !s.ocr.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "ocr_disabled", "Receipt scanning isn't enabled on this server.")
		return
	}
	if !isPhotoUpload(r) {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_image", "Use a JPEG, PNG or WebP photo.")
		return
	}
	user := current(r).user
	groupID := chi.URLParam(r, "groupID")
	g, _, err := s.groups.RequireMember(r.Context(), groupID, user.ID)
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	if ok, _ := s.ocrLimiter.allow(user.ID); !ok {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many receipt scans. Try again in a few minutes.")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, ocr.MaxImageBytes))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Choose a photo under 4 MB.")
		return
	}
	hint := strings.TrimSpace(r.URL.Query().Get("currency"))
	if hint == "" {
		hint = g.DefaultCurrency
	}
	s.runOCR(w, r, data, hint)
}

// handleOCRScanAttachment scans an already-attached receipt photo in the group
// (used when a user snapped/attached a receipt offline and scans items once
// back online).
func (s *Server) handleOCRScanAttachment(w http.ResponseWriter, r *http.Request) {
	if !s.ocr.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "ocr_disabled", "Receipt scanning isn't enabled on this server.")
		return
	}
	user := current(r).user
	groupID := chi.URLParam(r, "groupID")
	attachmentID := chi.URLParam(r, "attachmentID")
	g, _, err := s.groups.RequireMember(r.Context(), groupID, user.ID)
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	if ok, _ := s.ocrLimiter.allow(user.ID); !ok {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many receipt scans. Try again in a few minutes.")
		return
	}
	p, err := s.groups.OpenAttachment(r.Context(), user, groupID, attachmentID)
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	defer p.Body.Close()

	data, err := io.ReadAll(io.LimitReader(p.Body, ocr.MaxImageBytes+1))
	if err != nil {
		s.internal(w, r, err)
		return
	}
	if len(data) > ocr.MaxImageBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Choose a photo under 4 MB.")
		return
	}
	hint := strings.TrimSpace(r.URL.Query().Get("currency"))
	if hint == "" {
		hint = g.DefaultCurrency
	}
	s.runOCR(w, r, data, hint)
}

func (s *Server) runOCR(w http.ResponseWriter, r *http.Request, data []byte, hintCurrency string) {
	res, err := s.ocr.Scan(r.Context(), data, hintCurrency)
	if err != nil {
		switch {
		case errors.Is(err, ocr.ErrDisabled):
			writeError(w, http.StatusServiceUnavailable, "ocr_disabled", "Receipt scanning isn't enabled on this server.")
		case errors.Is(err, ocr.ErrInvalidImage):
			writeError(w, http.StatusUnsupportedMediaType, "unsupported_image", "Use a JPEG, PNG or WebP photo.")
		case errors.Is(err, ocr.ErrBusy):
			writeError(w, http.StatusServiceUnavailable, "ocr_busy", "Another receipt is being scanned. Try again in a moment.")
		default:
			s.log.WarnContext(r.Context(), "ocr scan failed", "err", err)
			writeError(w, http.StatusUnprocessableEntity, "ocr_failed", "Could not read this receipt. Enter the items by hand.")
		}
		return
	}
	writeJSON(w, http.StatusOK, res)
}
