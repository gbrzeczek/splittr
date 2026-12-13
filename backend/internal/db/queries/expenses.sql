-- Categories ----------------------------------------------------------------

-- name: GetCategory :one
SELECT * FROM categories WHERE id = ?;

-- name: ListGroupCategories :many
SELECT * FROM categories WHERE group_id = ? ORDER BY id;

-- name: CreateCategory :exec
INSERT INTO categories (id, group_id, parent_id, name, icon, color, created_by, version, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?);

-- name: UpdateCategory :exec
UPDATE categories SET parent_id = ?, name = ?, icon = ?, color = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: CategoryHasChildren :one
SELECT EXISTS (SELECT 1 FROM categories WHERE parent_id = ? AND deleted_at IS NULL);

-- name: SetCategoryDeleted :exec
UPDATE categories SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- Expenses ------------------------------------------------------------------

-- name: GetExpense :one
SELECT * FROM expenses WHERE id = ?;

-- name: ExpenseExists :one
SELECT EXISTS (SELECT 1 FROM expenses WHERE id = ?);

-- name: ListGroupExpenses :many
SELECT * FROM expenses WHERE group_id = ? ORDER BY expense_date, id;

-- name: CreateExpense :exec
INSERT INTO expenses (id, group_id, title, notes, category_id, expense_date, original_amount_minor,
                      original_currency, fx_rate_micros, base_currency, base_amount_minor,
                      payer_split_mode, expense_split_mode, recurring_rule_id, created_by,
                      created_at, version, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?);

-- name: UpdateExpense :exec
UPDATE expenses SET
    title = ?, notes = ?, category_id = ?, expense_date = ?, original_amount_minor = ?,
    original_currency = ?, fx_rate_micros = ?, base_currency = ?, base_amount_minor = ?,
    payer_split_mode = ?, expense_split_mode = ?, version = version + 1, updated_at = ?
WHERE id = ?;

-- name: SetExpenseDeleted :exec
UPDATE expenses SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: DeleteExpensePayers :exec
DELETE FROM expense_payers WHERE expense_id = ?;

-- name: DeleteExpenseShares :exec
DELETE FROM expense_shares WHERE expense_id = ?;

-- name: DeleteExpenseItems :exec
DELETE FROM expense_receipt_items WHERE expense_id = ?;

-- name: InsertExpensePayer :exec
INSERT INTO expense_payers (expense_id, member_id, position, input_value, amount_minor) VALUES (?, ?, ?, ?, ?);

-- name: InsertExpenseShare :exec
INSERT INTO expense_shares (expense_id, member_id, position, input_value, amount_minor) VALUES (?, ?, ?, ?, ?);

-- name: InsertExpenseItem :exec
INSERT INTO expense_receipt_items (id, expense_id, position, name, amount_minor, item_type, member_weights_json)
VALUES (?, ?, ?, ?, ?, ?, ?);

-- name: ListExpensePayers :many
SELECT * FROM expense_payers WHERE expense_id = ? ORDER BY position;

-- name: ListExpenseShares :many
SELECT * FROM expense_shares WHERE expense_id = ? ORDER BY position;

-- name: ListExpenseItems :many
SELECT * FROM expense_receipt_items WHERE expense_id = ? ORDER BY position;

-- name: ListGroupPayers :many
SELECT p.* FROM expense_payers p JOIN expenses e ON e.id = p.expense_id WHERE e.group_id = ? ORDER BY p.expense_id, p.position;

-- name: ListGroupShares :many
SELECT s.* FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.group_id = ? ORDER BY s.expense_id, s.position;

-- name: ListGroupItems :many
SELECT i.* FROM expense_receipt_items i JOIN expenses e ON e.id = i.expense_id WHERE e.group_id = ? ORDER BY i.expense_id, i.position;

-- name: MemberHasHistory :one
-- Whether a member appears in any expense (deleted ones included, since they
-- can be restored) or settlement.
SELECT EXISTS (SELECT 1 FROM expense_payers p WHERE p.member_id = sqlc.arg(member_id))
    OR EXISTS (SELECT 1 FROM expense_shares s WHERE s.member_id = sqlc.arg(member_id))
    OR EXISTS (SELECT 1 FROM expense_receipt_items i, json_each(i.member_weights_json) w
               WHERE json_extract(w.value, '$.member_id') = sqlc.arg(member_id))
    OR EXISTS (SELECT 1 FROM settlements t WHERE t.from_member_id = sqlc.arg(member_id) OR t.to_member_id = sqlc.arg(member_id));

