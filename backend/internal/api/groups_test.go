package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func id7() string { return uuid.Must(uuid.NewV7()).String() }

type mut struct {
	MutationID  string         `json:"mutation_id"`
	EntityType  string         `json:"entity_type"`
	EntityID    string         `json:"entity_id"`
	Op          string         `json:"op"`
	BaseVersion int64          `json:"base_version"`
	Payload     map[string]any `json:"payload"`
}

func (c *client) push(muts ...mut) []map[string]any {
	c.e.t.Helper()
	r := c.do("POST", "/api/sync/push", map[string]any{"mutations": muts})
	if r.status != 200 {
		c.e.t.Fatalf("push: %d %s", r.status, r.raw)
	}
	var out struct {
		Results []map[string]any `json:"results"`
	}
	if err := json.Unmarshal(r.raw, &out); err != nil {
		c.e.t.Fatal(err)
	}
	return out.Results
}

func (c *client) pushOK(muts ...mut) []map[string]any {
	c.e.t.Helper()
	res := c.push(muts...)
	for _, r := range res {
		if r["status"] != "applied" {
			c.e.t.Fatalf("mutation not applied: %v", r)
		}
	}
	return res
}

type testGroup struct {
	id, ownerMember string
}

func newGroupMut(name string) (mut, testGroup) {
	g := testGroup{id: id7(), ownerMember: id7()}
	return mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "create", Payload: map[string]any{
		"name": name, "kind": "trip", "default_currency": "EUR",
		"trip_start_date": "2026-06-12", "trip_end_date": "2026-06-18", "owner_member_id": g.ownerMember,
	}}, g
}

func (c *client) createGroup(name string) testGroup {
	c.e.t.Helper()
	m, g := newGroupMut(name)
	c.pushOK(m)
	return g
}

func (c *client) addGhost(groupID, name string) string {
	c.e.t.Helper()
	id := id7()
	c.pushOK(mut{MutationID: id7(), EntityType: "group_member", EntityID: id, Op: "create", Payload: map[string]any{"group_id": groupID, "display_name": name}})
	return id
}

type pullResult struct {
	Seq      int64            `json:"seq"`
	GroupIDs []string         `json:"group_ids"`
	Groups   []map[string]any `json:"groups"`
	Members  []map[string]any `json:"members"`
}

func (c *client) pull(since int64) pullResult {
	c.e.t.Helper()
	r := c.do("GET", "/api/sync/pull?since="+itoa(since), nil)
	if r.status != 200 {
		c.e.t.Fatalf("pull: %d %s", r.status, r.raw)
	}
	var p pullResult
	if err := json.Unmarshal(r.raw, &p); err != nil {
		c.e.t.Fatal(err)
	}
	return p
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func (c *client) signup(username string) {
	c.e.t.Helper()
	body := map[string]string{
		"username": username,
		"password": "correct horse",
		"name":     strings.ToUpper(username[:1]) + username[1:],
	}
	var count int
	if err := c.e.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		c.e.t.Fatal(err)
	}
	if count > 0 {
		body["invite_token"] = c.e.seedInvite()
	}
	if r := c.do("POST", "/api/auth/register", body); r.status != 200 {
		c.e.t.Fatalf("register %s: %d %s", username, r.status, r.raw)
	}
}

func (c *client) invite(groupID string, body map[string]any) (token string, r resp) {
	c.e.t.Helper()
	r = c.do("POST", "/api/groups/"+groupID+"/invites", body)
	if r.status == 200 {
		u, _ := r.body["url"].(string)
		token = u[strings.LastIndex(u, "/")+1:]
	}
	return token, r
}

func findMember(p pullResult, id string) map[string]any {
	for _, m := range p.Members {
		if m["id"] == id {
			return m
		}
	}
	return nil
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

var jpegBytes = append([]byte{0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 'J', 'F', 'I', 'F', 0}, bytes.Repeat([]byte{1}, 64)...)

func (c *client) putPhoto(groupID string, data []byte, contentType string) resp {
	c.e.t.Helper()
	req, _ := http.NewRequest("PUT", c.e.srv.URL+"/api/groups/"+groupID+"/photo", bytes.NewReader(data))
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

func TestCreateGroupAndPull(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Lisbon")
	ghost := alice.addGhost(g.id, "Ola")

	p := alice.pull(0)
	if len(p.Groups) != 1 || p.Groups[0]["name"] != "Lisbon" || p.Groups[0]["kind"] != "trip" || p.Groups[0]["trip_start_date"] != "2026-06-12" {
		t.Fatalf("pull groups: %+v", p.Groups)
	}
	owner := findMember(p, g.ownerMember)
	if owner == nil || owner["role"] != "owner" || owner["display_name"] != "Alice" || owner["user_id"] == nil {
		t.Fatalf("owner member: %+v", owner)
	}
	if gm := findMember(p, ghost); gm == nil || gm["user_id"] != nil || gm["display_name"] != "Ola" {
		t.Fatalf("ghost member: %+v", gm)
	}

	// Delta pull: nothing new, then only the changed entity.
	if d := alice.pull(p.Seq); len(d.Groups)+len(d.Members) != 0 || !contains(d.GroupIDs, g.id) {
		t.Fatalf("empty delta: %+v", d)
	}
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", BaseVersion: 1, Payload: map[string]any{"name": "Lisbon 2026", "kind": "household"}})
	d := alice.pull(p.Seq)
	if len(d.Groups) != 1 || len(d.Members) != 0 || d.Groups[0]["name"] != "Lisbon 2026" || d.Groups[0]["trip_start_date"] != nil {
		t.Fatalf("delta after update (trip dates cleared for non-trips): %+v", d)
	}
	if d.Groups[0]["version"].(float64) != 2 {
		t.Fatalf("version: %v", d.Groups[0]["version"])
	}

	// Validation errors reject the mutation and return the server state.
	res := alice.push(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"default_currency": "euro"}})
	if res[0]["status"] != "rejected" || res[0]["error"].(map[string]any)["field"] != "default_currency" {
		t.Fatalf("invalid currency: %+v", res[0])
	}
	if ent := res[0]["entity"].(map[string]any); ent["default_currency"] != "EUR" {
		t.Fatalf("rejected result carries server state: %+v", ent)
	}
	res = alice.push(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"default_split_member_ids": []string{id7()}}})
	if res[0]["status"] != "rejected" {
		t.Fatalf("foreign split member: %+v", res[0])
	}
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"default_split_member_ids": []string{ghost, g.ownerMember}}})

	// Unknown payload fields and bad ids are rejected.
	m, _ := newGroupMut("X")
	m.Payload["extra"] = 1
	if res := alice.push(m); res[0]["status"] != "rejected" || res[0]["entity"] != nil {
		t.Fatalf("unknown field: %+v", res[0])
	}
	m, _ = newGroupMut("X")
	m.EntityID = uuid.NewString() // v4, not v7
	if res := alice.push(m); res[0]["status"] != "rejected" {
		t.Fatalf("v4 id: %+v", res[0])
	}
}

