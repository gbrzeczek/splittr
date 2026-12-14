package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/config"
	"github.com/gbrzeczek/splittr/backend/internal/db"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/groups"
	"github.com/gbrzeczek/splittr/backend/internal/mail"
	"github.com/gbrzeczek/splittr/backend/internal/ocr"
	"github.com/gbrzeczek/splittr/backend/internal/push"
	"github.com/gbrzeczek/splittr/backend/internal/storage"
)

type outbox struct {
	mu   sync.Mutex
	msgs []mail.Message
}

func (o *outbox) Send(_ context.Context, m mail.Message) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.msgs = append(o.msgs, m)
	return nil
}

func (o *outbox) all() []mail.Message {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]mail.Message(nil), o.msgs...)
}

type env struct {
	t      *testing.T
	srv    *httptest.Server
	db     *sql.DB
	auth   *auth.Service
	groups *groups.Service
	mail   *outbox
	cfg    config.Config
	clock  *time.Time
	push   *push.Dispatcher
}

type opts struct {
	dbPath           string
	mailLimit        int
	ipHeader         string
	registrationMode string
	// push configures VAPID keys and a dispatcher (env.push).
	push bool
	// ocrBin enables receipt scanning using the given binary path.
	ocrBin string
}

func newEnv(t *testing.T, o opts) *env {
	t.Helper()
	if o.dbPath == "" {
		o.dbPath = filepath.Join(t.TempDir(), "test.db")
	}
	if o.mailLimit == 0 {
		o.mailLimit = 90
	}
	env := &env{t: t, mail: &outbox{}}
	srv := httptest.NewUnstartedServer(nil)
	cfg, err := config.Load(func(k string) string {
		switch k {
		case "SPLITTR_BASE_URL":
			_, port, _ := strings.Cut(srv.Listener.Addr().String(), ":")
			return "http://localhost:" + port
		case "SPLITTR_CLIENT_IP_HEADER":
			return o.ipHeader
		case "SPLITTR_REGISTRATION_MODE":
			return o.registrationMode
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg.MailDailyLimit = o.mailLimit
	sqlDB, err := db.Open(context.Background(), o.dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB.Close() })
	log := slog.New(slog.NewTextHandler(testLogOut, nil))
	mailer := mail.New(dbq.New(sqlDB), "", "", cfg.MailDailyLimit, log).WithTransport(env.mail)
	a, err := auth.NewService(sqlDB, cfg, mailer, log)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	env.clock = &now
	a.Now = func() time.Time { return *env.clock }
	mailer.Now = a.Now
	a.Go = func(f func()) { f() }
	g := groups.NewService(sqlDB, cfg, mailer, storage.New(filepath.Join(t.TempDir(), "media")), log)
	g.Now = a.Now
	var p *push.Dispatcher
	if o.push {
		pub, priv, err := push.GenerateKeys()
		if err != nil {
			t.Fatal(err)
		}
		cfg.VAPIDPublicKey, cfg.VAPIDPrivateKey, cfg.VAPIDSubject = pub, priv, "mailto:ops@example.com"
		p = push.New(sqlDB, push.Config{PublicKey: pub, PrivateKey: priv, Subject: cfg.VAPIDSubject}, log)
		p.Now = a.Now
		env.push = p
	}
	apiSrv := New(cfg, a, g, p, log, nil)
	apiSrv.SetHealthPing(sqlDB.PingContext)
	if o.ocrBin != "" {
		apiSrv.SetOCR(ocr.New(ocr.Config{Bin: o.ocrBin, Engine: "ocrs", Timeout: 5 * time.Second}, log))
	}
	srv.Config.Handler = apiSrv
	srv.Start()
	t.Cleanup(srv.Close)
	env.srv, env.db, env.auth, env.cfg, env.groups = srv, sqlDB, a, cfg, g
	return env
}

type client struct {
	e    *env
	http *http.Client
	hdr  map[string]string
}

func (e *env) client() *client {
	jar, _ := cookiejar.New(nil)
	return &client{e: e, http: &http.Client{Jar: jar}, hdr: map[string]string{}}
}

type resp struct {
	status int
	body   map[string]any
	raw    []byte
	header http.Header
}

func (r resp) errCode() string {
	if e, ok := r.body["error"].(map[string]any); ok {
		c, _ := e["code"].(string)
		return c
	}
	return ""
}

func (c *client) do(method, path string, body any) resp {
	c.e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.e.srv.URL+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Origin", c.e.cfg.Origin())
	for k, v := range c.hdr {
		if v == "" {
			req.Header.Del(k)
		} else {
			req.Header.Set(k, v)
		}
	}
	res, err := c.http.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	out := resp{status: res.StatusCode, raw: raw, header: res.Header}
	_ = json.Unmarshal(raw, &out.body)
	return out
}

func (c *client) register(username, password, email string) resp {
	return c.do("POST", "/api/auth/register", map[string]string{"username": username, "password": password, "email": email})
}

func (c *client) registerWithInvite(username, password, email, inviteToken string) resp {
	return c.do("POST", "/api/auth/register", map[string]string{
		"username": username, "password": password, "email": email, "invite_token": inviteToken,
	})
}

// seedInvite inserts an active multi-use group invite directly into SQLite
// (under a hidden seed group, touching no sync_log rows or user memberships)
// so tests setting up multiple independent accounts exercise the real
// invite-only registration path.
func (e *env) seedInvite() string {
	e.t.Helper()
	now := e.clock.UnixMilli()
	token, hash := auth.NewToken()
	seedUser := "00000000-0000-7000-8000-000000000001"
	seedGroup := "00000000-0000-7000-8000-000000000002"
	_, err := e.db.Exec(`INSERT OR IGNORE INTO users (id, username, name, default_currency, webauthn_handle, created_at, updated_at)
		VALUES (?, '_seed', 'Seed', 'EUR', X'01', ?, ?)`, seedUser, now, now)
	if err != nil {
		e.t.Fatal(err)
	}
	_, err = e.db.Exec(`INSERT OR IGNORE INTO groups (id, name, kind, default_currency, created_by, created_at, version, updated_at)
		VALUES (?, 'Seed', 'other', 'EUR', ?, ?, 1, ?)`, seedGroup, seedUser, now, now)
	if err != nil {
		e.t.Fatal(err)
	}
	_, err = e.db.Exec(`INSERT INTO group_invites (id, group_id, token_hash, created_by, created_at, expires_at)
		VALUES (?, ?, ?, ?, ?, ?)`, id7(), seedGroup, hash, seedUser, now, now+(14*24*time.Hour).Milliseconds())
	if err != nil {
		e.t.Fatal(err)
	}
	return token
}

func TestRegisterLoginMe(t *testing.T) {
	e := newEnv(t, opts{})
	c := e.client()

	if r := c.do("GET", "/api/auth/config", nil); r.status != 200 || r.body["invite_only"] != false || r.body["registration_mode"] != "open" {
		t.Fatalf("auth config before first user: %d %s", r.status, r.raw)
	}
	if r := c.do("GET", "/api/me", nil); r.status != 401 || r.errCode() != "unauthenticated" {
		t.Fatalf("me before login: %d %s", r.status, r.raw)
	}
	r := c.register("Alice", "correct horse", "Alice@Example.com")
	if r.status != 200 || r.body["username"] != "alice" || r.body["email"] != "alice@example.com" {
		t.Fatalf("register: %d %s", r.status, r.raw)
	}
	if r := c.do("GET", "/api/auth/config", nil); r.status != 200 || r.body["invite_only"] != true || r.body["registration_mode"] != "invite_only" {
		t.Fatalf("auth config after first user: %d %s", r.status, r.raw)
	}
	if r := c.do("GET", "/api/me", nil); r.status != 200 || r.body["username"] != "alice" || r.body["has_password"] != true {
		t.Fatalf("me: %d %s", r.status, r.raw)
	}
	if strings.Contains(string(c.do("GET", "/api/me", nil).raw), "password_hash") {
		t.Fatal("me leaks password hash")
	}

	// Without an invite token, further registrations are refused before uniqueness checks.
	c2 := e.client()
	if r := c2.register("ALICE", "another pass", ""); r.status != 403 || r.errCode() != "invite_required" {
		t.Fatalf("uninvited register: %d %s", r.status, r.raw)
	}

	// With a valid invite: duplicate username (case-insensitive), email and short password.
	inv := e.seedInvite()
	if r := c2.registerWithInvite("ALICE", "another pass", "", inv); r.status != 422 || r.errCode() != "taken" {
		t.Fatalf("dup username: %d %s", r.status, r.raw)
	}
	if r := c2.registerWithInvite("bob", "another pass", "alice@example.com", inv); r.status != 422 || r.errCode() != "taken" {
		t.Fatalf("dup email: %d %s", r.status, r.raw)
	}
	if r := c2.registerWithInvite("bob", "short", "", inv); r.status != 422 || r.errCode() != "too_short" {
		t.Fatalf("short password: %d %s", r.status, r.raw)
	}

	// Login by username and by email.
	for _, id := range []string{"alice", "ALICE@example.com"} {
		c3 := e.client()
		if r := c3.do("POST", "/api/auth/login", map[string]string{"identifier": id, "password": "correct horse"}); r.status != 200 {
			t.Fatalf("login %s: %d %s", id, r.status, r.raw)
		}
		if r := c3.do("GET", "/api/me", nil); r.status != 200 {
			t.Fatalf("me after login: %d", r.status)
		}
	}

	// Logout ends the session.
	if r := c.do("POST", "/api/auth/logout", nil); r.status != 204 {
		t.Fatalf("logout: %d", r.status)
	}
	if r := c.do("GET", "/api/me", nil); r.status != 401 {
		t.Fatalf("me after logout: %d", r.status)
	}
}

func TestLoginErrorsAreGeneric(t *testing.T) {
	e := newEnv(t, opts{})
	e.client().register("alice", "correct horse", "")
	c := e.client()
	wrong := c.do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "nope nope"})
	unknown := c.do("POST", "/api/auth/login", map[string]string{"identifier": "nobody", "password": "nope nope"})
	if wrong.status != 401 || unknown.status != 401 || string(wrong.raw) != string(unknown.raw) {
		t.Fatalf("responses differ: %d %s / %d %s", wrong.status, wrong.raw, unknown.status, unknown.raw)
	}
}

