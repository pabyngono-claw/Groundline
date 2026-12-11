-- Admin role, invitations, supplies catalog with images, and supply orders.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member'));
ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN last_seen_at TEXT;
-- The first account ever created becomes the admin.
UPDATE users SET role = 'admin' WHERE id = (SELECT MIN(id) FROM users);

CREATE TABLE invites (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  job_ids TEXT NOT NULL DEFAULT '[]',
  invited_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  used_at TEXT,
  used_by INTEGER REFERENCES users(id)
);

CREATE TABLE supplies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'each',
  supplier TEXT NOT NULL DEFAULT '',
  price_cents INTEGER,
  image_tags TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE supply_images (
  id INTEGER PRIMARY KEY,
  supply_id INTEGER NOT NULL REFERENCES supplies(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  mime TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  note TEXT NOT NULL DEFAULT '',
  needed_by TEXT,
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE order_items (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  supply_id INTEGER NOT NULL REFERENCES supplies(id),
  quantity REAL NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, supply_id)
);

CREATE INDEX supplies_name ON supplies(name);
CREATE INDEX supply_images_supply ON supply_images(supply_id);
CREATE INDEX orders_job ON orders(job_id, id);
CREATE INDEX orders_status ON orders(status, id);
CREATE INDEX invites_email ON invites(email);
