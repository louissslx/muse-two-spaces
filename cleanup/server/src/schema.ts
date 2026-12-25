import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const scanRuns = sqliteTable("scan_runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  scannedAt: integer("scanned_at", { mode: "timestamp_ms" }).notNull(),
  greenBytes: integer("green_bytes").notNull(),
  yellowBytes: integer("yellow_bytes").notNull(),
  greenCount: integer("green_count").notNull(),
  yellowCount: integer("yellow_count").notNull(),
  redCount: integer("red_count").notNull(),
  truncatedNote: text("truncated_note"),
  mode: text("mode", { enum: ["direct", "agent"] })
    .notNull()
    .default("direct"),
  // Trend snapshot: total scanned occupancy + per-top-directory sizes (JSON).
  totalBytes: integer("total_bytes").notNull().default(0),
  topDirs: text("top_dirs").notNull().default("[]"),
  dupWastedBytes: integer("dup_wasted_bytes").notNull().default(0),
  dupGroupCount: integer("dup_group_count").notNull().default(0),
  dupTruncated: integer("dup_truncated").notNull().default(0),
  inuseBytes: integer("inuse_bytes").notNull().default(0),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const ops = sqliteTable("ops", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["scan", "preview", "trash", "restore", "purge"] }).notNull(),
  status: text("status", { enum: ["pending", "done", "failed"] }).notNull(),
  payload: text("payload").notNull(),
  result: text("result"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
});

export const scanItems = sqliteTable("scan_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  runId: integer("run_id").notNull(),
  path: text("path").notNull(),
  name: text("name").notNull(),
  displayPath: text("display_path").notNull(),
  kind: text("kind", { enum: ["file", "dir"] }).notNull(),
  tier: text("tier", { enum: ["green", "yellow", "red"] }).notNull(),
  category: text("category").notNull(),
  reason: text("reason").notNull(),
  size: integer("size").notNull(),
  mtimeMs: integer("mtime_ms").notNull(),
  fileCount: integer("file_count").notNull(),
  // Duplicate-group key (content hash prefix); null for ordinary items.
  groupKey: text("group_key"),
  previewedAt: integer("previewed_at", { mode: "timestamp_ms" }),
});

export const trashItems = sqliteTable("trash_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  originalPath: text("original_path").notNull(),
  displayPath: text("display_path").notNull(),
  trashPath: text("trash_path").notNull(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["file", "dir"] }).notNull(),
  tier: text("tier", { enum: ["green", "yellow", "red"] }).notNull(),
  category: text("category").notNull(),
  size: integer("size").notNull(),
  status: text("status", { enum: ["in_trash", "restored", "purged"] }).notNull(),
  trashedAt: integer("trashed_at", { mode: "timestamp_ms" }).notNull(),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
});

export const cleanupLog = sqliteTable("cleanup_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  action: text("action", { enum: ["trash", "restore", "purge", "scan"] }).notNull(),
  name: text("name").notNull(),
  displayPath: text("display_path").notNull(),
  size: integer("size").notNull(),
  detail: text("detail"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
