package main

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

type message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

func handler(hash []byte, ask func(context.Context, string) (string, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Link", "<https://github.com/karilaa-dev/even-dot>; rel=\"source\"")
		out := json.NewEncoder(w)
		fail := func(status int, msg string) {
			w.WriteHeader(status)
			out.Encode(map[string]any{"error": map[string]string{"message": msg}})
		}
		auth := r.Header.Values("Authorization")
		scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
		got := sha256.Sum256([]byte(token))
		if len(auth) != 1 || !strings.EqualFold(scheme, "Bearer") || token == "" || subtle.ConstantTimeCompare(got[:], hash) != 1 {
			w.Header().Set("WWW-Authenticate", "Bearer")
			fail(401, "unauthorized")
			return
		}
		switch r.URL.Path {
		case "/v1/models":
			if r.Method != http.MethodGet {
				w.Header().Set("Allow", "GET")
				fail(405, "method not allowed")
				return
			}
			out.Encode(map[string]any{"object": "list", "data": []map[string]string{{"id": "openclaw"}}})
			return
		case "/v1/chat/completions":
			if r.Method != http.MethodPost {
				w.Header().Set("Allow", "POST")
				fail(405, "method not allowed")
				return
			}
		default:
			fail(404, "unknown route")
			return
		}

		var req struct {
			Model    string    `json:"model"`
			Messages []message `json:"messages"`
			Stream   bool      `json:"stream"`
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
		if err != nil {
			fail(413, "cannot read request (64 KiB limit)")
			return
		}
		agent := r.Header.Values("x-openclaw-agent-id")
		if json.Unmarshal(body, &req) != nil || req.Stream || req.Model != "openclaw" ||
			len(agent) > 1 || (len(agent) == 1 && agent[0] != "main") {
			fail(400, "expected non-streaming openclaw request for agent main")
			return
		}
		var text string
		for _, m := range req.Messages {
			if m.Role == "user" {
				text = m.Content
			}
		}
		if strings.TrimSpace(text) == "" {
			fail(400, "missing user text")
			return
		}
		reply, err := ask(r.Context(), text)
		switch {
		case errors.Is(err, errPending):
			fail(409, errPending.Error())
		case errors.Is(err, context.DeadlineExceeded):
			fail(504, "Dot timed out; check ChatGPT before resuming")
		case errors.Is(err, errUnknown):
			fail(502, errUnknown.Error())
		case err != nil || strings.TrimSpace(reply) == "":
			fail(502, "Dot unavailable")
		default:
			out.Encode(map[string]any{"choices": []map[string]message{{"message": {"assistant", linkLabels(reply)}}}})
		}
	})
}
