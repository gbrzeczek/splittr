// Package mail sends transactional email through Resend, guarded by a
// persistent daily quota. Without RESEND_API_KEY it logs messages to stdout
// instead (local development).
package mail

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/telemetry"
)

// ErrQuotaExceeded is returned when MAIL_DAILY_LIMIT has been reached today.
var ErrQuotaExceeded = errors.New("mail: daily limit reached")

// Message is a plain-text email.
type Message struct {
	To      string
	Subject string
	Text    string
}

// Sender sends email.
type Sender interface {
	Send(ctx context.Context, m Message) error
}

// Mailer checks the daily quota, then hands the message to a transport.
type Mailer struct {
	q         *dbq.Queries
	limit     int
	transport Sender
	Now       func() time.Time // clock, replaceable in tests
}

// New returns a Mailer. If apiKey is empty, messages are logged instead of sent.
func New(q *dbq.Queries, apiKey, from string, dailyLimit int, log *slog.Logger) *Mailer {
	var t Sender = &logTransport{log: log}
	if apiKey != "" && from != "" {
		t = &resendTransport{apiKey: apiKey, from: from, client: &http.Client{Timeout: 15 * time.Second, Transport: telemetry.Client(nil)}}
	}
	return &Mailer{q: q, limit: dailyLimit, transport: t, Now: time.Now}
}

// WithTransport replaces the transport (tests).
func (m *Mailer) WithTransport(s Sender) *Mailer { m.transport = s; return m }

// Send reserves one unit of today's quota and sends the message.
func (m *Mailer) Send(ctx context.Context, msg Message) error {
	day := m.Now().UTC().Format("2006-01-02")
	if m.limit <= 0 {
		return ErrQuotaExceeded
	}
	sent, err := m.q.IncrementMailQuota(ctx, day)
	if err != nil {
		return fmt.Errorf("mail quota: %w", err)
	}
	if sent > int64(m.limit) {
		return ErrQuotaExceeded
	}
	return m.transport.Send(ctx, msg)
}

type logTransport struct{ log *slog.Logger }

func (t *logTransport) Send(_ context.Context, m Message) error {
	// Development fallback only (no RESEND_API_KEY): print the message so
	// magic links can be followed locally.
	fmt.Printf("\n----- email (RESEND_API_KEY not set) -----\nTo: %s\nSubject: %s\n\n%s\n------------------------------------------\n\n", m.To, m.Subject, m.Text)
	t.log.Info("email logged to stdout", "subject", m.Subject)
	return nil
}

type resendTransport struct {
	apiKey string
	from   string
	client *http.Client
}

func (t *resendTransport) Send(ctx context.Context, m Message) error {
	body, _ := json.Marshal(map[string]any{
		"from":    t.from,
		"to":      []string{m.To},
		"subject": m.Subject,
		"text":    m.Text,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.resend.com/emails", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+t.apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := t.client.Do(req)
	if err != nil {
		return fmt.Errorf("resend: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("resend: status %d: %s", resp.StatusCode, b)
	}
	return nil
}
