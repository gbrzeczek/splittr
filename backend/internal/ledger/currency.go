package ledger

import "math/big"

// RateScale is the fixed-point scale of fx_rate_micros (1.000000 = 1_000_000).
const RateScale int64 = 1_000_000

// minorUnitExceptions lists ISO-4217 currencies whose minor unit is not 2.
var minorUnitExceptions = map[string]int{
	"BIF": 0, "CLP": 0, "DJF": 0, "GNF": 0, "ISK": 0, "JPY": 0, "KMF": 0,
	"KRW": 0, "PYG": 0, "RWF": 0, "UGX": 0, "UYI": 0, "VND": 0, "VUV": 0,
	"XAF": 0, "XOF": 0, "XPF": 0,
	"BHD": 3, "IQD": 3, "JOD": 3, "KWD": 3, "LYD": 3, "OMR": 3, "TND": 3,
	"CLF": 4, "UYW": 4,
}

// ValidCurrency reports whether code looks like an ISO-4217 code (three
// upper-case ASCII letters).
func ValidCurrency(code string) bool {
	if len(code) != 3 {
		return false
	}
	for i := 0; i < 3; i++ {
		if code[i] < 'A' || code[i] > 'Z' {
			return false
		}
	}
	return true
}

// MinorUnits returns the number of decimal places of a currency's minor unit.
// Unknown but well-formed codes default to 2.
func MinorUnits(code string) int {
	if n, ok := minorUnitExceptions[code]; ok {
		return n
	}
	return 2
}

func pow10(n int) *big.Int {
	return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(n)), nil)
}

// Convert converts amount minor units of currency from into currency to,
// where one major unit of from equals rateMicros/1e6 major units of to.
// The result is rounded half away from zero. A same-currency conversion
// returns amount unchanged regardless of the rate.
func Convert(amount int64, from, to string, rateMicros int64) (int64, error) {
	if !ValidCurrency(from) || !ValidCurrency(to) || !inRange(amount) ||
		rateMicros <= 0 || rateMicros > MaxSafe {
		return 0, ErrInvalidInput
	}
	if from == to {
		return amount, nil
	}
	num := new(big.Int).Mul(big.NewInt(amount), big.NewInt(rateMicros))
	num.Mul(num, pow10(MinorUnits(to)))
	den := new(big.Int).Mul(big.NewInt(RateScale), pow10(MinorUnits(from)))
	res := divRoundHalfAway(num, den)
	if !res.IsInt64() || !inRange(res.Int64()) {
		return 0, ErrInvalidInput
	}
	return res.Int64(), nil
}

// divRoundHalfAway divides num by a positive den, rounding half away from zero.
func divRoundHalfAway(num, den *big.Int) *big.Int {
	neg := num.Sign() < 0
	abs := new(big.Int).Abs(num)
	q, r := new(big.Int).QuoRem(abs, den, new(big.Int))
	if new(big.Int).Lsh(r, 1).Cmp(den) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	if neg {
		q.Neg(q)
	}
	return q
}

// CrossRate derives the rate from one currency to another out of two rates
// quoted against a common base (1 base = fromMicros/1e6 "from" and
// toMicros/1e6 "to"): 1 "from" = result/1e6 "to", rounded half away from
// zero. Used to fill in exchange rates from the cached ECB table.
func CrossRate(fromMicros, toMicros int64) (int64, error) {
	if fromMicros <= 0 || toMicros <= 0 || fromMicros > MaxSafe || toMicros > MaxSafe {
		return 0, ErrInvalidInput
	}
	num := new(big.Int).Mul(big.NewInt(toMicros), big.NewInt(RateScale))
	res := divRoundHalfAway(num, big.NewInt(fromMicros))
	if !res.IsInt64() || res.Int64() <= 0 || res.Int64() > MaxSafe {
		return 0, ErrInvalidInput
	}
	return res.Int64(), nil
}
