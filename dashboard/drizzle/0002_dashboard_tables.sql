DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY,
  payload TEXT NOT NULL,
  collected_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE pins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  ref_key TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX pins_kind_ref_key ON pins (kind, ref_key);
--> statement-breakpoint
CREATE TABLE custom_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  url TEXT,
  created_at INTEGER NOT NULL
);
