package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"uuid"

	"github.com/beeper/chatgpt-dots/pkg/chatgpt"
)

const replyTimeout = 45 * time.Second

var (
	errPending = errors.New("another request is active or unresolved")
	errRoom    = errors.New("could not verify the one-to-one Dot room")
	errUnknown = errors.New("delivery or reply uncertain; check ChatGPT before resuming")
)

type dot struct {
	client       *chatgpt.Client
	room         string
	self, sender string
	wake         chan struct{}
	pending      string
}

func (d *dot) binding() string {
	id := d.client.Identity
	digest := sha256.Sum256([]byte(strings.Join([]string{id.Account, id.User, d.room, d.self, d.sender}, "\x00")))
	return hex.EncodeToString(digest[:])
}

func connect(ctx context.Context, cfg config, dir string, transport http.RoundTripper) (*dot, error) {
	client, err := chatgpt.New(cfg.Credentials, transport)
	if err != nil {
		return nil, errors.New("invalid ChatGPT credentials; run setup")
	}
	if cfg.LoginDir == "" {
		client.PersistCredentials = func(creds chatgpt.Credentials) error {
			return (config{Credentials: creds, TokenHash: cfg.TokenHash}).save(dir)
		}
	}
	profiles, err := client.Discover(ctx)
	if err != nil || len(profiles) != 1 {
		return nil, errors.New("cannot discover primary Dot; check connection, credentials and Dot selection")
	}
	profile := profiles[0]
	room, err := client.Verify(ctx, profile)
	if err != nil || len(room.Members) != 2 {
		return nil, errRoom
	}
	d := &dot{client: client, room: room.ID, wake: make(chan struct{}, 1), pending: filepath.Join(dir, "pending")}
	for _, m := range room.Members {
		switch {
		case m.Aeon == "" && client.Identity.IsSelf(m.ID):
			d.self = m.ID
		case m.Aeon == profile.ID && !client.Identity.IsSelf(m.ID):
			d.sender = m.ID
		}
	}
	if d.self == "" || d.sender == "" {
		return nil, errRoom
	}
	return d, nil
}

// Signals are hints only. Read the authoritative messages even after a reconnect.
func (d *dot) watch(ctx context.Context) {
	delay := time.Second
	for ctx.Err() == nil {
		start := time.Now()
		d.client.StreamSignals(ctx, func(s chatgpt.Signal) error {
			if s.Type == "resync" || (s.Payload.Room == d.room &&
				(s.Type == "calpico-message-add" || s.Type == "calpico-message-update")) {
				select {
				case d.wake <- struct{}{}:
				default:
				}
			}
			return nil
		})
		if ctx.Err() != nil {
			return
		}
		log.Print("signal stream disconnected; reconnecting")
		if time.Since(start) >= time.Minute {
			delay = time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
			delay = min(2*delay, time.Minute)
		}
	}
}

func (d *dot) ask(ctx context.Context, text string) (string, error) {
	// Reserve the turn before sending. On uncertain delivery the empty
	// directory continues to block new sends, even after a restart.
	if err := os.Mkdir(d.pending, 0700); err != nil {
		if errors.Is(err, os.ErrExist) {
			return "", errPending
		}
		return "", errors.New("cannot reserve send")
	}
	if err := ctx.Err(); err != nil {
		os.Remove(d.pending)
		return "", err
	}

	// Once the POST starts, finish the turn even if the phone disconnects.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), replyTimeout)
	defer cancel()
	sent, err := d.client.Send(ctx, d.room, text, uuid.NewV4().String(), nil, "")
	if err == nil && sent.Sender == d.self && !sent.Created.IsZero() {
		reply, err := d.wait(ctx, sent)
		if err == nil && ctx.Err() == nil && os.Remove(d.pending) == nil {
			return reply, nil
		}
	}
	log.Print(errUnknown)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	return "", errUnknown
}

func (d *dot) wait(ctx context.Context, sent *chatgpt.Message) (string, error) {
	// Always start at the send acknowledgement, including on missed signals.
	// Re-reading the small window also catches text filled in by a later edit.
	for ctx.Err() == nil {
		select {
		case <-d.wake:
		default:
		}
		reply, err := d.read(ctx, sent)
		if err == nil && reply != "" {
			return reply, nil
		}
		if err != nil && !errors.Is(err, chatgpt.ErrTransport) {
			return "", err
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-d.wake:
		case <-time.After(1500 * time.Millisecond):
		}
	}
	return "", ctx.Err()
}

func (d *dot) read(ctx context.Context, sent *chatgpt.Message) (string, error) {
	after := sent.ID
	var messages []chatgpt.Message
	for pageNo := 0; ; pageNo++ {
		if pageNo == 4 {
			return "", errUnknown
		}
		page, err := d.client.Messages(ctx, d.room, after)
		if err != nil {
			return "", err
		}
		messages = append(messages, page.Items...)
		if len(page.Items) == 0 || (page.Next == "" && len(page.Items) < 32) {
			break
		}
		after = page.Next
		if after == "" {
			after = slices.MaxFunc(page.Items, byTime).ID
		}
		if after == "" || after == sent.ID {
			return "", errUnknown
		}
	}
	slices.SortStableFunc(messages, byTime)
	var plain string
	otherTurn := false
	for _, m := range messages {
		if m.ID == "" || m.ID == sent.ID || !m.Created.After(sent.Created) || m.Deleted != nil {
			continue
		}
		if m.Sender == d.self {
			otherTurn = true
			continue
		}
		if m.Sender != d.sender || m.Content.Elicitation != nil || strings.TrimSpace(m.Content.Text) == "" {
			continue
		}
		if _, picker := m.OptionPicker(); picker {
			continue
		}
		if (m.ReplyTo != nil && m.ReplyTo.MessageID != sent.ID) ||
			(m.ReplyRootMessageID != "" && m.ReplyRootMessageID != sent.ID) {
			continue
		}
		if m.ReplyTo != nil || m.ReplyRootMessageID == sent.ID {
			return m.Content.Text, nil
		}
		if !otherTurn && plain == "" {
			plain = m.Content.Text
		}
	}
	return plain, nil
}

func byTime(a, b chatgpt.Message) int { return a.Created.Compare(b.Created) }
