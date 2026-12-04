package auth

import (
	"net/mail"
	"regexp"
	"strings"
	"unicode/utf8"
)

// FieldError is a validation error on one input field.
type FieldError struct {
	Field   string
	Code    string
	Message string
}

func (e *FieldError) Error() string { return e.Field + ": " + e.Message }

var usernameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{2,31}$`)

// NormalizeUsername lower-cases and trims a username.
func NormalizeUsername(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

// NormalizeEmail lower-cases and trims an email address.
func NormalizeEmail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func validateUsername(u string) error {
	if !usernameRe.MatchString(u) {
		return &FieldError{"username", "invalid", "Use 3–32 letters, numbers, dots, dashes or underscores."}
	}
	return nil
}

func validateEmail(e string) error {
	a, err := mail.ParseAddress(e)
	if err != nil || a.Address != e || a.Name != "" || len(e) > 254 || !strings.Contains(e, "@") {
		return &FieldError{"email", "invalid", "Enter a valid email address."}
	}
	return nil
}

// Password length limits (NIST SP 800-63B: at least 8, allow long passphrases).
const (
	minPasswordLen = 8
	maxPasswordLen = 256
)

func validatePassword(p string) error {
	n := utf8.RuneCountInString(p)
	if n < minPasswordLen {
		return &FieldError{"password", "too_short", "Use at least 8 characters."}
	}
	if n > maxPasswordLen {
		return &FieldError{"password", "too_long", "Use at most 256 characters."}
	}
	return nil
}

func validateName(n string) (string, error) {
	// Collapse whitespace (including \r, \n, \t) so display names stay single-line
	// in UI and transactional emails.
	n = strings.Join(strings.Fields(n), " ")
	if utf8.RuneCountInString(n) > 64 {
		return "", &FieldError{"name", "too_long", "Use at most 64 characters."}
	}
	return n, nil
}