func TestLockoutPersistsAndCoversUnknownAccounts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "lock.db")
	e := newEnv(t, opts{dbPath: path})
	e.client().register("alice", "correct horse", "")

	for _, ident := range []string{"alice", "ghost"} {
		c := e.client()
		for i := 0; i < 5; i++ {
			// Different client IPs per attempt are not needed: the IP limit is 10.
			if r := c.do("POST", "/api/auth/login", map[string]string{"identifier": ident, "password": "wrong pass"}); r.status != 401 {
				t.Fatalf("%s attempt %d: %d %s", ident, i, r.status, r.raw)
			}
		}
		e.srv.Close() // fresh rate limiter per identifier
		e = newEnv(t, opts{dbPath: path})
		c = e.client()
		r := c.do("POST", "/api/auth/login", map[string]string{"identifier": ident, "password": "correct horse"})
		if r.status != 429 || r.errCode() != "locked" || r.header.Get("Retry-After") == "" {
			t.Fatalf("%s should be locked across restarts: %d %s", ident, r.status, r.raw)
		}
	}

	// After the 5-minute cooldown the right password works and clears the counter.
	*e.clock = e.clock.Add(6 * time.Minute)
	c := e.client()
	if r := c.do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "correct horse"}); r.status != 200 {
		t.Fatalf("login after cooldown: %d %s", r.status, r.raw)
	}
	q := dbq.New(e.db)
	if _, err := q.GetLoginThrottle(context.Background(), "i:ghost"); err != nil {
		t.Fatalf("unknown identifier throttle should exist: %v", err)
	}
}

