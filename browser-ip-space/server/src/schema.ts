// Drizzle schema for 浏览器/IP 状态.
//
// measurements: one row per egress measurement. channel says whose egress it
// was — "vm" (the virtual machine / server action egress pool),
// "browser_env2" (cloud browser Environment 2, residential, the default) or
// "browser_env1" (cloud browser Environment 1, datacenter). The user's own
// phone IP is never measured or stored. ip/location/isp may be null when a
// past measurement did not record them; the UI omits them, never a guess.
//
// block_logs: sites that blocked or challenged the browser, which channel it
// happened on, and how it was resolved.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const CHANNELS = ["vm", "browser_env2", "browser_env1"] as const;
export type Channel = (typeof CHANNELS)[number];

export const measurements = sqliteTable("measurements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  channel: text("channel", { enum: CHANNELS }).notNull(),
  ip: text("ip"),
  location: text("location"),
  isp: text("isp"),
  org: text("org"),
  asn: text("asn"),
  ipType: text("ip_type"),
  riskScore: real("risk_score"),
  riskLabel: text("risk_label"),
  source: text("source").notNull(),
  note: text("note"),
  measuredAt: integer("measured_at", { mode: "timestamp_ms" }).notNull(),
  // 1 when only the measurement date is known, not the time of day; the UI
  // then shows the date alone instead of an invented clock time.
  measuredDateOnly: integer("measured_date_only").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Single row (id = 1): which cloud-browser environment the user picked in
// the space. confirmed_at is stamped when the agent task acknowledges the
// instruction and records it as the standing default; null = sync pending.
export const envPreference = sqliteTable("env_preference", {
  id: integer("id").primaryKey(),
  env: text("env", { enum: ["browser_env2", "browser_env1"] }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
  notifyFailed: integer("notify_failed").notNull().default(0),
});

export const blockLogs = sqliteTable("block_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  site: text("site").notNull(),
  channel: text("channel", { enum: [...CHANNELS, "phone", "other"] }).notNull(),
  symptom: text("symptom").notNull(),
  resolution: text("resolution"),
  status: text("status", { enum: ["open", "watching", "resolved"] })
    .notNull()
    .default("open"),
  occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Lightweight key/value state: measurements_seeded (seed exactly once, so
// deleting all history never resurrects the seed rows) and the persisted
// browser-measure request state (requested_at / completed_at / failed).
export const appMeta = sqliteTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
