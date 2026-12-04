-- +goose Up
-- Phase 3: categories, expenses (multi-payer, multi-currency, itemized),
-- settlements, recurring rules, attachments and the FX rate cache.
-- Money is INTEGER minor units; FX rates are INTEGER micros (1.0 = 1000000).

CREATE TABLE categories (
    id         TEXT PRIMARY KEY,                    -- built-ins: fixed slugs; custom: UUIDv7
    group_id   TEXT REFERENCES groups (id),         -- NULL = built-in (global default)
    name       TEXT NOT NULL,
    icon       TEXT NOT NULL,                       -- Lucide icon name from an allowlist
    color      TEXT NOT NULL,                       -- one of the 8 category color keys (DESIGN.md §2.4)
    created_by TEXT REFERENCES users (id),
    version    INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
) STRICT;
CREATE INDEX categories_group ON categories (group_id);

INSERT INTO categories (id, group_id, name, icon, color, version, updated_at) VALUES
    ('food',       NULL, 'Food',       'utensils',        'food',       1, 0),
    ('groceries',  NULL, 'Groceries',  'shopping-basket', 'groceries',  1, 0),
    ('transport',  NULL, 'Transport',  'tram-front',      'transport',  1, 0),
    ('lodging',    NULL, 'Lodging',    'bed-double',      'lodging',    1, 0),
    ('activities', NULL, 'Activities', 'ticket',          'activities', 1, 0),
    ('utilities',  NULL, 'Utilities',  'plug-zap',        'utilities',  1, 0),
    ('shopping',   NULL, 'Shopping',   'shopping-bag',    'shopping',   1, 0),
    ('other',      NULL, 'Other',      'circle-ellipsis', 'other',      1, 0);

CREATE TABLE recurring_rules (
    id            TEXT PRIMARY KEY,
    group_id      TEXT NOT NULL REFERENCES groups (id),
    template_json TEXT NOT NULL,                    -- expense fields (see groups.ExpenseTemplate)
    cadence       TEXT NOT NULL CHECK (cadence IN ('weekly', 'monthly', 'yearly')),
    start_date    TEXT NOT NULL,                    -- YYYY-MM-DD of the first occurrence
    occurrences   INTEGER NOT NULL DEFAULT 0,       -- how many expenses were created so far
    next_run_date TEXT NOT NULL,                    -- derived from start_date + occurrences
    active        INTEGER NOT NULL DEFAULT 1,
    created_by    TEXT NOT NULL REFERENCES users (id),
    created_at    INTEGER NOT NULL,
    version       INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    deleted_at    INTEGER
) STRICT;
CREATE INDEX recurring_rules_group ON recurring_rules (group_id);
CREATE INDEX recurring_rules_due ON recurring_rules (next_run_date) WHERE active = 1 AND deleted_at IS NULL;

CREATE TABLE expenses (
    id                    TEXT PRIMARY KEY,
    group_id              TEXT NOT NULL REFERENCES groups (id),
    title                 TEXT NOT NULL,
    notes                 TEXT NOT NULL DEFAULT '',
    category_id           TEXT REFERENCES categories (id),
    expense_date          TEXT NOT NULL,            -- YYYY-MM-DD
    original_amount_minor INTEGER NOT NULL,
    original_currency     TEXT NOT NULL,
    fx_rate_micros        INTEGER NOT NULL,         -- 1 original unit = rate/1e6 base units
    base_currency         TEXT NOT NULL,            -- the group's currency when computed
    base_amount_minor     INTEGER NOT NULL,         -- locked conversion
    payer_split_mode      TEXT NOT NULL CHECK (payer_split_mode IN ('even', 'exact', 'percent', 'shares')),
    expense_split_mode    TEXT NOT NULL CHECK (expense_split_mode IN ('even', 'exact', 'percent', 'shares', 'items')),
    recurring_rule_id     TEXT REFERENCES recurring_rules (id),
    created_by            TEXT REFERENCES users (id), -- NULL when created by a recurring rule
    created_at            INTEGER NOT NULL,
    version               INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    deleted_at            INTEGER
) STRICT;
CREATE INDEX expenses_group ON expenses (group_id);