func TestCooldownIsProgressive(t *testing.T) {
	e := newEnv(t, opts{})
	e.client().register("alice", "correct horse", "")
	ctx := context.Background()
	fail := func() error { _, err := e.auth.Login(ctx, "alice", "wrong pass"); return err }
	for i := 0; i < 5; i++ {
		_ = fail()
	}
	for _, want := range []time.Duration{5 * time.Minute, 5 * time.Minute, 5 * time.Minute, 5 * time.Minute, 5 * time.Minute, 15 * time.Minute} {
		*e.clock = e.clock.Add(want + time.Second)
		_ = fail()
	}
	_, err := e.auth.Login(ctx, "alice", "correct horse")
	le, ok := err.(*auth.LockedError)
	if !ok || le.RetryAfter <= 5*time.Minute {
		t.Fatalf("after 10+ failures expected a 15-minute lock, got %v", err)
	}
}

func TestRateLimitPerIP(t *testing.T) {
	e := newEnv(t, opts{ipHeader: "CF-Connecting-IP"})
	c := e.client()
	c.hdr["CF-Connecting-IP"] = "203.0.113.7"
	for i := 0; i < 10; i++ {
		if r := c.do("POST", "/api/auth/login", map[string]string{"identifier": "u" + string(rune('a'+i)), "password": "whatever1"}); r.status != 401 {
			t.Fatalf("attempt %d: %d", i, r.status)
		}
	}
	r := c.do("POST", "/api/auth/login", map[string]string{"identifier": "zz", "password": "whatever1"})
	if r.status != 429 || r.errCode() != "rate_limited" {
		t.Fatalf("11th attempt: %d %s", r.status, r.raw)
	}
	c.hdr["CF-Connecting-IP"] = "203.0.113.8"
	if r := c.do("POST", "/api/auth/login", map[string]string{"identifier": "zz", "password": "whatever1"}); r.status != 401 {
		t.Fatalf("other IP should not be limited: %d", r.status)
	}
}

func TestCrossSiteRequestsRefused(t *testing.T) {
	e := newEnv(t, opts{})
	c := e.client()
	c.hdr["Origin"] = "https://evil.example"
	if r := c.register("alice", "correct horse", ""); r.status != 403 || r.errCode() != "bad_origin" {
		t.Fatalf("foreign origin: %d %s", r.status, r.raw)
	}
	c.hdr["Origin"] = ""
	c.hdr["Sec-Fetch-Site"] = "cross-site"
	if r := c.register("alice", "correct horse", ""); r.status != 403 {
		t.Fatalf("cross-site fetch: %d %s", r.status, r.raw)
	}
	c.hdr["Sec-Fetch-Site"] = ""
	c.hdr["Content-Type"] = "text/plain"
	if r := c.register("alice", "correct horse", ""); r.status != 415 {
		t.Fatalf("form post: %d %s", r.status, r.raw)
	}
}

var linkRe = regexp.MustCompile(`/auth/(magic|reset)#token=([A-Za-z0-9_-]+)`)

func lastLink(t *testing.T, e *env) (string, string) {
	t.Helper()
	msgs := e.mail.all()
	if len(msgs) == 0 {
		t.Fatal("no email sent")
	}
	m := linkRe.FindStringSubmatch(msgs[len(msgs)-1].Text)
	if m == nil {
		t.Fatalf("no link in %q", msgs[len(msgs)-1].Text)
	}
	return m[1], m[2]
}

