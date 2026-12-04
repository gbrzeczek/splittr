// Package logx holds logging helpers.
package logx

import (
	"net/url"
	"regexp"
	"strings"
)

// Path segments that are followed by a bearer token.
var tokenPath = regexp.MustCompile(`(/(?:api/guest|g|invite|api/invites)/)[^/?#]+`)

// sensitiveParams are query parameters whose values are always redacted.
var sensitiveParams = []string{"token", "code", "key", "secret"}

// RedactURL removes bearer tokens from a request path and query so they never
// reach the logs.
func RedactURL(path, rawQuery string) string {
	out := tokenPath.ReplaceAllString(path, "${1}[redacted]")
	if rawQuery == "" {
		return out
	}
	q, err := url.ParseQuery(rawQuery)
	if err != nil {
		return out + "?[redacted]"
	}
	for k := range q {
		for _, s := range sensitiveParams {
			if strings.Contains(strings.ToLower(k), s) {
				q[k] = []string{"[redacted]"}
			}
		}
	}
	return out + "?" + q.Encode()
}
