package api

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

func TestAppInvitesFlowAndAuthorization(t *testing.T) {
	e := newEnv(t, opts{registrationMode: "invite_only"})

	// Unauthenticated callers cannot list or create app invites.
	anon := e.client()
	if r := anon.do("GET", "/api/me/invites", nil); r.status != http.StatusUnauthorized {
		t.Fatalf("anon GET /api/me/invites = %d, want 401", r.status)
	}
	if r := anon.do("POST", "/api/me/invites", map[string]string{}); r.status != http.StatusUnauthorized {
		t.Fatalf("anon POST /api/me/invites = %d, want 401", r.status)
	}

	// Bootstrap first user (Alice).
	alice := e.client()
	if r := alice.do("POST", "/api/auth/register", map[string]string{
		"username": "alice", "password": "correct horse battery", "name": "Alice",
	}); r.status != http.StatusOK {
		t.Fatalf("alice register = %d: %s", r.status, r.raw)
	}

	// Create a shareable multi-use app invite.
	created := alice.do("POST", "/api/me/invites", map[string]string{})
	if created.status != http.StatusOK {
		t.Fatalf("create app invite = %d: %s", created.status, created.raw)
	}
	urlStr, _ := created.body["url"].(string)
	_, token, ok := strings.Cut(urlStr, "/invite/")
	if !ok || token == "" {
		t.Fatalf("unexpected invite url: %q", urlStr)
	}
	invObj, _ := created.body["invite"].(map[string]any)
	invID, _ := invObj["id"].(string)

	// Preview works anonymously and identifies itself as an app invite.
	prev := anon.do("GET", "/api/invites/"+token, nil)
	if prev.status != http.StatusOK {
		t.Fatalf("preview app invite = %d: %s", prev.status, prev.raw)
	}
	if prev.body["kind"] != "app" || prev.body["invited_by"] != "Alice" {
		t.Fatalf("unexpected preview: %v", prev.body)
	}

	// Register Bob and Carol with the same multi-use app invite (invite_only mode).
	bob := e.client()
	rBob := bob.registerWithInvite("bob", "correct horse battery", "", token)
	if rBob.status != http.StatusOK {
		t.Fatalf("bob register with app invite = %d: %s", rBob.status, rBob.raw)
	}
	if rBob.body["app_invite_used"] != true {
		t.Fatalf("expected app_invite_used=true, got %v", rBob.body["app_invite_used"])
	}
	// Bob should not belong to any groups.
	pullBob := bob.do("GET", "/api/sync/pull?since=0", nil)
	if pullBob.status != http.StatusOK {
		t.Fatalf("bob pull = %d", pullBob.status)
	}
	if gids, _ := pullBob.body["group_ids"].([]any); len(gids) != 0 {
		t.Fatalf("bob should have 0 groups, got %v", gids)
	}

	carol := e.client()
	if r := carol.registerWithInvite("carol", "correct horse battery", "", token); r.status != http.StatusOK {
		t.Fatalf("carol register with multi-use app invite = %d: %s", r.status, r.raw)
	}

	// Alice sees uses == 2 in GET /api/me/invites.
	list := alice.do("GET", "/api/me/invites", nil)
	if list.status != http.StatusOK {
		t.Fatalf("list app invites = %d", list.status)
	}
	var invites []struct {
		ID   string `json:"id"`
		Uses int64  `json:"uses"`
	}
	if err := json.Unmarshal(list.raw, &invites); err != nil {
		t.Fatal(err)
	}
	if len(invites) != 1 || invites[0].ID != invID || invites[0].Uses != 2 {
		t.Fatalf("unexpected invites list: %+v", invites)
	}

	// Authorization boundary: Bob cannot revoke Alice's app invite.
	if r := bob.do("DELETE", "/api/me/invites/"+invID, nil); r.status != http.StatusNotFound {
		t.Fatalf("bob revoke alice invite = %d, want 404", r.status)
	}

	// Alice revokes it → preview fails and registration fails.
	if r := alice.do("DELETE", "/api/me/invites/"+invID, nil); r.status != http.StatusNoContent {
		t.Fatalf("alice revoke = %d", r.status)
	}
	if r := anon.do("GET", "/api/invites/"+token, nil); r.status != http.StatusNotFound {
		t.Fatalf("revoked preview = %d, want 404", r.status)
	}
	dave := e.client()
	if r := dave.registerWithInvite("dave", "correct horse battery", "", token); r.status != http.StatusForbidden || r.errCode() != "invite_required" {
		t.Fatalf("register with revoked invite = %d (%s), want 403 invite_required", r.status, r.errCode())
	}

	// Single-use email app invite: works once, sends email, then rejects a second user.
	emailed := alice.do("POST", "/api/me/invites", map[string]string{"email": "dave@example.com"})
	if emailed.status != http.StatusOK {
		t.Fatalf("email app invite = %d: %s", emailed.status, emailed.raw)
	}
	if emailed.body["email_status"] != "sent" {
		t.Fatalf("email_status = %v, want sent", emailed.body["email_status"])
	}
	msgs := e.mail.all()
	if len(msgs) != 1 || msgs[0].To != "dave@example.com" {
		t.Fatalf("expected 1 invite email to dave@example.com, got %+v", msgs)
	}
	_, emailTok, _ := strings.Cut(emailed.body["url"].(string), "/invite/")
	if r := dave.registerWithInvite("dave", "correct horse battery", "", emailTok); r.status != http.StatusOK {
		t.Fatalf("dave register with email app invite = %d: %s", r.status, r.raw)
	}
	// Second use must fail and preview must return 404.
	eve := e.client()
	if r := eve.registerWithInvite("eve", "correct horse battery", "", emailTok); r.status != http.StatusForbidden || r.errCode() != "invite_required" {
		t.Fatalf("second use of single-use app invite = %d (%s), want 403 invite_required", r.status, r.errCode())
	}
	if r := anon.do("GET", "/api/invites/"+emailTok, nil); r.status != http.StatusNotFound {
		t.Fatalf("used single-use preview = %d, want 404", r.status)
	}
}

func TestAppInvitesBlockedWhenRegistrationClosed(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "closed.db")
	e := newEnv(t, opts{dbPath: dbPath, registrationMode: "open"})
	alice := e.client()
	if r := alice.register("alice", "correct horse battery", ""); r.status != http.StatusOK {
		t.Fatalf("register = %d", r.status)
	}
	// Re-open the same DB with registration closed.
	e2 := newEnv(t, opts{dbPath: dbPath, registrationMode: "closed"})
	c := e2.client()
	if r := c.do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "correct horse battery"}); r.status != http.StatusOK {
		t.Fatalf("login = %d", r.status)
	}
	if r := c.do("POST", "/api/me/invites", map[string]string{}); r.status != http.StatusForbidden || r.errCode() != "registration_closed" {
		t.Fatalf("closed POST /api/me/invites = %d (%s), want 403 registration_closed", r.status, r.errCode())
	}
}
