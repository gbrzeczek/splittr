-- +goose Up
-- Phase 4: private per-member preferences (personal budget currency, group
-- notification mute) and Web Push subscriptions.

-- The private budget is counted in one currency (the group's when it was
-- set); both columns are only ever shown to the member's own account.
ALTER TABLE group_members ADD COLUMN personal_budget_currency TEXT;
-- Per-group mute for Web Push, private to the member's own account.
ALTER TABLE group_members ADD COLUMN push_muted INTEGER NOT NULL DEFAULT 0;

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
ALTER TABLE group_members DROP COLUMN push_muted;
ALTER TABLE group_members DROP COLUMN personal_budget_currency;