func TestPushIsIdempotent(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	m, g := newGroupMut("Flat")
	first := alice.push(m)
	again := alice.push(m)
	if first[0]["status"] != "applied" || again[0]["status"] != "duplicate" {
		t.Fatalf("create twice: %+v / %+v", first[0], again[0])
	}

	upd := mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", BaseVersion: 1, Payload: map[string]any{"name": "Flat 2"}}
	alice.pushOK(upd)
	// Retrying the same batch (e.g. the response was lost) changes nothing.
	res := alice.push(upd, upd)
	for _, r := range res {
		if r["status"] != "duplicate" || r["entity"].(map[string]any)["version"].(float64) != 2 {
			t.Fatalf("retry: %+v", r)
		}
	}
	var events, groups int
	if err := e.db.QueryRow("SELECT COUNT(*) FROM audit_events WHERE entity_id = ?", g.id).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if err := e.db.QueryRow("SELECT COUNT(*) FROM groups").Scan(&groups); err != nil {
		t.Fatal(err)
	}
	if events != 2 || groups != 1 {
		t.Fatalf("audit events %d, groups %d", events, groups)
	}

	// Another account cannot replay or probe someone else's mutation id.
	bob := e.client()
	bob.signup("bob")
	if res := bob.push(upd); res[0]["status"] != "rejected" || res[0]["entity"] != nil {
		t.Fatalf("foreign mutation id: %+v", res[0])
	}
}

