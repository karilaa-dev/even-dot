package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"time"

	"github.com/beeper/chatgpt-dots/pkg/chatgpt"
)

const deviceURL = "https://auth.openai.com/codex/device"

var errLogin = errors.New("ChatGPT login failed or expired. Check device-code sign-in in ChatGPT security settings and try again.")
var deviceCode = regexp.MustCompile(`^[A-Z0-9-]{6,24}$`)

type tokenSource func(ctx context.Context, home string, show func(string), refresh bool) (string, error)

// Each login has its own private app-server profile. Only use the stdio
// account protocol. Never inherit a machine login, read auth files or run turns.
func codex(ctx context.Context, home string, show func(string), refresh bool) (string, error) {
	home, err := filepath.Abs(home)
	if err != nil {
		return "", errLogin
	}
	// A replaced profile must stay deleted even if its watcher was renewing.
	if err := os.Mkdir(filepath.Join(home, "tmp"), 0700); err != nil && !os.IsExist(err) {
		return "", errLogin
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, "codex-app-server", "--listen", "stdio://",
		"-c", "analytics.enabled=false", "-c", `cli_auth_credentials_store="file"`)
	cmd.Dir = home
	cmd.Env = []string{"HOME=" + home, "CODEX_HOME=" + home, "TMPDIR=" + filepath.Join(home, "tmp"), "RUST_LOG=off", "PATH=/usr/local/bin:/usr/bin:/bin"}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return "", errLogin
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return "", errLogin
	}
	defer func() {
		stdin.Close()
		timer := time.AfterFunc(2*time.Second, cancel)
		defer timer.Stop()
		cmd.Wait()
	}()
	return accountRPC(stdin, stdout, show, refresh)
}

// A non-nil show starts a fresh, user-approved device login. At startup
// and renewal, request a short-lived bearer only for that saved profile.
func accountRPC(in io.Writer, out io.Reader, show func(string), refresh bool) (string, error) {
	enc := json.NewEncoder(in)
	dec := json.NewDecoder(io.LimitReader(out, 4<<20))
	send := func(id int, method string, params any) error {
		request := map[string]any{"method": method, "params": params}
		if id != 0 {
			request["id"] = id
		}
		return enc.Encode(request)
	}
	type result struct {
		Type, LoginID, UserCode, VerificationURL, AuthMethod, AuthToken string
		Success                                                         bool
	}
	read := func(id int) (result, error) {
		for {
			var msg struct {
				ID             *int
				Method         string
				Result, Params result
				Error          json.RawMessage
			}
			if dec.Decode(&msg) != nil || len(msg.Error) > 0 {
				return result{}, errLogin
			}
			if id == 0 && msg.Method == "account/login/completed" && msg.ID == nil {
				return msg.Params, nil
			}
			if msg.ID != nil && *msg.ID == id && msg.Method == "" {
				return msg.Result, nil
			}
		}
	}
	client := map[string]any{"clientInfo": map[string]string{"name": "even_dot", "title": "even-dot", "version": "1.0.0"}}
	if send(1, "initialize", client) != nil {
		return "", errLogin
	}
	if _, err := read(1); err != nil || send(0, "initialized", struct{}{}) != nil {
		return "", errLogin
	}
	if show != nil {
		if send(2, "account/login/start", map[string]string{"type": "chatgptDeviceCode"}) != nil {
			return "", errLogin
		}
		start, err := read(2)
		if err != nil || start.Type != "chatgptDeviceCode" || start.VerificationURL != deviceURL || start.LoginID == "" || !deviceCode.MatchString(start.UserCode) {
			return "", errLogin
		}
		show(start.UserCode)
		done, err := read(0)
		if err != nil || done.LoginID != start.LoginID || !done.Success {
			return "", errLogin
		}
	}
	if send(3, "getAuthStatus", map[string]bool{"includeToken": true, "refreshToken": refresh}) != nil {
		return "", errLogin
	}
	auth, err := read(3)
	if err != nil || auth.AuthMethod != "chatgpt" || auth.AuthToken == "" {
		return "", errLogin
	}
	return auth.AuthToken, nil
}

// The pinned client handles expiry, 401s, serialization and identity checks
// but only exposes web-session renewal. Adapt that one request locally. No
// cookie or session endpoint request can leave this transport.
type deviceTransport struct {
	base  http.RoundTripper
	home  string
	token tokenSource
}

const managedSession = "managed-by-app-server"

func (t deviceTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Method == "GET" && r.URL.Host == "chatgpt.com" && r.URL.Path == "/api/auth/session" {
		token, err := t.token(r.Context(), t.home, nil, true)
		if err != nil {
			return nil, errLogin
		}
		body, _ := json.Marshal(map[string]string{"accessToken": token, "sessionToken": managedSession})
		return &http.Response{StatusCode: 200, Request: r, Body: io.NopCloser(bytes.NewReader(body))}, nil
	}
	if r.Header.Get("Cookie") != "" {
		return nil, errLogin
	}
	return t.base.RoundTrip(r)
}

func openDevice(ctx context.Context, dir string, cfg config, token tokenSource, base http.RoundTripper, show func(string)) (*dot, error) {
	home := filepath.Join(dir, cfg.LoginDir)
	info, err := os.Lstat(home)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
		return nil, errLogin
	}
	if show == nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 45*time.Second)
		defer cancel()
	}
	access, err := token(ctx, home, show, false)
	if err != nil {
		return nil, errLogin
	}
	cfg.Credentials = chatgpt.Credentials{AccessToken: access, SessionToken: managedSession}
	d, err := connect(ctx, cfg, dir, deviceTransport{base, home, token})
	if err != nil {
		return nil, err
	}
	if cfg.Binding != "" && cfg.Binding != d.binding() {
		return nil, errRoom
	}
	return d, nil
}
