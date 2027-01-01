// Package push delivers Web Push notifications (VAPID, RFC 8291/8292) to
// members' devices when someone adds or edits an expense or records a
// payment (SPEC §1.5). It is disabled cleanly when no VAPID keys are
// configured.
//
// Memory stays flat: events go into a small bounded queue served by one
// worker goroutine; when the queue is full, alerts are dropped (they are a
// convenience; the data itself syncs anyway).
package push

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/google/uuid"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/telemetry"
)

// Event kinds.
const (
	ExpenseCreated    = "expense.create"
	ExpenseUpdated    = "expense.update"
	SettlementCreated = "settlement.create"
)

// Event is a change members should hear about. ActorUserID is empty for
// changes made by Splittr itself (recurring expenses).
type Event struct {
	Kind        string
	GroupID     string
	EntityID    string
	ActorUserID string
}

// Config holds the VAPID key pair (base64url, as GenerateKeys prints them)
// and the contact subject (a mailto: address or https URL).
type Config struct {
	PublicKey  string
	PrivateKey string
	Subject    string
}

// Enabled reports whether both keys are set.
func (c Config) Enabled() bool { return c.PublicKey != "" && c.PrivateKey != "" }

// GenerateKeys makes a new VAPID key pair.
func GenerateKeys() (publicKey, privateKey string, err error) {
	privateKey, publicKey, err = webpush.GenerateVAPIDKeys()
	return publicKey, privateKey, err
}

// pushHostSuffixes are the browser push services Splittr delivers to. The
// server only ever POSTs to these, so a crafted subscription can't make it
// call arbitrary (e.g. internal) URLs.
var pushHostSuffixes = []string{
	".googleapis.com",            // Chrome, Edge on Android, most Chromium
	".push.apple.com",            // Safari / iOS 16.4+ home-screen apps
	".push.services.mozilla.com", // Firefox
	".notify.windows.com",        // Edge on Windows
}

// AllowedHost reports whether host is a known push service.
func AllowedHost(host string) bool {
	host = strings.ToLower(host)
	for _, s := range pushHostSuffixes {
		if strings.HasSuffix(host, s) {
			return true
		}
	}
	return false
}

// Subscription is what the browser's PushManager returns.
type Subscription struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
}

// ErrInvalid is returned for subscriptions Splittr won't deliver to.
var ErrInvalid = errors.New("push: invalid subscription")

// Dispatcher stores subscriptions and sends notifications.
type Dispatcher struct {
	cfg Config
	q   *dbq.Queries
	log *slog.Logger
	ch  chan Event
	// HTTPClient sends to push services (tests point it at a local server).
	HTTPClient *http.Client
	Now        func() time.Time
	// AllowHost decides which endpoint hosts may be registered (tests
	// replace it to deliver to a local server).
	AllowHost func(host string) bool
}

// New creates a dispatcher. Call Run to start delivering.
func New(db *sql.DB, cfg Config, log *slog.Logger) *Dispatcher {
	return &Dispatcher{
		cfg: cfg, q: dbq.New(db), log: log,
		ch:         make(chan Event, 64),
		HTTPClient: &http.Client{Timeout: 15 * time.Second, Transport: telemetry.Client(nil)},
		Now:        time.Now,
		AllowHost:  AllowedHost,
	}
}

// Enabled reports whether VAPID keys are configured.
func (d *Dispatcher) Enabled() bool { return d != nil && d.cfg.Enabled() }

// PublicKey is the VAPID application server key for PushManager.subscribe.
func (d *Dispatcher) PublicKey() string { return d.cfg.PublicKey }

// Subscribe stores (or moves) this device's subscription for a session.
func (d *Dispatcher) Subscribe(ctx context.Context, userID, sessionID string, s Subscription) error {
	u, err := url.Parse(s.Endpoint)
	if err != nil || u.Scheme != "https" || u.Host == "" || len(s.Endpoint) > 1024 || !d.AllowHost(u.Hostname()) {
		return ErrInvalid
	}
	if !validKey(s.Keys.P256dh, 60, 100) || !validKey(s.Keys.Auth, 16, 32) {
		return ErrInvalid
	}
	now := d.Now().UnixMilli()
	return d.q.UpsertPushSubscription(ctx, dbq.UpsertPushSubscriptionParams{
		ID: newID(), UserID: userID, SessionID: sessionID, Endpoint: s.Endpoint,
		P256dh: s.Keys.P256dh, Auth: s.Keys.Auth, CreatedAt: now, LastUsedAt: now,
	})
}

// Unsubscribe removes one of the account's subscriptions (no error if gone).
func (d *Dispatcher) Unsubscribe(ctx context.Context, userID, endpoint string) error {
	_, err := d.q.DeletePushSubscription(ctx, dbq.DeletePushSubscriptionParams{Endpoint: endpoint, UserID: userID})
	return err
}

// Registered reports whether this session has the endpoint registered.
func (d *Dispatcher) Registered(ctx context.Context, sessionID, endpoint string) (bool, error) {
	n, err := d.q.CountPushSubscriptionsForSession(ctx, dbq.CountPushSubscriptionsForSessionParams{SessionID: sessionID, Endpoint: endpoint})
	return n > 0, err
}

// validKey accepts base64url (padded or not) of a plausible length.
func validKey(k string, min, max int) bool {
	if len(k) < min || len(k) > max {
		return false
	}
	for _, c := range k {
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '=' || c == '+' || c == '/') {
			return false
		}
	}
	return true
}

