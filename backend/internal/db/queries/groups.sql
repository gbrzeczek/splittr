-- Groups --------------------------------------------------------------------

-- name: CreateGroup :exec
INSERT INTO groups (id, name, kind, default_currency, trip_start_date, trip_end_date,
                    default_split_member_ids_json, created_by, created_at, version, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?);

-- name: GetGroup :one
SELECT * FROM groups WHERE id = ?;

-- name: GroupExists :one
SELECT EXISTS (SELECT 1 FROM groups WHERE id = ?);

-- name: UpdateGroup :exec
UPDATE groups SET
    name = ?, kind = ?, default_currency = ?, trip_start_date = ?, trip_end_date = ?,
    default_split_member_ids_json = ?, version = version + 1, updated_at = ?
WHERE id = ?;

-- name: SetGroupDeleted :exec
UPDATE groups SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: SetGroupPhoto :exec
UPDATE groups SET photo_path = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: SetGroupGuestToken :exec
UPDATE groups SET guest_token_hash = ?, guest_shared_by = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: GetGroupByGuestTokenHash :one
SELECT * FROM groups WHERE guest_token_hash = ? AND deleted_at IS NULL;

-- name: ListGroupsForUser :many
-- Groups the user is an active member of (deleted groups included, so
-- clients learn about deletions).
SELECT g.* FROM groups g
JOIN group_members m ON m.group_id = g.id
WHERE m.user_id = ? AND m.left_at IS NULL AND m.deleted_at IS NULL
ORDER BY g.id;

-- Members -------------------------------------------------------------------

-- name: CreateMember :exec
INSERT INTO group_members (id, group_id, user_id, display_name, role, joined_at, version, updated_at)
VALUES (?, ?, ?, ?, ?, ?, 1, ?);

-- name: GetMember :one
SELECT * FROM group_members WHERE id = ?;

-- name: MemberExists :one
SELECT EXISTS (SELECT 1 FROM group_members WHERE id = ?);

-- name: GetMembershipByUser :one
SELECT * FROM group_members WHERE group_id = ? AND user_id = ?;

-- name: ListMembers :many
SELECT * FROM group_members WHERE group_id = ? ORDER BY joined_at, id;

-- name: ListActiveMemberUserIDs :many
SELECT user_id FROM group_members
WHERE group_id = ? AND user_id IS NOT NULL AND left_at IS NULL AND deleted_at IS NULL;

-- name: UpdateMemberName :exec
UPDATE group_members SET display_name = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: SetMemberLeft :exec
UPDATE group_members SET left_at = ?, role = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: SetMemberRole :exec
UPDATE group_members SET role = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: SetMemberDeleted :exec
UPDATE group_members SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: ClaimGhostMember :execrows
UPDATE group_members SET user_id = ?, display_name = ?, version = version + 1, updated_at = ?
WHERE id = ? AND group_id = ? AND user_id IS NULL AND deleted_at IS NULL;

-- name: RejoinMember :exec
UPDATE group_members SET left_at = NULL, display_name = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: CountOwners :one
SELECT COUNT(*) FROM group_members
WHERE group_id = ? AND role = 'owner' AND user_id IS NOT NULL AND left_at IS NULL AND deleted_at IS NULL;

-- name: OldestActiveRegisteredMember :one
SELECT * FROM group_members
WHERE group_id = ? AND user_id IS NOT NULL AND left_at IS NULL AND deleted_at IS NULL AND id != ?
ORDER BY joined_at, id LIMIT 1;

-- name: ShareLiveGroup :one
SELECT EXISTS (
    SELECT 1
    FROM group_members m1
    JOIN group_members m2 ON m2.group_id = m1.group_id
    JOIN groups g ON g.id = m1.group_id
    WHERE m1.user_id = ? AND m1.left_at IS NULL AND m1.deleted_at IS NULL
      AND m2.user_id = ? AND m2.left_at IS NULL AND m2.deleted_at IS NULL
      AND g.deleted_at IS NULL
);

-- Invites -------------------------------------------------------------------

-- name: CreateInvite :exec
INSERT INTO group_invites (id, group_id, token_hash, email, claim_member_id, max_uses, created_by, created_at, expires_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);

-- name: GetInviteByTokenHash :one
SELECT * FROM group_invites WHERE token_hash = ?;

-- name: ListActiveInvites :many
SELECT * FROM group_invites
WHERE group_id = ? AND revoked_at IS NULL AND expires_at > ? AND (max_uses IS NULL OR uses < max_uses)
ORDER BY created_at DESC;

-- name: RevokeInvite :execrows
UPDATE group_invites SET revoked_at = ? WHERE id = ? AND group_id = ? AND revoked_at IS NULL;

-- name: UseInvite :execrows
UPDATE group_invites SET uses = uses + 1, accepted_by = ?, accepted_at = ?
WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND (max_uses IS NULL OR uses < max_uses);

-- Users (for display names) ------------------------------------------------

-- name: GetUserName :one
SELECT name FROM users WHERE id = ?;

-- Journal: audit log + sync log ---------------------------------------------

-- name: InsertAuditEvent :exec
INSERT INTO audit_events (group_id, entity_type, entity_id, action, actor_user_id, before_json, after_json, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?);

-- name: InsertSyncLog :one
INSERT INTO sync_log (group_id, entity_type, entity_id, mutation_id, actor_user_id, created_at, user_id)
VALUES (?, ?, ?, ?, ?, ?, ?)
RETURNING seq;

-- name: GetSyncLogByMutation :one
SELECT * FROM sync_log WHERE mutation_id = ?;

-- name: LastAuditActor :one
SELECT actor_user_id FROM audit_events WHERE entity_id = ? ORDER BY seq DESC LIMIT 1;

-- name: ListAuditEvents :many
SELECT * FROM audit_events WHERE entity_id = ? ORDER BY seq;

-- name: MaxSyncSeq :one
SELECT CAST(COALESCE(MAX(seq), 0) AS INTEGER) FROM sync_log;

-- name: ListChangesSince :many
-- Latest change per entity in the given groups after a sequence number.
SELECT entity_type, entity_id, group_id, CAST(MAX(seq) AS INTEGER) AS seq FROM sync_log
-- (Positional parameters only: sqlc numbers named ones, which clashes with
-- the expanded slice.)
-- Private rows (user_id set) are only for that account.
WHERE seq > ? AND seq <= ? AND (user_id IS NULL OR user_id = ?) AND group_id IN (sqlc.slice('group_ids'))
GROUP BY entity_type, entity_id, group_id
ORDER BY 4
LIMIT ?;

-- name: LastMembershipSeq :one
-- Latest change to one member row; a change after `since` means the user
-- (re)joined or was otherwise updated, and the client gets a full snapshot.
SELECT CAST(COALESCE(MAX(seq), 0) AS INTEGER) FROM sync_log
WHERE entity_type = 'group_member' AND entity_id = ?;

-- name: GetMemberPrefs :one
SELECT * FROM member_prefs WHERE user_id = ? AND group_id = ?;

-- name: UpsertMemberPrefs :exec
INSERT INTO member_prefs (user_id, group_id, personal_budget_minor, personal_budget_currency, push_muted, version, updated_at)
VALUES (?, ?, ?, ?, ?, 1, ?)
ON CONFLICT (user_id, group_id) DO UPDATE SET
    personal_budget_minor = excluded.personal_budget_minor,
    personal_budget_currency = excluded.personal_budget_currency,
    push_muted = excluded.push_muted,
    version = member_prefs.version + 1,
    updated_at = excluded.updated_at;
