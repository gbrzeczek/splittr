-- +goose Up
-- App-level invites: let existing users invite friends to create an account
-- without adding them to a group first. Tokens are stored as SHA-256 hashes.

CREATE TABLE app_invites (
    id          TEXT PRIMARY KEY,
    token_hash  BLOB NOT NULL UNIQUE,
    email       TEXT,
    max_uses    INTEGER,             -- NULL = multi-use shareable link; 1 = single-use
    uses        INTEGER NOT NULL DEFAULT 0,
    created_by  TEXT NOT NULL REFERENCES users (id),
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    accepted_by TEXT REFERENCES users (id),
    accepted_at INTEGER,
    revoked_at  INTEGER
) STRICT;
CREATE INDEX app_invites_creator ON app_invites (created_by, created_at DESC);

-- +goose Down
DROP TABLE app_invites;
