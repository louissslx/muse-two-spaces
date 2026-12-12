ALTER TABLE capability_entries ADD COLUMN disabled integer;
--> statement-breakpoint
CREATE TABLE capability_category_states (
  category text PRIMARY KEY,
  disabled integer NOT NULL DEFAULT 0,
  updated_at integer NOT NULL
);
