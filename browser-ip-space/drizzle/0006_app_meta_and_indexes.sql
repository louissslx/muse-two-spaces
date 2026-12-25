CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT OR IGNORE INTO app_meta (key, value, updated_at)
SELECT 'measurements_seeded', '1', CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE EXISTS (SELECT 1 FROM measurements);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_measurements_channel_measured
  ON measurements (channel, measured_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_block_logs_status_occurred
  ON block_logs (status, occurred_at DESC, id DESC);
