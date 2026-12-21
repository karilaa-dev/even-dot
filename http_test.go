package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
)

const completions = "/v1/chat/completions"
const question = `{"model":"openclaw","messages":[{"role":"user","content":"old"},{"role":"user","content":"new"},{"role":"assistant","content":"ignored"}]}`

func TestEvenAPI(t *testing.T) {
	token := rand.Text()
	hash := sha256.Sum256([]byte(token))
	calls := 0
	h := handler(hash[:], func(_ context.Context, text string) (string, error) {
		calls++
		if text != "new" {
			t.Fatalf("unexpected user text %q", text)
		}
		return "See [answer](https://example.org/results?id=123).", nil
	})
	request := func(method, path, auth, agent, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if auth != "" {
			r.Header.Set("Authorization", auth)
		}
		if agent != "" {
			r.Header.Set("x-openclaw-agent-id", agent)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status || w.Header().Get("Content-Type") != "application/json" || !json.Valid(w.Body.Bytes()) {
			t.Fatalf("%s %s: got %d %s, expected %d", method, path, w.Code, w.Body, status)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, invalid := range []string{"", "Bearer wrong", "Basic " + token} {
		request("GET", "/v1/models", invalid, "", "", 401)
		request("POST", completions, invalid, "main", question, 401)
	}
	auth := "Bearer " + token
	models := request("GET", "/v1/models", auth, "", "", 200)
	if models != `{"data":[{"id":"openclaw"}],"object":"list"}` {
		t.Fatalf("models: %s", models)
	}
	request("GET", completions, auth, "", "", 405)
	request("POST", "/v1/models", auth, "", "", 405)
	request("POST", completions, auth, "other", question, 400)
	request("POST", completions, auth, "main", strings.Repeat(" ", 65537), 413)
	for _, body := range []string{
		question + "{}",
		strings.Replace(question, "openclaw", "other", 1),
		strings.Replace(question, "new", " ", 1),
		strings.Replace(question, "{", `{"stream":true,`, 1),
		`{"model":"openclaw","messages":[{"role":"assistant","content":"x"}]}`,
	} {
		request("POST", completions, auth, "main", body, 400)
	}
	if calls != 0 {
		t.Fatal("unexpected upstream call")
	}
	for _, agent := range []string{"main", ""} {
		got := request("POST", completions, auth, agent, question, 200)
		if got != `{"choices":[{"message":{"role":"assistant","content":"See answer."}}]}` {
			t.Fatalf("completion: %s", got)
		}
	}
	if calls != 2 {
		t.Fatalf("got %d upstream calls", calls)
	}
}

func TestAPIErrors(t *testing.T) {
	token := rand.Text()
	hash := sha256.Sum256([]byte(token))
	for err, status := range map[error]int{
		context.DeadlineExceeded: 504, errPending: 409, errUnknown: 502, errors.New("private detail"): 502,
	} {
		h := handler(hash[:], func(context.Context, string) (string, error) { return "", err })
		r := httptest.NewRequest("POST", completions, strings.NewReader(question))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status || strings.Contains(w.Body.String(), "private") {
			t.Fatalf("got %d %s", w.Code, w.Body)
		}
	}
}
