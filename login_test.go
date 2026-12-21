package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestAccountRPC(t *testing.T) {
	const init = `{"id":1,"result":{}}
{"method":"account/updated","params":{}}
`
	const start = `{"id":2,"result":{"type":"chatgptDeviceCode","verificationUrl":"https://auth.openai.com/codex/device","userCode":"AAAA-1111","loginId":"id"}}
`
	const complete = `{"method":"account/login/completed","params":{"success":true,"loginId":"id"}}
`
	const auth = `{"id":3,"result":{"authMethod":"chatgpt","authToken":"synthetic"}}`
	for _, tc := range []struct {
		name, output     string
		present, success bool
	}{
		{"success", start + complete + auth, true, true},
		{"wrong origin", strings.Replace(start, "auth.openai.com", "other.invalid", 1) + complete + auth, false, false},
		{"cancel", start + strings.Replace(complete, "true", "false", 1) + auth, true, false},
		{"different login", start + strings.Replace(complete, `"id"`, `"other"`, 1) + auth, true, false},
		{"wrong method", start + complete + strings.Replace(auth, "chatgpt", "apikey", 1), true, false},
		{"no response", "", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var input bytes.Buffer
			var code string
			token, err := accountRPC(&input, strings.NewReader(init+tc.output), func(s string) { code = s }, false)
			if (code == "AAAA-1111") != tc.present || (token == "synthetic" && err == nil) != tc.success {
				t.Fatal("unexpected device sign-in result")
			}
			if !tc.success && (token != "" || err != errLogin) {
				t.Error("failure was not sanitized")
			}
			if strings.Contains(input.String(), "synthetic") || !strings.Contains(input.String(), "chatgptDeviceCode") {
				t.Error("unexpected app-server request")
			}
		})
	}
	var input bytes.Buffer
	if _, err := accountRPC(&input, strings.NewReader(init+auth), nil, true); err != nil ||
		!strings.Contains(input.String(), `"refreshToken":true`) || strings.Contains(input.String(), "login/start") {
		t.Fatal("refresh must not start a new sign-in")
	}
}

const host = "dot.test"
const owner = "owner@example.invalid"

func testPortal(t *testing.T) *portal {
	t.Helper()
	sum := sha256.Sum256([]byte(owner))
	t.Setenv("LOGIN_HOST", host)
	t.Setenv("LOGIN_PROXY_IP", "192.0.2.1")
	t.Setenv("LOGIN_OWNER_SHA256", hex.EncodeToString(sum[:]))
	h, err := service(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return h.(*portal)
}

func webRequest(method, path string) *http.Request {
	r := httptest.NewRequest(method, "https://"+host+path, nil)
	r.RemoteAddr = "192.0.2.1:4321"
	r.Header.Set("Tailscale-User-Login", owner)
	r.Header.Set("Origin", "https://"+host)
	r.Header.Set("X-Even-Dot", "1")
	return r
}

func TestPortalAccess(t *testing.T) {
	p := testPortal(t)
	for _, edit := range []func(*http.Request){
		func(r *http.Request) { r.RemoteAddr = "192.0.2.2:4321"; r.Header.Set("X-Forwarded-For", p.proxy) },
		func(r *http.Request) { r.Host = "wrong.test" },
		func(r *http.Request) { r.Header.Del("Tailscale-User-Login") },
		func(r *http.Request) { r.Header.Add("Tailscale-User-Login", owner) },
		func(r *http.Request) { r.Header.Set("Tailscale-User-Login", "other@example.invalid") },
		func(r *http.Request) { r.Header.Set("Origin", "https://other.test") },
		func(r *http.Request) { r.Header.Del("X-Even-Dot") },
	} {
		r := webRequest("POST", "/login/token")
		edit(r)
		w := httptest.NewRecorder()
		p.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatalf("access control returned %d", w.Code)
		}
	}
	for _, path := range []string{"/", "/login", "/login.js", "/login/status"} {
		r := webRequest("GET", path)
		w := httptest.NewRecorder()
		p.ServeHTTP(w, r)
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Content-Security-Policy") == "" || w.Body.Len() == 0 {
			t.Fatalf("missing page or response headers at %s", path)
		}
	}
	t.Setenv("LOGIN_OWNER_SHA256", "")
	if _, err := service(t.Context(), p.dir); err == nil {
		t.Fatal("missing owner accepted")
	}
}

