CREATE TABLE service_events (
  id integer PRIMARY KEY AUTOINCREMENT,
  name text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  changed_at integer NOT NULL,
  acknowledged_at integer
);
