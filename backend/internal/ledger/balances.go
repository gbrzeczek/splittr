package ledger

import "sort"

// Settlement is a direct payment From one member To another.
type Settlement struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Amount int64  `json:"amount"`
}

// Balance is a member's net position: positive means the group owes them.
type Balance struct {
	MemberID string `json:"member_id"`
	Net      int64  `json:"net"`
}

// Transfer is one suggested payment that settles debts.
type Transfer struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Amount int64  `json:"amount"`
}

// Balances computes net = paid − share + settlements paid − settlements
// received for every member that appears in members, expenses or
// settlements. The result is sorted by member id and sums to zero.
func Balances(members []string, expenses []ExpenseResult, settlements []Settlement) ([]Balance, error) {
	net := map[string]int64{}
	for _, m := range members {
		net[m] += 0
	}
	for _, e := range expenses {
		for _, p := range e.Payers {
			net[p.MemberID] += p.Amount
		}
		for _, s := range e.Shares {
			net[s.MemberID] -= s.Amount
		}
	}
	for _, s := range settlements {
		if s.Amount <= 0 || s.Amount > MaxSafe || s.From == s.To {
			return nil, ErrInvalidInput
		}
		net[s.From] += s.Amount
		net[s.To] -= s.Amount
	}
	ids := make([]string, 0, len(net))
	for id := range net {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out := make([]Balance, len(ids))
	var sum int64
	for i, id := range ids {
		if !inRange(net[id]) {
			return nil, ErrInvalidInput
		}
		out[i] = Balance{id, net[id]}
		sum += net[id]
	}
	if sum != 0 {
		return nil, ErrUnbalanced
	}
	return out, nil
}

// ExactSimplifyLimit is the largest number of non-zero balances for which
// Simplify searches for the optimal zero-sum partition.
const ExactSimplifyLimit = 12

// Simplify returns a small set of transfers that settles all balances.
//
// Non-zero balances are ordered by member id. With at most
// ExactSimplifyLimit of them, they are partitioned into the maximum number
// of zero-sum subsets (bitmask DP), which minimises the number of transfers
// (non-zero members − subsets). Each subset — or, above the limit, the whole
// set — is settled greedily: the largest creditor is paid by the largest
// debtor (ties by member id) until all are zero. Subsets are settled in
// order of their lowest member id.
func Simplify(balances []Balance) ([]Transfer, error) {
	var nz []Balance
	var sum int64
	seen := map[string]bool{}
	for _, b := range balances {
		if b.MemberID == "" || seen[b.MemberID] || !inRange(b.Net) {
			return nil, ErrInvalidInput
		}
		seen[b.MemberID] = true
		sum += b.Net
		if b.Net != 0 {
			nz = append(nz, b)
		}
	}
	if sum != 0 {
		return nil, ErrUnbalanced
	}
	sort.Slice(nz, func(i, j int) bool { return nz[i].MemberID < nz[j].MemberID })
	if len(nz) == 0 {
		return []Transfer{}, nil
	}

	var groups [][]int
	if len(nz) <= ExactSimplifyLimit {
		groups = zeroSumPartition(nz)
	} else {
		all := make([]int, len(nz))
		for i := range all {
			all[i] = i
		}
		groups = [][]int{all}
	}

	out := []Transfer{}
	for _, g := range groups {
		members := make([]Balance, len(g))
		for i, idx := range g {
			members[i] = nz[idx]
		}
		out = append(out, greedySettle(members)...)
	}
	return out, nil
}

// zeroSumPartition returns index groups (each sorted ascending, groups
// ordered by their first index) forming a maximum zero-sum partition.
func zeroSumPartition(nz []Balance) [][]int {
	n := len(nz)
	full := 1<<n - 1
	sums := make([]int64, full+1)
	dp := make([]int, full+1)
	for mask := 1; mask <= full; mask++ {
		low := mask & -mask
		i := trailingZeros(low)
		sums[mask] = sums[mask^low] + nz[i].Net
		best := -1
		for j := 0; j < n; j++ {
			if mask&(1<<j) != 0 && dp[mask^(1<<j)] > best {
				best = dp[mask^(1<<j)]
			}
		}
		dp[mask] = best
		if sums[mask] == 0 {
			dp[mask]++
		}
	}
	// Reconstruct: repeatedly remove the lowest index that keeps the optimum.
	var removal []int
	for mask := full; mask != 0; {
		z := 0
		if sums[mask] == 0 {
			z = 1
		}
		for j := 0; j < n; j++ {
			if mask&(1<<j) != 0 && dp[mask^(1<<j)]+z == dp[mask] {
				removal = append(removal, j)
				mask ^= 1 << j
				break
			}
		}
	}
	// Build up in reverse removal order; each zero-sum prefix closes a group.
	var groups [][]int
	var cur []int
	mask := 0
	for k := len(removal) - 1; k >= 0; k-- {
		j := removal[k]
		mask |= 1 << j
		cur = append(cur, j)
		if sums[mask] == 0 {
			sort.Ints(cur)
			groups = append(groups, cur)
			cur = nil
		}
	}
	sort.Slice(groups, func(a, b int) bool { return groups[a][0] < groups[b][0] })
	return groups
}

func trailingZeros(x int) int {
	n := 0
	for x&1 == 0 {
		x >>= 1
		n++
	}
	return n
}

func greedySettle(members []Balance) []Transfer {
	bal := make([]Balance, len(members))
	copy(bal, members)
	var out []Transfer
	for {
		c, d := -1, -1
		for i, b := range bal {
			if b.Net > 0 && (c < 0 || b.Net > bal[c].Net) {
				c = i
			}
			if b.Net < 0 && (d < 0 || b.Net < bal[d].Net) {
				d = i
			}
		}
		if c < 0 || d < 0 {
			return out
		}
		amt := bal[c].Net
		if -bal[d].Net < amt {
			amt = -bal[d].Net
		}
		out = append(out, Transfer{From: bal[d].MemberID, To: bal[c].MemberID, Amount: amt})
		bal[c].Net -= amt
		bal[d].Net += amt
	}
}

// CurrencyExpense is an expense's allocation in its base currency.
type CurrencyExpense struct {
	Currency string  `json:"currency"`
	Payers   []Share `json:"payers"`
	Shares   []Share `json:"shares"`
}

// CurrencySettlement is a settlement counted in Currency.
type CurrencySettlement struct {
	Currency string `json:"currency"`
	From     string `json:"from"`
	To       string `json:"to"`
	Amount   int64  `json:"amount"`
}

// CurrencyLedger holds the balances and suggested transfers of one currency.
type CurrencyLedger struct {
	Currency  string     `json:"currency"`
	Balances  []Balance  `json:"balances"`
	Transfers []Transfer `json:"transfers"`
}

// SettleUp computes balances and simplified transfers separately for every
// currency that expenses and settlements are counted in; currencies are
// never converted into each other. Only currencies with a non-zero balance
// are returned, sorted by code; each lists every member.
func SettleUp(members []string, expenses []CurrencyExpense, settlements []CurrencySettlement) ([]CurrencyLedger, error) {
	exp := map[string][]ExpenseResult{}
	set := map[string][]Settlement{}
	for _, e := range expenses {
		if !ValidCurrency(e.Currency) {
			return nil, ErrInvalidInput
		}
		exp[e.Currency] = append(exp[e.Currency], ExpenseResult{Payers: e.Payers, Shares: e.Shares})
	}
	for _, s := range settlements {
		if !ValidCurrency(s.Currency) {
			return nil, ErrInvalidInput
		}
		set[s.Currency] = append(set[s.Currency], Settlement{From: s.From, To: s.To, Amount: s.Amount})
	}
	codes := map[string]bool{}
	for c := range exp {
		codes[c] = true
	}
	for c := range set {
		codes[c] = true
	}
	sorted := make([]string, 0, len(codes))
	for c := range codes {
		sorted = append(sorted, c)
	}
	sort.Strings(sorted)
	out := []CurrencyLedger{}
	for _, c := range sorted {
		bal, err := Balances(members, exp[c], set[c])
		if err != nil {
			return nil, err
		}
		tr, err := Simplify(bal)
		if err != nil {
			return nil, err
		}
		if len(tr) > 0 {
			out = append(out, CurrencyLedger{Currency: c, Balances: bal, Transfers: tr})
		}
	}
	return out, nil
}
