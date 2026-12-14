package db

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// History tables are append-only (AGENTS.md §4).
var appendOnly = []string{"audit_events", "sync_log"}

// Ledger tables are soft-deleted (deleted_at / left_at), never DELETEd.
var softDeleteOnly = []string{
	"groups", "group_members", "expenses", "settlements", "categories",
	"recurring_rules", "attachments", "users",
}

// stripSQLComments removes -- comments so prose can't trip the checks.
func stripSQLComments(s string) string {
	return regexp.MustCompile(`(?m)--.*$`).ReplaceAllString(s, "")
}

// TestQueriesKeepHistory scans every sqlc query: history is never updated or
// deleted, and ledger rows are never hard-deleted. (All SQL lives in
// queries/; the Go code runs no SQL of its own besides savepoints.)
// Child rows an expense rewrites on edit (payers, shares, receipt items) may
// be replaced: the expense's before/after snapshot in audit_events keeps them.
func TestQueriesKeepHistory(t *testing.T) {
	files, err := filepath.Glob("queries/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no queries found: %v", err)
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		sql := strings.ToLower(stripSQLComments(string(raw)))
		for _, table := range appendOnly {
			for _, verb := range []string{`update\s+` + table + `\b`, `delete\s+from\s+` + table + `\b`, `insert\s+or\s+replace\s+into\s+` + table + `\b`} {
				if regexp.MustCompile(verb).MatchString(sql) {
					t.Errorf("%s: %s is append-only, but a query matches %q", f, table, verb)
				}
			}
		}
		for _, table := range softDeleteOnly {
			if regexp.MustCompile(`delete\s+from\s+` + table + `\b`).MatchString(sql) {
				t.Errorf("%s: rows of %s are soft-deleted (deleted_at/left_at), never DELETEd", f, table)
			}
		}
	}
}

// destructive matches schema changes that break the previous release, which
// is how production rolls back (docs/DEPLOY.md: pin the previous image; an
// older binary runs against the newer, already-migrated database).
var destructive = regexp.MustCompile(`\b(drop\s+table|drop\s+column|rename\s+(to|column)|drop\s+view|drop\s+trigger)\b`)

// destructiveAllowed lists migrations whose Up may drop or rename, and why.
// When a destructive change is truly needed, ship it in two releases (stop
// using it, then drop it) and list the second migration here.
var destructiveAllowed = map[string]string{
	"00004_push.sql": "moved personal_budget_minor to member_prefs before the first release",
}

// TestMigrationsStayRollbackSafe checks the Up half of each migration only
// adds to the schema.
func TestMigrationsStayRollbackSafe(t *testing.T) {
	files, err := filepath.Glob("migrations/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatalf("no migrations found: %v", err)
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		if !strings.Contains(text, "-- +goose Up") {
			t.Errorf("%s: missing -- +goose Up", f)
			continue
		}
		up := text[strings.Index(text, "-- +goose Up"):]
		if i := strings.Index(up, "-- +goose Down"); i >= 0 {
			up = up[:i]
		}
		if m := destructive.FindString(strings.ToLower(stripSQLComments(up))); m != "" {
			if _, ok := destructiveAllowed[filepath.Base(f)]; !ok {
				t.Errorf("%s: %q in Up breaks rolling back to the previous image; split it across two releases", f, m)
			}
		}
	}
}
