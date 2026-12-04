package storage

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestPutOpenRemove(t *testing.T) {
	dir := t.TempDir()
	s := New(filepath.Join(dir, "media"))
	if err := s.Put("groups/g1/a.jpg", []byte("data")); err != nil {
		t.Fatal(err)
	}
	f, _, err := s.Open("groups/g1/a.jpg")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(f)
	f.Close()
	if string(b) != "data" {
		t.Fatalf("read %q", b)
	}
	fi, _ := os.Stat(filepath.Join(dir, "media/groups/g1/a.jpg"))
	if fi.Mode().Perm() != 0o640 {
		t.Fatalf("mode %v", fi.Mode())
	}
	if err := s.Remove("groups/g1/a.jpg"); err != nil {
		t.Fatal(err)
	}
	if err := s.Remove("groups/g1/a.jpg"); err != nil {
		t.Fatal("removing a missing file must not fail")
	}
}

func TestRejectsPathsOutsideTheStore(t *testing.T) {
	s := New(t.TempDir())
	for _, p := range []string{"", "/etc/passwd", "../x", "a/../../x", "a//b", `a\b`, "./a"} {
		if err := s.Put(p, []byte("x")); err == nil {
			t.Errorf("Put(%q) accepted", p)
		}
		if _, _, err := s.Open(p); err == nil {
			t.Errorf("Open(%q) accepted", p)
		}
	}
}
