package ledger

import (
	"math/big"
	"sort"
)

// Part is one recipient of an allocation with a non-negative integer weight.
type Part struct {
	ID     string
	Weight int64
}

// TieBreakKey is the deterministic per-recipient key used to order equal
// remainders: 32-bit FNV-1a over the UTF-8 bytes of seed + "\x00" + id.
func TieBreakKey(seed, id string) uint32 {
	h := uint32(2166136261)
	for _, s := range []string{seed, "\x00", id} {
		for i := 0; i < len(s); i++ {
			h ^= uint32(s[i])
			h *= 16777619
		}
	}
	return h
}

// Allocate splits total minor units across parts in proportion to their
// weights using the Largest Remainder (Hamilton) method. Every part first
// gets floor(total*w/sum); the leftover units go one each to the parts with
// the largest remainders. Equal remainders are ordered by TieBreakKey(seed,
// id), then by id, so the same member is not always the one rounded up.
// The result has one entry per part, in input order, and sums to total.
// A negative total is allocated by magnitude and negated.
func Allocate(total int64, parts []Part, seed string) ([]int64, error) {
	if !inRange(total) || len(parts) == 0 {
		return nil, ErrInvalidInput
	}
	sum := new(big.Int)
	for _, p := range parts {
		if p.Weight < 0 || p.Weight > MaxSafe {
			return nil, ErrInvalidInput
		}
		sum.Add(sum, big.NewInt(p.Weight))
	}
	if sum.Sign() == 0 {
		return nil, ErrInvalidInput
	}
	neg := total < 0
	abs := total
	if neg {
		abs = -total
	}

	out := make([]int64, len(parts))
	rems := make([]*big.Int, len(parts))
	allocated := int64(0)
	t := big.NewInt(abs)
	for i, p := range parts {
		prod := new(big.Int).Mul(t, big.NewInt(p.Weight))
		q, r := new(big.Int).QuoRem(prod, sum, new(big.Int))
		out[i] = q.Int64()
		rems[i] = r
		allocated += out[i]
	}

	order := make([]int, len(parts))
	for i := range order {
		order[i] = i
	}
	keys := make([]uint32, len(parts))
	for i, p := range parts {
		keys[i] = TieBreakKey(seed, p.ID)
	}
	sort.SliceStable(order, func(a, b int) bool {
		i, j := order[a], order[b]
		if c := rems[i].Cmp(rems[j]); c != 0 {
			return c > 0
		}
		if keys[i] != keys[j] {
			return keys[i] < keys[j]
		}
		return parts[i].ID < parts[j].ID
	})
	for k := int64(0); k < abs-allocated; k++ {
		out[order[k]]++
	}
	if neg {
		for i := range out {
			out[i] = -out[i]
		}
	}
	return out, nil
}
