package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/fx"
	"github.com/gbrzeczek/splittr/backend/internal/ledger"
)

// --- helpers ----------------------------------------------------------------

func entries(pairs ...any) []map[string]any {
	out := []map[string]any{}
	for i := 0; i < len(pairs); i += 2 {
		out = append(out, map[string]any{"member_id": pairs[i], "input": pairs[i+1]})
	}
	return out
}

func expenseMut(groupID string, fields map[string]any) (mut, string) {
	id := id7()
	p := map[string]any{
		"group_id": groupID, "base_currency": "EUR", "title": "Dinner", "notes": "", "category_id": "food",
		"expense_date": "2026-06-13", "original_amount_minor": 900, "original_currency": "EUR", "fx_rate_micros": 1000000,
		"payer_split_mode": "even", "payers": []map[string]any{}, "expense_split_mode": "even", "shares": []map[string]any{},
	}
	for k, v := range fields {
		p[k] = v
	}
	return mut{MutationID: id7(), EntityType: "expense", EntityID: id, Op: "create", Payload: p}, id
}

func (c *client) join(groupID string, inviter *client, claim string) {
	c.e.t.Helper()
	tok, r := inviter.invite(groupID, map[string]any{})
	if r.status != 200 {
		c.e.t.Fatalf("invite: %d %s", r.status, r.raw)
	}
	body := map[string]any{}
	if claim != "" {
		body["claim_member_id"] = claim
	}
	if r := c.do("POST", "/api/invites/"+tok+"/accept", body); r.status != 200 {
		c.e.t.Fatalf("accept: %d %s", r.status, r.raw)
	}
}

func myMember(c *client, groupID string) string {
	c.e.t.Helper()
	me := c.do("GET", "/api/me", nil).body["id"]
	for _, m := range c.pull(0).Members {
		if m["group_id"] == groupID && m["user_id"] == me {
			return m["id"].(string)
		}
	}
	c.e.t.Fatal("no membership")
	return ""
}

type fullPull struct {
	Seq            int64            `json:"seq"`
	Expenses       []map[string]any `json:"expenses"`
	Settlements    []map[string]any `json:"settlements"`
	Categories     []map[string]any `json:"categories"`
	RecurringRules []map[string]any `json:"recurring_rules"`
	Attachments    []map[string]any `json:"attachments"`
	Members        []map[string]any `json:"members"`
	MemberPrefs    []map[string]any `json:"member_prefs"`
	FX             *fx.Table        `json:"fx"`
}

func (c *client) pullAll(query string) fullPull {
	c.e.t.Helper()
	r := c.do("GET", "/api/sync/pull?"+query, nil)
	if r.status != 200 {
		c.e.t.Fatalf("pull: %d %s", r.status, r.raw)
	}
	var p fullPull
	if err := json.Unmarshal(r.raw, &p); err != nil {
		c.e.t.Fatal(err)
	}
	return p
}

func find(list []map[string]any, id string) map[string]any {
	for _, v := range list {
		if v["id"] == id {
			return v
		}
	}
	return nil
}

func amounts(v any) map[string]int64 {
	out := map[string]int64{}
	for _, x := range v.([]any) {
		m := x.(map[string]any)
		out[m["member_id"].(string)] = int64(m["amount_minor"].(float64))
	}
	return out
}

