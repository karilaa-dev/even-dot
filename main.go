package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	dir := os.Getenv("DATA_DIR")
	if dir == "" {
		dir = "/data"
	}
	lock, err := lockData(dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	pending := filepath.Join(dir, "pending")
	if len(os.Args) != 1 {
		if len(os.Args) == 2 {
			switch os.Args[1] {
			case "setup":
				return setup(dir)
			case "resume":
				if os.Remove(pending) != nil {
					return errors.New("cannot clear pending marker; check that a send is pending")
				}
				return nil
			}
		}
		return errors.New("usage: even-dot [setup|resume]")
	}
	port := 8080
	if value := os.Getenv("PORT"); value != "" {
		port, err = strconv.Atoi(value)
		if err != nil || port < 1 || port > 65535 {
			return errors.New("PORT must be between 1 and 65535")
		}
	}
	cfg, err := load(dir)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	d, err := connect(ctx, cfg, dir, nil)
	if err != nil {
		return err
	}
	go d.watch(ctx)
	srv := &http.Server{
		Addr: ":" + strconv.Itoa(port), Handler: handler(cfg.TokenHash, d.ask),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: replyTimeout + 15*time.Second, IdleTimeout: time.Minute,
		MaxHeaderBytes: 16 << 10,
	}
	go func() {
		<-ctx.Done()
		srv.Close()
	}()
	log.Printf("listening on port %d", port)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		return errors.New("cannot listen on configured port")
	}
	return nil
}
