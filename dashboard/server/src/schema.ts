import { sql } from "drizzle-orm";
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Latest dashboard snapshot (single row, id = 1). Payload is the validated
// JSON snapshot object written by saveSnapshot; the refresh agent replaces it
// wholesale, pins and custom entries live in their own tables and survive.
export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  collectedAt: integer("collected_at", { mode: "timestamp_ms" }).notNull(),
});

// Quota card state (single row, id = 1): Muse weekly quota + GitHub
// Actions quota per account, stored as the validated JSON payload written
// by saveQuota. Kept apart from the dashboard snapshot so a snapshot
// refresh never wipes quota data and vice versa. The GitHub part keeps
// the snake_case shape of ~/workspace/tools/github-quota/github_quota.py
// --json verbatim, so adding an account is just one more array entry.
export const quotaState = sqliteTable("quota_state", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Things the user pinned from the dashboard (a project, skill, directory,
// service, task or space). kind + refKey identify the snapshot item; label is
// kept so a pin still reads sensibly if the item disappears from a snapshot.
export const pins = sqliteTable(
  "pins",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind", {
      enum: ["project", "skill", "dir", "service", "task", "space"],
    }).notNull(),
    refKey: text("ref_key").notNull(),
    label: text("label").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("pins_kind_ref_key").on(table.kind, table.refKey)],
);