func (c *client) putAttachment(groupID, expenseID, id string, data []byte, contentType string) resp {
	c.e.t.Helper()
	req, _ := http.NewRequest("PUT", c.e.srv.URL+"/api/groups/"+groupID+"/expenses/"+expenseID+"/attachments/"+id, bytes.NewReader(data))
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Origin", c.e.cfg.Origin())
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

// --- tests ------------------------------------------------------------------

// A multi-payer, multi-currency expense is computed on the server exactly as
// the shared ledger computes it (the TS client runs the same vectors).
func TestExpenseMultiPayerMultiCurrencyMatchesLedger(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Lisbon")
	ola := alice.addGhost(g.id, "Ola")
	marek := alice.addGhost(g.id, "Marek")
	a := g.ownerMember

	m, id := expenseMut(g.id, map[string]any{
		"original_amount_minor": 9601, "original_currency": "USD", "fx_rate_micros": 921042,
		"payer_split_mode": "exact", "payers": entries(a, 6001, ola, 3600),
		"expense_split_mode": "percent", "shares": entries(a, 333333, ola, 333333, marek, 333334),
	})
	res := alice.pushOK(m)
	got := res[0]["entity"].(map[string]any)

	want, err := ledger.ComputeExpense(ledger.ExpenseInput{
		ID: id, OriginalAmount: 9601, OriginalCurrency: "USD", BaseCurrency: "EUR", FxRateMicros: 921042,
		PayerMode: ledger.ModeExact, Payers: []ledger.Entry{{MemberID: a, Input: 6001}, {MemberID: ola, Input: 3600}},
		ShareMode: ledger.ModePercent, Shares: []ledger.Entry{{MemberID: a, Input: 333333}, {MemberID: ola, Input: 333333}, {MemberID: marek, Input: 333334}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if int64(got["base_amount_minor"].(float64)) != want.BaseAmount || want.BaseAmount != 8843 {
		t.Fatalf("base: %v want %d", got["base_amount_minor"], want.BaseAmount)
	}
	if got["base_currency"] != "EUR" {
		t.Fatalf("base currency: %v", got["base_currency"])
	}
	pay, shares := amounts(got["payers"]), amounts(got["shares"])
	var psum, ssum int64
	for _, p := range want.Payers {
		if pay[p.MemberID] != p.Amount {
			t.Errorf("payer %s: %d want %d", p.MemberID, pay[p.MemberID], p.Amount)
		}
		psum += pay[p.MemberID]
	}
	for _, s := range want.Shares {
		if shares[s.MemberID] != s.Amount {
			t.Errorf("share %s: %d want %d", s.MemberID, shares[s.MemberID], s.Amount)
		}
		ssum += shares[s.MemberID]
	}
	if psum != 8843 || ssum != 8843 {
		t.Fatalf("splits must sum to the base amount: %d %d", psum, ssum)
	}

	// Shares mode and an even split with a penny remainder.
	m2, _ := expenseMut(g.id, map[string]any{
		"original_amount_minor": 1000, "payer_split_mode": "shares", "payers": entries(a, 2, ola, 1),
		"expense_split_mode": "even", "shares": entries(a, 0, ola, 0, marek, 0),
	})
	r2 := alice.pushOK(m2)[0]["entity"].(map[string]any)
	p2, s2 := amounts(r2["payers"]), amounts(r2["shares"])
	if p2[a]+p2[ola] != 1000 || p2[a] < 666 || s2[a]+s2[ola]+s2[marek] != 1000 {
		t.Fatalf("shares/even: %v %v", p2, s2)
	}

	// Inconsistent splits are rejected with the field to fix.
	bad, _ := expenseMut(g.id, map[string]any{"payer_split_mode": "exact", "payers": entries(a, 100), "shares": entries(a, 0)})
	r := alice.push(bad)[0]
	if r["status"] != "rejected" || r["error"].(map[string]any)["field"] != "payers" {
		t.Fatalf("exact mismatch: %v", r)
	}
	bad, _ = expenseMut(g.id, map[string]any{"payers": entries(a, 0), "expense_split_mode": "percent", "shares": entries(a, 500000)})
	if r := alice.push(bad)[0]; r["error"].(map[string]any)["code"] != "percent_mismatch" {
		t.Fatalf("percent mismatch: %v", r)
	}
	bad, _ = expenseMut(g.id, map[string]any{"payers": entries(a, 0), "shares": entries(id7(), 0)})
	if r := alice.push(bad)[0]; r["error"].(map[string]any)["code"] != "invalid_member" {
		t.Fatalf("stranger in split: %v", r)
	}
	bad, _ = expenseMut(g.id, map[string]any{"payers": entries(a, 0), "shares": entries(a, 0), "base_currency": "EURO"})
	if r := alice.push(bad)[0]; r["error"].(map[string]any)["code"] != "invalid" {
		t.Fatalf("bad base currency: %v", r)
	}
}

func TestItemizedExpense(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Dinner")
	ola := alice.addGhost(g.id, "Ola")
	a := g.ownerMember
	m, _ := expenseMut(g.id, map[string]any{
		"original_amount_minor": 3300, "payers": entries(a, 0), "expense_split_mode": "items",
		"items": []map[string]any{
			{"id": "1", "name": "Pizza", "amount_minor": 2000, "item_type": "item", "members": entries(a, 1, ola, 1)},
			{"id": "2", "name": "Beer", "amount_minor": 1000, "item_type": "item", "members": entries(ola, 2)},
			{"id": "3", "name": "Tip", "amount_minor": 300, "item_type": "tip"},
		},
	})
	got := alice.pushOK(m)[0]["entity"].(map[string]any)
	s := amounts(got["shares"])
	// Ola: 1000 + 1000 = 2000 subtotal, Alice 1000; tip 300 split 2:1.
	if s[a] != 1100 || s[ola] != 2200 {
		t.Fatalf("items: %v", s)
	}
	if len(got["items"].([]any)) != 3 {
		t.Fatalf("items kept: %v", got["items"])
	}
}

func TestExpenseAuthorization(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob, mallory := e.client(), e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	mallory.signup("mallory")
	g := alice.createGroup("Private")
	bob.join(g.id, alice, "")
	m, expID := expenseMut(g.id, map[string]any{"payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0)})
	alice.pushOK(m)
	attID := id7()
	if r := alice.putAttachment(g.id, expID, attID, jpegBytes, "image/jpeg"); r.status != 200 {
		t.Fatalf("upload: %d %s", r.status, r.raw)
	}
	sm := mut{MutationID: id7(), EntityType: "settlement", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "from_member_id": g.ownerMember, "to_member_id": myMember(bob, g.id), "original_amount_minor": 100, "settled_at": "2026-06-14",
	}}
	alice.pushOK(sm)
	cm := mut{MutationID: id7(), EntityType: "category", EntityID: id7(), Op: "create", Payload: map[string]any{"group_id": g.id, "name": "Rent", "icon": "house", "color": "utilities"}}
	alice.pushOK(cm)

	// Outsiders: every write is rejected as not found, nothing leaks.
	for _, mm := range []mut{
		{MutationID: id7(), EntityType: "expense", EntityID: expID, Op: "update", Payload: map[string]any{"title": "Hacked"}},
		{MutationID: id7(), EntityType: "expense", EntityID: expID, Op: "delete"},
		{MutationID: id7(), EntityType: "settlement", EntityID: sm.EntityID, Op: "delete"},
		{MutationID: id7(), EntityType: "category", EntityID: cm.EntityID, Op: "update", Payload: map[string]any{"name": "x"}},
		{MutationID: id7(), EntityType: "attachment", EntityID: attID, Op: "delete"},
		{MutationID: id7(), EntityType: "category", EntityID: "food", Op: "update", Payload: map[string]any{"name": "x"}},
	} {
		r := mallory.push(mm)[0]
		if r["status"] != "rejected" || r["entity"] != nil {
			t.Errorf("outsider %s/%s: %v", mm.EntityType, mm.Op, r)
		}
	}
	m2, _ := expenseMut(g.id, map[string]any{"payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0)})
	if r := mallory.push(m2)[0]; r["status"] != "rejected" || r["error"].(map[string]any)["code"] != "not_found" {
		t.Errorf("outsider create: %v", r)
	}
	if p := mallory.pullAll("since=0"); len(p.Expenses)+len(p.Settlements)+len(p.Categories)+len(p.Attachments) != 0 {
		t.Errorf("outsider pull leaks: %+v", p)
	}
	for _, path := range []string{"/api/groups/" + g.id + "/attachments/" + attID, "/api/groups/" + g.id + "/activity"} {
		if r := mallory.do("GET", path, nil); r.status != 404 {
			t.Errorf("outsider GET %s: %d", path, r.status)
		}
		if r := e.client().do("GET", path, nil); r.status != 401 {
			t.Errorf("anonymous GET %s: %d", path, r.status)
		}
	}
	if r := mallory.putAttachment(g.id, expID, id7(), jpegBytes, "image/jpeg"); r.status != 404 {
		t.Errorf("outsider upload: %d", r.status)
	}
	// An attachment is only reachable through its own group.
	other := mallory.createGroup("Mine")
	if r := mallory.do("GET", "/api/groups/"+other.id+"/attachments/"+attID, nil); r.status != 404 {
		t.Errorf("attachment through another group: %d", r.status)
	}

	// Members can read; after leaving, they can't.
	if r := bob.do("GET", "/api/groups/"+g.id+"/attachments/"+attID, nil); r.status != 200 || !bytes.Equal(r.raw, jpegBytes) {
		t.Fatalf("member attachment: %d", r.status)
	}
	bob.pushOK(mut{MutationID: id7(), EntityType: "group_member", EntityID: myMember(bob, g.id), Op: "update", Payload: map[string]any{"left": true}})
	if r := bob.do("GET", "/api/groups/"+g.id+"/attachments/"+attID, nil); r.status != 404 {
		t.Errorf("left member attachment: %d", r.status)
	}
	if r := bob.push(mut{MutationID: id7(), EntityType: "expense", EntityID: expID, Op: "delete"})[0]; r["status"] != "rejected" {
		t.Errorf("left member delete: %v", r)
	}
}

func TestExpensePushIdempotentAndConflictPreserved(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob := e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Flat")
	bob.join(g.id, alice, "")
	m, id := expenseMut(g.id, map[string]any{"payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0)})
	first := alice.pushOK(m)[0]
	again := alice.push(m)[0]
	if again["status"] != "duplicate" || again["seq"] != first["seq"] {
		t.Fatalf("replay: %v", again)
	}
	if p := alice.pullAll("since=0"); len(p.Expenses) != 1 {
		t.Fatalf("duplicate created twice: %d", len(p.Expenses))
	}
	// Bob edits (v1 -> v2); Alice's offline edit based on v1 still wins but
	// reports the conflict, and Bob's version stays in the audit log.
	bob.pushOK(mut{MutationID: id7(), EntityType: "expense", EntityID: id, Op: "update", BaseVersion: 1, Payload: map[string]any{"title": "Bob's title"}})
	r := alice.pushOK(mut{MutationID: id7(), EntityType: "expense", EntityID: id, Op: "update", BaseVersion: 1, Payload: map[string]any{"notes": "late edit"}})[0]
	if c, _ := r["conflict"].(map[string]any); c == nil || c["by"] != "Bob" {
		t.Fatalf("conflict not reported: %v", r)
	}
	ent := r["entity"].(map[string]any)
	// Partial patches: Bob's title survives Alice's notes edit.
	if ent["title"] != "Bob's title" || ent["notes"] != "late edit" || ent["version"].(float64) != 3 {
		t.Fatalf("merged: %v", ent)
	}
	act := alice.do("GET", "/api/groups/"+g.id+"/activity", nil)
	found := false
	for _, x := range act.body["entries"].([]any) {
		en := x.(map[string]any)
		if en["entity_id"] == id && en["action"] == "update" && en["actor_name"] == "Bob" {
			found = en["after"].(map[string]any)["title"] == "Bob's title"
		}
	}
	if !found {
		t.Fatalf("Bob's overwritten version missing from the audit log: %s", act.raw)
	}
}

func TestSoftDeleteRestoreAudit(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Trip")
	ghost := alice.addGhost(g.id, "Ola")
	m, id := expenseMut(g.id, map[string]any{"payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0, ghost, 0)})
	alice.pushOK(m)
	del := alice.pushOK(mut{MutationID: id7(), EntityType: "expense", EntityID: id, Op: "delete"})[0]
	if del["entity"].(map[string]any)["deleted_at"] == nil {
		t.Fatalf("not soft-deleted: %v", del)
	}
	// Deleted rows stay in pull (clients learn about deletions).
	if p := alice.pullAll("since=0"); find(p.Expenses, id) == nil {
		t.Fatal("deleted expense missing from pull")
	}
	// The placeholder is still referenced by the deleted expense, so it stays.
	if r := alice.push(mut{MutationID: id7(), EntityType: "group_member", EntityID: ghost, Op: "delete"})[0]; r["status"] != "rejected" || r["error"].(map[string]any)["code"] != "in_use" {
		t.Fatalf("remove referenced placeholder: %v", r)
	}
	// The group's currency can change at any time; the deleted expense
	// keeps its own currency, is restored in it and edits stay in it.
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"default_currency": "PLN"}})
	res := alice.pushOK(mut{MutationID: id7(), EntityType: "expense", EntityID: id, Op: "restore"})[0]
	if ent := res["entity"].(map[string]any); ent["deleted_at"] != nil || ent["base_currency"] != "EUR" {
		t.Fatalf("not restored in its currency: %v", res)
	}
	ed := alice.pushOK(mut{MutationID: id7(), EntityType: "expense", EntityID: id, Op: "update", Payload: map[string]any{"original_amount_minor": 1200}})[0]
	if ent := ed["entity"].(map[string]any); ent["base_currency"] != "EUR" || ent["base_amount_minor"].(float64) != 1200 {
		t.Fatalf("edit after currency change: %v", ed)
	}
	act := alice.do("GET", "/api/groups/"+g.id+"/activity", nil)
	var actions []string
	for _, x := range act.body["entries"].([]any) {
		en := x.(map[string]any)
		if en["entity_id"] == id {
			actions = append(actions, en["action"].(string))
			if en["action"] == "delete" && (en["before"].(map[string]any)["deleted_at"] != nil || en["after"].(map[string]any)["deleted_at"] == nil) {
				t.Errorf("delete snapshots: %v", en)
			}
		}
	}
	if len(actions) != 4 || actions[0] != "update" || actions[1] != "restore" || actions[2] != "delete" || actions[3] != "create" {
		t.Fatalf("audit trail (newest first): %v", actions)
	}
	// Paging works.
	page := alice.do("GET", "/api/groups/"+g.id+"/activity?limit=2", nil)
	if len(page.body["entries"].([]any)) != 2 || page.body["next"].(float64) == 0 {
		t.Fatalf("page: %s", page.raw)
	}
	// An unused placeholder can still be removed.
	spare := alice.addGhost(g.id, "Spare")
	alice.pushOK(mut{MutationID: id7(), EntityType: "group_member", EntityID: spare, Op: "delete"})
}

func TestSettlementsBalancesAndGuestView(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob := e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Trip")
	ola := alice.addGhost(g.id, "Ola")
	marek := alice.addGhost(g.id, "Marek")
	bob.join(g.id, alice, "")
	a, b := g.ownerMember, myMember(bob, g.id)
	// Alice paid 90 for all four; Bob paid 30 for Ola and Marek.
	m1, _ := expenseMut(g.id, map[string]any{"original_amount_minor": 9000, "payers": entries(a, 0), "shares": entries(a, 0, b, 0, ola, 0, marek, 0)})
	m2, _ := expenseMut(g.id, map[string]any{"original_amount_minor": 3000, "payers": entries(b, 0), "shares": entries(ola, 0, marek, 0)})
	alice.pushOK(m1, m2)
	// Bob pays Alice back 22.50 (his whole share).
	st := mut{MutationID: id7(), EntityType: "settlement", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "from_member_id": b, "to_member_id": a, "original_amount_minor": 2250, "settled_at": "2026-06-15", "note": "cash",
	}}
	bob.pushOK(st)
	bad := mut{MutationID: id7(), EntityType: "settlement", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "from_member_id": a, "to_member_id": a, "original_amount_minor": 1, "settled_at": "2026-06-15",
	}}
	if r := alice.push(bad)[0]; r["error"].(map[string]any)["code"] != "same_member" {
		t.Fatalf("self settlement: %v", r)
	}

	// The group switches to PLN: a new expense is counted in PLN, so there
	// are now balances in two currencies. Ola pays Alice 100 PLN towards
	// her EUR debt at 0.25 (= 25.00 EUR).
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"default_currency": "PLN"}})
	m3, _ := expenseMut(g.id, map[string]any{"base_currency": "PLN", "original_currency": "PLN", "original_amount_minor": 4000, "payers": entries(ola, 0), "shares": entries(a, 0, ola, 0)})
	alice.pushOK(m3)
	olaPay := alice.pushOK(mut{MutationID: id7(), EntityType: "settlement", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "from_member_id": ola, "to_member_id": a, "original_amount_minor": 10000, "original_currency": "PLN",
		"base_currency": "EUR", "fx_rate_micros": 250000, "settled_at": "2026-06-16",
	}})[0]["entity"].(map[string]any)
	if olaPay["base_amount_minor"].(float64) != 2500 || olaPay["base_currency"] != "EUR" {
		t.Fatalf("converted payment: %v", olaPay)
	}
	if r := alice.push(mut{MutationID: id7(), EntityType: "settlement", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "from_member_id": ola, "to_member_id": a, "original_amount_minor": 100, "original_currency": "PLN",
		"base_currency": "EUR", "settled_at": "2026-06-16",
	}})[0]; r["error"].(map[string]any)["code"] != "invalid" {
		t.Fatalf("missing rate: %v", r)
	}

	// Payment details show on the member row for other members.
	if r := alice.do("PUT", "/api/me/payment-info", map[string]any{"payment_info": []map[string]string{{"label": "IBAN", "value": "PL61 1090 1014 0000 0712 1981 2874"}}}); r.status != 200 {
		t.Fatalf("payment info: %d %s", r.status, r.raw)
	}
	pi := findMember(pullResult{Members: bob.pullAll("since=0").Members}, a)["payment_info"].([]any)
	if pi[0].(map[string]any)["label"] != "IBAN" {
		t.Fatalf("payment info not visible: %v", pi)
	}
	if r := alice.do("PUT", "/api/me/payment-info", map[string]any{"payment_info": []map[string]string{{"label": "IBAN", "value": ""}}}); r.status != 422 {
		t.Fatalf("invalid payment info: %d", r.status)
	}

	link := alice.do("POST", "/api/groups/"+g.id+"/guest-link", map[string]any{})
	u := link.body["url"].(string)
	tok := u[strings.LastIndex(u, "/")+1:]
	gv := e.client().do("GET", "/api/guest/"+tok, nil)
	if gv.status != 200 {
		t.Fatalf("guest: %d %s", gv.status, gv.raw)
	}
	if bytes.Contains(gv.raw, []byte(`"created_by":"`)) || bytes.Contains(gv.raw, []byte(`"user_id"`)) {
		t.Fatalf("guest view leaks account details: %s", gv.raw)
	}
	// Joined members get an opaque avatar seed (not their account or member
	// id); placeholders fall back to the member id.
	if seed, _ := findIn(gv.body["members"].([]any), a)["avatar_seed"].(string); len(seed) != 24 || seed == a {
		t.Fatalf("guest avatar seed: %q", seed)
	}
	if seed := findIn(gv.body["members"].([]any), ola)["avatar_seed"]; seed != ola {
		t.Fatalf("placeholder avatar seed: %v", seed)
	}
	// Payment details are shown to guests so they can pay.
	gpi := findIn(gv.body["members"].([]any), a)["payment_info"].([]any)
	if gpi[0].(map[string]any)["value"] != "PL61 1090 1014 0000 0712 1981 2874" {
		t.Fatalf("guest payment info: %v", gpi)
	}
	if _, ok := findIn(gv.body["members"].([]any), b)["payment_info"]; ok {
		t.Fatal("empty payment info should be omitted")
	}
	if n := len(gv.body["expenses"].([]any)); n != 3 {
		t.Fatalf("guest expenses: %d", n)
	}
	if n := len(gv.body["settlements"].([]any)); n != 2 {
		t.Fatalf("guest settlements: %d", n)
	}
	ledgers := gv.body["balances"].([]any)
	if len(ledgers) != 2 || ledgers[0].(map[string]any)["currency"] != "EUR" || ledgers[1].(map[string]any)["currency"] != "PLN" {
		t.Fatalf("per-currency balances: %v", ledgers)
	}
	nets := map[string]float64{}
	for _, x := range ledgers[0].(map[string]any)["balances"].([]any) {
		bb := x.(map[string]any)
		nets[bb["member_id"].(string)] = bb["net"].(float64)
	}
	// EUR — Alice: paid 9000, share 2250, received 2250 + 2500 → +2000.
	// Bob: paid 3000, share 2250, paid 2250 → +3000.
	// Ola: share 2250 + 1500, paid 2500 → −1250. Marek: −3750.
	if nets[a] != 2000 || nets[b] != 3000 || nets[ola] != -1250 || nets[marek] != -3750 {
		t.Fatalf("EUR balances: %v", nets)
	}
	tr := ledgers[0].(map[string]any)["transfers"].([]any)
	var total float64
	for _, x := range tr {
		total += x.(map[string]any)["amount"].(float64)
	}
	if total != 5000 {
		t.Fatalf("simplified transfers: %v", tr)
	}
	// PLN — Alice owes Ola 20.00.
	pt := ledgers[1].(map[string]any)["transfers"].([]any)
	if len(pt) != 1 || pt[0].(map[string]any)["from"] != a || pt[0].(map[string]any)["to"] != ola || pt[0].(map[string]any)["amount"].(float64) != 2000 {
		t.Fatalf("PLN transfers: %v", pt)
	}
}

func TestAttachmentUpload(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Trip")
	m, expID := expenseMut(g.id, map[string]any{"payers": entries(g.ownerMember, 0), "shares": entries(g.ownerMember, 0)})
	alice.pushOK(m)
	id := id7()
	if r := alice.putAttachment(g.id, expID, id, []byte("<svg/>"), "image/png"); r.status != 415 {
		t.Fatalf("svg: %d", r.status)
	}
	if r := alice.putAttachment(g.id, expID, "not-a-uuid", jpegBytes, "image/jpeg"); r.status != 400 {
		t.Fatalf("bad id: %d", r.status)
	}
	if r := alice.putAttachment(g.id, id7(), id, jpegBytes, "image/jpeg"); r.status != 404 {
		t.Fatalf("unknown expense: %d", r.status)
	}
	r := alice.putAttachment(g.id, expID, id, jpegBytes, "image/jpeg")
	if r.status != 200 || r.body["mime_type"] != "image/jpeg" {
		t.Fatalf("upload: %d %s", r.status, r.raw)
	}
	// Retrying the same upload (lost response) is idempotent.
	if r2 := alice.putAttachment(g.id, expID, id, jpegBytes, "image/jpeg"); r2.status != 200 || r2.body["created_at"] != r.body["created_at"] {
		t.Fatalf("retry: %d %s", r2.status, r2.raw)
	}
	if p := alice.pullAll("since=0"); len(p.Attachments) != 1 {
		t.Fatalf("pull attachments: %d", len(p.Attachments))
	}
	got := alice.do("GET", "/api/groups/"+g.id+"/attachments/"+id, nil)
	if got.status != 200 || got.header.Get("Content-Type") != "image/jpeg" || got.header.Get("Content-Security-Policy") == "" {
		t.Fatalf("serve: %d %v", got.status, got.header)
	}
	alice.pushOK(mut{MutationID: id7(), EntityType: "attachment", EntityID: id, Op: "delete"})
	if r := alice.do("GET", "/api/groups/"+g.id+"/attachments/"+id, nil); r.status != 404 {
		t.Fatalf("deleted attachment served: %d", r.status)
	}
}

func TestRecurringRuleCreatesExpenses(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Flat")
	*e.clock = time.Date(2026, 1, 31, 9, 0, 0, 0, time.UTC)
	rule := mut{MutationID: id7(), EntityType: "recurring_rule", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g.id, "cadence": "monthly", "start_date": "2026-01-31",
		"template": map[string]any{
			"title": "Rent", "notes": "", "category_id": "utilities", "original_amount_minor": 120000, "original_currency": "EUR",
			"fx_rate_micros": 1000000, "payer_split_mode": "even", "payers": entries(g.ownerMember, 0),
			"expense_split_mode": "even", "shares": entries(g.ownerMember, 0),
		},
	}}
	got := alice.pushOK(rule)[0]["entity"].(map[string]any)
	if got["next_run_date"] != "2026-01-31" {
		t.Fatalf("next run: %v", got)
	}
	ctx := context.Background()
	if err := e.groups.RunRecurring(ctx); err != nil {
		t.Fatal(err)
	}
	_ = e.groups.RunRecurring(ctx) // a second run the same day creates nothing
	p := alice.pullAll("since=0")
	if len(p.Expenses) != 1 || p.Expenses[0]["expense_date"] != "2026-01-31" || p.Expenses[0]["recurring_rule_id"] != rule.EntityID {
		t.Fatalf("first run: %v", p.Expenses)
	}
	// Two months later both missed occurrences are created, clamped to the
	// month's last day.
	*e.clock = time.Date(2026, 3, 31, 9, 0, 0, 0, time.UTC)
	if err := e.groups.RunRecurring(ctx); err != nil {
		t.Fatal(err)
	}
	p = alice.pullAll("since=0")
	dates := map[string]bool{}
	for _, x := range p.Expenses {
		dates[x["expense_date"].(string)] = true
	}
	if len(p.Expenses) != 3 || !dates["2026-02-28"] || !dates["2026-03-31"] {
		t.Fatalf("catch-up: %v", dates)
	}
	if r := find(p.RecurringRules, rule.EntityID); r["next_run_date"] != "2026-04-30" || r["occurrences"].(float64) != 3 {
		t.Fatalf("rule advanced: %v", r)
	}
}