// Enqueue schedules an event without blocking; it is dropped when push is
// disabled or the queue is full.
func (d *Dispatcher) Enqueue(e Event) {
	if !d.Enabled() {
		return
	}
	select {
	case d.ch <- e:
	default:
		d.log.Warn("push queue full, dropping notification", "group", e.GroupID)
	}
}

// Run delivers queued events until ctx ends.
func (d *Dispatcher) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case e := <-d.ch:
			c, cancel := context.WithTimeout(ctx, time.Minute)
			if err := d.Deliver(c, e); err != nil {
				d.log.Warn("push delivery failed", "group", e.GroupID, "err", err)
			}
			cancel()
		}
	}
}

// Payload is what the service worker receives (encrypted end to end). It
// carries data, not text: the device formats it in the member's locale.
type Payload struct {
	Kind      string `json:"kind"`
	GroupID   string `json:"group_id"`
	GroupName string `json:"group_name"`
	// Actor is the display name of who made the change ("" = Splittr).
	Actor    string `json:"actor"`
	Title    string `json:"title,omitempty"`
	Amount   int64  `json:"amount_minor"`
	Currency string `json:"currency"`
	// Share is the recipient's share of an expense in its base currency.
	Share         *int64 `json:"share_minor,omitempty"`
	ShareCurrency string `json:"share_currency,omitempty"`
	// From/To name the people in a payment ("" when it is the recipient).
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
	URL  string `json:"url"`
	Tag  string `json:"tag"`
}

// Deliver sends one event to every recipient device now.
func (d *Dispatcher) Deliver(ctx context.Context, e Event) error {
	g, err := d.q.GetGroup(ctx, e.GroupID)
	if err != nil {
		return err
	}
	if g.DeletedAt.Valid {
		return nil
	}
	recipients, err := d.q.ListPushRecipients(ctx, dbq.ListPushRecipientsParams{GroupID: g.ID, UserID: e.ActorUserID, ExpiresAt: d.Now().UnixMilli()})
	if err != nil || len(recipients) == 0 {
		return err
	}
	base := Payload{Kind: e.Kind, GroupID: g.ID, GroupName: g.Name, URL: "/groups/" + g.ID + "/expenses", Tag: e.EntityID}
	if e.ActorUserID != "" {
		if m, err := d.q.GetMembershipByUser(ctx, dbq.GetMembershipByUserParams{GroupID: g.ID, UserID: sql.NullString{String: e.ActorUserID, Valid: true}}); err == nil {
			base.Actor = m.DisplayName
		}
	}
	shares := map[string]int64{}
	var from, to dbq.GroupMember
	switch e.Kind {
	case ExpenseCreated, ExpenseUpdated:
		x, err := d.q.GetExpense(ctx, e.EntityID)
		if err != nil {
			return err
		}
		if x.DeletedAt.Valid {
			return nil
		}
		base.Title, base.Amount, base.Currency = x.Title, x.OriginalAmountMinor, x.OriginalCurrency
		base.ShareCurrency = x.BaseCurrency
		rows, err := d.q.ListExpenseShares(ctx, x.ID)
		if err != nil {
			return err
		}
		for _, r := range rows {
			shares[r.MemberID] = r.AmountMinor
		}
	case SettlementCreated:
		st, err := d.q.GetSettlement(ctx, e.EntityID)
		if err != nil {
			return err
		}
		if st.DeletedAt.Valid {
			return nil
		}
		base.Amount, base.Currency, base.Title = st.OriginalAmountMinor, st.OriginalCurrency, st.Note
		if from, err = d.q.GetMember(ctx, st.FromMemberID); err != nil {
			return err
		}
		if to, err = d.q.GetMember(ctx, st.ToMemberID); err != nil {
			return err
		}
	default:
		return nil
	}

	opts := &webpush.Options{
		HTTPClient: d.HTTPClient, Subscriber: d.cfg.Subject, TTL: 24 * 3600, Urgency: webpush.UrgencyNormal,
		VAPIDPublicKey: d.cfg.PublicKey, VAPIDPrivateKey: d.cfg.PrivateKey,
	}
	for _, r := range recipients {
		p := base
		if v, ok := shares[r.MemberID]; ok {
			p.Share = &v
		}
		if e.Kind == SettlementCreated {
			p.From, p.To = from.DisplayName, to.DisplayName
			if from.ID == r.MemberID {
				p.From = ""
			}
			if to.ID == r.MemberID {
				p.To = ""
			}
		}
		body, _ := json.Marshal(p)
		sub := &webpush.Subscription{Endpoint: r.Endpoint, Keys: webpush.Keys{P256dh: r.P256dh, Auth: r.Auth}}
		res, err := webpush.SendNotificationWithContext(ctx, body, sub, opts)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			d.log.Warn("push send failed", "err", err)
			continue
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
		res.Body.Close()
		switch {
		case res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusGone:
			// The browser dropped the subscription: forget it.
			if err := d.q.DeletePushSubscriptionByID(ctx, r.ID); err != nil {
				return err
			}
		case res.StatusCode >= 200 && res.StatusCode < 300:
			if err := d.q.TouchPushSubscription(ctx, dbq.TouchPushSubscriptionParams{LastUsedAt: d.Now().UnixMilli(), ID: r.ID}); err != nil {
				return err
			}
		default:
			d.log.Warn("push service refused notification", "status", res.StatusCode)
		}
	}
	return nil
}

func newID() string { return uuid.Must(uuid.NewV7()).String() }
