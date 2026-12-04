package ledger

import "sort"

// Mode is how an amount is divided between members.
type Mode string

const (
	ModeEven    Mode = "even"    // equal weights; inputs ignored
	ModeExact   Mode = "exact"   // inputs are minor units and must sum to the total
	ModePercent Mode = "percent" // inputs are parts per million (1_000_000 = 100%)
	ModeShares  Mode = "shares"  // inputs are integer share counts
	ModeItems   Mode = "items"   // itemized; see SplitItems
)

// PercentScale is the fixed-point scale of percent inputs: 100% = 1_000_000,
// so 33.3333% is 333_333.
const PercentScale int64 = 1_000_000

// Entry is one member's input to a split.
type Entry struct {
	MemberID string `json:"member_id"`
	Input    int64  `json:"input"`
}

// Share is one member's resulting amount in minor units.
type Share struct {
	MemberID string `json:"member_id"`
	Amount   int64  `json:"amount"`
}

// Split divides total among entries by mode. The result follows entry order
// and sums exactly to total. seed is normally the expense id plus a suffix
// (see ComputeExpense) and only influences who gets leftover minor units.
func Split(total int64, mode Mode, entries []Entry, seed string) ([]Share, error) {
	if !inRange(total) {
		return nil, ErrInvalidInput
	}
	if len(entries) == 0 {
		return nil, ErrNoParticipants
	}
	seen := make(map[string]bool, len(entries))
	for _, e := range entries {
		if e.MemberID == "" || seen[e.MemberID] || e.Input < 0 || e.Input > MaxSafe {
			return nil, ErrInvalidInput
		}
		seen[e.MemberID] = true
	}

	parts := make([]Part, len(entries))
	switch mode {
	case ModeEven:
		for i, e := range entries {
			parts[i] = Part{e.MemberID, 1}
		}
	case ModeExact:
		var sum int64
		for _, e := range entries {
			sum += e.Input // each ≤ MaxSafe; overflow impossible for realistic sizes
			if sum > MaxSafe {
				return nil, ErrExactMismatch
			}
		}
		if sum != total {
			return nil, ErrExactMismatch
		}
		out := make([]Share, len(entries))
		for i, e := range entries {
			out[i] = Share{e.MemberID, e.Input}
		}
		return out, nil
	case ModePercent:
		var sum int64
		for i, e := range entries {
			sum += e.Input
			if sum > PercentScale {
				return nil, ErrPercentMismatch
			}
			parts[i] = Part{e.MemberID, e.Input}
		}
		if sum != PercentScale {
			return nil, ErrPercentMismatch
		}
	case ModeShares:
		var any bool
		for i, e := range entries {
			parts[i] = Part{e.MemberID, e.Input}
			any = any || e.Input > 0
		}
		if !any {
			return nil, ErrNoParticipants
		}
	default:
		return nil, ErrInvalidInput
	}

	amounts, err := Allocate(total, parts, seed)
	if err != nil {
		return nil, err
	}
	out := make([]Share, len(entries))
	for i, e := range entries {
		out[i] = Share{e.MemberID, amounts[i]}
	}
	return out, nil
}

// Item is one receipt line. Each member's Input is a quantity weight
// (1 = took part once, 2 = "2×"); members with 0 or absent take no part.
type Item struct {
	ID      string  `json:"id"`
	Amount  int64   `json:"amount"`
	Members []Entry `json:"members"`
}

// SplitItems divides an itemized expense. Each item is allocated across its
// members by quantity (seed + ":" + item id). The net adjustment (tax + tip −
// discount, may be negative) is then distributed in proportion to each
// member's item subtotal (seed + ":adj"). The result is sorted by member id
// and sums to sum(items) + adjustment.
func SplitItems(items []Item, adjustment int64, seed string) ([]Share, error) {
	if len(items) == 0 {
		return nil, ErrNoParticipants
	}
	if !inRange(adjustment) {
		return nil, ErrInvalidInput
	}
	subtotal := map[string]int64{}
	var itemsSum int64
	seenItems := map[string]bool{}
	for _, it := range items {
		if it.ID == "" || seenItems[it.ID] || it.Amount < 0 || it.Amount > MaxSafe {
			return nil, ErrInvalidInput
		}
		seenItems[it.ID] = true
		if it.Amount == 0 {
			continue
		}
		shares, err := Split(it.Amount, ModeShares, it.Members, seed+":"+it.ID)
		if err != nil {
			return nil, err
		}
		for _, s := range shares {
			subtotal[s.MemberID] += s.Amount
		}
		itemsSum += it.Amount
		if itemsSum > MaxSafe {
			return nil, ErrInvalidInput
		}
	}
	ids := make([]string, 0, len(subtotal))
	for id, v := range subtotal {
		if v > 0 {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	if len(ids) == 0 {
		return nil, ErrNoParticipants
	}
	if itemsSum+adjustment < 0 {
		return nil, ErrInvalidInput
	}
	parts := make([]Part, len(ids))
	for i, id := range ids {
		parts[i] = Part{id, subtotal[id]}
	}
	adj, err := Allocate(adjustment, parts, seed+":adj")
	if err != nil {
		return nil, err
	}
	out := make([]Share, len(ids))
	for i, id := range ids {
		out[i] = Share{id, subtotal[id] + adj[i]}
	}
	return out, nil
}
