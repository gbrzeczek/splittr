// Package ledger implements Splittr's deterministic integer money math:
// ISO-4217 minor units, FX conversion with scaled-integer rates, penny
// allocation by the Largest Remainder Method, the split modes, net balances
// and debt simplification.
//
// It must stay identical to frontend/src/ledger. Both implementations are
// checked against shared/ledger_vectors.json. Money is always an integer
// count of minor units; no floating point is used anywhere in this package.
package ledger

import "errors"

// MaxSafe is the largest magnitude accepted for amounts, weights and inputs.
// It equals JavaScript's Number.MAX_SAFE_INTEGER so both sides agree on range.
const MaxSafe int64 = 1<<53 - 1

// Error values. Their Code strings are shared with the TypeScript mirror and
// the test vectors.
var (
	ErrInvalidInput    = &Error{"invalid_input"}
	ErrNoParticipants  = &Error{"no_participants"}
	ErrExactMismatch   = &Error{"exact_mismatch"}
	ErrPercentMismatch = &Error{"percent_mismatch"}
	ErrUnbalanced      = &Error{"unbalanced"}
)

// Error is a ledger validation error identified by a stable code.
type Error struct{ Code string }

func (e *Error) Error() string { return "ledger: " + e.Code }

// Code returns the stable code of a ledger error, or "" if err is not one.
func Code(err error) string {
	var le *Error
	if errors.As(err, &le) {
		return le.Code
	}
	return ""
}

func inRange(v int64) bool { return v >= -MaxSafe && v <= MaxSafe }