func TestMagicLink(t *testing.T) {
	e := newEnv(t, opts{})
	e.client().register("alice", "correct horse", "alice@example.com")
	c := e.client()

	known := c.do("POST", "/api/auth/magic-link", map[string]string{"email": "Alice@example.com"})
	unknown := c.do("POST", "/api/auth/magic-link", map[string]string{"email": "nobody@example.com"})
	if known.status != 202 || string(known.raw) != string(unknown.raw) {
		t.Fatalf("magic-link responses differ: %s / %s", known.raw, unknown.raw)
	}
	if n := len(e.mail.all()); n != 1 {
		t.Fatalf("want 1 email, got %d", n)
	}
	kind, token := lastLink(t, e)
	if kind != "magic" {
		t.Fatalf("kind %s", kind)
	}
	var stored int
	if err := e.db.QueryRow(`SELECT COUNT(*) FROM magic_links WHERE token_hash = ?`, []byte(token)).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != 0 {
		t.Fatal("raw token stored in the database")
	}

	if r := c.do("POST", "/api/auth/magic-link/verify", map[string]string{"token": token}); r.status != 200 {
		t.Fatalf("verify: %d %s", r.status, r.raw)
	}
	if r := c.do("GET", "/api/me", nil); r.status != 200 {
		t.Fatalf("me: %d", r.status)
	}
	if r := e.client().do("POST", "/api/auth/magic-link/verify", map[string]string{"token": token}); r.status != 400 || r.errCode() != "invalid_token" {
		t.Fatalf("reuse: %d %s", r.status, r.raw)
	}

	// Expiry (advance past the 60s per-account cooldown so a fresh link is sent).
	*e.clock = e.clock.Add(2 * time.Minute)
	c.do("POST", "/api/auth/magic-link", map[string]string{"email": "alice@example.com"})
	if n := len(e.mail.all()); n != 2 {
		t.Fatalf("want 2 emails after cooldown, got %d", n)
	}
	_, token = lastLink(t, e)
	*e.clock = e.clock.Add(16 * time.Minute)
	if r := e.client().do("POST", "/api/auth/magic-link/verify", map[string]string{"token": token}); r.errCode() != "invalid_token" {
		t.Fatalf("expired: %d %s", r.status, r.raw)
	}
}

func TestMailDailyLimit(t *testing.T) {
	e := newEnv(t, opts{mailLimit: 2})
	e.client().register("alice", "correct horse", "alice@example.com")
	c := e.client()
	for i := 0; i < 4; i++ {
		if i > 0 {
			// Advance past the per-account magic-link cooldown so we exercise the daily quota.
			*e.clock = e.clock.Add(2 * time.Minute)
		}
		if r := c.do("POST", "/api/auth/magic-link", map[string]string{"email": "alice@example.com"}); r.status != 202 {
			t.Fatalf("request %d: %d", i, r.status)
		}
	}
	if n := len(e.mail.all()); n != 2 {
		t.Fatalf("want 2 emails under the daily limit, got %d", n)
	}
	*e.clock = e.clock.Add(24 * time.Hour)
	c.do("POST", "/api/auth/magic-link", map[string]string{"email": "alice@example.com"})
	if n := len(e.mail.all()); n != 3 {
		t.Fatalf("limit should reset the next day, got %d", n)
	}
}

func TestPasswordResetSignsOutEverywhere(t *testing.T) {
	e := newEnv(t, opts{})
	a := e.client()
	a.register("alice", "correct horse", "alice@example.com")
	b := e.client()
	b.do("POST", "/api/auth/password-reset", map[string]string{"email": "alice@example.com"})
	kind, token := lastLink(t, e)
	if kind != "reset" {
		t.Fatalf("kind %s", kind)
	}
	// A reset token is not a sign-in token.
	if r := b.do("POST", "/api/auth/magic-link/verify", map[string]string{"token": token}); r.errCode() != "invalid_token" {
		t.Fatalf("reset token accepted as magic link: %d", r.status)
	}
	if r := b.do("POST", "/api/auth/password-reset/confirm", map[string]string{"token": token, "password": "new password!"}); r.status != 200 {
		t.Fatalf("confirm: %d %s", r.status, r.raw)
	}
	if r := a.do("GET", "/api/me", nil); r.status != 401 {
		t.Fatalf("old session survived reset: %d", r.status)
	}
	if r := b.do("GET", "/api/me", nil); r.status != 200 {
		t.Fatalf("new session: %d", r.status)
	}
	if r := e.client().do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "new password!"}); r.status != 200 {
		t.Fatalf("login with new password: %d", r.status)
	}
}

