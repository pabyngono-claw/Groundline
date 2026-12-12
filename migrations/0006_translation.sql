-- Translation: each person's language, optional automatic translation of chat, and a cache of translated messages.
ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN auto_translate INTEGER NOT NULL DEFAULT 0;
CREATE TABLE message_translations (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  lang TEXT NOT NULL,
  source_lang TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (message_id, lang)
);
