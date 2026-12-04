package groups

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// PaymentHandle is one way to pay someone (IBAN, Revolut tag, BLIK phone…),
// kept on the account's profile and shown to members of their groups next
// to settlement suggestions.
type PaymentHandle struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

const (
	maxPaymentHandles = 5
	maxHandleLabel    = 32
	maxHandleValue    = 80
)

// ParsePaymentInfo decodes a stored payment_info_json ([] when empty or
// in an older shape).
func ParsePaymentInfo(raw string) []PaymentHandle {
	out := []PaymentHandle{}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []PaymentHandle{}
	}
	return out
}

// CleanPaymentInfo validates and normalizes payment handles.
func CleanPaymentInfo(in []PaymentHandle) ([]PaymentHandle, error) {
	if len(in) > maxPaymentHandles {
		return nil, fieldErr("payment_info", "too_many", "Add at most 5 payment details.")
	}
	out := make([]PaymentHandle, 0, len(in))
	for _, h := range in {
		label := strings.Join(strings.Fields(h.Label), " ")
		value := strings.TrimSpace(h.Value)
		if label == "" && value == "" {
			continue
		}
		if label == "" || value == "" {
			return nil, fieldErr("payment_info", "required", "Each payment detail needs a name and a value.")
		}
		if utf8.RuneCountInString(label) > maxHandleLabel || utf8.RuneCountInString(value) > maxHandleValue || strings.ContainsAny(value, "\n\r\t") {
			return nil, fieldErr("payment_info", "too_long", "Payment details are too long.")
		}
		out = append(out, PaymentHandle{Label: label, Value: value})
	}
	return out, nil
}

// SetPaymentInfo stores the account's payment details and nudges every group
// it belongs to, so members' devices pick up the new details on their
// member row (a sync-only change; it is not a group edit and isn't audited).
func (s *Service) SetPaymentInfo(ctx context.Context, userID string, handles []PaymentHandle) ([]PaymentHandle, error) {
	clean, err := CleanPaymentInfo(handles)
	if err != nil {
		return nil, err
	}
	raw, _ := json.Marshal(clean)
	var n notifications
	err = s.tx(ctx, func(_ *sql.Tx, q *dbq.Queries) error {
		now := s.nowMs()
		if err := q.UpdateUserPaymentInfo(ctx, dbq.UpdateUserPaymentInfoParams{PaymentInfoJson: string(raw), UpdatedAt: now, ID: userID}); err != nil {
			return err
		}
		mems, err := q.ListMembershipsByUser(ctx, optStr(userID))
		if err != nil {
			return err
		}
		for _, m := range mems {
			seq, err := record(ctx, q, now, change{groupID: m.GroupID, entityType: EntityMember, entityID: m.ID, actor: userID, noAudit: true})
			if err != nil {
				return err
			}
			n.add(m.GroupID, seq)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.flush(&n)
	return clean, nil
}

// paymentCache looks up accounts' payment details once per request.
type paymentCache map[string][]PaymentHandle

func (c paymentCache) fill(ctx context.Context, q *dbq.Queries, m *Member) error {
	if m.UserID == nil {
		return nil
	}
	h, ok := c[*m.UserID]
	if !ok {
		raw, err := q.GetUserPaymentInfo(ctx, *m.UserID)
		if err != nil {
			return err
		}
		h = ParsePaymentInfo(raw)
		c[*m.UserID] = h
	}
	m.PaymentInfo = h
	return nil
}
