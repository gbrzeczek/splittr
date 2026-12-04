-- +goose Up
-- Phase 2: groups, members (including placeholder "ghost" members), invites,
-- guest links, the audit log and the sync log. Timestamps are unix ms.
-- Synced entities carry version / updated_at / deleted_at and use
-- client-generated UUIDv7 ids.

CREATE TABLE groups (
    id                            TEXT PRIMARY KEY,
    name                          TEXT NOT NULL,
    kind                          TEXT NOT NULL CHECK (kind IN ('trip', 'household', 'other')),
    photo_path                    TEXT,              -- relative to SPLITTR_MEDIA_DIR; served only via authorized endpoints
    default_currency              TEXT NOT NULL,
    trip_start_date               TEXT,              -- YYYY-MM-DD, trips only
    trip_end_date                 TEXT,
    default_split_member_ids_json TEXT NOT NULL DEFAULT '[]', -- [] = all active members
    guest_token_hash              BLOB UNIQUE,       -- SHA-256 of the guest view token; NULL = no guest link
    guest_shared_by               TEXT REFERENCES users (id),
    created_by                    TEXT NOT NULL REFERENCES users (id),
    created_at                    INTEGER NOT NULL,
    version                       INTEGER NOT NULL,
    updated_at                    INTEGER NOT NULL,
    deleted_at                    INTEGER
) STRICT;

CREATE TABLE group_members (
    id                    TEXT PRIMARY KEY,
    group_id              TEXT NOT NULL REFERENCES groups (id),
    user_id               TEXT REFERENCES users (id),  -- NULL = placeholder ("ghost") member
    display_name          TEXT NOT NULL,
    role                  TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    personal_budget_minor INTEGER,                     -- private to user_id (Phase 4)
    joined_at             INTEGER NOT NULL,
    left_at               INTEGER,                     -- soft-leave
    version               INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    deleted_at            INTEGER
) STRICT;
CREATE INDEX group_members_group ON group_members (group_id);
-- One member row per account per group; leaving and re-joining reuses it.
CREATE UNIQUE INDEX group_members_user ON group_members (group_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX group_members_by_user ON group_members (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE group_invites (
    id              TEXT PRIMARY KEY,
    group_id        TEXT NOT NULL REFERENCES groups (id),
    token_hash      BLOB NOT NULL UNIQUE,              -- SHA-256 of the link token
    email           TEXT,                              -- set for email invites
    claim_member_id TEXT REFERENCES group_members (id), -- placeholder this invite is meant for
    max_uses        INTEGER,                           -- NULL = unlimited (shareable link)
    uses            INTEGER NOT NULL DEFAULT 0,
    created_by      TEXT NOT NULL REFERENCES users (id),
    created_at      INTEGER NOT NULL,
    expires_at      INTEGER NOT NULL,
    accepted_by     TEXT REFERENCES users (id),        -- most recent acceptance
    accepted_at     INTEGER,
    revoked_at      INTEGER
) STRICT;
CREATE INDEX group_invites_group ON group_invites (group_id);

-- Immutable history of every mutation, with full before/after snapshots so
-- overwritten (last-write-wins) edits are never lost.
CREATE TABLE audit_events (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id      TEXT NOT NULL REFERENCES groups (id),
    entity_type   TEXT NOT NULL,
    entity_id     TEXT NOT NULL,
    action        TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore')),
    actor_user_id TEXT REFERENCES users (id),
    before_json   TEXT,
    after_json    TEXT,
    created_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX audit_events_group ON audit_events (group_id, seq);
CREATE INDEX audit_events_entity ON audit_events (entity_id, seq);

-- Change feed for delta pulls. mutation_id is set for client pushes (the
-- idempotency key) and NULL for server-originated changes (joins, photos).
CREATE TABLE sync_log (
    seq           INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id      TEXT NOT NULL REFERENCES groups (id),
    entity_type   TEXT NOT NULL,
    entity_id     TEXT NOT NULL,
    mutation_id   TEXT UNIQUE,
    actor_user_id TEXT REFERENCES users (id),
    created_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX sync_log_group ON sync_log (group_id, seq);

-- +goose Down
DROP TABLE sync_log;
DROP TABLE audit_events;
DROP TABLE group_invites;
DROP TABLE group_members;
DROP TABLE groups;
