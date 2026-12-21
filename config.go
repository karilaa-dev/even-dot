package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"

	"github.com/beeper/chatgpt-dots/pkg/chatgpt"
	"golang.org/x/sys/unix"
	"golang.org/x/term"
)

type config struct {
	chatgpt.Credentials
	TokenHash []byte `json:"token_sha256"`
	LoginDir  string `json:"login_dir,omitempty"`
	Binding   string `json:"binding,omitempty"`
}

// Keep setup, recovery and the server mutually exclusive, including across containers.
func lockData(dir string) (*os.File, error) {
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
		return nil, errors.New("DATA_DIR must be a private directory (mode 0700)")
	}
	f, err := os.Open(dir)
	if err != nil {
		return nil, errors.New("cannot open DATA_DIR")
	}
	if unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil {
		f.Close()
		return nil, errors.New("cannot lock DATA_DIR; stop other instances first")
	}
	return f, nil
}

func setup(dir string) error {
	read := func(prompt string) (string, error) {
		fmt.Fprint(os.Stderr, prompt)
		value, err := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return "", errors.New("setup needs an interactive terminal")
		}
		return string(value), nil
	}
	access, err := read("ChatGPT access token: ")
	if err != nil {
		return err
	}
	session, err := read("ChatGPT session token: ")
	if err != nil {
		return err
	}
	token, err := read("Unique Even connection token (32–128 letters, digits, - or _): ")
	if err != nil {
		return err
	}
	if !regexp.MustCompile(`^[a-zA-Z0-9_-]{32,128}$`).MatchString(token) || token == access || token == session {
		return errors.New("use a separate random Even connection token of the requested format")
	}
	hash := sha256.Sum256([]byte(token))
	cfg := config{Credentials: chatgpt.Credentials{AccessToken: access, SessionToken: session}, TokenHash: hash[:]}
	return cfg.save(dir)
}

func (c config) valid() bool {
	if c.LoginDir != "" {
		return regexp.MustCompile(`^login-[0-9]+$`).MatchString(c.LoginDir) && c.AccessToken == "" && c.SessionToken == "" &&
			len(c.Binding) == 64 && (len(c.TokenHash) == 0 || len(c.TokenHash) == sha256.Size)
	}
	_, err := c.Identity()
	cookie := http.Cookie{Name: "session", Value: c.SessionToken}
	return err == nil && c.SessionToken != "" && cookie.Valid() == nil && len(c.TokenHash) == sha256.Size
}

func load(dir string) (config, error) {
	path := filepath.Join(dir, "config.json")
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
		return config{}, errors.New("need a private config.json (mode 0600); run setup")
	}
	var cfg config
	data, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(data, &cfg) != nil || !cfg.valid() {
		return config{}, errors.New("invalid config.json; run setup")
	}
	return cfg, nil
}

// Renewal must replace both credentials together or leave the old pair intact.
func (c config) save(dir string) error {
	if !c.valid() {
		return errors.New("invalid ChatGPT credentials")
	}
	f, err := os.CreateTemp(dir, ".config-*")
	if err != nil {
		return errors.New("cannot create private config in DATA_DIR")
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(c)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err != nil || closeErr != nil || os.Rename(f.Name(), filepath.Join(dir, "config.json")) != nil {
		return errors.New("cannot save private config in DATA_DIR")
	}
	return nil
}
