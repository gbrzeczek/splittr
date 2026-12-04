package ledger

// ExpenseInput is everything needed to compute an expense's ledger effect.
type ExpenseInput struct {
	ID               string  `json:"id"`
	OriginalAmount   int64   `json:"original_amount"`
	OriginalCurrency string  `json:"original_currency"`
	BaseCurrency     string  `json:"base_currency"`
	FxRateMicros     int64   `json:"fx_rate_micros"`
	PayerMode        Mode    `json:"payer_mode"`
	Payers           []Entry `json:"payers"`
	ShareMode        Mode    `json:"share_mode"`
	Shares           []Entry `json:"shares,omitempty"`
	Items            []Item  `json:"items,omitempty"`
	Adjustment       int64   `json:"adjustment,omitempty"`
}

// ExpenseResult is an expense's effect in the group's base currency.
type ExpenseResult struct {
	BaseAmount int64   `json:"base_amount"`
	Payers     []Share `json:"payers"`
	Shares     []Share `json:"shares"`
}

// ComputeExpense splits an expense for both payers and participants.
//
// Splits are computed in the original currency, where exact inputs are
// entered (seeds id+":payers" and id+":shares"). When the original currency
// differs from the base currency, the locked base amount is then
// re-allocated using the original-currency amounts as weights (seeds
// id+":payers:base" and id+":shares:base"), so base splits sum exactly to
// base_amount_minor.
func ComputeExpense(in ExpenseInput) (ExpenseResult, error) {
	if in.ID == "" || in.OriginalAmount <= 0 || in.OriginalAmount > MaxSafe || in.PayerMode == ModeItems {
		return ExpenseResult{}, ErrInvalidInput
	}
	base, err := Convert(in.OriginalAmount, in.OriginalCurrency, in.BaseCurrency, in.FxRateMicros)
	if err != nil {
		return ExpenseResult{}, err
	}
	if base <= 0 {
		return ExpenseResult{}, ErrInvalidInput
	}
	payers, err := Split(in.OriginalAmount, in.PayerMode, in.Payers, in.ID+":payers")
	if err != nil {
		return ExpenseResult{}, err
	}
	var shares []Share
	if in.ShareMode == ModeItems {
		shares, err = SplitItems(in.Items, in.Adjustment, in.ID+":shares")
		if err == nil && sumShares(shares) != in.OriginalAmount {
			err = ErrExactMismatch
		}
	} else {
		shares, err = Split(in.OriginalAmount, in.ShareMode, in.Shares, in.ID+":shares")
	}
	if err != nil {
		return ExpenseResult{}, err
	}
	if in.OriginalCurrency != in.BaseCurrency {
		if payers, err = rebase(base, payers, in.ID+":payers:base"); err != nil {
			return ExpenseResult{}, err
		}
		if shares, err = rebase(base, shares, in.ID+":shares:base"); err != nil {
			return ExpenseResult{}, err
		}
	}
	return ExpenseResult{BaseAmount: base, Payers: payers, Shares: shares}, nil
}

func sumShares(s []Share) int64 {
	var t int64
	for _, x := range s {
		t += x.Amount
	}
	return t
}

func rebase(total int64, shares []Share, seed string) ([]Share, error) {
	parts := make([]Part, len(shares))
	for i, s := range shares {
		parts[i] = Part{s.MemberID, s.Amount}
	}
	amounts, err := Allocate(total, parts, seed)
	if err != nil {
		return nil, err
	}
	out := make([]Share, len(shares))
	for i, s := range shares {
		out[i] = Share{s.MemberID, amounts[i]}
	}
	return out, nil
}
