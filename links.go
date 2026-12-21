package main

import (
	"html"
	"regexp"
	"strings"
)

var (
	// Match the label and opening parenthesis. A URL can itself contain
	// balanced parentheses, so a match ending at the first ')' would leak it.
	linkStart     = regexp.MustCompile(`!?\[((?:[^\[\]\\\n]|\\.)*)\]\(`)
	anchor        = regexp.MustCompile(`(?i)<a\s+[^>]*\bhref\s*=[^>]*>([^<]*)</a\s*>`)
	unescapeLabel = strings.NewReplacer(`\[`, "[", `\]`, "]", `\\`, `\`)
)

// linkLabels formats assistant replies only. Leave bare URLs and ordinary
// punctuation intact. Never fetch the destination.
func linkLabels(s string) string {
	if !strings.Contains(s, "](") && !strings.Contains(s, "<") {
		return s
	}
	s = anchor.ReplaceAllStringFunc(s, func(tag string) string {
		return visibleLabel(html.UnescapeString(anchor.FindStringSubmatch(tag)[1]))
	})
	var out strings.Builder
	for {
		match := linkStart.FindStringSubmatchIndex(s)
		if match == nil {
			out.WriteString(s)
			return out.String()
		}
		out.WriteString(s[:match[0]])
		rest := s[match[1]:]
		end, ok := destinationEnd(rest)
		if ok {
			out.WriteString(visibleLabel(unescapeLabel.Replace(s[match[2]:match[3]])))
		} else {
			// Preserve the incomplete link without rescanning the same line.
			out.WriteString(s[match[0] : match[1]+end])
		}
		s = rest[end:]
	}
}

func visibleLabel(label string) string {
	if strings.TrimSpace(label) == "" {
		return "Link"
	}
	return label
}

func destinationEnd(s string) (int, bool) {
	depth := 1
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '\n', '\r':
			return i, false
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				return i + 1, true
			}
		}
	}
	return len(s), false
}
