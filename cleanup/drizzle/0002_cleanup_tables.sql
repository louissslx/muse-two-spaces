DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scanned_at INTEGER NOT NULL,
  green_bytes INTEGER NOT NULL,
  yellow_bytes INTEGER NOT NULL,
  green_count INTEGER NOT NULL,
  yellow_count INTEGER NOT NULL,
  red_count INTEGER NOT NULL,
  truncated_note TEXT
);
--> statement-breakpoint
CREATE TABLE scan_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  display_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  tier TEXT NOT NULL,
  category TEXT NOT NULL,
  reason TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  file_count INTEGER NOT NULL,
  previewed_at INTEGER
);
--> statement-breakpoint
CREATE TABLE trash_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  original_path TEXT NOT NULL,
  display_path TEXT NOT NULL,
  trash_path TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  tier TEXT NOT NULL,
  category TEXT NOT NULL,
  size INTEGER NOT NULL,
  status TEXT NOT NULL,
  trashed_at INTEGER NOT NULL,
  resolved_at INTEGER
);
--> statement-breakpoint
CREATE TABLE cleanup_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  name TEXT NOT NULL,
  display_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
