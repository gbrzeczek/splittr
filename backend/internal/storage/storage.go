// Package storage keeps uploaded media (group photos, later receipts) on the
// local filesystem under SPLITTR_MEDIA_DIR. Files are never served as static
// files: handlers authorize every request and stream them through Open.
package storage

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Store is a directory of media files addressed by slash-separated relative
// paths such as "groups/<group id>/<photo id>.jpg".
type Store struct{ dir string }

// New returns a store rooted at dir (created on first write).
func New(dir string) *Store { return &Store{dir: dir} }

var errBadPath = errors.New("storage: invalid path")

func (s *Store) abs(rel string) (string, error) {
	if rel == "" || strings.HasPrefix(rel, "/") || strings.Contains(rel, "\\") {
		return "", errBadPath
	}
	for _, part := range strings.Split(rel, "/") {
		if part == "" || part == "." || part == ".." {
			return "", errBadPath
		}
	}
	return filepath.Join(s.dir, filepath.FromSlash(rel)), nil
}

// Put writes data atomically (temp file + rename).
func (s *Store) Put(rel string, data []byte) error {
	p, err := s.abs(rel)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return fmt.Errorf("storage: %w", err)
	}
	f, err := os.CreateTemp(filepath.Dir(p), ".upload-*")
	if err != nil {
		return fmt.Errorf("storage: %w", err)
	}
	tmp := f.Name()
	_, werr := f.Write(data)
	if err := errors.Join(werr, f.Sync(), f.Close()); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("storage: %w", err)
	}
	if err := os.Chmod(tmp, 0o640); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("storage: %w", err)
	}
	if err := os.Rename(tmp, p); err != nil {
		os.Remove(tmp)
		return fmt.Errorf("storage: %w", err)
	}
	return nil
}

// Open opens a stored file for reading.
func (s *Store) Open(rel string) (io.ReadSeekCloser, os.FileInfo, error) {
	p, err := s.abs(rel)
	if err != nil {
		return nil, nil, err
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, nil, err
	}
	fi, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	return f, fi, nil
}

// Remove deletes a stored file; a missing file is not an error.
func (s *Store) Remove(rel string) error {
	p, err := s.abs(rel)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
