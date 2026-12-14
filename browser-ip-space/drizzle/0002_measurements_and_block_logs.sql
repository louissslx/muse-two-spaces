DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE measurements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  ip TEXT,
  location TEXT,
  isp TEXT,
  org TEXT,
  asn TEXT,
  ip_type TEXT,
  risk_score REAL,
  risk_label TEXT,
  source TEXT NOT NULL,
  note TEXT,
  measured_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE block_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site TEXT NOT NULL,
  channel TEXT NOT NULL,
  symptom TEXT NOT NULL,
  resolution TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  occurred_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