-- Settlements ---------------------------------------------------------------

-- name: GetSettlement :one
SELECT * FROM settlements WHERE id = ?;

-- name: ListGroupSettlements :many
SELECT * FROM settlements WHERE group_id = ? ORDER BY settled_at, id;

-- name: CreateSettlement :exec
INSERT INTO settlements (id, group_id, from_member_id, to_member_id, original_amount_minor, original_currency,
                         fx_rate_micros, base_currency, base_amount_minor, note, settled_at,
                         created_by, created_at, version, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?);

-- name: UpdateSettlement :exec
UPDATE settlements SET from_member_id = ?, to_member_id = ?, original_amount_minor = ?, original_currency = ?,
    fx_rate_micros = ?, base_currency = ?, base_amount_minor = ?, note = ?, settled_at = ?,
    version = version + 1, updated_at = ?
WHERE id = ?;

-- name: SetSettlementDeleted :exec
UPDATE settlements SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- Recurring rules -----------------------------------------------------------

-- name: GetRecurringRule :one
SELECT * FROM recurring_rules WHERE id = ?;

-- name: ListGroupRecurringRules :many
SELECT * FROM recurring_rules WHERE group_id = ? ORDER BY id;

-- name: CreateRecurringRule :exec
INSERT INTO recurring_rules (id, group_id, template_json, cadence, start_date, occurrences, next_run_date,
                             active, created_by, created_at, version, updated_at)
VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 1, ?);

-- name: UpdateRecurringRule :exec
UPDATE recurring_rules SET template_json = ?, cadence = ?, start_date = ?, occurrences = ?, next_run_date = ?,
    active = ?, version = version + 1, updated_at = ?
WHERE id = ?;

-- name: SetRecurringRuleDeleted :exec
UPDATE recurring_rules SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- name: ListDueRecurringRules :many
SELECT r.* FROM recurring_rules r JOIN groups g ON g.id = r.group_id
WHERE r.active = 1 AND r.deleted_at IS NULL AND g.deleted_at IS NULL AND r.next_run_date <= ?
ORDER BY r.next_run_date, r.id
LIMIT 100;

-- Attachments ---------------------------------------------------------------

-- name: GetAttachment :one
SELECT * FROM attachments WHERE id = ?;

-- name: ListGroupAttachments :many
SELECT * FROM attachments WHERE group_id = ? ORDER BY id;

-- name: CountExpenseAttachments :one
SELECT COUNT(*) FROM attachments WHERE expense_id = ? AND deleted_at IS NULL;

-- name: CreateAttachment :exec
INSERT INTO attachments (id, group_id, expense_id, storage_path, mime_type, size_bytes, uploaded_by,
                         created_at, version, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?);

-- name: SetAttachmentDeleted :exec
UPDATE attachments SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?;

-- FX rates ------------------------------------------------------------------

-- name: UpsertFxRate :exec
INSERT INTO fx_rates (base_currency, quote_currency, rate_micros, rate_date, fetched_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT (base_currency, quote_currency) DO UPDATE SET
    rate_micros = excluded.rate_micros, rate_date = excluded.rate_date, fetched_at = excluded.fetched_at;

-- name: ListFxRates :many
SELECT * FROM fx_rates WHERE base_currency = ? ORDER BY quote_currency;

-- name: LastFxFetch :one
SELECT CAST(COALESCE(MAX(fetched_at), 0) AS INTEGER) FROM fx_rates;

-- Activity ------------------------------------------------------------------

-- name: ListGroupAudit :many
SELECT a.seq, a.entity_type, a.entity_id, a.action, a.actor_user_id, a.before_json, a.after_json, a.created_at,
       u.name AS actor_name
FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
WHERE a.group_id = ? AND a.seq < ?
ORDER BY a.seq DESC
LIMIT ?;

-- Users ---------------------------------------------------------------------

-- name: GetUserPaymentInfo :one
SELECT payment_info_json FROM users WHERE id = ?;

-- name: UpdateUserPaymentInfo :exec
UPDATE users SET payment_info_json = ?, updated_at = ? WHERE id = ?;

-- name: ListMembershipsByUser :many
SELECT * FROM group_members WHERE user_id = ? AND left_at IS NULL AND deleted_at IS NULL;
