package api

import (
	"bufio"
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/hkdf"

	"github.com/gbrzeczek/splittr/backend/internal/push"
)

// --- private budget & mute ----------------------------------------------------

func prefsMut(groupID string, payload map[string]any) mut {
	return mut{MutationID: id7(), EntityType: "member_prefs", EntityID: groupID, Op: "update", Payload: payload}
}

func prefsOf(p fullPull, groupID string) map[string]any {
	for _, x := range p.MemberPrefs {
		if x["group_id"] == groupID {
			return x
		}
	}
	return nil
}

// A personal budget and a group mute are private: only the account's own
// devices get them. Other members' delta pulls don't even show that
// something changed, nor do their live nudges, the activity log or guests.
func TestBudgetAndMuteArePrivate(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob := e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Lisbon")
	bob.join(g.id, alice, "")
	bobCursor := bob.pullAll("since=0").Seq

	res := alice.pushOK(prefsMut(g.id, map[string]any{
		"personal_budget": map[string]any{"amount_minor": 60000, "currency": "eur"},
		"push_muted":      true,
	}))[0]
	ent := res["entity"].(map[string]any)
	if ent["group_id"] != g.id || ent["personal_budget_minor"].(float64) != 60000 || ent["personal_budget_currency"] != "EUR" || ent["push_muted"] != true {
		t.Fatalf("own entity: %v", ent)
	}
	// My devices: in a full pull and in a delta pull.
	if p := prefsOf(alice.pullAll("since=0"), g.id); p == nil || p["personal_budget_minor"].(float64) != 60000 {
		t.Fatalf("own full pull: %v", p)
	}
	if p := prefsOf(alice.pullAll("since="+itoa(bobCursor)), g.id); p == nil || p["push_muted"] != true {
		t.Fatalf("own delta pull: %v", p)
	}
	// Bob: nothing at all since his cursor, and nothing in a full pull.
	d := bob.pullAll("since=" + itoa(bobCursor))
	if len(d.Members) != 0 || len(d.MemberPrefs) != 0 || len(d.Expenses) != 0 {
		t.Fatalf("bob's delta shows a change: %+v", d)
	}
	if strings.Contains(string(bob.do("GET", "/api/sync/pull?since=0", nil).raw), "60000") || len(bob.pullAll("since=0").MemberPrefs) != 0 {
		t.Fatal("bob sees alice's prefs")
	}
	act := bob.do("GET", "/api/groups/"+g.id+"/activity", nil)
	if strings.Contains(string(act.raw), "60000") || strings.Contains(string(act.raw), "member_prefs") || strings.Contains(string(act.raw), "muted") {
		t.Fatalf("activity log mentions private settings: %s", act.raw)
	}

	// Only members set prefs for a group; invalid budgets are rejected;
	// null clears the budget and leaves the mute.
	carol := e.client()
	carol.signup("carol")
	if r := carol.push(prefsMut(g.id, map[string]any{"push_muted": true}))[0]; r["status"] != "rejected" || r["entity"] != nil {
		t.Fatalf("non-member: %v", r)
	}
	for _, b := range []map[string]any{{"amount_minor": 0, "currency": "EUR"}, {"amount_minor": 5, "currency": "XX"}, {"amount_minor": -5, "currency": "EUR"}} {
		if r := alice.push(prefsMut(g.id, map[string]any{"personal_budget": b}))[0]; r["status"] != "rejected" {
			t.Fatalf("budget %v accepted: %v", b, r)
		}
	}
	ent = alice.pushOK(prefsMut(g.id, map[string]any{"personal_budget": nil}))[0]["entity"].(map[string]any)
	if ent["personal_budget_minor"] != nil || ent["personal_budget_currency"] != nil || ent["push_muted"] != true {
		t.Fatalf("budget not cleared: %v", ent)
	}
	// The guest view never carries private settings.
	if r := alice.do("POST", "/api/groups/"+g.id+"/guest-link", map[string]any{}); r.status == 200 {
		u := r.body["url"].(string)
		gv := e.client().do("GET", "/api/guest/"+u[strings.LastIndex(u, "/")+1:], nil)
		if gv.status != 200 || strings.Contains(string(gv.raw), "budget") || strings.Contains(string(gv.raw), "muted") {
			t.Fatalf("guest view leaks private fields: %s", gv.raw)
		}
	}
}

// --- Web Push -------------------------------------------------------------------

