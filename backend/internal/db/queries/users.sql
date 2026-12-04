-- name: CreateUser :exec
INSERT INTO users (id, username, email, password_hash, name, default_currency, webauthn_handle, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);

-- name: GetUser :one
SELECT * FROM users WHERE id = ?;

-- name: GetUserByUsername :one
SELECT * FROM users WHERE username = ?;

-- name: GetUserByEmail :one
SELECT * FROM users WHERE email = ?;

-- name: GetUserByWebAuthnHandle :one
SELECT * FROM users WHERE webauthn_handle = ?;

-- name: UsernameExists :one
SELECT EXISTS (SELECT 1 FROM users WHERE username = ?);

-- name: EmailExists :one
SELECT EXISTS (SELECT 1 FROM users WHERE email = ?);

-- name: UsersExist :one
SELECT EXISTS (SELECT 1 FROM users);

-- name: UpdateUserProfile :exec
UPDATE users SET name = ?, default_currency = ?, updated_at = ? WHERE id = ?;

-- name: UpdateUserPassword :exec
UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?;