func TestChangePasswordAndLogoutAll(t *testing.T) {
	e := newEnv(t, opts{})
	a := e.client()
	a.register("alice", "correct horse", "")
	b := e.client()
	b.do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "correct horse"})

	if r := a.do("POST", "/api/auth/password", map[string]string{"current_password": "wrong", "new_password": "battery staple"}); r.status != 422 || r.errCode() != "wrong" {
		t.Fatalf("wrong current: %d %s", r.status, r.raw)
	}
	if r := a.do("POST", "/api/auth/password", map[string]string{"current_password": "correct horse", "new_password": "battery staple"}); r.status != 204 {
		t.Fatalf("change: %d %s", r.status, r.raw)
	}
	if r := a.do("GET", "/api/me", nil); r.status != 200 {
		t.Fatalf("current device should stay signed in: %d", r.status)
	}
	if r := b.do("GET", "/api/me", nil); r.status != 401 {
		t.Fatalf("other device should be signed out: %d", r.status)
	}

	b.do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "battery staple"})
	if r := a.do("POST", "/api/auth/logout-all", nil); r.status != 204 {
		t.Fatalf("logout-all: %d", r.status)
	}
	for _, c := range []*client{a, b} {
		if r := c.do("GET", "/api/me", nil); r.status != 401 {
			t.Fatalf("session survived logout-all: %d", r.status)
		}
	}
}

func TestSessionExpiresAndSlides(t *testing.T) {
	e := newEnv(t, opts{})
	c := e.client()
	c.register("alice", "correct horse", "")

	// Within the 1-hour touch window, /api/me does not re-issue the cookie.
	r := c.do("GET", "/api/me", nil)
	if r.status != 200 {
		t.Fatalf("immediate /api/me: %d", r.status)
	}
	if len(r.header.Values("Set-Cookie")) != 0 {
		t.Fatalf("expected no Set-Cookie within touch step, got %v", r.header.Values("Set-Cookie"))
	}

	// After 364 days (still inside 1-year TTL), /api/me slides both DB expiry
	// and re-issues the cookie with a fresh 1-year Max-Age.
	*e.clock = e.clock.Add(364 * 24 * time.Hour)
	r = c.do("GET", "/api/me", nil)
	if r.status != 200 {
		t.Fatalf("day 364: %d", r.status)
	}
	cookies := r.header.Values("Set-Cookie")
	if len(cookies) != 1 || !strings.Contains(cookies[0], "splittr_session=") || !strings.Contains(cookies[0], "Max-Age=31536000") {
		t.Fatalf("expected refreshed 1-year session cookie, got %v", cookies)
	}

	// Slides forward another year on the previous request.
	*e.clock = e.clock.Add(364 * 24 * time.Hour)
	if r := c.do("GET", "/api/me", nil); r.status != 200 {
		t.Fatalf("day 728 after slide: %d", r.status)
	}

	// Signing out all devices after >1h emits a single clearing Set-Cookie
	// (the middleware refresh is replaced, not duplicated).
	c2 := e.client()
	if r := c2.do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "correct horse"}); r.status != 200 {
		t.Fatalf("login c2: %d", r.status)
	}
	*e.clock = e.clock.Add(2 * time.Hour)
	lr := c2.do("POST", "/api/auth/logout-all", nil)
	if lr.status != 204 {
		t.Fatalf("logout-all: %d", lr.status)
	}
	if lc := lr.header.Values("Set-Cookie"); len(lc) != 1 || !strings.Contains(lc[0], "Max-Age=0") {
		t.Fatalf("expected single clearing Set-Cookie on logout-all, got %v", lc)
	}

	// Fresh login expires after 366 idle days.
	c3 := e.client()
	if r := c3.do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "correct horse"}); r.status != 200 {
		t.Fatalf("login c3: %d", r.status)
	}
	*e.clock = e.clock.Add(366 * 24 * time.Hour)
	if r := c3.do("GET", "/api/me", nil); r.status != 401 {
		t.Fatalf("expired session accepted: %d", r.status)
	}
}

func TestSessionTokensStoredHashed(t *testing.T) {
	e := newEnv(t, opts{})
	c := e.client()
	c.register("alice", "correct horse", "")
	u, _ := http.NewRequest("GET", e.srv.URL, nil)
	var token string
	for _, ck := range c.http.Jar.Cookies(u.URL) {
		if ck.Name == "splittr_session" {
			token = ck.Value
		}
	}
	if token == "" {
		t.Fatal("no session cookie")
	}
	var n int
	if err := e.db.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, auth.HashToken(token)).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatal("session not found by hash")
	}
	if err := e.db.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, []byte(token)).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatal("raw token stored")
	}
}