func TestLastWriteWinsPreservesOverwrittenEdit(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob := e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Trip")
	tok, _ := alice.invite(g.id, map[string]any{})
	if r := bob.do("POST", "/api/invites/"+tok+"/accept", map[string]any{}); r.status != 200 {
		t.Fatalf("join: %d %s", r.status, r.raw)
	}

	// Both edit version 1 while offline; Alice syncs first.
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", BaseVersion: 1, Payload: map[string]any{"name": "Alice's name"}})
	res := bob.push(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", BaseVersion: 1, Payload: map[string]any{"name": "Bob's name"}})
	if res[0]["status"] != "applied" || res[0]["conflict"] == nil || res[0]["conflict"].(map[string]any)["by"] != "Alice" {
		t.Fatalf("conflict not reported: %+v", res[0])
	}
	if ent := res[0]["entity"].(map[string]any); ent["name"] != "Bob's name" || ent["version"].(float64) != 3 {
		t.Fatalf("last write should win: %+v", ent)
	}
	// Alice's overwritten edit survives as the before-snapshot.
	var before, after string
	if err := e.db.QueryRow(`SELECT before_json, after_json FROM audit_events WHERE entity_id = ? ORDER BY seq DESC LIMIT 1`, g.id).Scan(&before, &after); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(before, `"name":"Alice's name"`) || !strings.Contains(after, `"name":"Bob's name"`) {
		t.Fatalf("audit snapshots: before=%s after=%s", before, after)
	}
	// No conflict when the base version is current, or when the newer
	// version was your own.
	res = bob.push(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", BaseVersion: 2, Payload: map[string]any{"name": "Bob again"}})
	if res[0]["conflict"] != nil {
		t.Fatalf("own newer version is not a conflict: %+v", res[0])
	}
	// Partial updates leave other fields alone.
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", BaseVersion: 1, Payload: map[string]any{"default_currency": "PLN"}})
	p := alice.pull(0)
	if p.Groups[0]["name"] != "Bob again" || p.Groups[0]["default_currency"] != "PLN" {
		t.Fatalf("merged: %+v", p.Groups[0])
	}
}

func TestNonMembersCannotReachGroups(t *testing.T) {
	e := newEnv(t, opts{})
	alice, mallory := e.client(), e.client()
	alice.signup("alice")
	mallory.signup("mallory")
	g := alice.createGroup("Private")
	ghost := alice.addGhost(g.id, "Ola")
	if r := alice.putPhoto(g.id, jpegBytes, "image/jpeg"); r.status != 200 {
		t.Fatalf("photo: %d %s", r.status, r.raw)
	}
	_, inv := alice.invite(g.id, map[string]any{})
	inviteID := inv.body["invite"].(map[string]any)["id"].(string)

	check := func(who string, c *client, wantStatus int) {
		t.Helper()
		for _, rq := range []struct{ method, path string }{
			{"GET", "/api/groups/" + g.id + "/photo"},
			{"DELETE", "/api/groups/" + g.id + "/photo"},
			{"GET", "/api/groups/" + g.id + "/invites"},
			{"POST", "/api/groups/" + g.id + "/invites"},
			{"DELETE", "/api/groups/" + g.id + "/invites/" + inviteID},
			{"POST", "/api/groups/" + g.id + "/guest-link"},
			{"DELETE", "/api/groups/" + g.id + "/guest-link"},
		} {
			var body any
			if rq.method == "POST" {
				body = map[string]any{}
			}
			if r := c.do(rq.method, rq.path, body); r.status != wantStatus {
				t.Errorf("%s %s %s: %d %s", who, rq.method, rq.path, r.status, r.raw)
			}
		}
		if r := c.putPhoto(g.id, jpegBytes, "image/jpeg"); r.status != wantStatus {
			t.Errorf("%s PUT photo: %d", who, r.status)
		}
	}
	check("stranger", mallory, 404)
	anon := e.client()
	check("anonymous", anon, 401)
	// Unknown groups look exactly like other people's groups.
	if r := mallory.do("GET", "/api/groups/"+id7()+"/invites", nil); r.status != 404 {
		t.Fatalf("unknown group: %d", r.status)
	}

	// Sync: nothing to pull, and every write is rejected without leaking state.
	if p := mallory.pull(0); len(p.Groups)+len(p.Members)+len(p.GroupIDs) != 0 {
		t.Fatalf("stranger pulled: %+v", p)
	}
	for _, m := range []mut{
		{EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"name": "pwned"}},
		{EntityType: "group", EntityID: g.id, Op: "delete"},
		{EntityType: "group_member", EntityID: id7(), Op: "create", Payload: map[string]any{"group_id": g.id, "display_name": "x"}},
		{EntityType: "group_member", EntityID: ghost, Op: "update", Payload: map[string]any{"display_name": "x"}},
		{EntityType: "group_member", EntityID: ghost, Op: "delete"},
		{EntityType: "group_member", EntityID: g.ownerMember, Op: "update", Payload: map[string]any{"left": true}},
	} {
		m.MutationID = id7()
		res := mallory.push(m)
		if res[0]["status"] != "rejected" || res[0]["entity"] != nil || res[0]["error"].(map[string]any)["code"] != "not_found" {
			t.Errorf("stranger %s/%s: %+v", m.EntityType, m.Op, res[0])
		}
	}
	if r := anon.do("POST", "/api/sync/push", map[string]any{"mutations": []mut{}}); r.status != 401 {
		t.Fatalf("anonymous push: %d", r.status)
	}
	if r := anon.do("GET", "/api/sync/pull", nil); r.status != 401 {
		t.Fatalf("anonymous pull: %d", r.status)
	}
	if r := anon.do("GET", "/api/events", nil); r.status != 401 {
		t.Fatalf("anonymous events: %d", r.status)
	}
	p := alice.pull(0)
	if p.Groups[0]["name"] != "Private" || findMember(p, ghost)["display_name"] != "Ola" {
		t.Fatalf("group changed by stranger: %+v", p)
	}

	// Members can do everything above; a member who left is a stranger again.
	bob := e.client()
	bob.signup("bob")
	tok, _ := alice.invite(g.id, map[string]any{})
	bob.do("POST", "/api/invites/"+tok+"/accept", nil)
	if r := bob.do("GET", "/api/groups/"+g.id+"/photo", nil); r.status != 200 || !bytes.Equal(r.raw, jpegBytes) {
		t.Fatalf("member photo: %d", r.status)
	}
	bobMember := ""
	for _, m := range bob.pull(0).Members {
		if m["user_id"] != nil && m["display_name"] == "Bob" {
			bobMember = m["id"].(string)
		}
	}
	bob.pushOK(mut{MutationID: id7(), EntityType: "group_member", EntityID: bobMember, Op: "update", BaseVersion: 1, Payload: map[string]any{"left": true}})
	if r := bob.do("GET", "/api/groups/"+g.id+"/photo", nil); r.status != 404 {
		t.Fatalf("left member photo: %d", r.status)
	}
	if p := bob.pull(0); contains(p.GroupIDs, g.id) {
		t.Fatalf("left member still pulls the group: %+v", p.GroupIDs)
	}

	// Only owners delete groups; other members get 403.
	carol := e.client()
	carol.signup("carol")
	tok, _ = alice.invite(g.id, map[string]any{})
	carol.do("POST", "/api/invites/"+tok+"/accept", nil)
	res := carol.push(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "delete"})
	if res[0]["status"] != "rejected" || res[0]["error"].(map[string]any)["code"] != "forbidden" {
		t.Fatalf("member deletes group: %+v", res[0])
	}
	// Members can't rename or remove other people, or make them leave.
	res = carol.push(
		mut{MutationID: id7(), EntityType: "group_member", EntityID: g.ownerMember, Op: "update", Payload: map[string]any{"display_name": "x"}},
		mut{MutationID: id7(), EntityType: "group_member", EntityID: g.ownerMember, Op: "update", Payload: map[string]any{"left": true}},
		mut{MutationID: id7(), EntityType: "group_member", EntityID: g.ownerMember, Op: "delete"},
	)
	for _, r := range res {
		if r["status"] != "rejected" || r["error"].(map[string]any)["code"] != "forbidden" {
			t.Errorf("member edits another account: %+v", r)
		}
	}
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "delete"})
	// A deleted group's endpoints are gone for everyone.
	if r := alice.do("GET", "/api/groups/"+g.id+"/invites", nil); r.status != 404 {
		t.Fatalf("deleted group invites: %d", r.status)
	}
	if p := alice.pull(0); p.Groups[0]["deleted_at"] == nil {
		t.Fatalf("deletion not synced: %+v", p.Groups[0])
	}
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "restore"})
	if p := alice.pull(0); p.Groups[0]["deleted_at"] != nil {
		t.Fatalf("restore not synced: %+v", p.Groups[0])
	}
}

