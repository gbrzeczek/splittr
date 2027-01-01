// Command splittr runs the Splittr server: the JSON API plus the embedded PWA.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gbrzeczek/splittr/backend/internal/api"
	"github.com/gbrzeczek/splittr/backend/internal/auth"
	"github.com/gbrzeczek/splittr/backend/internal/config"
	"github.com/gbrzeczek/splittr/backend/internal/db"
	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
	"github.com/gbrzeczek/splittr/backend/internal/fx"
	"github.com/gbrzeczek/splittr/backend/internal/groups"
	"github.com/gbrzeczek/splittr/backend/internal/mail"
	"github.com/gbrzeczek/splittr/backend/internal/ocr"
	"github.com/gbrzeczek/splittr/backend/internal/push"
	"github.com/gbrzeczek/splittr/backend/internal/storage"
	"github.com/gbrzeczek/splittr/backend/internal/telemetry"
	"github.com/gbrzeczek/splittr/backend/internal/web"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "vapid-keys":
			// Prints a new VAPID key pair for VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.
			pub, priv, err := push.GenerateKeys()
			if err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			fmt.Printf("VAPID_PUBLIC_KEY=%s\nVAPID_PRIVATE_KEY=%s\n", pub, priv)
			return
		case "healthcheck":
			// Lightweight HTTP probe for container HEALTHCHECK (no curl/wget needed).
			if err := healthcheck(); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		}
	}
	log, stop, err := telemetry.Start(context.Background(), slog.NewJSONHandler(os.Stdout, nil))
	if err != nil {
		fmt.Fprintln(os.Stderr, "telemetry:", err)
		os.Exit(1)
	}
	err = run(log)
	if err != nil {
		log.Error("fatal", "err", err)
	}
	// An unreachable Collector is no reason to fail.
	_ = stop(context.Background())
	if err != nil {
		os.Exit(1)
	}
}

func healthcheck() error {
	addr := os.Getenv("SPLITTR_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	client := &http.Client{Timeout: 4 * time.Second}
	resp, err := client.Get("http://" + net.JoinHostPort(host, port) + "/api/health")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthcheck status %d", resp.StatusCode)
	}
	return nil
}

func run(log *slog.Logger) error {
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	sqlDB, err := db.Open(ctx, cfg.DBPath)
	if err != nil {
		return err
	}
	defer sqlDB.Close()

	mailer := mail.New(dbq.New(sqlDB), cfg.ResendAPIKey, cfg.MailFrom, cfg.MailDailyLimit, log)
	if !cfg.MailEnabled() {
		log.Warn("RESEND_API_KEY or MAIL_FROM not set: emails are printed to stdout instead of sent")
	}
	authSvc, err := auth.NewService(sqlDB, cfg, mailer, log)
	if err != nil {
		return err
	}

	groupSvc := groups.NewService(sqlDB, cfg, mailer, storage.New(cfg.MediaDir), log)

	var webHandler http.Handler
	switch fsys, ok := web.Embedded(); {
	case cfg.WebDir != "":
		webHandler = web.Handler(os.DirFS(cfg.WebDir))
	case ok:
		webHandler = web.Handler(fsys)
	default:
		webHandler = web.Placeholder()
	}

	pusher := push.New(sqlDB, push.Config{PublicKey: cfg.VAPIDPublicKey, PrivateKey: cfg.VAPIDPrivateKey, Subject: cfg.VAPIDSubject}, log)
	if pusher.Enabled() {
		go pusher.Run(ctx)
	} else {
		log.Warn("VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY not set: Web Push notifications are off")
	}

	scanner := ocr.New(ocr.Config{
		Bin:      cfg.OCRBin,
		Engine:   cfg.OCREngine,
		ModelDir: cfg.OCRModelDir,
		Timeout:  cfg.OCRTimeout,
	}, log)
	if !scanner.Enabled() {
		log.Warn("SPLITTR_OCR_BIN not set: receipt scanning is off")
	}

	handler := api.New(cfg, authSvc, groupSvc, pusher, log, webHandler)
	handler.SetOCR(scanner)
	handler.SetHealthPing(sqlDB.PingContext)
	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		// No WriteTimeout: the SSE stream (/api/events) holds responses open.
	}
	srv.RegisterOnShutdown(handler.CloseStreams)

	if cfg.FXURL != "" {
		go fx.NewFetcher(sqlDB, cfg.FXURL, log).Run(ctx)
	} else {
		log.Warn("SPLITTR_FX_URL=off: exchange rates are not fetched; members enter rates by hand")
	}

	// Hourly housekeeping: expired auth rows and due recurring expenses.
	go func() {
		if err := groupSvc.RunRecurring(ctx); err != nil {
			log.Warn("recurring expenses failed", "err", err)
		}
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if err := authSvc.Cleanup(ctx); err != nil {
					log.Warn("cleanup failed", "err", err)
				}
				if err := groupSvc.RunRecurring(ctx); err != nil {
					log.Warn("recurring expenses failed", "err", err)
				}
			}
		}
	}()

	errc := make(chan error, 1)
	go func() {
		log.Info("listening", "addr", cfg.Addr, "base_url", cfg.Origin())
		errc <- srv.ListenAndServe()
	}()
	select {
	case err := <-errc:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
	}
	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return srv.Shutdown(shutdownCtx)
}