func TestPasskeyCeremonies(t *testing.T) {
	e := newEnv(t, opts{})
	c := e.client()
	if r := c.do("POST", "/api/auth/passkeys/register/begin", nil); r.status != 401 {
		t.Fatalf("register begin needs a session: %d", r.status)
	}
	c.register("alice", "correct horse", "")
	r := c.do("POST", "/api/auth/passkeys/register/begin", nil)
	pk, _ := r.body["publicKey"].(map[string]any)
	if r.status != 200 || pk == nil || pk["challenge"] == nil {
		t.Fatalf("register begin: %d %s", r.status, r.raw)
	}
	if rp, _ := pk["rp"].(map[string]any); rp["id"] != "localhost" {
		t.Fatalf("rp id: %v", pk["rp"])
	}
	if r := c.do("POST", "/api/auth/passkeys/register/finish", map[string]string{"id": "x"}); r.status != 400 || r.errCode() != "passkey_failed" {
		t.Fatalf("bogus registration: %d %s", r.status, r.raw)
	}
	// The ceremony is single-use.
	if r := c.do("POST", "/api/auth/passkeys/register/finish", map[string]string{"id": "x"}); r.errCode() != "passkey_failed" {
		t.Fatalf("replayed ceremony: %d %s", r.status, r.raw)
	}

	anon := e.client()
	r = anon.do("POST", "/api/auth/passkeys/login/begin", nil)
	if r.status != 200 || r.body["publicKey"] == nil {
		t.Fatalf("login begin: %d %s", r.status, r.raw)
	}
	if r := anon.do("POST", "/api/auth/passkeys/login/finish", map[string]string{"id": "x"}); r.status != 400 || r.errCode() != "passkey_failed" {
		t.Fatalf("bogus assertion: %d %s", r.status, r.raw)
	}
	if r := anon.do("GET", "/api/me", nil); r.status != 401 {
		t.Fatal("failed passkey login created a session")
	}
	if r := c.do("GET", "/api/auth/passkeys", nil); r.status != 200 || string(bytes.TrimSpace(r.raw)) != "[]" {
		t.Fatalf("list: %d %s", r.status, r.raw)
	}
}

func TestUpdateProfile(t *testing.T) {
	e := newEnv(t, opts{})
	c := e.client()
	c.register("alice", "correct horse", "")
	if r := c.do("PATCH", "/api/me", map[string]string{"name": "Alice K", "default_currency": "pln"}); r.status != 200 || r.body["default_currency"] != "PLN" || r.body["name"] != "Alice K" {
		t.Fatalf("update: %d %s", r.status, r.raw)
	}
	if r := c.do("PATCH", "/api/me", map[string]string{"name": "Alice", "default_currency": "euro"}); r.status != 422 {
		t.Fatalf("bad currency accepted: %d", r.status)
	}
	if r := c.do("PATCH", "/api/me", map[string]any{"name": "Alice", "default_currency": "EUR", "username": "root"}); r.status != 400 {
		t.Fatalf("unknown field accepted: %d", r.status)
	}
}

func TestUnknownAPIRouteIsJSON404(t *testing.T) {
	e := newEnv(t, opts{})
	if r := e.client().do("GET", "/api/nope", nil); r.status != 404 || r.errCode() != "not_found" {
		t.Fatalf("%d %s", r.status, r.raw)
	}
}

func TestInviteOnlyRegistrationAndNameSanitization(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()

	// First user bootstraps the server without an invite; newlines/tabs in name are collapsed.
	r := alice.do("POST", "/api/auth/register", map[string]string{
		"username": "alice", "password": "correct horse", "name": "  Alice\r\nSmith\tJr  ",
	})
	if r.status != 200 || r.body["name"] != "Alice Smith Jr" {
		t.Fatalf("bootstrap register/sanitize: %d %s", r.status, r.raw)
	}
	if r := alice.do("PATCH", "/api/me", map[string]string{"name": "Alice\nPhish\r\nLink", "default_currency": "EUR"}); r.status != 200 || r.body["name"] != "Alice Phish Link" {
		t.Fatalf("profile sanitize: %d %s", r.status, r.raw)
	}

	// Uninvited sign-up is rejected (missing or bogus token).
	stranger := e.client()
	if r := stranger.register("stranger", "correct horse", ""); r.status != 403 || r.errCode() != "invite_required" {
		t.Fatalf("missing invite: %d %s", r.status, r.raw)
	}
	if r := stranger.registerWithInvite("stranger", "correct horse", "", "bogus-token"); r.status != 403 || r.errCode() != "invite_required" {
		t.Fatalf("bogus invite: %d %s", r.status, r.raw)
	}

	// Create a real group invite from Alice and verify lifecycle checks.
	g := alice.createGroup("Trip")
	tok, ir := alice.invite(g.id, map[string]any{})
	if ir.status != 200 || tok == "" {
		t.Fatalf("invite: %d %s", ir.status, ir.raw)
	}
	invID := ir.body["invite"].(map[string]any)["id"].(string)

	// Valid invite lets Bob create an account, and still lets Bob join the group afterwards.
	bob := e.client()
	if r := bob.registerWithInvite("bob", "correct horse", "", tok); r.status != 200 || r.body["username"] != "bob" {
		t.Fatalf("invited register: %d %s", r.status, r.raw)
	}
	if r := bob.do("POST", "/api/invites/"+tok+"/accept", map[string]any{}); r.status != 200 {
		t.Fatalf("accept invite after register: %d %s", r.status, r.raw)
	}

	// Revoking the invite prevents further registrations with it.
	if r := alice.do("DELETE", "/api/groups/"+g.id+"/invites/"+invID, nil); r.status != 204 {
		t.Fatalf("revoke: %d %s", r.status, r.raw)
	}
	if r := e.client().registerWithInvite("carol", "correct horse", "", tok); r.status != 403 || r.errCode() != "invite_required" {
		t.Fatalf("revoked invite accepted: %d %s", r.status, r.raw)
	}

	// Expired invite is refused.
	tok2, _ := alice.invite(g.id, map[string]any{})
	*e.clock = e.clock.Add(15 * 24 * time.Hour)
	if r := e.client().registerWithInvite("carol", "correct horse", "", tok2); r.status != 403 || r.errCode() != "invite_required" {
		t.Fatalf("expired invite accepted: %d %s", r.status, r.raw)
	}

	// Soft-deleting the group invalidates its invites for registration too.
	tok3, _ := alice.invite(g.id, map[string]any{})
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "delete"})
	if r := e.client().registerWithInvite("carol", "correct horse", "", tok3); r.status != 403 || r.errCode() != "invite_required" {
		t.Fatalf("deleted group invite accepted: %d %s", r.status, r.raw)
	}
}