func TestInviteJoinAndGhostClaim(t *testing.T) {
	e := newEnv(t, opts{})
	alice, ola := e.client(), e.client()
	alice.signup("alice")
	g := alice.createGroup("Lisbon")
	ghost := alice.addGhost(g.id, "Ola")
	other := alice.createGroup("Other")
	otherGhost := alice.addGhost(other.id, "Ola")
	since := alice.pull(0).Seq

	tok, r := alice.invite(g.id, map[string]any{"claim_member_id": ghost})
	if r.status != 200 || r.body["invite"].(map[string]any)["max_uses"].(float64) != 1 {
		t.Fatalf("ghost invite: %d %s", r.status, r.raw)
	}
	// The token is stored only as a hash.
	var n int
	if err := e.db.QueryRow("SELECT COUNT(*) FROM group_invites WHERE token_hash = ?", []byte(tok)).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 || strings.Contains(string(r.raw), "token_hash") {
		t.Fatal("invite token stored in plain text")
	}
	// Invites for members of other groups are refused.
	if _, r := alice.invite(g.id, map[string]any{"claim_member_id": otherGhost}); r.status != 422 {
		t.Fatalf("foreign claim member: %d", r.status)
	}

	// Signed out, the link shows the group and its placeholders.
	pv := ola.do("GET", "/api/invites/"+tok, nil)
	if pv.status != 200 || pv.body["group_name"] != "Lisbon" || pv.body["invited_by"] != "Alice" || pv.body["claim_member_id"] != ghost {
		t.Fatalf("preview: %d %s", pv.status, pv.raw)
	}
	if ph := pv.body["placeholders"].([]any); len(ph) != 1 || ph[0].(map[string]any)["id"] != ghost {
		t.Fatalf("placeholders: %+v", ph)
	}
	if r := ola.do("POST", "/api/invites/"+tok+"/accept", nil); r.status != 401 {
		t.Fatalf("accept signed out: %d", r.status)
	}
	ola.signup("ola")
	// Claiming a member of another group is refused.
	if r := ola.do("POST", "/api/invites/"+tok+"/accept", map[string]any{"claim_member_id": otherGhost}); r.status != 422 {
		t.Fatalf("claim foreign ghost: %d %s", r.status, r.raw)
	}
	r = ola.do("POST", "/api/invites/"+tok+"/accept", map[string]any{"claim_member_id": ghost})
	if r.status != 200 || r.body["group_id"] != g.id {
		t.Fatalf("accept: %d %s", r.status, r.raw)
	}

	// The placeholder row (and so its history) now belongs to Ola.
	p := ola.pull(0)
	m := findMember(p, ghost)
	if m == nil || m["user_id"] == nil || m["display_name"] != "Ola" || len(p.Members) != 2 {
		t.Fatalf("claimed member: %+v", p.Members)
	}
	// Alice's next delta shows the claim.
	d := alice.pull(since)
	if m := findMember(d, ghost); m == nil || m["user_id"] == nil {
		t.Fatalf("alice delta: %+v", d.Members)
	}
	var action, before string
	if err := e.db.QueryRow("SELECT action, before_json FROM audit_events WHERE entity_id = ? ORDER BY seq DESC LIMIT 1", ghost).Scan(&action, &before); err != nil {
		t.Fatal(err)
	}
	if action != "update" || !strings.Contains(before, `"user_id":null`) {
		t.Fatalf("claim audit: %s %s", action, before)
	}
	// Single-use: the ghost link is used up.
	if r := e.client().do("GET", "/api/invites/"+tok, nil); r.status != 404 || r.errCode() != "invalid_invite" {
		t.Fatalf("used invite preview: %d %s", r.status, r.raw)
	}

	// Shareable links are multi-use; a claimed member can't be claimed twice.
	ghost2 := alice.addGhost(g.id, "Marek")
	link, _ := alice.invite(g.id, map[string]any{})
	bob, carol := e.client(), e.client()
	bob.signup("bob")
	carol.signup("carol")
	if r := bob.do("POST", "/api/invites/"+link+"/accept", map[string]any{"claim_member_id": ghost}); r.status != 409 || r.errCode() != "already_claimed" {
		t.Fatalf("claim claimed member: %d %s", r.status, r.raw)
	}
	if r := bob.do("POST", "/api/invites/"+link+"/accept", map[string]any{"claim_member_id": ghost2}); r.status != 200 {
		t.Fatalf("bob claims: %d %s", r.status, r.raw)
	}
	if r := carol.do("POST", "/api/invites/"+link+"/accept", map[string]any{"claim_member_id": ghost2}); r.status != 409 {
		t.Fatalf("carol claims bob's: %d %s", r.status, r.raw)
	}
	if r := carol.do("POST", "/api/invites/"+link+"/accept", nil); r.status != 200 {
		t.Fatalf("carol joins fresh: %d %s", r.status, r.raw)
	}
	// Joining again is a no-op and the preview recognises members.
	if r := carol.do("POST", "/api/invites/"+link+"/accept", nil); r.status != 200 || len(carol.pull(0).Members) != 4 {
		t.Fatalf("rejoin no-op: %d", r.status)
	}
	if pv := carol.do("GET", "/api/invites/"+link, nil); pv.body["already_member"] != true || pv.body["group_id"] != g.id {
		t.Fatalf("member preview: %s", pv.raw)
	}

	// Leave, then come back through a link: same member row.
	var carolMember string
	for _, m := range carol.pull(0).Members {
		if m["display_name"] == "Carol" {
			carolMember = m["id"].(string)
		}
	}
	carol.pushOK(mut{MutationID: id7(), EntityType: "group_member", EntityID: carolMember, Op: "update", Payload: map[string]any{"left": true}})
	if r := carol.do("POST", "/api/invites/"+link+"/accept", map[string]any{"claim_member_id": id7()}); r.status != 200 {
		t.Fatalf("rejoin: %d %s", r.status, r.raw)
	}
	if m := findMember(carol.pull(0), carolMember); m == nil || m["left_at"] != nil {
		t.Fatalf("rejoined member: %+v", m)
	}

	// Revoked links stop working.
	_, inv := alice.invite(g.id, map[string]any{})
	invID := inv.body["invite"].(map[string]any)["id"].(string)
	revTok := inv.body["url"].(string)[strings.LastIndex(inv.body["url"].(string), "/")+1:]
	if r := alice.do("DELETE", "/api/groups/"+g.id+"/invites/"+invID, nil); r.status != 204 {
		t.Fatalf("revoke: %d", r.status)
	}
	if r := e.client().do("GET", "/api/invites/"+revTok, nil); r.status != 404 {
		t.Fatalf("revoked preview: %d", r.status)
	}
	// Expired links too.
	*e.clock = e.clock.Add(15 * 24 * time.Hour)
	if r := e.client().do("GET", "/api/invites/"+link, nil); r.status != 404 {
		t.Fatalf("expired preview: %d", r.status)
	}
}

