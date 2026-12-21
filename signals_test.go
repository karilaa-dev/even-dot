package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestSignalWake(t *testing.T) {
	// The real StreamSignals client talks only to this loopback socket.
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	trigger := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		if _, _, err = conn.Read(ctx); err != nil {
			t.Error(err)
			return
		}
		write := func(frame string) {
			if err := conn.Write(ctx, websocket.MessageText, []byte(frame)); err != nil {
				t.Error(err)
			}
		}
		write(`[{"id":2,"reply":{"type":"subscribe","topic_id":"calpico-chatgpt-messaging"}}]`)
		select {
		case <-trigger:
			write(`[{"type":"message","topic_id":"calpico-chatgpt-messaging","payload":{"type":"calpico-message-add","payload":{"room_id":"dm","message":{"account_user_id":"bot","id":"answer"}}}}]`)
		case <-ctx.Done():
		}
		<-ctx.Done()
	}))
	defer server.Close()
	defer cancel()
	target, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	f := &upstream{t: t, socket: roundTrip(func(r *http.Request) (*http.Response, error) {
		req := r.Clone(r.Context())
		req.URL = target
		return server.Client().Transport.RoundTrip(req)
	})}
	d := f.connect(t.TempDir())
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		d.watch(ctx)
	}()
	select {
	case <-d.wake: // subscribed
	case <-ctx.Done():
		t.Fatal("no resync")
	}
	f.page = func(string) string {
		if f.reads == 1 {
			close(trigger)
			return "{}"
		}
		return answerJSON
	}
	start := time.Now()
	reply, err := d.ask(ctx, "hello")
	cancel()
	<-stopped
	if err != nil || reply != "hi" || time.Since(start) >= 1500*time.Millisecond {
		t.Fatalf("no immediate wake: %q %v", reply, err)
	}
}