// Capability-library registry （能力库）: one row per registered capability
// that is not already derived from the snapshot, plus metadata overrides for
// snapshot-derived items (a system skill, a connected service, a space).
// refKey identifies the item: "skill:<name>", "service:<name>",
// "space:<slug>" for derived items, "entry:<random>" for standalone
// registrations (external tools installed from GitHub, hand-added entries).
// Every display field is nullable: an override row only carries the fields
// the user or the seed set, and the client merges it over the derived
// defaults, so a snapshot refresh never wipes registry data and registry
// data never duplicates a snapshot item.
export const capabilityEntries = sqliteTable(
  "capability_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    refKey: text("ref_key").notNull(),
    name: text("name"),
    category: text("category", {
      enum: [
        "视频与媒体",
        "文档与办公",
        "项目与运营",
        "生活服务",
        "财务",
        "健康",
        "沟通与社交",
        "系统与工具",
      ],
    }),
    origin: text("origin", {
      enum: ["系统自带", "自定义技能", "GitHub外装", "已连接服务", "我们建的空间"],
    }),
    description: text("description"),
    sourceUrl: text("source_url"),
    installedAt: text("installed_at"),
    version: text("version"),
    status: text("status", {
      enum: ["常用", "偶尔", "没用过", "待更新"],
    }),
    note: text("note"),
    // Enable/disable switch. For system skills this is a soft switch (the
    // agent must not proactively use it and warns first); it never claims
    // to uninstall anything. Null = never toggled = enabled.
    disabled: integer("disabled", { mode: "boolean" }),
    // Real usage record, written by logCapabilityUsage each time the agent
    // actually uses the capability. Status （常用/偶尔/没用过） is derived
    // from these when present; the status column stays as the estimate.
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    useCount: integer("use_count").notNull().default(0),
    // GitHub update check (GitHub外装 entries with a repo link only):
    // latest upstream commit date, when it was checked, and the verdict.
    // Checking only ever提示 — nothing auto-updates.
    latestUpstreamAt: text("latest_upstream_at"),
    updateCheckedAt: integer("update_checked_at", { mode: "timestamp_ms" }),
    updateStatus: text("update_status", {
      enum: ["update_available", "up_to_date", "check_failed", "unknown"],
    }),
    // Disable linkage: when the user switched it off, and when the agent
    // confirmed the real disable was executed (custom skill moved out /
    // external service stopped). Disabled + not executed = pending.
    disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
    disableExecutedAt: integer("disable_executed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("capability_entries_ref_key").on(table.refKey)],
);

// Whole-category enable/disable switches for the capability library
// （整类停用，如整类「视频与媒体」). One row per toggled category.
export const capabilityCategoryStates = sqliteTable(
  "capability_category_states",
  {
    category: text("category", {
      enum: [
        "视频与媒体",
        "文档与办公",
        "项目与运营",
        "生活服务",
        "财务",
        "健康",
        "沟通与社交",
        "系统与工具",
      ],
    }).primaryKey(),
    disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
);

// Capability-library display preference (single row, id = 1). The 57
// system-built-in items are hidden by default; showSystem persists the
// user's choice to reveal them.
export const capabilityDisplayPrefs = sqliteTable("capability_display_prefs", {
  id: integer("id").primaryKey(),
  showSystem: integer("show_system", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Connected-service status transitions （服务掉线前后对比）: one row each
// time a service's collected status changes between snapshots
// (connected -> not_connected/unknown/missing = 掉线， back to connected
// = 恢复）. The snapshot itself only holds the latest state, so without
// this log the page cannot tell a fresh drop from a long-standing
// disconnect. acknowledgedAt is set when the user taps 知道了.
export const serviceEvents = sqliteTable("service_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  fromStatus: text("from_status", {
    enum: ["connected", "not_connected", "unknown", "missing"],
  }).notNull(),
  toStatus: text("to_status", {
    enum: ["connected", "not_connected", "unknown", "missing"],
  }).notNull(),
  changedAt: integer("changed_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  acknowledgedAt: integer("acknowledged_at", { mode: "timestamp_ms" }),
});

// Capability update queue （页面点「更新到新版」/「回滚到上一版」）: one
// row per request. Clicking the button only enqueues; the user's agent
// claims the row (markCapabilityUpdateStatus=processing), audits the
// upstream diff before installing anything, backs the old version up,
// and writes the outcome back here so the card can show it in place.
// The partial unique index is the hard backstop for "同一项同时只允许
// 一条 queued/processing" — a double-tap returns the existing request
// instead of spawning a second update.
export const capabilityUpdateRequests = sqliteTable(
  "capability_update_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entryId: integer("entry_id"),
    refKey: text("ref_key").notNull(),
    entryName: text("entry_name").notNull(),
    sourceUrl: text("source_url"),
    type: text("type", { enum: ["update", "rollback"] }).notNull(),
    status: text("status", {
      enum: ["queued", "processing", "done", "needs_decision", "failed", "cancelled"],
    }).notNull(),
    requestedAt: integer("requested_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    fromVersion: text("from_version"),
    toVersion: text("to_version"),
    resultSummary: text("result_summary"),
    // Approval memory （防反复拍板）: when the user taps 继续更新 on a
    // needs_decision request, the new request records when they
    // approved and which reason category they approved continuing
    // past. If processing stops again for the SAME category, the
    // server closes it as failed instead of bouncing back to
    // needs_decision and asking for the same approval again; only a
    // different category (a genuinely new issue) may ask again.
    // decisionReason is the category of the latest stop/failure.
    decisionApprovedAt: integer("decision_approved_at", {
      mode: "timestamp_ms",
    }),
    approvedDecisionReason: text("approved_decision_reason", {
      enum: [
        "system_blocked",
        "suspicious_content",
        "missing_install",
        "local_changes",
        "needs_setup",
        "other",
      ],
    }),
    decisionReason: text("decision_reason", {
      enum: [
        "system_blocked",
        "suspicious_content",
        "missing_install",
        "local_changes",
        "needs_setup",
        "other",
      ],
    }),
    backupPath: text("backup_path"),
    attempts: integer("attempts").notNull().default(0),
  },
  (table) => [
    uniqueIndex("capability_update_requests_active_ref_key")
      .on(table.refKey)
      .where(sql`${table.status} IN ('queued', 'processing')`),
  ],
);

// Entries the user added by hand ("自己往里加需要放进去的"): a name, an
// optional note and an optional link.
export const customEntries = sqliteTable("custom_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  note: text("note").notNull().default(""),
  url: text("url"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
