package ledger

import (
	"encoding/json"
	"math/rand"
	"os"
	"reflect"
	"testing"
)

type vectors struct {
	MinorUnits []struct {
		Currency string `json:"currency"`
		Expected int    `json:"expected"`
	} `json:"minor_units"`
	Convert []struct {
		Name       string `json:"name"`
		Amount     int64  `json:"amount"`
		From       string `json:"from"`
		To         string `json:"to"`
		RateMicros int64  `json:"rate_micros"`
		Expected   int64  `json:"expected"`
		Error      string `json:"error"`
	} `json:"convert"`
	CrossRate []struct {
		Name     string `json:"name"`
		From     int64  `json:"from"`
		To       int64  `json:"to"`
		Expected int64  `json:"expected"`
		Error    string `json:"error"`
	} `json:"cross_rate"`
	Allocate []struct {
		Name  string `json:"name"`
		Total int64  `json:"total"`
		Seed  string `json:"seed"`
		Parts []struct {
			ID     string `json:"id"`
			Weight int64  `json:"weight"`
		} `json:"parts"`
		Expected []int64 `json:"expected"`
		Error    string  `json:"error"`
	} `json:"allocate"`
	Split []struct {
		Name     string  `json:"name"`
		Total    int64   `json:"total"`
		Mode     Mode    `json:"mode"`
		Seed     string  `json:"seed"`
		Entries  []Entry `json:"entries"`
		Expected []Share `json:"expected"`
		Error    string  `json:"error"`
	} `json:"split"`
	SplitItems []struct {
		Name       string  `json:"name"`
		Seed       string  `json:"seed"`
		Adjustment int64   `json:"adjustment"`
		Items      []Item  `json:"items"`
		Expected   []Share `json:"expected"`
		Error      string  `json:"error"`
	} `json:"split_items"`
	Expense []struct {
		Name     string        `json:"name"`
		Input    ExpenseInput  `json:"input"`
		Expected ExpenseResult `json:"expected"`
		Error    string        `json:"error"`
	} `json:"expense"`
	Balances []struct {
		Name        string          `json:"name"`
		Members     []string        `json:"members"`
		Expenses    []ExpenseResult `json:"expenses"`
		Settlements []Settlement    `json:"settlements"`
		Expected    []Balance       `json:"expected"`
		Error       string          `json:"error"`
	} `json:"balances"`
	SettleUp []struct {
		Name        string               `json:"name"`
		Members     []string             `json:"members"`
		Expenses    []CurrencyExpense    `json:"expenses"`
		Settlements []CurrencySettlement `json:"settlements"`
		Expected    []CurrencyLedger     `json:"expected"`
		Error       string               `json:"error"`
	} `json:"settle_up"`
	Simplify []struct {
		Name     string     `json:"name"`
		Balances []Balance  `json:"balances"`
		Expected []Transfer `json:"expected"`
		Error    string     `json:"error"`
	} `json:"simplify"`
}

func loadVectors(t *testing.T) vectors {
	t.Helper()
	raw, err := os.ReadFile("../../../shared/ledger_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func check[T any](t *testing.T, name string, got T, err error, want T, wantErr string) {
	t.Helper()
	if wantErr != "" {
		if Code(err) != wantErr {
			t.Errorf("%s: want error %q, got %v (result %v)", name, wantErr, err, got)
		}
		return
	}
	if err != nil {
		t.Errorf("%s: unexpected error %v", name, err)
		return
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("%s:\n got  %+v\n want %+v", name, got, want)
	}
}

func TestVectors(t *testing.T) {
	v := loadVectors(t)
	for _, c := range v.MinorUnits {
		if got := MinorUnits(c.Currency); got != c.Expected {
			t.Errorf("minor units %s: got %d want %d", c.Currency, got, c.Expected)
		}
	}
	for _, c := range v.Convert {
		got, err := Convert(c.Amount, c.From, c.To, c.RateMicros)
		check(t, "convert/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.CrossRate {
		got, err := CrossRate(c.From, c.To)
		check(t, "cross_rate/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.Allocate {
		parts := make([]Part, len(c.Parts))
		for i, p := range c.Parts {
			parts[i] = Part{p.ID, p.Weight}
		}
		got, err := Allocate(c.Total, parts, c.Seed)
		check(t, "allocate/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.Split {
		got, err := Split(c.Total, c.Mode, c.Entries, c.Seed)
		check(t, "split/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.SplitItems {
		got, err := SplitItems(c.Items, c.Adjustment, c.Seed)
		check(t, "split_items/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.Expense {
		got, err := ComputeExpense(c.Input)
		check(t, "expense/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.Balances {
		got, err := Balances(c.Members, c.Expenses, c.Settlements)
		check(t, "balances/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.SettleUp {
		got, err := SettleUp(c.Members, c.Expenses, c.Settlements)
		check(t, "settle_up/"+c.Name, got, err, c.Expected, c.Error)
	}
	for _, c := range v.Simplify {
		got, err := Simplify(c.Balances)
		check(t, "simplify/"+c.Name, got, err, c.Expected, c.Error)
	}
}

// TestAllocateInvariants checks on random inputs that allocations always sum
// to the total and never move a part more than one unit from its exact share.
func TestAllocateInvariants(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	ids := []string{"a", "b", "c", "d", "e", "f", "g"}
	for n := 0; n < 5000; n++ {
		k := 1 + r.Intn(len(ids))
		parts := make([]Part, k)
		var sumW int64
		for i := range parts {
			parts[i] = Part{ids[i], r.Int63n(1000)}
			sumW += parts[i].Weight
		}
		if sumW == 0 {
			continue
		}
		total := r.Int63n(1_000_000) - 500_000
		got, err := Allocate(total, parts, "seed")
		if err != nil {
			t.Fatal(err)
		}
		var sum int64
		for i, g := range got {
			sum += g
			// |g*sumW - total*w| < sumW
			diff := g*sumW - total*parts[i].Weight
			if diff <= -sumW || diff >= sumW {
				t.Fatalf("part %d off by more than one unit: %v %v total=%d", i, parts, got, total)
			}
		}
		if sum != total {
			t.Fatalf("sum %d != total %d", sum, total)
		}
	}
}

// TestSimplifySettlesEverything checks that applying the transfers zeroes
// every balance and that each transfer is positive.
func TestSimplifySettlesEverything(t *testing.T) {
	r := rand.New(rand.NewSource(2))
	ids := []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o"}
	for n := 0; n < 300; n++ {
		k := 2 + r.Intn(len(ids)-1)
		bals := make([]Balance, k)
		var sum int64
		for i := 0; i < k-1; i++ {
			bals[i] = Balance{ids[i], r.Int63n(2000) - 1000}
			sum += bals[i].Net
		}
		bals[k-1] = Balance{ids[k-1], -sum}
		transfers, err := Simplify(bals)
		if err != nil {
			t.Fatal(err)
		}
		net := map[string]int64{}
		nonzero := 0
		for _, b := range bals {
			net[b.MemberID] = b.Net
			if b.Net != 0 {
				nonzero++
			}
		}
		for _, tr := range transfers {
			if tr.Amount <= 0 {
				t.Fatalf("non-positive transfer %+v", tr)
			}
			net[tr.From] += tr.Amount
			net[tr.To] -= tr.Amount
		}
		for id, v := range net {
			if v != 0 {
				t.Fatalf("member %s left with %d after %v", id, v, transfers)
			}
		}
		if nonzero > 0 && len(transfers) > nonzero-1 {
			t.Fatalf("%d transfers for %d non-zero balances", len(transfers), nonzero)
		}
	}
}