func TestRegistrationModeFeatureFlag(t *testing.T) {
	// Invalid SPLITTR_REGISTRATION_MODE fails config loading.
	if _, err := config.Load(func(k string) string {
		if k == "SPLITTR_REGISTRATION_MODE" {
			return "bogus"
		}
		return ""
	}); err == nil {
		t.Fatal("expected error for invalid SPLITTR_REGISTRATION_MODE")
	}

	// open mode: multiple accounts can register without invites.
	openEnv := newEnv(t, opts{registrationMode: "open"})
	if r := openEnv.client().register("alice", "correct horse", ""); r.status != 200 {
		t.Fatalf("open alice: %d %s", r.status, r.raw)
	}
	if r := openEnv.client().do("GET", "/api/auth/config", nil); r.status != 200 || r.body["registration_mode"] != "open" || r.body["invite_only"] != false {
		t.Fatalf("open config: %d %s", r.status, r.raw)
	}
	if r := openEnv.client().register("bob", "correct horse", ""); r.status != 200 {
		t.Fatalf("open bob without invite: %d %s", r.status, r.raw)
	}

	// closed mode: no new sign-ups (even with a valid invite), while existing accounts still sign in.
	dbPath := filepath.Join(t.TempDir(), "shared.db")
	setupEnv := newEnv(t, opts{dbPath: dbPath, registrationMode: "invite_only"})
	alice := setupEnv.client()
	if r := alice.register("alice", "correct horse", ""); r.status != 200 {
		t.Fatalf("seed alice: %d %s", r.status, r.raw)
	}
	g := alice.createGroup("Trip")
	tok, _ := alice.invite(g.id, map[string]any{})

	closedEnv := newEnv(t, opts{dbPath: dbPath, registrationMode: "closed"})
	if r := closedEnv.client().do("GET", "/api/auth/config", nil); r.status != 200 || r.body["registration_mode"] != "closed" || r.body["invite_only"] != false {
		t.Fatalf("closed config: %d %s", r.status, r.raw)
	}
	if r := closedEnv.client().registerWithInvite("bob", "correct horse", "", tok); r.status != 403 || r.errCode() != "registration_closed" {
		t.Fatalf("closed register should fail even with invite: %d %s", r.status, r.raw)
	}
	if r := closedEnv.client().do("POST", "/api/auth/login", map[string]string{"identifier": "alice", "password": "correct horse"}); r.status != 200 {
		t.Fatalf("existing account login under closed mode: %d %s", r.status, r.raw)
	}
}

func TestMagicLinkPerAccountCooldown(t *testing.T) {
	e := newEnv(t, opts{ipHeader: "CF-Connecting-IP"})
	e.client().register("alice", "correct horse", "alice@example.com")

	// Rapid requests from distinct IPs hit the per-account 60s cooldown, still returning 202.
	for i := 1; i <= 5; i++ {
		c := e.client()
		c.hdr["CF-Connecting-IP"] = "198.51.100." + itoa(int64(i))
		if r := c.do("POST", "/api/auth/magic-link", map[string]string{"email": "alice@example.com"}); r.status != 202 {
			t.Fatalf("req %d: %d", i, r.status)
		}
	}
	if n := len(e.mail.all()); n != 1 {
		t.Fatalf("cooldown should allow 1 email, got %d", n)
	}

	// Even advancing past the 60s cooldown, at most 3 emails are sent within 15 minutes.
	for i := 0; i < 5; i++ {
		*e.clock = e.clock.Add(2 * time.Minute)
		c := e.client()
		c.hdr["CF-Connecting-IP"] = "198.51.100." + itoa(int64(20+i))
		if r := c.do("POST", "/api/auth/magic-link", map[string]string{"email": "alice@example.com"}); r.status != 202 {
			t.Fatalf("window req %d: %d", i, r.status)
		}
	}
	if n := len(e.mail.all()); n != 3 {
		t.Fatalf("15-min cap should allow 3 emails, got %d", n)
	}
}