func TestFXFetchAndPull(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/latest" || r.URL.Query().Get("base") != "EUR" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, `{"amount":1.0,"base":"EUR","date":"2026-12-03","rates":{"USD":1.0834,"PLN":4.3215,"JPY":162.6}}`)
	}))
	defer stub.Close()
	f := fx.NewFetcher(e.db, stub.URL, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := f.Fetch(context.Background()); err != nil {
		t.Fatal(err)
	}
	p := alice.pullAll("since=0")
	if p.FX == nil || p.FX.Rates["USD"] != 1083400 || p.FX.Rates["JPY"] != 162600000 || p.FX.Rates["EUR"] != 1000000 {
		t.Fatalf("fx: %+v", p.FX)
	}
	if r, ok := p.FX.Rate("USD", "PLN"); !ok || r != 3988831 {
		t.Fatalf("cross rate: %d", r)
	}
	// A client with the current table gets no copy.
	if p2 := alice.pullAll("since=0&fx=" + itoa(p.FX.FetchedAt)); p2.FX != nil {
		t.Fatal("fx resent")
	}
}

func TestParseMicros(t *testing.T) {
	for in, want := range map[string]int64{"1": 1000000, "1.0834": 1083400, "162.6": 162600000, "0.0000005": 1, "0.00000049": 0, "4.32150049": 4321500, "4.3215005": 4321501} {
		got, err := fx.ParseMicros(in)
		if want == 0 {
			if err == nil {
				t.Errorf("%s: want error, got %d", in, got)
			}
			continue
		}
		if err != nil || got != want {
			t.Errorf("%s: %d %v want %d", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "-1", "1e3", "abc", ".5"} {
		if _, err := fx.ParseMicros(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func findIn(list []any, id string) map[string]any {
	for _, x := range list {
		if m := x.(map[string]any); m["id"] == id {
			return m
		}
	}
	return nil
}

func TestSubcategories(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g1 := alice.createGroup("Alps")
	g2 := alice.createGroup("Other")

	// Built-in subcategory works directly on an expense.
	em, _ := expenseMut(g1.id, map[string]any{
		"title":       "LOT to Zurich",
		"category_id": "transport:flights",
		"payers":      entries(g1.ownerMember, 0),
		"shares":      entries(g1.ownerMember, 0),
	})
	alice.pushOK(em)

	// Custom subcategory under a built-in parent.
	sub1 := id7()
	alice.pushOK(mut{MutationID: id7(), EntityType: "category", EntityID: sub1, Op: "create", Payload: map[string]any{
		"group_id": g1.id, "parent_id": "transport", "name": "Parking", "icon": "square-parking", "color": "transport",
	}})

	// Custom top-level category + custom subcategory under it.
	top := id7()
	alice.pushOK(mut{MutationID: id7(), EntityType: "category", EntityID: top, Op: "create", Payload: map[string]any{
		"group_id": g1.id, "name": "Skiing", "icon": "ticket", "color": "activities",
	}})
	sub2 := id7()
	alice.pushOK(mut{MutationID: id7(), EntityType: "category", EntityID: sub2, Op: "create", Payload: map[string]any{
		"group_id": g1.id, "parent_id": top, "name": "Lift pass", "icon": "ticket", "color": "activities",
	}})

	// Assigning the custom subcategory to an expense succeeds.
	em2, exp2 := expenseMut(g1.id, map[string]any{
		"title":       "3-day pass",
		"category_id": sub2,
		"payers":      entries(g1.ownerMember, 0),
		"shares":      entries(g1.ownerMember, 0),
	})
	alice.pushOK(em2)

	// Pull includes parent_id on custom categories.
	p := alice.pullAll("since=0")
	findCat := func(id string) map[string]any {
		for _, c := range p.Categories {
			if c["id"] == id {
				return c
			}
		}
		return nil
	}
	gotSub1 := findCat(sub1)
	if gotSub1 == nil || gotSub1["parent_id"] != "transport" {
		t.Fatalf("pull sub1: %+v", gotSub1)
	}
	gotTop := findCat(top)
	if gotTop == nil || gotTop["parent_id"] != nil {
		t.Fatalf("pull top: %+v", gotTop)
	}

	// Reject 2-level nesting (under built-in sub or custom sub).
	for _, parent := range []string{"transport:flights", sub1, sub2} {
		r := alice.push(mut{MutationID: id7(), EntityType: "category", EntityID: id7(), Op: "create", Payload: map[string]any{
			"group_id": g1.id, "parent_id": parent, "name": "Too deep", "icon": "car", "color": "transport",
		}})[0]
		if r["status"] != "rejected" {
			t.Errorf("expected 2-level nesting under %s to be rejected, got %v", parent, r)
		}
	}

	// Reject cross-group parent.
	r := alice.push(mut{MutationID: id7(), EntityType: "category", EntityID: id7(), Op: "create", Payload: map[string]any{
		"group_id": g2.id, "parent_id": top, "name": "Cross", "icon": "car", "color": "transport",
	}})[0]
	if r["status"] != "rejected" {
		t.Errorf("expected cross-group parent to be rejected, got %v", r)
	}

	// Reject nesting a top-level category that already has live subcategories.
	r = alice.push(mut{MutationID: id7(), EntityType: "category", EntityID: top, Op: "update", Payload: map[string]any{
		"parent_id": "activities",
	}})[0]
	if r["status"] != "rejected" {
		t.Errorf("expected nesting category with children to be rejected, got %v", r)
	}

	// Reject self-parent.
	r = alice.push(mut{MutationID: id7(), EntityType: "category", EntityID: sub1, Op: "update", Payload: map[string]any{
		"parent_id": sub1,
	}})[0]
	if r["status"] != "rejected" {
		t.Errorf("expected self-parent to be rejected, got %v", r)
	}

	// Promoting a subcategory back to top-level (parent_id: null) works.
	alice.pushOK(mut{MutationID: id7(), EntityType: "category", EntityID: sub1, Op: "update", Payload: map[string]any{
		"parent_id": nil,
	}})

	// Deleting custom parent blocks new expenses using its subcategory,
	// while editing the existing expense with its unchanged category still works.
	alice.pushOK(mut{MutationID: id7(), EntityType: "category", EntityID: top, Op: "delete"})
	em3, _ := expenseMut(g1.id, map[string]any{
		"title":       "New pass",
		"category_id": sub2,
		"payers":      entries(g1.ownerMember, 0),
		"shares":      entries(g1.ownerMember, 0),
	})
	if res := alice.push(em3)[0]; res["status"] != "rejected" {
		t.Errorf("expected expense with subcategory of deleted parent to be rejected, got %v", res)
	}
	alice.pushOK(mut{MutationID: id7(), EntityType: "expense", EntityID: exp2, Op: "update", Payload: map[string]any{
		"title": "3-day pass (edited)",
	}})
}
