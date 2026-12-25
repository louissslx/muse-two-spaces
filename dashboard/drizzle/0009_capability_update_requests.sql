CREATE TABLE capability_update_requests (
  id integer PRIMARY KEY AUTOINCREMENT,
  entry_id integer,
  ref_key text NOT NULL,
  entry_name text NOT NULL,
  source_url text,
  type text NOT NULL,
  status text NOT NULL,
  requested_at integer NOT NULL,
  started_at integer,
  finished_at integer,
  from_version text,
  to_version text,
  result_summary text,
  backup_path text,
  attempts integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE UNIQUE INDEX capability_update_requests_active_ref_key
  ON capability_update_requests (ref_key)
  WHERE status IN ('queued', 'processing');
