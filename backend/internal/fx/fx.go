// Package fx keeps the exchange-rate cache: a background goroutine polls the
// Frankfurter API (ECB reference rates, no key) every 6 hours and stores the
// rates in SQLite as integer micros, from where they are delivered to
// clients for offline expense entry.
package fx

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/ledger"
	"github.com/gbrzeczek/splittr/backend/internal/telemetry"
)

// Base is the currency every cached rate is quoted against.
const Base = "EUR"

// Interval between fetches.
const Interval = 6 * time.Hour

// Table is the cached rate table: 1 Base = Rates[c]/1e6 units of c (Base
// itself included at 1_000_000).
type Table struct {
	Base      string           `json:"base"`
	Date      string           `json:"date"`
	FetchedAt int64            `json:"fetched_at"`
	Rates     map[string]int64 `json:"rates"`
}

// Load reads the cached table; FetchedAt is 0 when nothing was fetched yet.
func Load(ctx context.Context, q *dbq.Queries) (Table, error) {
	rows, err := q.ListFxRates(ctx, Base)
	if err != nil {
		return Table{}, err
	}
	t := Table{Base: Base, Rates: map[string]int64{}}
	for _, r := range rows {
		t.Rates[r.QuoteCurrency] = r.RateMicros
		if r.FetchedAt > t.FetchedAt {
			t.FetchedAt, t.Date = r.FetchedAt, r.RateDate
		}
	}
	if len(t.Rates) > 0 {
		t.Rates[Base] = ledger.RateScale
	}
	return t, nil
}

// Rate returns the cross rate from one currency to another (1 from =
// rate/1e6 to), or false when the table lacks either currency.
func (t Table) Rate(from, to string) (int64, bool) {
	if from == to {
		return ledger.RateScale, true
	}
	f, ok1 := t.Rates[from]
	g, ok2 := t.Rates[to]
	if !ok1 || !ok2 {
		return 0, false
	}
	r, err := ledger.CrossRate(f, g)
	return r, err == nil
}

// ParseMicros converts a decimal string ("4.3215", "162.6", "1e-3" is not
// accepted) to an integer count of millionths, rounding half away from
// zero beyond 6 decimals. No floating point is involved.
func ParseMicros(s string) (int64, error) {
	bad := fmt.Errorf("fx: invalid rate %q", s)
	whole, frac, _ := strings.Cut(s, ".")
	if whole == "" || len(whole) > 12 {
		return 0, bad
	}
	digits := whole + (frac + "0000000")[:7]
	var n int64
	for _, c := range digits {
		if c < '0' || c > '9' {
			return 0, bad
		}
		n = n*10 + int64(c-'0')
	}
	for _, c := range frac {
		if c < '0' || c > '9' {
			return 0, bad
		}
	}
	// n has 7 decimals; round to 6 (half away from zero).
	micros := (n + 5) / 10
	if micros <= 0 {
		return 0, bad
	}
	return micros, nil
}

// Fetcher polls Frankfurter and refreshes the cache.
type Fetcher struct {
	db     *sql.DB
	q      *dbq.Queries
	url    string
	client *http.Client
	log    *slog.Logger
	Now    func() time.Time
}

// NewFetcher creates a fetcher for the API at baseURL (e.g.
// https://api.frankfurter.dev/v1).
func NewFetcher(db *sql.DB, baseURL string, log *slog.Logger) *Fetcher {
	return &Fetcher{
		db: db, q: dbq.New(db), url: strings.TrimRight(baseURL, "/"),
		client: &http.Client{Timeout: 20 * time.Second, Transport: telemetry.Client(nil)}, log: log, Now: time.Now,
	}
}

// Run fetches now when the cache is older than Interval, then every
// Interval until ctx ends. Failures are logged and retried on the next tick.
func (f *Fetcher) Run(ctx context.Context) {
	last, err := f.q.LastFxFetch(ctx)
	if err == nil && f.Now().UnixMilli()-last < Interval.Milliseconds() {
		// Fresh enough; wait for the next tick.
	} else if err := f.Fetch(ctx); err != nil && ctx.Err() == nil {
		f.log.Warn("fx fetch failed", "err", err)
	}
	t := time.NewTicker(Interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if err := f.Fetch(ctx); err != nil && ctx.Err() == nil {
				f.log.Warn("fx fetch failed", "err", err)
			}
		}
	}
}

// Fetch downloads the latest rates and stores them.
func (f *Fetcher) Fetch(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.url+"/latest?base="+Base, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	res, err := f.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("fx: HTTP %d", res.StatusCode)
	}
	var body struct {
		Base  string                 `json:"base"`
		Date  string                 `json:"date"`
		Rates map[string]json.Number `json:"rates"`
	}
	dec := json.NewDecoder(io.LimitReader(res.Body, 1<<20))
	dec.UseNumber()
	if err := dec.Decode(&body); err != nil {
		return fmt.Errorf("fx: decode: %w", err)
	}
	if body.Base != Base || len(body.Rates) == 0 {
		return errors.New("fx: unexpected response")
	}
	now := f.Now().UnixMilli()
	tx, err := f.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	q := f.q.WithTx(tx)
	stored := 0
	for code, v := range body.Rates {
		micros, err := ParseMicros(v.String())
		if err != nil || !ledger.ValidCurrency(code) {
			continue
		}
		if err := q.UpsertFxRate(ctx, dbq.UpsertFxRateParams{BaseCurrency: Base, QuoteCurrency: code, RateMicros: micros, RateDate: body.Date, FetchedAt: now}); err != nil {
			return err
		}
		stored++
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	f.log.Info("fx rates updated", "count", stored, "date", body.Date)
	return nil
}
