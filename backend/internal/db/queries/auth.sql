-- name: GetLoginThrottle :one
SELECT * FROM login_throttles WHERE key = ?;

-- name: UpsertLoginThrottle :exec
INSERT INTO login_throttles (key, failed_count, locked_until, updated_at)
VALUES (?, ?, ?, ?)
ON CONFLICT (key) DO UPDATE SET
    failed_count = excluded.failed_count,
    locked_until = excluded.locked_until,
    updated_at = excluded.updated_at;

-- name: DeleteLoginThrottle :exec
DELETE FROM login_throttles WHERE key = ?;

-- name: DeleteStaleLoginThrottles :exec
DELETE FROM login_throttles WHERE updated_at < ? AND locked_until < ?;

-- name: CreateSession :exec
INSERT INTO sessions (id, token_hash, user_id, user_agent, created_at, last_seen_at, expires_at)
VALUES (?, ?, ?, ?, ?, ?, ?);

-- name: GetSessionByTokenHash :one
SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?;

-- name: TouchSession :exec
UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?;

-- name: DeleteSession :exec
DELETE FROM sessions WHERE id = ?;

-- name: DeleteUserSessions :exec
DELETE FROM sessions WHERE user_id = ?;

-- name: DeleteOtherUserSessions :exec
DELETE FROM sessions WHERE user_id = ? AND id != ?;

-- name: CountUserSessions :one
SELECT COUNT(*) FROM sessions WHERE user_id = ? AND expires_at > ?;

-- name: DeleteExpiredSessions :exec
DELETE FROM sessions WHERE expires_at <= ?;

-- name: CreateMagicLink :exec
INSERT INTO magic_links (id, token_hash, user_id, purpose, created_at, expires_at)
VALUES (?, ?, ?, ?, ?, ?);

-- name: ConsumeMagicLink :one
UPDATE magic_links SET used_at = ?
WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?
RETURNING user_id;

-- name: DeleteExpiredMagicLinks :exec
DELETE FROM magic_links WHERE expires_at <= ?;

-- name: CountRecentMagicLinks :one
SELECT COUNT(*) FROM magic_links WHERE user_id = ? AND created_at > ?;

-- name: HasValidGroupInvite :one
SELECT EXISTS (
    SELECT 1 FROM group_invites i
    JOIN groups g ON g.id = i.group_id
    WHERE i.token_hash = ?
      AND i.revoked_at IS NULL
      AND i.expires_at > ?
      AND (i.max_uses IS NULL OR i.uses < i.max_uses)
      AND g.deleted_at IS NULL
);

-- name: CreateAppInvite :exec
INSERT INTO app_invites (id, token_hash, email, max_uses, created_by, created_at, expires_at)
VALUES (?, ?, ?, ?, ?, ?, ?);

-- name: GetAppInviteByTokenHash :one
SELECT * FROM app_invites WHERE token_hash = ?;

-- name: HasValidAppInvite :one
SELECT EXISTS (
    SELECT 1 FROM app_invites
    WHERE token_hash = ?
      AND revoked_at IS NULL
      AND expires_at > ?
      AND (max_uses IS NULL OR uses < max_uses)
);

-- name: ListActiveAppInvites :many
SELECT * FROM app_invites
WHERE created_by = ? AND revoked_at IS NULL AND expires_at > ? AND (max_uses IS NULL OR uses < max_uses)
ORDER BY created_at DESC;

-- name: RevokeAppInvite :execrows
UPDATE app_invites SET revoked_at = ? WHERE id = ? AND created_by = ? AND revoked_at IS NULL;

-- name: UseAppInvite :execrows
UPDATE app_invites SET uses = uses + 1, accepted_by = ?, accepted_at = ?
WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ? AND (max_uses IS NULL OR uses < max_uses);

-- name: CreatePasskey :exec
INSERT INTO passkeys (id, user_id, credential_id, credential_json, name, created_at)
VALUES (?, ?, ?, ?, ?, ?);

-- name: ListPasskeys :many
SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at;

-- name: GetPasskeyByCredentialID :one
SELECT * FROM passkeys WHERE credential_id = ?;

-- name: UpdatePasskeyUse :exec
UPDATE passkeys SET credential_json = ?, last_used_at = ? WHERE id = ?;

-- name: DeletePasskey :execrows
DELETE FROM passkeys WHERE id = ? AND user_id = ?;

-- name: CreateCeremony :exec
INSERT INTO webauthn_ceremonies (token_hash, user_id, kind, session_json, expires_at)
VALUES (?, ?, ?, ?, ?);

-- name: TakeCeremony :one
DELETE FROM webauthn_ceremonies WHERE token_hash = ? AND kind = ? AND expires_at > ?
RETURNING *;

-- name: DeleteExpiredCeremonies :exec
DELETE FROM webauthn_ceremonies WHERE expires_at <= ?;

-- name: IncrementMailQuota :one
INSERT INTO mail_quota (day, sent) VALUES (?, 1)
ON CONFLICT (day) DO UPDATE SET sent = sent + 1
RETURNING sent;
