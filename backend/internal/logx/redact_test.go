package logx

import "testing"

func TestRedactURL(t *testing.T) {
	cases := []struct{ path, query, want string }{
		{"/api/groups", "", "/api/groups"},
		{"/g/abcDEF123", "", "/g/[redacted]"},
		{"/api/guest/abcDEF123/summary", "", "/api/guest/[redacted]/summary"},
		{"/invite/xyz", "", "/invite/[redacted]"},
		{"/api/invites/xyz/accept", "", "/api/invites/[redacted]/accept"},
		{"/api/guest/abc", "", "/api/guest/[redacted]"},
		{"/api/groups/g1/invites/inv1", "", "/api/groups/g1/invites/inv1"},
		{"/api/sync/pull", "since=42", "/api/sync/pull?since=42"},
		{"/auth/magic", "token=secret&x=1", "/auth/magic?token=%5Bredacted%5D&x=1"},
		{"/x", "%zz", "/x?[redacted]"},
	}
	for _, c := range cases {
		if got := RedactURL(c.path, c.query); got != c.want {
			t.Errorf("RedactURL(%q, %q) = %q, want %q", c.path, c.query, got, c.want)
		}
	}
}
