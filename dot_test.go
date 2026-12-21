package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/beeper/chatgpt-dots/pkg/chatgpt"
)

// Exercise the pinned client with synthetic responses. No external network.
type upstream struct {
	t                      *testing.T
	verifies, sends, reads int
	room, sendError        string
	page                   func(after string) string
	socket                 http.RoundTripper
}

func credentials(lifetime time.Duration) config {
	claims := fmt.Sprintf(`{"exp":%d,"https://api.openai.com/auth":{"chatgpt_account_id":"account","chatgpt_user_id":"me"}}`, time.Now().Add(lifetime).Unix())
	token := "test." + base64.RawURLEncoding.EncodeToString([]byte(claims)) + ".unsigned"
	hash := sha256.Sum256([]byte(rand.Text()))
	return config{Credentials: chatgpt.Credentials{AccessToken: token, SessionToken: rand.Text()}, TokenHash: hash[:]}
}

const roomJSON = `{"type":"DM","app_source":"chatgpt:messaging","id":"dm","aeon_id":"primary",
	"members":[{"account_user_id":"me"},{"account_user_id":"bot","aeon_id":"primary"}]}`
const answerJSON = `{"items":[{"id":"answer","created_at":"2026-01-01T00:00:02Z","account_user_id":"bot","content":{"text":"hi"}}]}`

func response(r *http.Request, body string) *http.Response {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Request: r}
}

func (f *upstream) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host == "ws.chatgpt.com" && f.socket != nil {
		return f.socket.RoundTrip(r)
	}
	if r.URL.Host != "chatgpt.com" || !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer test.") ||
		r.Header.Get("ChatGPT-Account-Id") != "account" {
		f.t.Error("unexpected destination or missing authentication")
	}
	var body string
	switch r.Method + " " + r.URL.Path {
	case "GET /backend-api/tbo/primary":
		body = `{"selection":{"thread_id":"thread","aeon_id":"primary","messaging_room_id":"dm","available":true}}`
	case "GET /backend-api/tbo/by-thread/thread":
		body = `{"status":"active","id":"primary","messaging_room_id":"dm"}`
	case "GET /backend-api/messaging/rooms/dm":
		f.verifies++
		body = roomJSON
		if f.room != "" {
			body = f.room
		}
	case "GET /backend-api/celsius/ws/user":
		body = `{"websocket_url":"wss://ws.chatgpt.com/signals"}`
	case "POST /backend-api/messaging/rooms/dm/messages":
		f.sends++
		var post struct {
			ID      string                 `json:"request_id"`
			Key     string                 `json:"idempotency_token"`
			Content chatgpt.MessageContent `json:"content"`
		}
		if json.NewDecoder(r.Body).Decode(&post) != nil || post.ID == "" || post.ID != post.Key || post.Content.Text != "hello" {
			f.t.Error("bad send or missing idempotency token")
		}
		if f.sendError != "" {
			return nil, errors.New(f.sendError)
		}
		body = fmt.Sprintf(`{"id":"sent","request_id":%q,"account_user_id":"me","created_at":"2026-01-01T00:00:01Z"}`, post.ID)
	case "GET /backend-api/messaging/rooms/dm/messages":
		f.reads++
		body = f.page(r.URL.Query().Get("after"))
	default:
		f.t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		return nil, errors.New("unexpected request")
	}
	return response(r, body), nil
}

func (f *upstream) connect(dir string) *dot {
	f.t.Helper()
	d, err := connect(f.t.Context(), credentials(time.Hour), dir, f)
	if err != nil {
		f.t.Fatal(err)
	}
	return d
}

func TestVerifyMembers(t *testing.T) {
	for _, room := range []string{
		strings.Replace(roomJSON, `"me"`, `"stranger"`, 1),
		strings.Replace(roomJSON, `"bot"`, `"me"`, 1),
		strings.Replace(roomJSON, `"members":[`, `"members":[{},`, 1),
	} {
		f := &upstream{t: t, room: room}
		if _, err := connect(t.Context(), credentials(time.Hour), t.TempDir(), f); !errors.Is(err, errRoom) {
			t.Fatalf("accepted unexpected members: %v", err)
		}
	}
}

