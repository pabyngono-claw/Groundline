-- Project locations, check-ins, report locations, suppliers on the map, requests to join, and direct messages.
ALTER TABLE jobs ADD COLUMN lat REAL;
ALTER TABLE jobs ADD COLUMN lng REAL;
ALTER TABLE jobs ADD COLUMN location_note TEXT NOT NULL DEFAULT '';
ALTER TABLE daily_reports ADD COLUMN lat REAL;
ALTER TABLE daily_reports ADD COLUMN lng REAL;

-- A person tapping "Check in" or "Check out" on a project, with where the phone was.
CREATE TABLE checkins (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('in','out')),
  lat REAL, lng REAL, accuracy REAL,
  distance_m REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX checkins_job ON checkins(job_id, id);
CREATE INDEX checkins_user ON checkins(user_id, id);

CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  lat REAL, lng REAL,
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Every supplier already typed on a supply becomes a supplier record, linked to its supplies.
INSERT OR IGNORE INTO suppliers (name) SELECT DISTINCT trim(supplier) FROM supplies WHERE trim(supplier) != '';
ALTER TABLE supplies ADD COLUMN supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL;
UPDATE supplies SET supplier_id = (SELECT id FROM suppliers WHERE name = trim(supplies.supplier)) WHERE trim(supplier) != '';
CREATE INDEX supplies_supplier ON supplies(supplier_id);

-- People who work for a supplier can have an account, linked to that supplier.
ALTER TABLE users ADD COLUMN supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL;
ALTER TABLE invites ADD COLUMN supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL;

CREATE TABLE access_requests (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  phone TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
  ip TEXT NOT NULL DEFAULT '',
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  invite_id INTEGER REFERENCES invites(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX access_requests_status ON access_requests(status, id);
CREATE INDEX access_requests_ip ON access_requests(ip, created_at);

-- Direct messages between two people (crew, admins, supplier contacts).
CREATE TABLE conversations (
  id INTEGER PRIMARY KEY,
  pair TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX conversation_members_user ON conversation_members(user_id);
CREATE TABLE direct_messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  client_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX direct_messages_conv ON direct_messages(conversation_id, id);
CREATE UNIQUE INDEX direct_messages_client ON direct_messages(conversation_id, client_id) WHERE client_id IS NOT NULL;