-- amount_minor is in the base currency; input_value is the split input
-- (minor units, parts per million or shares, by mode; 0 for even).
CREATE TABLE expense_payers (
    expense_id   TEXT NOT NULL REFERENCES expenses (id),
    member_id    TEXT NOT NULL REFERENCES group_members (id),
    position     INTEGER NOT NULL,
    input_value  INTEGER NOT NULL,
    amount_minor INTEGER NOT NULL,
    PRIMARY KEY (expense_id, member_id)
) STRICT;
CREATE INDEX expense_payers_member ON expense_payers (member_id);

CREATE TABLE expense_shares (
    expense_id   TEXT NOT NULL REFERENCES expenses (id),
    member_id    TEXT NOT NULL REFERENCES group_members (id),
    position     INTEGER NOT NULL,
    input_value  INTEGER NOT NULL,
    amount_minor INTEGER NOT NULL,
    PRIMARY KEY (expense_id, member_id)
) STRICT;
CREATE INDEX expense_shares_member ON expense_shares (member_id);

CREATE TABLE expense_receipt_items (
    id                  TEXT NOT NULL,
    expense_id          TEXT NOT NULL REFERENCES expenses (id),
    position            INTEGER NOT NULL,
    name                TEXT NOT NULL,
    amount_minor        INTEGER NOT NULL,           -- original currency
    item_type           TEXT NOT NULL CHECK (item_type IN ('item', 'tax', 'tip', 'discount')),
    member_weights_json TEXT NOT NULL DEFAULT '[]', -- [{"member_id","input"}] quantities
    PRIMARY KEY (expense_id, id)
) STRICT;

CREATE TABLE settlements (
    id             TEXT PRIMARY KEY,
    group_id       TEXT NOT NULL REFERENCES groups (id),
    from_member_id TEXT NOT NULL REFERENCES group_members (id),
    to_member_id   TEXT NOT NULL REFERENCES group_members (id),
    original_amount_minor INTEGER NOT NULL,         -- what was paid, in original_currency
    original_currency     TEXT NOT NULL,
    fx_rate_micros        INTEGER NOT NULL,         -- 1 original = rate/1e6 base; 1000000 when equal
    base_currency         TEXT NOT NULL,            -- the balance this payment settles
    base_amount_minor     INTEGER NOT NULL,         -- locked amount counted in balances
    note           TEXT NOT NULL DEFAULT '',
    settled_at     TEXT NOT NULL,                   -- YYYY-MM-DD
    created_by     TEXT NOT NULL REFERENCES users (id),
    created_at     INTEGER NOT NULL,
    version        INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    deleted_at     INTEGER
) STRICT;
CREATE INDEX settlements_group ON settlements (group_id);
CREATE INDEX settlements_from ON settlements (from_member_id);
CREATE INDEX settlements_to ON settlements (to_member_id);

CREATE TABLE attachments (
    id           TEXT PRIMARY KEY,                  -- client UUIDv7
    group_id     TEXT NOT NULL REFERENCES groups (id),
    expense_id   TEXT NOT NULL REFERENCES expenses (id),
    storage_path TEXT NOT NULL,                     -- relative to SPLITTR_MEDIA_DIR; never served statically
    mime_type    TEXT NOT NULL,
    size_bytes   INTEGER NOT NULL,
    uploaded_by  TEXT NOT NULL REFERENCES users (id),
    created_at   INTEGER NOT NULL,
    version      INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    deleted_at   INTEGER
) STRICT;
CREATE INDEX attachments_expense ON attachments (expense_id);

-- Latest ECB rates from Frankfurter: 1 base = rate_micros/1e6 quote.
CREATE TABLE fx_rates (
    base_currency  TEXT NOT NULL,
    quote_currency TEXT NOT NULL,
    rate_micros    INTEGER NOT NULL,
    rate_date      TEXT NOT NULL,                   -- the ECB reference date
    fetched_at     INTEGER NOT NULL,
    PRIMARY KEY (base_currency, quote_currency)
) STRICT;

-- +goose Down
DROP TABLE fx_rates;
DROP TABLE attachments;
DROP TABLE settlements;
DROP TABLE expense_receipt_items;
DROP TABLE expense_shares;
DROP TABLE expense_payers;
DROP TABLE expenses;
DROP TABLE recurring_rules;
DROP TABLE categories;
