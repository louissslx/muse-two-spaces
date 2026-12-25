ALTER TABLE capability_entries ADD COLUMN last_used_at INTEGER;
--> statement-breakpoint
ALTER TABLE capability_entries ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE capability_entries ADD COLUMN latest_upstream_at TEXT;
--> statement-breakpoint
ALTER TABLE capability_entries ADD COLUMN update_checked_at INTEGER;
--> statement-breakpoint
ALTER TABLE capability_entries ADD COLUMN update_status TEXT;
--> statement-breakpoint
ALTER TABLE capability_entries ADD COLUMN disabled_at INTEGER;
--> statement-breakpoint
ALTER TABLE capability_entries ADD COLUMN disable_executed_at INTEGER;
