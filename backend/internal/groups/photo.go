package groups

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"path"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// MaxPhotoBytes caps an uploaded group photo. Clients resize to 512px JPEG
// first, which is far smaller.
const MaxPhotoBytes = 2 << 20

var photoTypes = map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}

var photoContentTypes = map[string]string{".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}

// Photo is an open stored photo.
type Photo struct {
	Body        io.ReadSeekCloser
	Info        os.FileInfo
	ContentType string
}

// SetPhoto stores a new group photo (JPEG, PNG or WebP, sniffed from the
// bytes, not trusted from headers) and replaces the old one.
func (s *Service) SetPhoto(ctx context.Context, user dbq.User, groupID string, data []byte) (Group, error) {
	if _, _, err := s.RequireMember(ctx, groupID, user.ID); err != nil {
		return Group{}, err
	}
	if len(data) == 0 || len(data) > MaxPhotoBytes {
		return Group{}, &Error{413, "too_large", "Choose a photo under 2 MB.", ""}
	}
	ext, ok := photoTypes[http.DetectContentType(data)]
	if !ok {
		return Group{}, &Error{415, "unsupported_image", "Use a JPEG, PNG or WebP photo.", ""}
	}
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	rel := path.Join("groups", groupID, hex.EncodeToString(b)+ext)
	if err := s.media.Put(rel, data); err != nil {
		return Group{}, err
	}
	out, old, err := s.replacePhoto(ctx, user, groupID, sql.NullString{String: rel, Valid: true})
	if err != nil {
		_ = s.media.Remove(rel)
		return Group{}, err
	}
	s.removeFile(old)
	return out, nil
}

// RemovePhoto clears the group photo.
func (s *Service) RemovePhoto(ctx context.Context, user dbq.User, groupID string) (Group, error) {
	out, old, err := s.replacePhoto(ctx, user, groupID, sql.NullString{})
	if err != nil {
		return Group{}, err
	}
	s.removeFile(old)
	return out, nil
}

func (s *Service) removeFile(rel sql.NullString) {
	if rel.Valid {
		if err := s.media.Remove(rel.String); err != nil {
			s.log.Warn("old photo not removed", "err", err)
		}
	}
}

func (s *Service) replacePhoto(ctx context.Context, user dbq.User, groupID string, rel sql.NullString) (Group, sql.NullString, error) {
	var n notifications
	var out Group
	var old sql.NullString
	err := s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
		g, _, err := activeMembership(ctx, q, groupID, user.ID)
		if err != nil {
			return err
		}
		if g.DeletedAt.Valid {
			return errNotFound()
		}
		old = g.PhotoPath
		now := s.nowMs()
		if err := q.SetGroupPhoto(ctx, dbq.SetGroupPhotoParams{PhotoPath: rel, UpdatedAt: now, ID: g.ID}); err != nil {
			return err
		}
		after, err := q.GetGroup(ctx, g.ID)
		if err != nil {
			return err
		}
		out = toGroup(after)
		seq, err := record(ctx, q, now, change{
			groupID: g.ID, entityType: EntityGroup, entityID: g.ID, action: ActionUpdate,
			actor: user.ID, before: toGroup(g), after: out,
		})
		if err != nil {
			return err
		}
		n.add(g.ID, seq)
		return nil
	})
	if err != nil {
		return Group{}, sql.NullString{}, err
	}
	s.flush(&n)
	return out, old, nil
}

func (s *Service) openPhoto(g dbq.Group) (Photo, error) {
	if !g.PhotoPath.Valid {
		return Photo{}, &Error{404, "not_found", "This group has no photo.", ""}
	}
	f, fi, err := s.media.Open(g.PhotoPath.String)
	if err != nil {
		if os.IsNotExist(err) {
			return Photo{}, &Error{404, "not_found", "This group has no photo.", ""}
		}
		return Photo{}, err
	}
	return Photo{Body: f, Info: fi, ContentType: photoContentTypes[path.Ext(g.PhotoPath.String)]}, nil
}

// OpenPhoto opens a group's photo for an active member.
func (s *Service) OpenPhoto(ctx context.Context, user dbq.User, groupID string) (Photo, error) {
	g, _, err := s.RequireMember(ctx, groupID, user.ID)
	if err != nil {
		return Photo{}, err
	}
	return s.openPhoto(g)
}

// OpenGuestPhoto opens a group's photo for a valid guest token.
func (s *Service) OpenGuestPhoto(ctx context.Context, token string) (Photo, error) {
	g, err := s.guestGroup(ctx, token)
	if err != nil {
		return Photo{}, err
	}
	return s.openPhoto(g)
}
