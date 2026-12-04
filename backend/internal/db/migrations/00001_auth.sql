-- +goose Up
-- Phase 1: accounts, sessions and sign-in methods. Timestamps are unix ms.

CREATE TABLE users (
    id                TEXT PRIMARY KEY,               -- UUIDv7
    username          TEXT NOT NULL COLLATE NOCASE,   -- stored lower-case
    email             TEXT COLLATE NOCASE,            -- optional, stored lower-case
    password_hash     TEXT,                           -- Argon2id PHC string; NULL = no password
    name              TEXT NOT NULL,
    avatar_path       TEXT,
    default_currency  TEXT NOT NULL DEFAULT 'EUR',
    payment_info_json TEXT NOT NULL DEFAULT '{}',
    webauthn_handle   BLOB NOT NULL,                  -- random 32-byte WebAuthn user handle
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX users_username ON users (username);
CREATE UNIQUE INDEX users_email ON users (email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_webauthn_handle ON users (webauthn_handle);

-- Per-account progressive backoff. Keyed by "u:<user id>" for existing
-- accounts and "i:<normalized identifier>" otherwise, so unknown usernames
-- lock out exactly like real ones (no enumeration through lockouts).
CREATE TABLE login_throttles (
    key          TEXT PRIMARY KEY,
    failed_count INTEGER NOT NULL,
    locked_until INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
    id           TEXT PRIMARY KEY,
    token_hash   BLOB NOT NULL UNIQUE,                -- SHA-256 of the cookie token
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    user_agent   TEXT NOT NULL DEFAULT '',
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expires ON sessions (expires_at);

-- Single-use email tokens for magic-link sign-in and password reset.
CREATE TABLE magic_links (
    id         TEXT PRIMARY KEY,
    token_hash BLOB NOT NULL UNIQUE,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL CHECK (purpose IN ('login', 'reset')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER
) STRICT;
CREATE INDEX magic_links_expires ON magic_links (expires_at);

CREATE TABLE passkeys (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    credential_id   BLOB NOT NULL UNIQUE,
    credential_json TEXT NOT NULL,                    -- go-webauthn Credential
    name            TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    last_used_at    INTEGER
) STRICT;
CREATE INDEX passkeys_user ON passkeys (user_id);

-- Pending WebAuthn ceremonies (challenge state), referenced by a short-lived
-- cookie holding a random token; only its hash is stored.
CREATE TABLE webauthn_ceremonies (
    token_hash   BLOB PRIMARY KEY,
    user_id      TEXT REFERENCES users (id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('register', 'login')),
    session_json TEXT NOT NULL,
    expires_at   INTEGER NOT NULL
) STRICT;

-- Outgoing email count per UTC day, guarded by MAIL_DAILY_LIMIT.
CREATE TABLE mail_quota (
    day  TEXT PRIMARY KEY,                            -- YYYY-MM-DD (UTC)
    sent INTEGER NOT NULL
) STRICT;

-- +goose Down
DROP TABLE mail_quota;
DROP TABLE webauthn_ceremonies;
DROP TABLE passkeys;
DROP TABLE magic_links;
DROP TABLE sessions;
DROP TABLE login_throttles;
DROP TABLE users;
