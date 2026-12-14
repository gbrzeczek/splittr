package db

import (
	"context"
	"io/fs"
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
)

// TestMigrationsRoundTrip runs every migration down and up again, so each
// Down section works when someone reaches for it by hand. (Releases roll back
// by image instead; see TestMigrationsStayRollbackSafe.)
func TestMigrationsRoundTrip(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "m.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	sub, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	p, err := goose.NewProvider(goose.DialectSQLite3, db, sub)
	if err != nil {
		t.Fatal(err)
	}
	for {
		r, err := p.Down(ctx)
		if err != nil {
			t.Fatalf("down: %v", err)
		}
		if r == nil {
			break
		}
		t.Logf("down %s", r.Source.Path)
		if _, err := p.UpByOne(ctx); err != nil {
			t.Fatalf("up again after down %s: %v", r.Source.Path, err)
		}
		if _, err := p.Down(ctx); err != nil {
			t.Fatalf("down again %s: %v", r.Source.Path, err)
		}
		if v, _ := p.GetDBVersion(ctx); v == 0 {
			break
		}
	}
	if _, err := p.Up(ctx); err != nil {
		t.Fatalf("up from zero: %v", err)
	}
}
