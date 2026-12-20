// SQLite schema for the vault index. Bump SCHEMA_VERSION whenever the schema or
// the parse output it stores changes — a mismatch drops the DB and rebuilds from
// the vault (the DB is a derived cache; the user's files are the source of truth).
//
// Design: note text + metadata live in `notes` (paged to OPFS, so RAM stays
// bounded). Full-text search is an EXTERNAL-CONTENT fts5 index over notes.title
// + notes.content (no duplicated text), kept in sync by triggers that pass the
// OLD row's text on delete/update so the right terms are removed. links/tags/
// tasks are normalized so backlinks/tags/graph/tasks are plain SQL, not RAM scans.

export const SCHEMA_VERSION = 8

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS notes (
  id          INTEGER PRIMARY KEY,
  path        TEXT NOT NULL UNIQUE,
  mtime       INTEGER NOT NULL,
  size        INTEGER NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  content     TEXT NOT NULL DEFAULT '',
  frontmatter TEXT,
  fields      TEXT NOT NULL DEFAULT '{}',
  ctime       INTEGER NOT NULL DEFAULT 0,
  title_from_path INTEGER NOT NULL DEFAULT 1,
  dv_meta     TEXT NOT NULL DEFAULT '{}',
  csv_sources TEXT
);

CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5 (
  title, content,
  content='notes', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, title, content) VALUES (new.id, new.title, new.content);
END;
CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.id, old.title, old.content);
END;
CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE OF title, content ON notes
WHEN new.title <> old.title OR new.content <> old.content BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, content) VALUES ('delete', old.id, old.title, old.content);
  INSERT INTO notes_fts(rowid, title, content) VALUES (new.id, new.title, new.content);
END;

CREATE TABLE IF NOT EXISTS links (
  src        TEXT NOT NULL,
  target     TEXT NOT NULL,
  name_key   TEXT NOT NULL DEFAULT '',
  display    TEXT,
  embed      INTEGER NOT NULL DEFAULT 0,
  line       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS links_src ON links(src);
CREATE INDEX IF NOT EXISTS links_name_key ON links(name_key);

CREATE TABLE IF NOT EXISTS tags (
  path TEXT NOT NULL,
  tag  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tags_tag ON tags(tag);
CREATE INDEX IF NOT EXISTS tags_path ON tags(path);

CREATE TABLE IF NOT EXISTS tasks (
  path      TEXT NOT NULL,
  line      INTEGER NOT NULL,
  checked   INTEGER NOT NULL DEFAULT 0,
  status    TEXT NOT NULL DEFAULT 'todo',
  text      TEXT NOT NULL DEFAULT '',
  raw       TEXT NOT NULL DEFAULT '',
  due       TEXT,
  done      TEXT,
  scheduled TEXT,
  start     TEXT,
  created   TEXT,
  recurring TEXT,
  priority  TEXT NOT NULL DEFAULT 'none',
  tags      TEXT NOT NULL DEFAULT '[]',
  marker    TEXT,
  cancelled TEXT,
  reminder  TEXT,
  task_id   TEXT,
  depends_on TEXT,
  on_completion TEXT,
  heading   TEXT,
  block_link TEXT,
  source    TEXT,
  parent_line INTEGER,
  is_sub_item INTEGER,
  bullets   TEXT
);
CREATE INDEX IF NOT EXISTS tasks_path ON tasks(path);

CREATE TABLE IF NOT EXISTS csv_snapshots (
  path TEXT PRIMARY KEY,
  mtime INTEGER NOT NULL,
  size INTEGER NOT NULL,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta_kv (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`
