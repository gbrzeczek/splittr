package groups

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"os"
	"path"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// Attachment limits. Clients compress receipts to ~150–300 KB WebP first.
const (
	MaxAttachmentBytes       = 2 << 20
	MaxAttachmentsPerExpense = 10
)

// Attachment is a receipt photo of an expense. The image itself is served
// only by an authorized endpoint.
type Attachment struct {
	ID         string `json:"id"`
	GroupID    string `json:"group_id"`
	ExpenseID  string `json:"expense_id"`
	MimeType   string `json:"mime_type"`
	SizeBytes  int64  `json:"size_bytes"`
	UploadedBy string `json:"uploaded_by,omitempty"`
	CreatedAt  int64  `json:"created_at"`
	Version    int64  `json:"version"`
	UpdatedAt  int64  `json:"updated_at"`
	DeletedAt  *int64 `json:"deleted_at"`
}

func toAttachment(a dbq.Attachment) Attachment {
	return Attachment{
		ID: a.ID, GroupID: a.GroupID, ExpenseID: a.ExpenseID, MimeType: a.MimeType, SizeBytes: a.SizeBytes,
		UploadedBy: a.UploadedBy, CreatedAt: a.CreatedAt, Version: a.Version, UpdatedAt: a.UpdatedAt,
		DeletedAt: nullInt(a.DeletedAt),
	}
}

// AddAttachment stores a receipt photo uploaded for an expense. It is
// idempotent by attachment id, so a client retrying an upload after a lost
// response gets the stored attachment back.
func (s *Service) AddAttachment(ctx context.Context, user dbq.User, groupID, expenseID, attachmentID string, data []byte) (Attachment, error) {
	if _, _, err := s.RequireMember(ctx, groupID, user.ID); err != nil {
		return Attachment{}, err
	}
	if !validClientID(attachmentID) {
		return Attachment{}, &Error{400, "invalid_id", "Ids must be UUIDv7s.", ""}
	}
	if prev, err := s.q.GetAttachment(ctx, attachmentID); err == nil {
		if prev.GroupID != groupID || prev.ExpenseID != expenseID || prev.UploadedBy != user.ID {
			return Attachment{}, &Error{409, "exists", "This attachment already exists.", ""}
		}
		return toAttachment(prev), nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return Attachment{}, err
	}
	if len(data) == 0 || len(data) > MaxAttachmentBytes {
		return Attachment{}, &Error{413, "too_large", "Choose a photo under 2 MB.", ""}
	}
	mime := http.DetectContentType(data)
	ext, ok := photoTypes[mime]
	if !ok {
		return Attachment{}, &Error{415, "unsupported_image", "Use a JPEG, PNG or WebP photo.", ""}
	}
	rel := path.Join("groups", groupID, "attachments", attachmentID+ext)
	if err := s.media.Put(rel, data); err != nil {
		return Attachment{}, err
	}
	var out Attachment
	var n notifications
	err := s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
		g, _, err := liveGroup(ctx, q, groupID, user.ID)
		if err != nil {
			return err
		}
		e, err := q.GetExpense(ctx, expenseID)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && e.GroupID != g.ID) {
			return &Error{404, "not_found", "This expense doesn't exist.", ""}
		}
		if err != nil {
			return err
		}
		if e.DeletedAt.Valid {
			return &Error{409, "deleted", "This expense was deleted.", ""}
		}
		count, err := q.CountExpenseAttachments(ctx, e.ID)
		if err != nil {
			return err
		}
		if count >= MaxAttachmentsPerExpense {
			return &Error{409, "too_many", "An expense can have at most 10 photos.", ""}
		}
		now := s.nowMs()
		if err := q.CreateAttachment(ctx, dbq.CreateAttachmentParams{
			ID: attachmentID, GroupID: g.ID, ExpenseID: e.ID, StoragePath: rel, MimeType: mime,
			SizeBytes: int64(len(data)), UploadedBy: user.ID, CreatedAt: now, UpdatedAt: now,
		}); err != nil {
			return err
		}
		a, err := q.GetAttachment(ctx, attachmentID)
		if err != nil {
			return err
		}
		out = toAttachment(a)
		seq, err := record(ctx, q, now, change{
			groupID: g.ID, entityType: EntityAttachment, entityID: a.ID, action: ActionCreate,
			actor: user.ID, after: out,
		})
		if err != nil {
			return err
		}
		n.add(g.ID, seq)
		return nil
	})
	if err != nil {
		_ = s.media.Remove(rel)
		return Attachment{}, err
	}
	s.flush(&n)
	return out, nil
}

// OpenAttachment opens a live attachment for an active member of its group.
func (s *Service) OpenAttachment(ctx context.Context, user dbq.User, groupID, attachmentID string) (Photo, error) {
	if _, _, err := s.RequireMember(ctx, groupID, user.ID); err != nil {
		return Photo{}, err
	}
	a, err := s.q.GetAttachment(ctx, attachmentID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (a.GroupID != groupID || a.DeletedAt.Valid)) {
		return Photo{}, &Error{404, "not_found", "This photo doesn't exist.", ""}
	}
	if err != nil {
		return Photo{}, err
	}
	f, fi, err := s.media.Open(a.StoragePath)
	if err != nil {
		if os.IsNotExist(err) {
			return Photo{}, &Error{404, "not_found", "This photo doesn't exist.", ""}
		}
		return Photo{}, err
	}
	return Photo{Body: f, Info: fi, ContentType: a.MimeType}, nil
}

// deleteAttachment soft-deletes or restores an attachment (the file stays,
// so the history can show it again).
func (s *Service) deleteAttachment(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	if err := decodePayload(m.Payload, &struct{}{}); err != nil {
		return 0, nil, err
	}
	a, err := q.GetAttachment(ctx, m.EntityID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil, errNotFound()
	}
	if err != nil {
		return 0, nil, err
	}
	g, _, err := liveGroup(ctx, q, a.GroupID, user.ID)
	if err != nil {
		return 0, nil, err
	}
	restore := m.Op == "restore"
	if a.DeletedAt.Valid != restore {
		return 0, nil, nil
	}
	now := s.nowMs()
	if err := q.SetAttachmentDeleted(ctx, dbq.SetAttachmentDeletedParams{DeletedAt: sql.NullInt64{Int64: now, Valid: !restore}, UpdatedAt: now, ID: a.ID}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetAttachment(ctx, a.ID)
	if err != nil {
		return 0, nil, err
	}
	action := ActionDelete
	if restore {
		action = ActionRestore
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityAttachment, entityID: a.ID, action: action,
		actor: user.ID, before: toAttachment(a), after: toAttachment(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, nil, nil
}
