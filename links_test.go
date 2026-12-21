package main

import "testing"

func TestLinkLabels(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"From [OpenAI](https://example.org/a?b=1&c=2), today.", "From OpenAI, today."},
		{`[Inbox](https://example.org/inbox "Open inbox") and [help](mailto:help@example.org).`, "Inbox and help."},
		{"([a guide](https://example.org/a_(b_(c))#intro)).", "(a guide)."},
		{`[Issue \[2\]](https://example.org/a\)b)`, "Issue [2]"},
		{"[Café](https://example.org)\n[東京](https://example.jp)", "Café\n東京"},
		{`Read <a href="https://example.org/long">A &amp; B</a>.`, "Read A & B."},
		{"[](https://example.org)", "Link"},
		{"See https://example.org, [1] (summary).", "See https://example.org, [1] (summary)."},
		{"[unfinished](https://example.org", "[unfinished](https://example.org"},
	} {
		if got := linkLabels(tc.in); got != tc.want {
			t.Errorf("linkLabels(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
