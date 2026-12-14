// Package config reads Splittr's runtime configuration from the environment.
package config

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// Registration modes for SPLITTR_REGISTRATION_MODE.
const (
	// RegistrationInviteOnly requires an active group invite token once at
	// least one account exists (the first account bootstraps an empty DB).
	RegistrationInviteOnly = "invite_only"
	// RegistrationOpen allows anyone to create an account without an invite.
	RegistrationOpen = "open"
	// RegistrationClosed disables new account creation altogether.
	RegistrationClosed = "closed"
)

// Config is the server configuration. See .env.example for documentation.
type Config struct {
	Addr             string   // listen address, e.g. ":8080"
	BaseURL          *url.URL // public origin, used for links, cookies, WebAuthn and Origin checks
	DBPath           string
	MediaDir         string
	ClientIPHeader   string // e.g. "CF-Connecting-IP"; empty = use the TCP peer address
	WebDir           string // serve the SPA from this directory instead of the embedded build
	FXURL            string // Frankfurter API base URL; "" disables the FX fetcher
	RegistrationMode string // "invite_only" (default) | "open" | "closed"

	ResendAPIKey   string
	MailFrom       string
	MailDailyLimit int

	// Web Push (VAPID). Push is off unless both keys are set.
	VAPIDPublicKey  string
	VAPIDPrivateKey string
	VAPIDSubject    string // mailto: address or https URL; defaults to BaseURL

	// Receipt OCR (on-demand native CLI subprocess). Off when OCRBin is empty.
	OCRBin      string        // path to ocrs or RapidOcrOnnx binary
	OCREngine   string        // "auto" | "ocrs" | "rapidocr"
	OCRModelDir string        // directory containing pre-baked OCR models
	OCRTimeout  time.Duration // per-scan timeout (5s..120s, default 20s)
}

// CookieSecure reports whether cookies must carry the Secure attribute.
func (c Config) CookieSecure() bool { return c.BaseURL.Scheme == "https" }

// Origin returns the scheme://host[:port] of BaseURL.
func (c Config) Origin() string { return c.BaseURL.Scheme + "://" + c.BaseURL.Host }

// MailEnabled reports whether real email can be sent through Resend.
func (c Config) MailEnabled() bool { return c.ResendAPIKey != "" && c.MailFrom != "" }

// FromEnv loads the configuration from environment variables.
func FromEnv() (Config, error) { return Load(os.Getenv) }

// Load builds a Config using getenv for lookups.
func Load(getenv func(string) string) (Config, error) {
	get := func(k, def string) string {
		if v := strings.TrimSpace(getenv(k)); v != "" {
			return v
		}
		return def
	}
	c := Config{
		Addr:             get("SPLITTR_ADDR", ":8080"),
		DBPath:           get("SPLITTR_DB_PATH", "data/db/splittr.db"),
		MediaDir:         get("SPLITTR_MEDIA_DIR", "data/media"),
		ClientIPHeader:   get("SPLITTR_CLIENT_IP_HEADER", ""),
		WebDir:           get("SPLITTR_WEB_DIR", ""),
		FXURL:            get("SPLITTR_FX_URL", "https://api.frankfurter.dev/v1"),
		RegistrationMode: strings.ToLower(get("SPLITTR_REGISTRATION_MODE", RegistrationInviteOnly)),
		ResendAPIKey:     get("RESEND_API_KEY", ""),
		MailFrom:         get("MAIL_FROM", ""),
		VAPIDPublicKey:   get("VAPID_PUBLIC_KEY", ""),
		VAPIDPrivateKey:  get("VAPID_PRIVATE_KEY", ""),
		VAPIDSubject:     get("VAPID_SUBJECT", ""),
		OCRBin:           get("SPLITTR_OCR_BIN", ""),
		OCREngine:        get("SPLITTR_OCR_ENGINE", "auto"),
		OCRModelDir:      get("SPLITTR_OCR_MODEL_DIR", ""),
	}
	switch c.RegistrationMode {
	case RegistrationInviteOnly, RegistrationOpen, RegistrationClosed:
	default:
		return Config{}, fmt.Errorf("SPLITTR_REGISTRATION_MODE must be invite_only, open, or closed, got %q", c.RegistrationMode)
	}
	ocrTimeoutSec, err := strconv.Atoi(get("SPLITTR_OCR_TIMEOUT_SECONDS", "20"))
	if err != nil || ocrTimeoutSec < 5 || ocrTimeoutSec > 120 {
		return Config{}, fmt.Errorf("SPLITTR_OCR_TIMEOUT_SECONDS must be an integer between 5 and 120")
	}
	c.OCRTimeout = time.Duration(ocrTimeoutSec) * time.Second
	raw := get("SPLITTR_BASE_URL", "http://localhost:5173")
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || (u.Path != "" && u.Path != "/") {
		return Config{}, fmt.Errorf("SPLITTR_BASE_URL must be an origin like https://splittr.example.com, got %q", raw)
	}
	u.Path = ""
	c.BaseURL = u
	if c.FXURL == "off" {
		c.FXURL = ""
	}

	if (c.VAPIDPublicKey == "") != (c.VAPIDPrivateKey == "") {
		return Config{}, fmt.Errorf("set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither")
	}
	if c.VAPIDSubject == "" {
		c.VAPIDSubject = c.Origin()
	}

	limit, err := strconv.Atoi(get("MAIL_DAILY_LIMIT", "90"))
	if err != nil || limit < 0 {
		return Config{}, fmt.Errorf("MAIL_DAILY_LIMIT must be a non-negative integer")
	}
	c.MailDailyLimit = limit
	return c, nil
}
