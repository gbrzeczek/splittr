-- +goose Up
-- Phase 4: private per-account group preferences (personal budget, group
-- notification mute) and Web Push subscriptions.

-- One row per account per group, never shown to anyone else. Kept apart
-- from group_members so other members' devices never see that it changed.
CREATE TABLE member_prefs (
    user_id                  TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    group_id                 TEXT NOT NULL REFERENCES groups (id),
    personal_budget_minor    INTEGER,          -- NULL = no budget
    personal_budget_currency TEXT,             -- the currency it counts in
    push_muted               INTEGER NOT NULL DEFAULT 0,
    version                  INTEGER NOT NULL,
    updated_at               INTEGER NOT NULL,
    PRIMARY KEY (user_id, group_id)
) STRICT, WITHOUT ROWID;

-- The budget column reserved on group_members in Phase 2 moves there.
ALTER TABLE group_members DROP COLUMN personal_budget_minor;

-- Changes only one account may see (its member_prefs): delta pulls and live
-- nudges of everyone else skip these rows.
ALTER TABLE sync_log ADD COLUMN user_id TEXT REFERENCES users (id);

-- One row per device (browser push endpoint). Tied to the session that
-- registered it, so signing out, session rotation or expiry stops pushes to
-- that device; the client registers again on its next start.
CREATE TABLE push_subscriptions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    session_id   TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    endpoint     TEXT NOT NULL UNIQUE,
    p256dh       TEXT NOT NULL,
    auth         TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
) STRICT;
CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id);
CREATE INDEX push_subscriptions_session ON push_subscriptions (session_id);

-- +goose Down
DROP TABLE push_subscriptions;
ALTER TABLE sync_log DROP COLUMN user_id;
ALTER TABLE group_members ADD COLUMN personal_budget_minor INTEGER;
DROP TABLE member_prefs;