func TestDeviceSetup(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := testPortal(t)
		f := &upstream{t: t, page: func(string) string { return answerJSON }}
		p.base = roundTrip(func(r *http.Request) (*http.Response, error) {
			if r.URL.Path == "/backend-api/celsius/ws/user" {
				<-r.Context().Done()
				return nil, r.Context().Err()
			}
			return f.RoundTrip(r)
		})
		approve := make(chan struct{})
		c := credentials(time.Hour)
		p.token = func(ctx context.Context, home string, show func(string), refresh bool) (string, error) {
			if filepath.Dir(home) != p.dir {
				return "", errors.New("wrong home")
			}
			if show != nil {
				show("CODE-1234")
				select {
				case <-ctx.Done():
					return "", ctx.Err()
				case <-approve:
				}
			}
			return c.AccessToken, nil
		}
		request := func(method, path, key string, status int) string {
			t.Helper()
			r := webRequest(method, path)
			if key != "" {
				r.Header.Set("Authorization", "Bearer "+key)
			}
			w := httptest.NewRecorder()
			p.ServeHTTP(w, r)
			if w.Code != status {
				t.Fatalf("%s got %d expected %d", path, w.Code, status)
			}
			return w.Body.String()
		}
		request("GET", "/v1/models", "", 401)
		request("POST", "/login/token", "", 409)
		request("POST", "/login/start", "", 202)
		synctest.Wait()
		request("POST", "/login/start", "", 409)
		if !strings.Contains(request("GET", "/login/status", "", 200), "CODE-1234") {
			t.Fatal("missing device code")
		}
		request("POST", "/login/cancel", "", 204)
		synctest.Wait()
		if items, _ := os.ReadDir(p.dir); len(items) != 0 {
			t.Fatal("canceled login left files")
		}
		request("POST", "/login/start", "", 202)
		close(approve)
		synctest.Wait()
		request("GET", "/v1/models", "", 401)
		issue := func() string {
			var got struct{ Token string }
			body := request("POST", "/login/token", "", 200)
			if json.Unmarshal([]byte(body), &got) != nil || len(got.Token) != 48 {
				t.Fatal("missing token")
			}
			return got.Token
		}
		key := issue()
		request("GET", "/v1/models", key, 200)
		next := issue()
		request("GET", "/v1/models", key, 401)
		request("GET", "/v1/models", next, 200)
		cfg, err := load(p.dir)
		if err != nil || cfg.LoginDir == "" || cfg.AccessToken != "" || cfg.SessionToken != "" {
			t.Fatal("unexpected config")
		}
		state := request("GET", "/login/status", "", 200)
		data, _ := os.ReadFile(filepath.Join(p.dir, "config.json"))
		for _, secret := range []string{key, next, c.AccessToken, "CODE-1234"} {
			if strings.Contains(state, secret) || bytes.Contains(data, []byte(secret)) {
				t.Fatal("secret persisted or leaked")
			}
		}
		if _, err = openDevice(t.Context(), p.dir, cfg, p.token, p.base, nil); err != nil {
			t.Fatal(err)
		}
		f.room = strings.Replace(roomJSON, `"bot"`, `"different"`, 1)
		request("POST", "/login/start", "", 202)
		synctest.Wait()
		if p.cfg.LoginDir != cfg.LoginDir || p.status.Error == "" || f.sends != 0 {
			t.Fatal("changed room accepted or message sent")
		}
		request("GET", "/v1/models", next, 200)
		p.stopWatch()
	})
}

func TestDeviceRenewal(t *testing.T) {
	dir := t.TempDir()
	home, err := os.MkdirTemp(dir, "login-")
	if err != nil {
		t.Fatal(err)
	}
	cfg := config{LoginDir: filepath.Base(home)}
	f := &upstream{t: t}
	expired, renewed := credentials(-time.Hour), credentials(time.Hour)
	refreshed := false
	source := func(ctx context.Context, home string, show func(string), refresh bool) (string, error) {
		if refresh {
			refreshed = true
			return renewed.AccessToken, nil
		}
		return expired.AccessToken, nil
	}
	base := roundTrip(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "Bearer "+renewed.AccessToken || r.URL.Path == "/api/auth/session" {
			t.Fatal("web renewal or wrong credential sent to network")
		}
		return f.RoundTrip(r)
	})
	if _, err := openDevice(t.Context(), dir, cfg, source, base, nil); err != nil || !refreshed {
		t.Fatalf("renewal: %v", err)
	}
}
