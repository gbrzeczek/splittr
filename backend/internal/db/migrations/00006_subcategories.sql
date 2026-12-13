-- +goose Up
-- Optional one-level subcategories: a category may reference a top-level
-- parent category (built-in or from the same group). Built-in defaults are
-- seeded alongside the 8 top-level categories.

ALTER TABLE categories ADD COLUMN parent_id TEXT REFERENCES categories (id);
CREATE INDEX categories_parent ON categories (parent_id) WHERE parent_id IS NOT NULL;

INSERT INTO categories (id, group_id, parent_id, name, icon, color, version, updated_at) VALUES
    ('food:dining',          NULL, 'food',       'Dining',    'utensils',       'food',       1, 0),
    ('food:coffee',          NULL, 'food',       'Coffee',    'coffee',         'food',       1, 0),
    ('food:drinks',          NULL, 'food',       'Drinks',    'beer',           'food',       1, 0),
    ('transport:flights',    NULL, 'transport',  'Flights',   'plane',          'transport',  1, 0),
    ('transport:train',      NULL, 'transport',  'Train',     'train-front',    'transport',  1, 0),
    ('transport:taxi',       NULL, 'transport',  'Taxi',      'car',            'transport',  1, 0),
    ('transport:fuel',       NULL, 'transport',  'Fuel',      'fuel',           'transport',  1, 0),
    ('lodging:hotel',        NULL, 'lodging',    'Hotel',     'building-2',     'lodging',    1, 0),
    ('lodging:rental',       NULL, 'lodging',    'Rental',    'house',          'lodging',    1, 0),
    ('lodging:camping',      NULL, 'lodging',    'Camping',   'tent',           'lodging',    1, 0),
    ('activities:tickets',   NULL, 'activities', 'Tickets',   'ticket',         'activities', 1, 0),
    ('activities:nightlife', NULL, 'activities', 'Nightlife', 'music',          'activities', 1, 0),
    ('utilities:internet',   NULL, 'utilities',  'Internet',  'wifi',           'utilities',  1, 0),
    ('utilities:rent',       NULL, 'utilities',  'Rent',      'house',          'utilities',  1, 0),
    ('shopping:gifts',       NULL, 'shopping',   'Gifts',     'gift',           'shopping',   1, 0),
    ('shopping:clothing',    NULL, 'shopping',   'Clothing',  'shirt',          'shopping',   1, 0);

-- +goose Down
DELETE FROM categories WHERE group_id IS NULL AND parent_id IS NOT NULL;
DROP INDEX IF EXISTS categories_parent;
ALTER TABLE categories DROP COLUMN parent_id;