func TestIPv6PrefixRateLimitAndPasswordRateLimit(t *testing.T) {
	e := newEnv(t, opts{ipHeader: "CF-Connecting-IP"})
	alice := e.client()
	alice.hdr["CF-Connecting-IP"] = "2001:db8:abcd:1234::1"
	alice.register("alice", "correct horse", "")

	// Different host addresses inside the same /64 share one login rate-limit bucket.
	for i := 1; i <= 10; i++ {
		c := e.client()
		c.hdr["CF-Connecting-IP"] = "2001:db8:abcd:1234::" + itoa(int64(i))
		if r := c.do("POST", "/api/auth/login", map[string]string{"identifier": "unknown-" + itoa(int64(i)), "password": "wrong password"}); r.status != 401 {
			t.Fatalf("attempt %d: %d %s", i, r.status, r.raw)
		}
	}
	rotated := e.client()
	rotated.hdr["CF-Connecting-IP"] = "2001:db8:abcd:1234:ffff:ffff:ffff:ffff"
	if r := rotated.do("POST", "/api/auth/login", map[string]string{"identifier": "other", "password": "wrong password"}); r.status != 429 || r.errCode() != "rate_limited" {
		t.Fatalf("IPv6 /64 rotation bypassed limit: %d %s", r.status, r.raw)
	}

	// A different /64 is unaffected.
	otherSubnet := e.client()
	otherSubnet.hdr["CF-Connecting-IP"] = "2001:db8:abcd:5678::1"
	if r := otherSubnet.do("POST", "/api/auth/login", map[string]string{"identifier": "other", "password": "wrong password"}); r.status != 401 {
		t.Fatalf("other /64 should not be limited: %d %s", r.status, r.raw)
	}

	// POST /api/auth/password is rate-limited per account.
	for i := 0; i < 10; i++ {
		if r := alice.do("POST", "/api/auth/password", map[string]string{"current_password": "wrong", "new_password": "battery staple"}); r.status != 422 {
			t.Fatalf("password attempt %d: %d %s", i, r.status, r.raw)
		}
	}
	if r := alice.do("POST", "/api/auth/password", map[string]string{"current_password": "wrong", "new_password": "battery staple"}); r.status != 429 || r.errCode() != "rate_limited" {
		t.Fatalf("password change should be rate-limited: %d %s", r.status, r.raw)
	}
}

func TestRateLimiterBoundsMemory(t *testing.T) {
	rl := newRateLimiter(5, time.Minute)
	rl.maxEntries = 100
	for i := 0; i < 500; i++ {
		rl.allow("k-" + itoa(int64(i)))
	}
	if n := len(rl.entries); n > 100 {
		t.Fatalf("entries = %d, want <= 100", n)
	}
}

func TestRecurringDateBoundsAndNoStarvation(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Flat")
	*e.clock = time.Date(2026, 6, 15, 9, 0, 0, 0, time.UTC)

	tmpl := map[string]any{
		"title": "Rent", "notes": "", "category_id": "utilities", "original_amount_minor": 10000, "original_currency": "EUR",
		"fx_rate_micros": 1000000, "payer_split_mode": "even", "payers": entries(g.ownerMember, 0),
		"expense_split_mode": "even", "shares": entries(g.ownerMember, 0),
	}

	// Year 0001 start_date is rejected immediately.
	bad := alice.push(mut{MutationID: id7(), EntityType: "recurring_rule", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "cadence": "weekly", "start_date": "0001-01-01", "template": tmpl,
	}})
	if bad[0]["status"] != "rejected" {
		t.Fatalf("year 0001 should be rejected: %v", bad[0])
	}

	// Historical valid start_date (1970) computes firstFrom in O(1) and schedules >= today.
	start := time.Now()
	ok := alice.pushOK(mut{MutationID: id7(), EntityType: "recurring_rule", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "cadence": "weekly", "start_date": "1970-01-01", "template": tmpl,
	}})
	if time.Since(start) > time.Second {
		t.Fatalf("firstFrom took too long: %s", time.Since(start))
	}
	ent := ok[0]["entity"].(map[string]any)
	nextRun := ent["next_run_date"].(string)
	if nextRun < "2026-06-15" {
		t.Fatalf("next_run_date = %q, want >= 2026-06-15", nextRun)
	}
}

func TestThemeInitCSPHashMatchesIndexHTML(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "frontend", "index.html"))
	if err != nil {
		if os.IsNotExist(err) {
			t.Skip("frontend/index.html not present in this test environment")
		}
		t.Fatal(err)
	}
	m := regexp.MustCompile(`<script>([\s\S]*?)</script>`).FindSubmatch(raw)
	if m == nil {
		t.Fatal("expected inline theme-init <script> in frontend/index.html")
	}
	sum := sha256.Sum256(m[1])
	want := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	if !strings.Contains(contentSecurityPolicy, want) {
		t.Fatalf("CSP missing hash for frontend/index.html inline script:\nwant %s\ngot  %s", want, contentSecurityPolicy)
	}
}

func TestGzipCompressionMiddleware(t *testing.T) {
	e := newEnv(t, opts{})
	req, _ := http.NewRequest("GET", e.srv.URL+"/api/health", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	resp, err := (&http.Client{Transport: &http.Transport{DisableCompression: true}}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if got := resp.Header.Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", got)
	}
	if !strings.Contains(resp.Header.Get("Vary"), "Accept-Encoding") {
		t.Fatalf("Vary = %q, want Accept-Encoding", resp.Header.Get("Vary"))
	}
}

// testLogOut receives server logs; set SPLITTR_TEST_LOG=1 to see them.
var testLogOut io.Writer = io.Discard

func init() {
	if os.Getenv("SPLITTR_TEST_LOG") != "" {
		testLogOut = os.Stderr
	}
}
