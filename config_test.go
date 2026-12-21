package main

import (
	"bytes"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (rt roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return rt(r) }

func TestRenewal(t *testing.T) {
	dir := t.TempDir()
	initial, renewed := credentials(-time.Hour), credentials(time.Hour)
	if err := initial.save(dir); err != nil {
		t.Fatal(err)
	}
	f := &upstream{t: t}
	transport := roundTrip(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/api/auth/session" {
			cookie, err := r.Cookie("__Secure-next-auth.session-token")
			if err != nil || cookie.Value != initial.SessionToken {
				t.Fatal("missing session cookie")
			}
			return response(r, fmt.Sprintf(`{"accessToken":%q,"sessionToken":%q}`, renewed.AccessToken, renewed.SessionToken)), nil
		}
		if r.Header.Get("Authorization") != "Bearer "+renewed.AccessToken || r.Header.Get("Cookie") != "" {
			t.Fatal("wrong credentials after renewal")
		}
		return f.RoundTrip(r)
	})
	if _, err := connect(t.Context(), initial, dir, transport); err != nil {
		t.Fatal(err)
	}
	got, err := load(dir)
	if err != nil || got.Credentials != renewed.Credentials || !bytes.Equal(got.TokenHash, initial.TokenHash) {
		t.Fatal("renewal failed to replace credentials and preserve connection token")
	}
	if err := os.Chmod(filepath.Join(dir, "config.json"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := load(dir); err == nil {
		t.Fatal("accepted a publicly readable config")
	}
}

func TestPrivateData(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	lock, err := lockData(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if _, err := lockData(dir); err == nil {
		t.Fatal("allowed two instances")
	}
	cfg := credentials(time.Hour)
	cfg.TokenHash = nil
	if err := cfg.save(dir); err == nil {
		t.Fatal("accepted missing connection token")
	}
	if _, err := os.Stat(filepath.Join(dir, "config.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("wrote incomplete configuration")
	}
}
