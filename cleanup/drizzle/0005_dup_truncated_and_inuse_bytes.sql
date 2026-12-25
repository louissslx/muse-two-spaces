ALTER TABLE scan_runs ADD COLUMN dup_truncated integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE scan_runs ADD COLUMN inuse_bytes integer NOT NULL DEFAULT 0;
