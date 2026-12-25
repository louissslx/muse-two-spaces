ALTER TABLE scan_runs ADD COLUMN total_bytes integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE scan_runs ADD COLUMN top_dirs text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE scan_runs ADD COLUMN dup_wasted_bytes integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE scan_runs ADD COLUMN dup_group_count integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE scan_items ADD COLUMN group_key text;
--> statement-breakpoint
CREATE TABLE settings (
  key text PRIMARY KEY,
  value text NOT NULL
);