func TestEmailInviteRespectsQuota(t *testing.T) {
	e := newEnv(t, opts{mailLimit: 1})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Flat")
	_, r := alice.invite(g.id, map[string]any{"email": "Ola@Example.com"})
	if r.status != 200 || r.body["email_status"] != "sent" {
		t.Fatalf("email invite: %d %s", r.status, r.raw)
	}
	msgs := e.mail.all()
	if len(msgs) != 1 || msgs[0].To != "ola@example.com" || !strings.Contains(msgs[0].Text, r.body["url"].(string)) {
		t.Fatalf("mail: %+v", msgs)
	}
	// Over the daily limit the link is still created and can be shared.
	tok, r := alice.invite(g.id, map[string]any{"email": "bob@example.com"})
	if r.status != 200 || r.body["email_status"] != "quota_exceeded" || tok == "" {
		t.Fatalf("quota: %d %s", r.status, r.raw)
	}
	if len(e.mail.all()) != 1 {
		t.Fatal("sent over quota")
	}
	if r := e.client().do("GET", "/api/invites/"+tok, nil); r.status != 200 {
		t.Fatalf("link of unsent invite: %d", r.status)
	}
	if _, r := alice.invite(g.id, map[string]any{"email": "not-an-email"}); r.status != 422 {
		t.Fatalf("bad email: %d", r.status)
	}
	list := alice.do("GET", "/api/groups/"+g.id+"/invites", nil)
	if list.status != 200 || strings.Count(string(list.raw), `"id"`) != 2 || strings.Contains(string(list.raw), "token") {
		t.Fatalf("list: %d %s", list.status, list.raw)
	}
}

func TestSoftLeaveHandsOverOwnership(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob := e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Flat")
	tok, _ := alice.invite(g.id, map[string]any{})
	bob.do("POST", "/api/invites/"+tok+"/accept", nil)

	alice.pushOK(mut{MutationID: id7(), EntityType: "group_member", EntityID: g.ownerMember, Op: "update", BaseVersion: 1, Payload: map[string]any{"left": true}})
	p := bob.pull(0)
	owner := findMember(p, g.ownerMember)
	if owner["left_at"] == nil || owner["role"] != "member" {
		t.Fatalf("left owner row kept with left_at: %+v", owner)
	}
	for _, m := range p.Members {
		if m["display_name"] == "Bob" && m["role"] != "owner" {
			t.Fatalf("ownership not handed over: %+v", m)
		}
	}
	// "Rejoining" through sync is refused; it needs an invite.
	res := alice.push(mut{MutationID: id7(), EntityType: "group_member", EntityID: g.ownerMember, Op: "update", Payload: map[string]any{"left": false}})
	if res[0]["status"] != "rejected" {
		t.Fatalf("rejoin via sync: %+v", res[0])
	}
	// Registered members can't be deleted, only placeholders.
	ghost := bob.addGhost(g.id, "Ola")
	bob.pushOK(mut{MutationID: id7(), EntityType: "group_member", EntityID: ghost, Op: "delete"})
	if m := findMember(bob.pull(0), ghost); m["deleted_at"] == nil {
		t.Fatalf("ghost not soft-deleted: %+v", m)
	}
}

