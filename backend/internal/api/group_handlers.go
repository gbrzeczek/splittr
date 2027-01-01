package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/gbrzeczek/splittr/backend/internal/groups"
)

// groupFailure maps group-service errors to responses.
func (s *Server) groupFailure(w http.ResponseWriter, r *http.Request, err error) {
	var ge *groups.Error
	if errors.As(err, &ge) {
		if ge.Field != "" {
			writeJSON(w, ge.Status, map[string]apiError{"error": {Code: ge.Code, Message: ge.Message, Field: ge.Field}})
			return
		}
		writeError(w, ge.Status, ge.Code, ge.Message)
		return
	}
	s.internal(w, r, err)
}

// optionalSession attaches the session when the request has a valid one,
// and otherwise continues anonymously.
func (s *Server) optionalSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if tok := s.sessionToken(r); tok != "" {
			if sess, user, touched, err := s.auth.Authenticate(r.Context(), tok); err == nil {
				if touched {
					s.setSessionCookie(w, tok)
				}
				r = r.WithContext(context.WithValue(r.Context(), ctxSession, &sessionInfo{sess, user}))
			}
		}
		next.ServeHTTP(w, r)
	})
}

// --- Sync -------------------------------------------------------------------

const maxPushBodyBytes = 512 << 10

func (s *Server) handlePull(w http.ResponseWriter, r *http.Request) {
	since := int64(0)
	if v := r.URL.Query().Get("since"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil || n < 0 {
			writeError(w, http.StatusBadRequest, "bad_request", "since must be a non-negative integer.")
			return
		}
		since = n
	}
	fxSince := int64(0)
	if v := r.URL.Query().Get("fx"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			fxSince = n
		}
	}
	out, err := s.groups.Pull(r.Context(), current(r).user.ID, since)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	// Cached exchange rates ride along whenever the client's copy is older.
	if t, err := s.groups.FXTable(r.Context()); err == nil && t.FetchedAt > fxSince {
		out.FX = t
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handlePush(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Mutations []groups.Mutation `json:"mutations"`
	}
	if decodeJSONLimit(w, r, &in, maxPushBodyBytes) != nil {
		return
	}
	if len(in.Mutations) > groups.MaxPushMutations {
		writeError(w, http.StatusRequestEntityTooLarge, "too_many_mutations", "Send at most 100 mutations at a time.")
		return
	}
	results, err := s.groups.Push(r.Context(), current(r).user, in.Mutations)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

// --- Group photo ------------------------------------------------------------

var (
	photoUploadPath      = regexp.MustCompile(`^/api/groups/[^/]+/photo$`)
	attachmentUploadPath = regexp.MustCompile(`^/api/groups/[^/]+/expenses/[^/]+/attachments/[^/]+$`)
	ocrScanPath          = regexp.MustCompile(`^/api/groups/[^/]+/ocr/scan$`)
)

// isPhotoUpload lets the binary image upload routes (group photo, receipt
// attachment, receipt OCR scan) through the JSON-only check; the Origin check
// still applies and the bytes are sniffed.
func isPhotoUpload(r *http.Request) bool {
	okPath := (r.Method == http.MethodPut && (photoUploadPath.MatchString(r.URL.Path) || attachmentUploadPath.MatchString(r.URL.Path))) ||
		(r.Method == http.MethodPost && ocrScanPath.MatchString(r.URL.Path))
	if !okPath {
		return false
	}
	switch r.Header.Get("Content-Type") {
	case "image/jpeg", "image/png", "image/webp":
		return true
	}
	return false
}

func (s *Server) handleSetPhoto(w http.ResponseWriter, r *http.Request) {
	if !isPhotoUpload(r) {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_image", "Use a JPEG, PNG or WebP photo.")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, groups.MaxPhotoBytes))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Choose a photo under 2 MB.")
		return
	}
	g, err := s.groups.SetPhoto(r.Context(), current(r).user, chi.URLParam(r, "groupID"), data)
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Server) handleDeletePhoto(w http.ResponseWriter, r *http.Request) {
	g, err := s.groups.RemovePhoto(r.Context(), current(r).user, chi.URLParam(r, "groupID"))
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func servePhoto(w http.ResponseWriter, r *http.Request, p groups.Photo) {
	defer p.Body.Close()
	h := w.Header()
	h.Set("Content-Type", p.ContentType)
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cache-Control", "private, no-store")
	http.ServeContent(w, r, "", p.Info.ModTime(), p.Body)
}

func (s *Server) handleGetPhoto(w http.ResponseWriter, r *http.Request) {
	p, err := s.groups.OpenPhoto(r.Context(), current(r).user, chi.URLParam(r, "groupID"))
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	servePhoto(w, r, p)
}

// --- Invites ----------------------------------------------------------------

func (s *Server) handleCreateInvite(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email         string `json:"email"`
		ClaimMemberID string `json:"claim_member_id"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	user := current(r).user
	if in.Email != "" {
		// One account can't drain the server-wide email quota.
		if ok, _ := s.inviteMailLimiter.allow(user.ID); !ok {
			writeError(w, http.StatusTooManyRequests, "rate_limited", "You've sent a lot of email invites today. Share the link instead.")
			return
		}
	}
	out, err := s.groups.CreateInvite(r.Context(), user, chi.URLParam(r, "groupID"), groups.InviteInput{Email: in.Email, ClaimMemberID: in.ClaimMemberID})
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleListInvites(w http.ResponseWriter, r *http.Request) {
	out, err := s.groups.ListInvites(r.Context(), current(r).user, chi.URLParam(r, "groupID"))
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRevokeInvite(w http.ResponseWriter, r *http.Request) {
	if err := s.groups.RevokeInvite(r.Context(), current(r).user, chi.URLParam(r, "groupID"), chi.URLParam(r, "inviteID")); err != nil {
		s.groupFailure(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleInvitePreview(w http.ResponseWriter, r *http.Request) {
	viewer := ""
	if si := current(r); si != nil {
		viewer = si.user.ID
	}
	tok := chi.URLParam(r, "token")
	out, err := s.groups.PreviewInvite(r.Context(), tok, viewer)
	if err == nil {
		writeJSON(w, http.StatusOK, out)
		return
	}
	var ge *groups.Error
	if errors.As(err, &ge) && ge.Code == "invalid_invite" {
		if appPreview, appErr := s.auth.PreviewAppInvite(r.Context(), tok); appErr == nil {
			writeJSON(w, http.StatusOK, appPreview)
			return
		}
	}
	s.groupFailure(w, r, err)
}

func (s *Server) handleInviteAccept(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ClaimMemberID string `json:"claim_member_id"`
	}
	if r.ContentLength != 0 {
		if decodeJSON(w, r, &in) != nil {
			return
		}
	}
	groupID, err := s.groups.AcceptInvite(r.Context(), current(r).user, chi.URLParam(r, "token"), in.ClaimMemberID)
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"group_id": groupID})
}

// --- Guest view -------------------------------------------------------------

func (s *Server) handleRotateGuestLink(w http.ResponseWriter, r *http.Request) {
	out, err := s.groups.RotateGuestLink(r.Context(), current(r).user, chi.URLParam(r, "groupID"))
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRevokeGuestLink(w http.ResponseWriter, r *http.Request) {
	if err := s.groups.RevokeGuestLink(r.Context(), current(r).user, chi.URLParam(r, "groupID")); err != nil {
		s.groupFailure(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleGuestView(w http.ResponseWriter, r *http.Request) {
	out, err := s.groups.GuestSnapshot(r.Context(), chi.URLParam(r, "token"))
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleGuestPhoto(w http.ResponseWriter, r *http.Request) {
	p, err := s.groups.OpenGuestPhoto(r.Context(), chi.URLParam(r, "token"))
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	servePhoto(w, r, p)
}

// --- Attachments ------------------------------------------------------------

func (s *Server) handleUploadAttachment(w http.ResponseWriter, r *http.Request) {
	if !isPhotoUpload(r) {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_image", "Use a JPEG, PNG or WebP photo.")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, groups.MaxAttachmentBytes))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Choose a photo under 2 MB.")
		return
	}
	a, err := s.groups.AddAttachment(r.Context(), current(r).user, chi.URLParam(r, "groupID"), chi.URLParam(r, "expenseID"), chi.URLParam(r, "attachmentID"), data)
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, a)
}

func (s *Server) handleGetAttachment(w http.ResponseWriter, r *http.Request) {
	p, err := s.groups.OpenAttachment(r.Context(), current(r).user, chi.URLParam(r, "groupID"), chi.URLParam(r, "attachmentID"))
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	servePhoto(w, r, p)
}

// --- Activity ---------------------------------------------------------------

func (s *Server) handleActivity(w http.ResponseWriter, r *http.Request) {
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	out, err := s.groups.Activity(r.Context(), current(r).user, chi.URLParam(r, "groupID"), before, limit)
	if err != nil {
		s.groupFailure(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// --- Payment details ----------------------------------------------------------

func (s *Server) handleSetPaymentInfo(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PaymentInfo []groups.PaymentHandle `json:"payment_info"`
	}
	if decodeJSON(w, r, &in) != nil {
		return
	}
	user := current(r).user
	if _, err := s.groups.SetPaymentInfo(r.Context(), user.ID, in.PaymentInfo); err != nil {
		s.groupFailure(w, r, err)
		return
	}
	u, err := s.auth.User(r.Context(), user.ID)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, toMe(u))
}
