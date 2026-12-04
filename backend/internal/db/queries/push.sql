-- name: UpsertPushSubscription :exec
INSERT INTO push_subscriptions (id, user_id, session_id, endpoint, p256dh, auth, created_at, last_used_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (endpoint) DO UPDATE SET
    user_id = excluded.user_id, session_id = excluded.session_id,
    p256dh = excluded.p256dh, auth = excluded.auth, last_used_at = excluded.last_used_at;

-- name: DeletePushSubscription :execrows
DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?;

-- name: DeletePushSubscriptionByID :exec
DELETE FROM push_subscriptions WHERE id = ?;

-- name: TouchPushSubscription :exec
UPDATE push_subscriptions SET last_used_at = ? WHERE id = ?;

-- name: CountPushSubscriptionsForSession :one
SELECT COUNT(*) FROM push_subscriptions WHERE session_id = ? AND endpoint = ?;

-- name: ListPushRecipients :many
-- Subscriptions of active, unmuted registered members of a live group,
-- except the account that made the change.
SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth, gm.id AS member_id
FROM push_subscriptions ps
JOIN group_members gm ON gm.user_id = ps.user_id
JOIN sessions s ON s.id = ps.session_id
LEFT JOIN member_prefs mp ON mp.user_id = gm.user_id AND mp.group_id = gm.group_id
WHERE gm.group_id = ? AND gm.left_at IS NULL AND gm.deleted_at IS NULL AND COALESCE(mp.push_muted, 0) = 0
  AND ps.user_id != ? AND s.expires_at > ?;
