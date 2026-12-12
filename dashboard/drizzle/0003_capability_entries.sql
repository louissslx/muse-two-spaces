CREATE TABLE capability_entries (
  id integer PRIMARY KEY AUTOINCREMENT,
  ref_key text NOT NULL,
  name text,
  category text,
  origin text,
  description text,
  source_url text,
  installed_at text,
  version text,
  status text,
  note text,
  created_at integer NOT NULL,
  updated_at integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX capability_entries_ref_key ON capability_entries (ref_key);