func TestPushDisabledWithoutKeys(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	if r := alice.do("GET", "/api/push/config", nil); r.status != 200 || r.body["enabled"] != false || r.body["public_key"] != nil {
		t.Fatalf("config: %d %s", r.status, r.raw)
	}
	sub := map[string]any{"endpoint": "https://fcm.googleapis.com/fcm/send/x", "keys": map[string]string{"p256dh": strings.Repeat("A", 87), "auth": strings.Repeat("B", 22)}}
	if r := alice.do("PUT", "/api/push/subscription", sub); r.status != 409 || r.errCode() != "push_disabled" {
		t.Fatalf("subscribe while disabled: %d %s", r.status, r.raw)
	}
	if r := e.client().do("GET", "/api/push/config", nil); r.status != 401 {
		t.Fatalf("config without a session: %d", r.status)
	}
}

// device is a fake browser: a P-256 key pair and auth secret, receiving
// pushes on a local TLS "push service".
type device struct {
	priv *ecdh.PrivateKey
	auth []byte
	path string
}

func newDevice(t *testing.T, path string) *device {
	priv, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	a := make([]byte, 16)
	_, _ = rand.Read(a)
	return &device{priv: priv, auth: a, path: path}
}

func (d *device) subscription(base string) map[string]any {
	enc := base64.RawURLEncoding.EncodeToString
	return map[string]any{"endpoint": base + d.path, "keys": map[string]string{"p256dh": enc(d.priv.PublicKey().Bytes()), "auth": enc(d.auth)}}
}

// decrypt opens an aes128gcm Web Push message (RFC 8291 / RFC 8188).
func (d *device) decrypt(t *testing.T, body []byte) map[string]any {
	t.Helper()
	salt, idlen := body[:16], int(body[20])
	asPub := body[21 : 21+idlen]
	ct := body[21+idlen:]
	if binary.BigEndian.Uint32(body[16:20]) < 18 {
		t.Fatal("bad record size")
	}
	peer, err := ecdh.P256().NewPublicKey(asPub)
	if err != nil {
		t.Fatal(err)
	}
	secret, err := d.priv.ECDH(peer)
	if err != nil {
		t.Fatal(err)
	}
	read := func(r io.Reader, n int) []byte {
		b := make([]byte, n)
		if _, err := io.ReadFull(r, b); err != nil {
			t.Fatal(err)
		}
		return b
	}
	info := append(append([]byte("WebPush: info\x00"), d.priv.PublicKey().Bytes()...), asPub...)
	ikm := read(hkdf.New(sha256.New, secret, d.auth, info), 32)
	cek := read(hkdf.New(sha256.New, ikm, salt, []byte("Content-Encoding: aes128gcm\x00")), 16)
	nonce := read(hkdf.New(sha256.New, ikm, salt, []byte("Content-Encoding: nonce\x00")), 12)
	block, _ := aes.NewCipher(cek)
	gcm, _ := cipher.NewGCM(block)
	plain, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	plain = bytes.TrimRight(plain, "\x00")
	plain = plain[:len(plain)-1] // padding delimiter
	var out map[string]any
	if err := json.Unmarshal(plain, &out); err != nil {
		t.Fatalf("payload: %v %q", err, plain)
	}
	return out
}

type pushService struct {
	mu   sync.Mutex
	got  map[string][][]byte
	gone map[string]bool
}

func (p *pushService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	p.mu.Lock()
	defer p.mu.Unlock()
	if !strings.HasPrefix(r.Header.Get("Authorization"), "vapid t=") || r.Header.Get("Content-Encoding") != "aes128gcm" || r.Header.Get("TTL") == "" {
		w.WriteHeader(400)
		return
	}
	if p.gone[r.URL.Path] {
		w.WriteHeader(410)
		return
	}
	p.got[r.URL.Path] = append(p.got[r.URL.Path], body)
	w.WriteHeader(201)
}

func (p *pushService) take(path string) [][]byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := p.got[path]
	delete(p.got, path)
	return out
}