func TestGuestLinkRotateAndRevoke(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Lisbon")
	alice.addGhost(g.id, "Ola")
	anon := e.client()

	r := alice.do("POST", "/api/groups/"+g.id+"/guest-link", nil)
	if r.status != 200 {
		t.Fatalf("guest link: %d %s", r.status, r.raw)
	}
	url1 := r.body["url"].(string)
	tok1 := url1[strings.LastIndex(url1, "/")+1:]
	if !strings.Contains(url1, "/g/") || len(tok1) < 40 {
		t.Fatalf("url: %s", url1)
	}
	var stored []byte
	if err := e.db.QueryRow("SELECT guest_token_hash FROM groups WHERE id = ?", g.id).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(stored, []byte(tok1)) || len(stored) != 32 {
		t.Fatal("guest token not stored as a SHA-256 hash")
	}
	v := anon.do("GET", "/api/guest/"+tok1, nil)
	if v.status != 200 || v.body["shared_by"] != "Alice" || v.body["group"].(map[string]any)["name"] != "Lisbon" {
		t.Fatalf("guest view: %d %s", v.status, v.raw)
	}
	for _, leak := range []string{"user_id", "personal_budget", "guest", "created_by", "\"seq\""} {
		if strings.Contains(string(v.raw), leak) {
			t.Fatalf("guest view leaks %q: %s", leak, v.raw)
		}
	}
	if len(v.body["members"].([]any)) != 2 {
		t.Fatalf("guest members: %s", v.raw)
	}
	if p := alice.pull(0); p.Groups[0]["guest_link_active"] != true {
		t.Fatalf("guest_link_active: %+v", p.Groups[0])
	}

	// Guest photo is authorized by the token.
	if r := anon.do("GET", "/api/guest/"+tok1+"/photo", nil); r.status != 404 {
		t.Fatalf("no photo yet: %d", r.status)
	}
	alice.putPhoto(g.id, jpegBytes, "image/jpeg")
	if r := anon.do("GET", "/api/guest/"+tok1+"/photo", nil); r.status != 200 || r.header.Get("Content-Type") != "image/jpeg" {
		t.Fatalf("guest photo: %d", r.status)
	}

	// Rotating revokes the old link.
	r = alice.do("POST", "/api/groups/"+g.id+"/guest-link", nil)
	tok2 := r.body["url"].(string)[strings.LastIndex(r.body["url"].(string), "/")+1:]
	if r := anon.do("GET", "/api/guest/"+tok1, nil); r.status != 404 || r.errCode() != "invalid_link" {
		t.Fatalf("old token after rotate: %d", r.status)
	}
	if r := anon.do("GET", "/api/guest/"+tok1+"/photo", nil); r.status != 404 {
		t.Fatalf("old token photo after rotate: %d", r.status)
	}
	if r := anon.do("GET", "/api/guest/"+tok2, nil); r.status != 200 {
		t.Fatalf("new token: %d", r.status)
	}
	// Revoking turns it off.
	if r := alice.do("DELETE", "/api/groups/"+g.id+"/guest-link", nil); r.status != 204 {
		t.Fatalf("revoke: %d", r.status)
	}
	if r := anon.do("GET", "/api/guest/"+tok2, nil); r.status != 404 {
		t.Fatalf("revoked token: %d", r.status)
	}
	if p := alice.pull(0); p.Groups[0]["guest_link_active"] != false {
		t.Fatalf("guest_link_active after revoke: %+v", p.Groups[0])
	}
	// Deleting the group also ends guest access.
	r = alice.do("POST", "/api/groups/"+g.id+"/guest-link", nil)
	tok3 := r.body["url"].(string)[strings.LastIndex(r.body["url"].(string), "/")+1:]
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "delete"})
	if r := anon.do("GET", "/api/guest/"+tok3, nil); r.status != 404 {
		t.Fatalf("deleted group guest view: %d", r.status)
	}
}

func TestGuestAndInviteLinksAreRateLimited(t *testing.T) {
	e := newEnv(t, opts{ipHeader: "CF-Connecting-IP"})
	c := e.client()
	c.hdr["CF-Connecting-IP"] = "203.0.113.9"
	for i := 0; i < 60; i++ {
		if r := c.do("GET", "/api/guest/nope", nil); r.status != 404 {
			t.Fatalf("request %d: %d", i, r.status)
		}
	}
	if r := c.do("GET", "/api/guest/nope", nil); r.status != 429 || r.header.Get("Retry-After") == "" {
		t.Fatalf("not limited: %d", r.status)
	}
	// Other IPs and the invite bucket are unaffected.
	c.hdr["CF-Connecting-IP"] = "203.0.113.10"
	if r := c.do("GET", "/api/guest/nope", nil); r.status != 404 {
		t.Fatalf("other ip: %d", r.status)
	}
}

