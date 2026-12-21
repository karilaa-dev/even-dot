package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed login.html
var loginPage []byte

//go:embed login.js
var loginScript []byte

type loginStatus struct {
	Busy      bool   `json:"busy"`
	Code      string `json:"code,omitempty"`
	Error     string `json:"error,omitempty"`
	Connected bool   `json:"connected"`
	Paired    bool   `json:"paired"`
}

type portal struct {
	ctx                     context.Context
	dir, host, proxy, owner string
	token                   tokenSource
	base                    http.RoundTripper

	mu                   sync.RWMutex
	cfg                  config
	active               *dot
	stopWatch, stopLogin context.CancelFunc
	status               loginStatus
}

func service(ctx context.Context, dir string) (http.Handler, error) {
	p := &portal{ctx: ctx, dir: dir, token: codex, base: http.DefaultTransport,
		host: os.Getenv("LOGIN_HOST"), proxy: os.Getenv("LOGIN_PROXY_IP"), owner: os.Getenv("LOGIN_OWNER_SHA256")}
	enabled := p.host != "" || p.proxy != "" || p.owner != ""
	if enabled {
		digest, err := hex.DecodeString(p.owner)
		if err != nil || len(digest) != sha256.Size || net.ParseIP(p.proxy) == nil || p.host == "" || strings.ContainsAny(p.host, "/: \t\r\n") {
			return nil, errors.New("set LOGIN_HOST, LOGIN_PROXY_IP and LOGIN_OWNER_SHA256 together")
		}
		if _, err := os.Lstat(filepath.Join(dir, "config.json")); errors.Is(err, os.ErrNotExist) {
			return p, nil
		}
	}
	cfg, err := load(dir)
	if err != nil {
		return nil, err
	}
	if cfg.LoginDir == "" {
		d, err := connect(ctx, cfg, dir, nil)
		if err != nil {
			return nil, err
		}
		go d.watch(ctx)
		return handler(cfg.TokenHash, d.ask), nil
	}
	p.cfg = cfg
	d, err := openDevice(ctx, dir, cfg, p.token, p.base, nil)
	if err != nil {
		if !enabled {
			return nil, err
		}
		p.status.Error = "Could not reconnect to the saved Dot. Check connectivity or sign in again with the same account."
	} else {
		p.activate(d)
	}
	if !enabled {
		return handler(cfg.TokenHash, d.ask), nil
	}
	return p, nil
}

func (p *portal) activate(d *dot) {
	if p.stopWatch != nil {
		p.stopWatch()
	}
	ctx, cancel := context.WithCancel(p.ctx)
	p.stopWatch = cancel
	p.active = d
	p.status = loginStatus{Connected: true, Paired: len(p.cfg.TokenHash) > 0}
	go d.watch(ctx)
}

// Serve is the only trusted source of the identity header. Match the TCP
// peer directly, never a client-supplied forwarded address.
func (p *portal) allowed(r *http.Request) bool {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	login := r.Header.Get("Tailscale-User-Login")
	sum := sha256.Sum256([]byte(strings.ToLower(login)))
	return err == nil && peer == p.proxy && r.Host == p.host && login != "" &&
		len(r.Header.Values("Tailscale-User-Login")) == 1 && hex.EncodeToString(sum[:]) == p.owner
}

func (p *portal) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/v1/") {
		p.mu.RLock()
		defer p.mu.RUnlock()
		if p.active == nil || len(p.cfg.TokenHash) == 0 {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		handler(p.cfg.TokenHash, p.active.ask).ServeHTTP(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
	if !p.allowed(r) || r.URL.RawQuery != "" {
		http.Error(w, "Use the configured owner's device on the private network.", 403)
		return
	}
	if r.Method == "POST" && (r.Header.Get("Origin") != "https://"+p.host || r.Header.Get("X-Even-Dot") != "1") {
		http.Error(w, "invalid origin", 403)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	switch r.Method + " " + r.URL.Path {
	case "GET /", "GET /login":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(loginPage)
	case "GET /login.js":
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Write(loginScript)
	case "GET /login/status":
		p.mu.RLock()
		status := p.status
		p.mu.RUnlock()
		json.NewEncoder(w).Encode(status)
	case "POST /login/start":
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.status.Busy {
			http.Error(w, "sign-in in progress", 409)
			return
		}
		ctx, cancel := context.WithTimeout(p.ctx, 15*time.Minute)
		p.stopLogin = cancel
		p.status.Busy = true
		p.status.Error = ""
		go p.signIn(ctx, p.cfg)
		w.WriteHeader(202)
	case "POST /login/cancel":
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.stopLogin != nil {
			p.stopLogin()
		}
		w.WriteHeader(204)
	case "POST /login/token":
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.status.Busy || p.active == nil {
			http.Error(w, "sign in first", 409)
			return
		}
		raw := make([]byte, 24)
		rand.Read(raw)
		key := hex.EncodeToString(raw)
		hash := sha256.Sum256([]byte(key))
		cfg := p.cfg
		cfg.TokenHash = hash[:]
		if cfg.save(p.dir) != nil {
			http.Error(w, "cannot save token", 500)
			return
		}
		p.cfg = cfg
		p.status.Paired = true
		json.NewEncoder(w).Encode(map[string]string{"token": key})
	default:
		http.NotFound(w, r)
	}
}

func (p *portal) signIn(ctx context.Context, cfg config) {
	home, err := os.MkdirTemp(p.dir, "login-")
	var d *dot
	if err == nil {
		cfg.LoginDir = filepath.Base(home)
		d, err = openDevice(ctx, p.dir, cfg, p.token, p.base, func(code string) {
			p.mu.Lock()
			defer p.mu.Unlock()
			if ctx.Err() == nil {
				p.status.Code = code
			}
		})
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	defer p.stopLogin()
	p.stopLogin = nil
	p.status.Busy = false
	p.status.Code = ""
	if err == nil && ctx.Err() == nil {
		cfg.Binding = d.binding()
		if cfg.save(p.dir) == nil {
			old := p.cfg.LoginDir
			p.cfg = cfg
			p.activate(d)
			if old != "" {
				os.RemoveAll(filepath.Join(p.dir, old))
			}
			return
		}
		err = errors.New("save failed")
	}
	if home != "" {
		os.RemoveAll(home)
	}
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		p.status.Error = ""
	case errors.Is(err, errLogin), ctx.Err() != nil:
		p.status.Error = errLogin.Error()
	case errors.Is(err, errRoom):
		p.status.Error = "Could not verify the same private Dot and account. Check your primary Dot in ChatGPT."
	default:
		p.status.Error = "Could not verify or save the Dot. Check that you have a primary Dot, network access and writable private storage."
	}
}
