CREATE TABLE ops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  payload TEXT NOT NULL,
  result TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
--> statement-breakpoint
ALTER TABLE scan_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'direct';
