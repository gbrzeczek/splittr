package groups

import (
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gbrzeczek/splittr/backend/internal/ledger"
)

// Group kinds.
const (
	KindTrip      = "trip"
	KindHousehold = "household"
	KindOther     = "other"
)

// Member roles.
const (
	RoleOwner  = "owner"
	RoleMember = "member"
)

const (
	maxNameLen          = 64
	maxDefaultSplitSize = 200
)

// opt is a JSON field that distinguishes "absent" from "null": UnmarshalJSON
// only runs when the key is present.
type opt[T any] struct {
	Set bool
	Val T
}

func (o *opt[T]) UnmarshalJSON(b []byte) error {
	o.Set = true
	return json.Unmarshal(b, &o.Val)
}

func cleanName(field, s string) (string, error) {
	s = strings.Join(strings.Fields(s), " ")
	if s == "" {
		return "", fieldErr(field, "required", "Enter a name.")
	}
	if utf8.RuneCountInString(s) > maxNameLen {
		return "", fieldErr(field, "too_long", "Use at most 64 characters.")
	}
	return s, nil
}

func validKind(k string) bool { return k == KindTrip || k == KindHousehold || k == KindOther }

func cleanCurrency(c string) (string, error) {
	c = strings.ToUpper(strings.TrimSpace(c))
	if !ledger.ValidCurrency(c) {
		return "", fieldErr("default_currency", "invalid", "Choose a valid currency.")
	}
	return c, nil
}

// validDate accepts a calendar date in YYYY-MM-DD form within a reasonable
// year range (1970..2100).
func validDate(d string) bool {
	if len(d) != 10 {
		return false
	}
	t, err := time.Parse(time.DateOnly, d)
	if err != nil {
		return false
	}
	y := t.Year()
	return y >= 1970 && y <= 2100
}

// groupFields is the editable state of a group, validated as a whole.
type groupFields struct {
	name, kind, currency string
	start, end           *string
	defaultSplit         []string
}

func (f *groupFields) validate() error {
	var err error
	if f.name, err = cleanName("name", f.name); err != nil {
		return err
	}
	if !validKind(f.kind) {
		return fieldErr("kind", "invalid", "Choose trip, household or other.")
	}
	if f.currency, err = cleanCurrency(f.currency); err != nil {
		return err
	}
	if f.kind != KindTrip {
		// Trip dates only apply to trips.
		f.start, f.end = nil, nil
	}
	for _, d := range []struct {
		field string
		v     *string
	}{{"trip_start_date", f.start}, {"trip_end_date", f.end}} {
		if d.v != nil && !validDate(*d.v) {
			return fieldErr(d.field, "invalid", "Enter a date as YYYY-MM-DD.")
		}
	}
	if f.start != nil && f.end != nil && *f.end < *f.start {
		return fieldErr("trip_end_date", "before_start", "The trip can't end before it starts.")
	}
	if len(f.defaultSplit) > maxDefaultSplitSize {
		return fieldErr("default_split_member_ids", "too_many", "Too many members.")
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(f.defaultSplit))
	for _, id := range f.defaultSplit {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	f.defaultSplit = out
	return nil
}

// Budget is a member's private spending target for a group (SPEC §1.4),
// counted against what they spent in one currency.
type Budget struct {
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
}

func (b *Budget) validate() error {
	b.Currency = strings.ToUpper(strings.TrimSpace(b.Currency))
	if !ledger.ValidCurrency(b.Currency) {
		return fieldErr("personal_budget", "invalid", "Choose a valid currency.")
	}
	if b.AmountMinor <= 0 || b.AmountMinor > ledger.MaxSafe {
		return fieldErr("personal_budget", "invalid", "Enter a budget above zero.")
	}
	return nil
}