func TestPhotoUploadValidation(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	alice.signup("alice")
	g := alice.createGroup("Flat")
	if r := alice.putPhoto(g.id, []byte("<svg onload=alert(1)>"), "image/png"); r.status != 415 {
		t.Fatalf("svg as png: %d", r.status)
	}
	if r := alice.putPhoto(g.id, jpegBytes, "text/plain"); r.status != 415 {
		t.Fatalf("text/plain: %d", r.status)
	}
	if r := alice.putPhoto(g.id, append(jpegBytes, make([]byte, 2<<20)...), "image/jpeg"); r.status != 413 {
		t.Fatalf("too large: %d", r.status)
	}
	r := alice.putPhoto(g.id, jpegBytes, "image/jpeg")
	if r.status != 200 || r.body["photo"] == nil {
		t.Fatalf("upload: %d %s", r.status, r.raw)
	}
	first := r.body["photo"].(string)
	g2 := alice.do("GET", "/api/groups/"+g.id+"/photo", nil)
	if g2.status != 200 || g2.header.Get("Content-Type") != "image/jpeg" || !strings.Contains(g2.header.Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("get: %d %v", g2.status, g2.header)
	}
	r = alice.putPhoto(g.id, jpegBytes, "image/jpeg")
	if r.body["photo"] == first {
		t.Fatal("photo id must change on replace")
	}
	if r := alice.do("DELETE", "/api/groups/"+g.id+"/photo", nil); r.status != 200 || r.body["photo"] != nil {
		t.Fatalf("delete: %d %s", r.status, r.raw)
	}
	if r := alice.do("GET", "/api/groups/"+g.id+"/photo", nil); r.status != 404 {
		t.Fatalf("after delete: %d", r.status)
	}
	// Cross-site uploads are refused before reaching the handler.
	req, _ := http.NewRequest("PUT", e.srv.URL+"/api/groups/"+g.id+"/photo", bytes.NewReader(jpegBytes))
	req.Header.Set("Content-Type", "image/jpeg")
	req.Header.Set("Origin", "https://evil.example")
	res, err := alice.http.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 403 {
		t.Fatalf("cross-site upload: %d", res.StatusCode)
	}
}

func TestEventsNudgeMembers(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob, mallory := e.client(), e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	mallory.signup("mallory")
	g := alice.createGroup("Flat")
	tok, _ := alice.invite(g.id, map[string]any{})
	bob.do("POST", "/api/invites/"+tok+"/accept", nil)

	open := func(c *client) (*bufio.Reader, func()) {
		ctx, cancel := context.WithCancel(context.Background())
		req, _ := http.NewRequestWithContext(ctx, "GET", e.srv.URL+"/api/events", nil)
		res, err := c.http.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != 200 || res.Header.Get("Content-Type") != "text/event-stream" {
			t.Fatalf("events: %d %s", res.StatusCode, res.Header.Get("Content-Type"))
		}
		return bufio.NewReader(res.Body), func() { cancel(); res.Body.Close() }
	}
	bobStream, closeBob := open(bob)
	defer closeBob()
	malStream, closeMal := open(mallory)
	defer closeMal()

	got := make(chan string, 1)
	go func() {
		for {
			line, err := bobStream.ReadString('\n')
			if err != nil {
				return
			}
			if strings.HasPrefix(line, "data: ") {
				got <- line
				return
			}
		}
	}()
	malGot := make(chan string, 1)
	go func() {
		for {
			line, err := malStream.ReadString('\n')
			if err != nil {
				return
			}
			if strings.HasPrefix(line, "data: ") {
				malGot <- line
				return
			}
		}
	}()

	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"name": "Flat 2"}})
	select {
	case line := <-got:
		if !strings.Contains(line, g.id) || !strings.Contains(line, `"seq"`) || strings.Contains(line, "Flat 2") {
			t.Fatalf("nudge: %s", line)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no nudge for member")
	}
	select {
	case line := <-malGot:
		t.Fatalf("stranger nudged: %s", line)
	case <-time.After(200 * time.Millisecond):
	}
}

func TestPullAfterJoiningSendsFullSnapshot(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob := e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	g := alice.createGroup("Flat")
	ghost := alice.addGhost(g.id, "Ola")
	own := bob.createGroup("Bob's")
	cursor := bob.pull(0).Seq
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: g.id, Op: "update", Payload: map[string]any{"name": "Flat 2"}})
	if d := bob.pull(cursor); len(d.Groups) != 0 || len(d.GroupIDs) != 1 {
		t.Fatalf("other people's changes leak into delta: %+v", d)
	}

	tok, _ := alice.invite(g.id, map[string]any{})
	bob.do("POST", "/api/invites/"+tok+"/accept", nil)
	d := bob.pull(cursor)
	// The joined group arrives whole, though its rows changed before cursor.
	if len(d.Groups) != 1 || d.Groups[0]["id"] != g.id || findMember(d, ghost) == nil || findMember(d, g.ownerMember) == nil {
		t.Fatalf("joined group snapshot: %+v", d)
	}
	if !contains(d.GroupIDs, g.id) || !contains(d.GroupIDs, own.id) {
		t.Fatalf("group ids: %v", d.GroupIDs)
	}
	// Private fields of other members never leave the server.
	for _, m := range d.Members {
		if m["personal_budget_minor"] != nil {
			t.Fatalf("budget leaked: %+v", m)
		}
	}
}