func TestCorrelate(t *testing.T) {
	f := &upstream{t: t}
	f.page = func(after string) string {
		switch after {
		case "sent":
			return `{"next_cursor":"next","items":[
				{"id":"stale","created_at":"2026-01-01T00:00:00Z","account_user_id":"bot","content":{"text":"stale"}},
				{"id":"sent","created_at":"2026-01-01T00:00:02Z","account_user_id":"bot","content":{"text":"echo"}},
				{"id":"foreign","created_at":"2026-01-01T00:00:02Z","account_user_id":"other","content":{"text":"foreign"}},
				{"id":"gone","created_at":"2026-01-01T00:00:02Z","deleted_at":"2026-01-01T00:00:03Z","account_user_id":"bot","content":{"text":"deleted"}},
				{"id":"card","created_at":"2026-01-01T00:00:02Z","account_user_id":"bot","content":{"text":"approve","elicitation":{}}},
				{"id":"blank","created_at":"2026-01-01T00:00:02Z","account_user_id":"bot","content":{"text":" "}},
				{"id":"else","created_at":"2026-01-01T00:00:02Z","account_user_id":"bot","reply_to":{"message_id":"old"},"content":{"text":"unrelated"}},
				{"id":"thread","created_at":"2026-01-01T00:00:02Z","account_user_id":"bot","reply_root_message_id":"old","content":{"text":"wrong thread"}}
			]}`
		case "next":
			return `{"items":[
				{"id":"later","created_at":"2026-01-01T00:00:04Z","account_user_id":"bot","content":{"text":"later"}},
				{"id":"first","created_at":"2026-01-01T00:00:03Z","account_user_id":"bot","content":{"text":"first"}}
			]}`
		default:
			t.Fatalf("unexpected cursor %q", after)
			return ""
		}
	}
	d := f.connect(t.TempDir())
	if reply, err := d.ask(t.Context(), "hello"); err != nil || reply != "first" {
		t.Fatalf("correlation: %q %v", reply, err)
	}
	f.page = func(string) string {
		return `{"items":[
			{"id":"second","created_at":"2026-01-01T00:00:02Z","account_user_id":"me","content":{"text":"from elsewhere"}},
			{"id":"ambiguous","created_at":"2026-01-01T00:00:03Z","account_user_id":"bot","content":{"text":"unclear"}},
			{"id":"linked","created_at":"2026-01-01T00:00:04Z","account_user_id":"bot","reply_to":{"message_id":"sent"},"content":{"text":"linked"}}
		]}`
	}
	if reply, err := d.ask(t.Context(), "hello"); reply != "linked" || err != nil || f.verifies != 1 || f.sends != 2 {
		t.Fatalf("linked reply: %q %v, %d verifies, %d sends", reply, err, f.verifies, f.sends)
	}
}

func TestDisconnectAndConcurrency(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := &upstream{t: t}
		d := f.connect(t.TempDir())
		f.page = func(string) string {
			if f.reads == 1 {
				return "{}"
			}
			return answerJSON
		}
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		done := make(chan error, 1)
		go func() {
			_, err := d.ask(ctx, "hello")
			done <- err
		}()
		synctest.Wait()
		cancel()
		if _, err := d.ask(t.Context(), "hello"); !errors.Is(err, errPending) {
			t.Fatal("allowed concurrent send")
		}
		if err := <-done; err != nil || f.reads != 2 || f.sends != 1 {
			t.Fatalf("fallback after disconnect: %v, %d reads, %d sends", err, f.reads, f.sends)
		}
		if _, err := os.Stat(d.pending); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("marker remains after successful reply")
		}
	})
}

func TestTimeoutAndUncertainSend(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		for _, failure := range []string{"", "connection lost"} {
			dir := t.TempDir()
			f := &upstream{t: t, sendError: failure, page: func(string) string { return "{}" }}
			d := f.connect(dir)
			start := time.Now()
			_, err := d.ask(t.Context(), "hello")
			if failure == "" {
				if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) != replyTimeout || f.reads < 2 || f.reads > 31 {
					t.Fatalf("timeout: %v after %v, %d reads", err, time.Since(start), f.reads)
				}
			} else if !errors.Is(err, errUnknown) || f.reads != 0 {
				t.Fatalf("uncertain send: %v, %d reads", err, f.reads)
			}
			if _, err = f.connect(dir).ask(t.Context(), "hello"); !errors.Is(err, errPending) || f.sends != 1 {
				t.Fatal("unsafe retry after restart")
			}
		}
	})
}