// New expenses, edits and payments reach other members' devices (not the
// author's, not muted members', not people who left), with an encrypted
// per-recipient payload; expired subscriptions are forgotten.
func TestPushDelivery(t *testing.T) {
	e := newEnv(t, opts{push: true})
	svc := &pushService{got: map[string][][]byte{}, gone: map[string]bool{}}
	ts := httptest.NewTLSServer(svc)
	t.Cleanup(ts.Close)
	e.push.HTTPClient = ts.Client()
	e.push.AllowHost = func(string) bool { return true }
	var events []push.Event
	e.groups.Alert = func(ev push.Event) { events = append(events, ev) }
	deliver := func() {
		t.Helper()
		for _, ev := range events {
			if err := e.push.Deliver(context.Background(), ev); err != nil {
				t.Fatal(err)
			}
		}
		events = nil
	}

	alice, bob, cleo := e.client(), e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	cleo.signup("cleo")
	if r := bob.do("GET", "/api/push/config", nil); r.body["enabled"] != true || r.body["public_key"] == "" {
		t.Fatalf("config: %s", r.raw)
	}
	g := alice.createGroup("Lisbon")
	bob.join(g.id, alice, "")
	cleo.join(g.id, alice, "")
	bobM := myMember(bob, g.id)

	devA, devB, devC := newDevice(t, "/a"), newDevice(t, "/b"), newDevice(t, "/c")
	for c, d := range map[*client]*device{alice: devA, bob: devB, cleo: devC} {
		if r := c.do("PUT", "/api/push/subscription", d.subscription(ts.URL)); r.status != 204 {
			t.Fatalf("subscribe: %d %s", r.status, r.raw)
		}
	}
	// Subscribing again (every app start) is idempotent.
	if r := bob.do("PUT", "/api/push/subscription", devB.subscription(ts.URL)); r.status != 204 {
		t.Fatalf("resubscribe: %d", r.status)
	}

	m, xid := expenseMut(g.id, map[string]any{"title": "Dinner", "original_amount_minor": 900, "payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0, bobM, 0)})
	alice.pushOK(m)
	deliver()
	if got := svc.take("/a"); len(got) != 0 {
		t.Fatal("the author was notified")
	}
	b := svc.take("/b")
	if len(b) != 1 {
		t.Fatalf("bob got %d pushes", len(b))
	}
	p := devB.decrypt(t, b[0])
	if p["kind"] != "expense.create" || p["group_name"] != "Lisbon" || p["actor"] != "Alice" || p["title"] != "Dinner" ||
		p["amount_minor"].(float64) != 900 || p["currency"] != "EUR" || p["share_minor"].(float64) != 450 || p["url"] != "/groups/"+g.id+"/expenses" {
		t.Fatalf("bob's payload: %v", p)
	}
	c := svc.take("/c")
	if len(c) != 1 {
		t.Fatalf("cleo got %d pushes", len(c))
	}
	if p := devC.decrypt(t, c[0]); p["share_minor"] != nil {
		t.Fatalf("cleo isn't in the split: %v", p)
	}

	// Bob mutes the group; Cleo's browser dropped her subscription.
	bob.pushOK(prefsMut(g.id, map[string]any{"push_muted": true}))
	svc.gone["/c"] = true
	events = nil
	alice.pushOK(mut{MutationID: id7(), EntityType: "expense", EntityID: xid, Op: "update", BaseVersion: 1, Payload: map[string]any{"title": "Dinner out"}})
	deliver()
	if len(svc.take("/b")) != 0 {
		t.Fatal("muted member notified")
	}
	var n int
	_ = e.db.QueryRow("SELECT COUNT(*) FROM push_subscriptions WHERE endpoint = ?", ts.URL+"/c").Scan(&n)
	if n != 0 {
		t.Fatal("gone subscription kept")
	}

	// A payment: Bob unmutes, Alice records Bob paying her.
	bob.pushOK(prefsMut(g.id, map[string]any{"push_muted": false}))
	events = nil
	alice.pushOK(mut{MutationID: id7(), EntityType: "settlement", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "from_member_id": bobM, "to_member_id": g.ownerMember, "original_amount_minor": 450,
		"original_currency": "EUR", "fx_rate_micros": 1000000, "base_currency": "EUR", "note": "", "settled_at": "2026-06-14",
	}})
	deliver()
	b = svc.take("/b")
	if len(b) != 1 {
		t.Fatalf("bob got %d payment pushes", len(b))
	}
	if p := devB.decrypt(t, b[0]); p["kind"] != "settlement.create" || p["from"] != nil || p["to"] != "Alice" || p["amount_minor"].(float64) != 450 {
		t.Fatalf("payment payload: %v", p)
	}

	// Turning notifications off on a device, and signing out, stop pushes.
	if r := bob.do("DELETE", "/api/push/subscription", map[string]string{"endpoint": ts.URL + "/b"}); r.status != 204 {
		t.Fatalf("unsubscribe: %d", r.status)
	}
	if r := bob.do("PUT", "/api/push/subscription", devB.subscription(ts.URL)); r.status != 204 {
		t.Fatal("resubscribe")
	}
	bob.do("POST", "/api/auth/logout", map[string]any{})
	_ = e.db.QueryRow("SELECT COUNT(*) FROM push_subscriptions WHERE endpoint = ?", ts.URL+"/b").Scan(&n)
	if n != 0 {
		t.Fatal("subscription survived sign-out")
	}

	// Another account can't remove someone else's device.
	alice.do("PUT", "/api/push/subscription", devA.subscription(ts.URL))
	cleo.do("DELETE", "/api/push/subscription", map[string]string{"endpoint": ts.URL + "/a"})
	_ = e.db.QueryRow("SELECT COUNT(*) FROM push_subscriptions WHERE endpoint = ?", ts.URL+"/a").Scan(&n)
	if n != 1 {
		t.Fatal("another account removed a subscription")
	}
}

// Only https endpoints of known push services are accepted, so the server
// can't be made to POST to arbitrary hosts.
func TestPushSubscriptionValidation(t *testing.T) {
	e := newEnv(t, opts{push: true})
	alice := e.client()
	alice.signup("alice")
	keys := map[string]string{"p256dh": strings.Repeat("A", 87), "auth": strings.Repeat("B", 22)}
	for _, ep := range []string{"http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://evil.example.com/x", "https://googleapis.com.evil.com/x", "not a url"} {
		if r := alice.do("PUT", "/api/push/subscription", map[string]any{"endpoint": ep, "keys": keys}); r.status != 422 {
			t.Fatalf("%s accepted: %d", ep, r.status)
		}
	}
	for _, ep := range []string{"https://fcm.googleapis.com/fcm/send/abc", "https://web.push.apple.com/QGx", "https://updates.push.services.mozilla.com/wpush/v2/x"} {
		if r := alice.do("PUT", "/api/push/subscription", map[string]any{"endpoint": ep, "keys": keys}); r.status != 204 {
			t.Fatalf("%s refused: %d %s", ep, r.status, r.raw)
		}
	}
	if r := alice.do("PUT", "/api/push/subscription", map[string]any{"endpoint": "https://fcm.googleapis.com/y", "keys": map[string]string{"p256dh": "short", "auth": "x"}}); r.status != 422 {
		t.Fatalf("bad keys accepted: %d", r.status)
	}
}

// Changing my private settings nudges my other devices only.
func TestPrefsNudgeOnlyTheirOwner(t *testing.T) {
	e := newEnv(t, opts{})
	alice, alice2, bob := e.client(), e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Flat")
	bob.join(g.id, alice, "")
	alice2.http.Jar = alice.http.Jar // a second device of Alice's

	stream := func(c *client) (chan string, func()) {
		ctx, cancel := context.WithCancel(context.Background())
		req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+"/api/events", nil)
		res, err := c.http.Do(req)
		if err != nil || res.StatusCode != 200 {
			t.Fatalf("events: %v", err)
		}
		out := make(chan string, 8)
		go func() {
			r := bufio.NewReader(res.Body)
			for {
				line, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if strings.HasPrefix(line, "data: ") {
					out <- line
				}
			}
		}()
		return out, func() { cancel(); res.Body.Close() }
	}
	mine, closeMine := stream(alice2)
	defer closeMine()
	bobs, closeBob := stream(bob)
	defer closeBob()

	alice.pushOK(prefsMut(g.id, map[string]any{"push_muted": true}))
	select {
	case line := <-mine:
		if !strings.Contains(line, g.id) {
			t.Fatalf("nudge: %s", line)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("my other device wasn't nudged")
	}
	select {
	case line := <-bobs:
		t.Fatalf("another member was nudged about my settings: %s", line)
	case <-time.After(300 * time.Millisecond):
	}
}

// Imports send "quiet": the expenses and payments sync and are audited, but
// nobody gets a Web Push alert per imported row.
func TestQuietCreatesSendNoAlerts(t *testing.T) {
	e := newEnv(t, opts{})
	var events []push.Event
	e.groups.Alert = func(ev push.Event) { events = append(events, ev) }
	alice, bob := e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Imported")
	bob.join(g.id, alice, "")
	bobM := myMember(bob, g.id)

	x, _ := expenseMut(g.id, map[string]any{"quiet": true, "payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0, bobM, 0)})
	st := mut{MutationID: id7(), EntityType: "settlement", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "from_member_id": bobM, "to_member_id": g.ownerMember, "original_amount_minor": 450,
		"original_currency": "EUR", "fx_rate_micros": 1000000, "base_currency": "EUR", "note": "", "settled_at": "2026-06-14", "quiet": true,
	}}
	alice.pushOK(x, st)
	if len(events) != 0 {
		t.Fatalf("quiet creates alerted: %v", events)
	}
	loud, _ := expenseMut(g.id, map[string]any{"payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0, bobM, 0)})
	alice.pushOK(loud)
	if len(events) != 1 {
		t.Fatalf("got %d alerts for a normal create", len(events))
	}
}