func TestKnownGroupUsersAddAndLink(t *testing.T) {
	e := newEnv(t, opts{})
	alice, bob, stranger := e.client(), e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	stranger.signup("carol")
	aliceID := alice.do("GET", "/api/me", nil).body["id"].(string)
	bobID := bob.do("GET", "/api/me", nil).body["id"].(string)
	strangerID := stranger.do("GET", "/api/me", nil).body["id"].(string)

	// Alice and Bob share a live group ("Flat"). Carol is a stranger.
	shared := alice.createGroup("Flat")
	tok, _ := alice.invite(shared.id, map[string]any{})
	if r := bob.do("POST", "/api/invites/"+tok+"/accept", nil); r.status != 200 {
		t.Fatalf("bob join shared: %d %s", r.status, r.raw)
	}
	bobCursor := bob.pull(0).Seq

	// 1) Creating a new group and adding Bob directly (from their shared group).
	trip := alice.createGroup("Lisbon")
	bobMemID := id7()
	alice.pushOK(mut{
		MutationID: id7(), EntityType: "group_member", EntityID: bobMemID, Op: "create",
		Payload: map[string]any{"group_id": trip.id, "user_id": bobID, "display_name": "Wrong Name"},
	})
	// Bob gets a full snapshot of the new group on pull, with his canonical account name.
	d := bob.pull(bobCursor)
	if !contains(d.GroupIDs, trip.id) {
		t.Fatalf("bob should belong to new group: %v", d.GroupIDs)
	}
	bm := findMember(d, bobMemID)
	if bm == nil || bm["user_id"] != bobID || bm["display_name"] != "Bob" {
		t.Fatalf("added member: %+v", bm)
	}
	bobCursor = d.Seq

	// Adding Bob a second time in the same group is rejected.
	if res := alice.push(mut{
		MutationID: id7(), EntityType: "group_member", EntityID: id7(), Op: "create",
		Payload: map[string]any{"group_id": trip.id, "user_id": bobID, "display_name": "bob"},
	})[0]; res["status"] != "rejected" || res["error"].(map[string]any)["code"] != "already_member" {
		t.Fatalf("duplicate add: %v", res)
	}

	// Adding yourself is rejected.
	if res := alice.push(mut{
		MutationID: id7(), EntityType: "group_member", EntityID: id7(), Op: "create",
		Payload: map[string]any{"group_id": trip.id, "user_id": aliceID, "display_name": "alice"},
	})[0]; res["status"] != "rejected" || res["error"].(map[string]any)["code"] != "already_member" {
		t.Fatalf("self add: %v", res)
	}

	// Adding a stranger or nonexistent user_id is forbidden (no enumeration).
	for _, uid := range []string{strangerID, id7()} {
		if res := alice.push(mut{
			MutationID: id7(), EntityType: "group_member", EntityID: id7(), Op: "create",
			Payload: map[string]any{"group_id": trip.id, "user_id": uid, "display_name": "x"},
		})[0]; res["status"] != "rejected" || res["error"].(map[string]any)["code"] != "forbidden" {
			t.Fatalf("stranger add %s: %v", uid, res)
		}
	}

	// 2) Linking a placeholder in an existing group to Bob.
	ski := alice.createGroup("Ski")
	ghost := alice.addGhost(ski.id, "Bobby")
	alice.pushOK(mut{
		MutationID: id7(), EntityType: "group_member", EntityID: ghost, Op: "update",
		Payload: map[string]any{"user_id": bobID},
	})
	d2 := bob.pull(bobCursor)
	if !contains(d2.GroupIDs, ski.id) {
		t.Fatalf("bob should belong to linked group: %v", d2.GroupIDs)
	}
	gm := findMember(d2, ghost)
	if gm == nil || gm["user_id"] != bobID || gm["display_name"] != "Bob" {
		t.Fatalf("linked placeholder: %+v", gm)
	}

	// Re-linking an already linked member to another account is rejected.
	// First bring Carol into "Flat" so Alice shares a group with Carol too.
	tok2, _ := alice.invite(shared.id, map[string]any{})
	bob.pull(d2.Seq)
	if r := stranger.do("POST", "/api/invites/"+tok2+"/accept", nil); r.status != 200 {
		t.Fatalf("carol join shared: %d %s", r.status, r.raw)
	}
	if res := alice.push(mut{
		MutationID: id7(), EntityType: "group_member", EntityID: ghost, Op: "update",
		Payload: map[string]any{"user_id": strangerID},
	})[0]; res["status"] != "rejected" || res["error"].(map[string]any)["code"] != "already_claimed" {
		t.Fatalf("relink claimed member: %v", res)
	}

	// Linking another placeholder to Bob (already in Ski) is rejected.
	ghost2 := alice.addGhost(ski.id, "Bob 2")
	if res := alice.push(mut{
		MutationID: id7(), EntityType: "group_member", EntityID: ghost2, Op: "update",
		Payload: map[string]any{"user_id": bobID},
	})[0]; res["status"] != "rejected" || res["error"].(map[string]any)["code"] != "already_member" {
		t.Fatalf("link already-member: %v", res)
	}

	// If the only shared group with Carol is deleted, Alice can no longer link Carol.
	alice.pushOK(mut{MutationID: id7(), EntityType: "group", EntityID: shared.id, Op: "delete", Payload: map[string]any{}})
	if res := alice.push(mut{
		MutationID: id7(), EntityType: "group_member", EntityID: ghost2, Op: "update",
		Payload: map[string]any{"user_id": strangerID},
	})[0]; res["status"] != "rejected" || res["error"].(map[string]any)["code"] != "forbidden" {
		t.Fatalf("link after shared group deleted: %v", res)
	}
}
