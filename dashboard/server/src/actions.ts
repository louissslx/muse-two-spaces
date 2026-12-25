// Muse 仪表盘 actions.
//
// The dashboard shows a snapshot of the user's own Muse state (goals,
// scheduled tasks, skills, workspace files, connected services, memory
// overview). The snapshot is collected by the user's own agent: the
// refreshDashboard action starts a background task that re-reads the local
// sources read-only and writes the result back through saveSnapshot.
// Pins and hand-added entries are the user's own rows and survive refreshes.

import {
  defineAction,
  finishBackgroundRefresh,
  refreshStatus,
  refreshStatusSchema,
  startBackgroundRefresh,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { asc, and, desc, eq, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
  CAPABILITY_SEED,
  QUOTA_SEED,
  REFRESH_MESSAGE,
  SECTION_LABEL,
  SECTION_MESSAGES,
  UPDATE_SAFETY_INSTRUCTION,
  sectionKey,
} from "./prompts";

const REFRESH_KEY = "dashboard";

const projectsSchema = z
  .array(
    z.object({
      slug: z.string().min(1).max(120),
      title: z.string().min(1).max(120),
      status: z.enum(["进行中", "等待中", "已完成", "已暂停"]),
      attention: z.string().max(300),
      detail: z.string().max(500),
      // Optional, evidence-only fields (borrowed from the friend's
      // dashboard): progress percent, deadline date, owner. The
      // collector fills them only when the goal/memory actually says
      // so; absent or null = not shown on the page, never guessed.
      progress: z.number().int().min(0).max(100).nullable().optional(),
      deadline: z.string().max(40).nullable().optional(),
      owner: z.string().max(40).nullable().optional(),
    }),
  )
  .max(30);
const tasksSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(160),
      title: z.string().min(1).max(160),
      scheduleLabel: z.string().max(120),
      nextRun: z.string().max(80).nullable(),
      enabled: z.boolean(),
      // Health check: most recent run outcome, collected via cron.runs.
      // Optional so snapshots saved before this field still parse; the
      // page treats a missing value as 未知， never as success.
      lastRunStatus: z.enum(["success", "failed", "never", "unknown"]).optional(),
      lastRunAt: z.string().max(80).nullable().optional(),
      lastRunDetail: z.string().max(200).optional(),
    }),
  )
  .max(50);
const skillsSchema = z
  .array(
    z.object({
      name: z.string().min(1).max(80),
      description: z.string().max(160),
      custom: z.boolean(),
    }),
  )
  .max(200);
const dirsSchema = z
  .array(
    z.object({
      name: z.string().min(1).max(80),
      description: z.string().max(120),
      bytes: z.number().int().nonnegative(),
      fileCount: z.number().int().nonnegative(),
      largestFiles: z
        .array(
          z.object({
            name: z.string().min(1).max(300),
            bytes: z.number().int().nonnegative(),
          }),
        )
        .max(8),
    }),
  )
  .max(40);
const servicesSchema = z
  .array(
    z.object({
      name: z.string().min(1).max(80),
      // "unknown" = the collector could not confirm either way; the page
      // shows it as unknown instead of pretending connected.
      status: z.enum(["connected", "not_connected", "unknown"]),
      note: z.string().max(200),
    }),
  )
  .max(30);
const spacesSchema = z
  .array(
    z.object({
      name: z.string().min(1).max(80),
      slug: z.string().min(1).max(80),
      // Health light inputs, collected on refresh. All optional so
      // snapshots saved before these fields still parse; the page
      // shows 没查过 (yellow) instead of pretending healthy.
      // dataUpdatedAt: last time the space's own data changed
      // (app.db file mtime, stat only — never open the db).
      dataUpdatedAt: z.string().max(80).nullable().optional(),
      // The space's own scheduled refresh task, if it has one.
      taskLabel: z.string().max(120).nullable().optional(),
      taskStatus: z
        .enum(["success", "failed", "never", "unknown", "none"])
        .optional(),
      taskLastRunAt: z.string().max(80).nullable().optional(),
      healthNote: z.string().max(200).optional(),
    }),
  )
  .max(30);
const memorySchema = z.object({
  longTermEntries: z.number().int().nonnegative(),
  dailyNoteCount: z.number().int().nonnegative(),
  latestDailyDate: z.string().max(20).nullable(),
  lastUpdated: z.string().max(40).nullable(),
  peopleCount: z.number().int().nonnegative(),
  groupsCount: z.number().int().nonnegative(),
});

const snapshotSchema = z.object({
  collectedAt: z.string().min(1),
  workspaceTotalBytes: z.number().int().nonnegative(),
  workspaceFileCount: z.number().int().nonnegative(),
  projects: projectsSchema,
  tasks: tasksSchema,
  systemTaskCount: z.number().int().nonnegative(),
  skills: skillsSchema,
  dirs: dirsSchema,
  services: servicesSchema,
  spaces: spacesSchema,
  memory: memorySchema,
});

type Snapshot = z.infer<typeof snapshotSchema>;

// ---- 额度卡 (quota card, multi-account) ----
// GitHub accounts keep the exact snake_case shape printed by
// ~/workspace/tools/github-quota/github_quota.py --json, so the refresh
// agent can pass the script output through verbatim and a new account is
// just one more entry. Muse quota is checked by the main conversation
// (subscription-status) and written in the same payload. Percentages are
// "used" percentages; alert thresholds are 70/85/95 on the client.
const githubQuotaAccountSchema = z.object({
  login: z.string().min(1).max(80),
  role: z.string().max(40).default(""),
  connector: z.string().max(120).optional(),
  status: z.enum(["ok", "not_connected", "error"]),
  manual_status: z.enum(["locked"]).nullable().optional(),
  minutes_used: z.number().nonnegative().nullable().optional(),
  mac_minutes: z.number().nonnegative().nullable().optional(),
  runs: z.number().int().nonnegative().nullable().optional(),
  runs_success: z.number().int().nonnegative().nullable().optional(),
  runs_failure: z.number().int().nonnegative().nullable().optional(),
  gross_usd: z.number().nonnegative().nullable().optional(),
  net_usd: z.number().nonnegative().nullable().optional(),
  included_minutes: z.number().nonnegative().nullable().optional(),
  included_usd_ref: z.number().positive().nullable().optional(),
  used_pct: z.number().min(0).max(1000).nullable().optional(),
  estimate: z.boolean().optional(),
  source: z.string().max(60).optional(),
  alert_level: z
    .enum(["ok", "warn", "high", "critical", "locked", "unknown"])
    .optional(),
  alert_message: z.string().max(200).optional(),
  message: z.string().max(300).optional(),
  note: z.string().max(300).optional(),
  checked_at: z.string().max(60).optional(),
});

const quotaSchema = z.object({
  checked_at: z.string().min(1).max(60),
  muse: z
    .object({
      plan_label: z.string().min(1).max(40),
      used_pct: z.number().min(0).max(1000),
      reset_at: z.string().max(60).nullable(),
      invite_reward_used_pct: z.number().min(0).max(1000).nullable(),
      // Invite-reward pool left, in tokens, as reported by
      // subscription-status ("Additional tokens: X% used (Y tokens
      // left)"). The source rounds Y (e.g. 29B), so the client labels
      // it 约. Optional/null on payloads saved before this field
      // existed; the next real quota refresh fills it. Never derived
      // from the percentage and never hardcoded.
      invite_reward_remaining_tokens: z
        .number()
        .nonnegative()
        .nullable()
        .optional(),
      checked_at: z.string().min(1).max(60),
      note: z.string().max(200).default(""),
    })
    .nullable(),
  github: z.object({
    checked_at: z.string().min(1).max(60),
    accounts: z.array(githubQuotaAccountSchema).max(10),
  }),
});

type Quota = z.infer<typeof quotaSchema>;

function assertOwner(ctx: Ctx): void {
  if (!ctx.viewer?.isOwner) {
    throw new Error("只有空间主人能执行这个操作");
  }
}


// ---- 能力库 (capability library) ----
// Eight use-categories and five origins, as agreed with the user. The
// snapshot supplies system/custom skills, connected services and spaces;
// capability_entries holds standalone registrations (GitHub installs,
// hand-added items) and metadata overrides for snapshot items. The client
// merges the two by refKey/name so nothing shows twice.
const categorySchema = z.enum([
  "视频与媒体",
  "文档与办公",
  "项目与运营",
  "生活服务",
  "财务",
  "健康",
  "沟通与社交",
  "系统与工具",
]);
const originSchema = z.enum([
  "系统自带",
  "自定义技能",
  "GitHub外装",
  "已连接服务",
  "我们建的空间",
]);
const capabilityStatusSchema = z.enum(["常用", "偶尔", "没用过", "待更新"]);

const capabilityEntrySchema = z.object({
  id: z.number(),
  refKey: z.string(),
  name: z.string().nullable(),
  category: categorySchema.nullable(),
  origin: originSchema.nullable(),
  description: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  installedAt: z.string().nullable(),
  version: z.string().nullable(),
  status: capabilityStatusSchema.nullable(),
  note: z.string().nullable(),
  disabled: z.boolean().nullable(),
  lastUsedAt: z.string().nullable(),
  useCount: z.number(),
  latestUpstreamAt: z.string().nullable(),
  updateCheckedAt: z.string().nullable(),
  updateStatus: z
    .enum(["update_available", "up_to_date", "check_failed", "unknown"])
    .nullable(),
  disabledAt: z.string().nullable(),
  disableExecutedAt: z.string().nullable(),
  // Row version stamp: the dedupe-merge preview sends it back so the
  // server can refuse a merge whose preview went stale （防误合并）.
  updatedAt: z.string(),
});

// Fields a registration/edit may set. Every field is optional: omitted
// means "keep whatever is already stored" (so editing one field of a
// snapshot-derived item does not freeze its derived name/category/
// description into the registry), empty string clears a field back to
// the derived default (or blank for standalone entries). A brand-new
// standalone registration must still carry name + category + origin —
// enforced in upsertCapability, where the existing row is known.
const capabilityFieldsSchema = z.object({
  name: z.string().trim().max(80).optional(),
  category: categorySchema.optional(),
  origin: originSchema.optional(),
  description: z.string().trim().max(200).optional(),
  sourceUrl: z.string().trim().max(500).optional(),
  installedAt: z
    .string()
    .trim()
    .max(20)
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, "日期填 YYYY-MM-DD 这样的格式")
    .refine(
      (value) => {
        if (!value) return true;
        const [y = 0, m = 0, d = 0] = value.split("-").map(Number);
        const date = new Date(y, m - 1, d);
        return (
          date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d
        );
      },
      { message: "这个日期不存在，检查一下年月日" },
    )
    .optional(),
  version: z.string().trim().max(40).optional(),
  status: capabilityStatusSchema.optional(),
  // 600 so a note merged from duplicate registrations stays editable.
  note: z.string().trim().max(600).optional(),
});

function cleanSourceUrl(raw: string): string | null {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("来源链接格式不对，检查一下再存");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("来源链接只支持 http 或 https 开头");
  }
  return parsed.toString();
}


const agentSectionSchema = z.enum([
  "quota",
  "projects",
  "tasks",
  "spaces",
  "dirs",
  "services",
  "memory",
]);
// Serialize snapshot merges so two section refreshes finishing at the
// same moment cannot overwrite each other's slice.
let snapshotWriteChain: Promise<unknown> = Promise.resolve();
function withSnapshotWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = snapshotWriteChain.then(fn, fn);
  snapshotWriteChain = run.catch(() => undefined);
  return run;
}

// ---- 服务掉线前后对比 (service status transitions) ----
// Diff the previously stored services against the freshly collected
// ones and log every status change, so the page can say "刚掉线（上次
// 还连着）" instead of only "已断开", and can announce a recovery.
// No previous snapshot = no baseline = no events (never invent a drop).
type ServiceStatus = "connected" | "not_connected" | "unknown" | "missing";
type ServiceItem = Snapshot["services"][number];

function diffServiceStatuses(
  before: ServiceItem[] | null,
  after: ServiceItem[],
): Array<{ name: string; fromStatus: ServiceStatus; toStatus: ServiceStatus }> {
  if (!before || before.length === 0) return [];
  const beforeMap = new Map(before.map((s) => [s.name, s.status as ServiceStatus]));
  const afterMap = new Map(after.map((s) => [s.name, s.status as ServiceStatus]));
  const changes: Array<{
    name: string;
    fromStatus: ServiceStatus;
    toStatus: ServiceStatus;
  }> = [];
  for (const [name, toStatus] of afterMap) {
    const fromStatus = beforeMap.get(name);
    // A service appearing for the first time is a new listing, not a
    // transition; only changes of already-known services are events.
    if (fromStatus && fromStatus !== toStatus) {
      changes.push({ name, fromStatus, toStatus });
    }
  }
  for (const [name, fromStatus] of beforeMap) {
    if (!afterMap.has(name) && fromStatus !== "missing") {
      changes.push({ name, fromStatus, toStatus: "missing" });
    }
  }
  return changes;
}

async function recordServiceEvents(
  ctx: Ctx,
  before: ServiceItem[] | null,
  after: ServiceItem[],
): Promise<void> {
  const changes = diffServiceStatuses(before, after);
  if (changes.length === 0) return;
  const db = ctx.db<typeof schema>();
  const now = new Date();
  for (const change of changes) {
    await db.insert(schema.serviceEvents).values({ ...change, changedAt: now });
  }
  // Keep the log bounded: the page only reads the newest rows, and a
  // years-long tail helps nobody. Prune to the latest 200 events.
  const rows = await db
    .select({ id: schema.serviceEvents.id })
    .from(schema.serviceEvents)
    .orderBy(desc(schema.serviceEvents.id));
  const staleIds = rows.slice(200).map((row) => row.id);
  if (staleIds.length > 0) {
    await db
      .delete(schema.serviceEvents)
      .where(inArray(schema.serviceEvents.id, staleIds));
  }
}

// Name comparison for duplicate detection: case/space/punctuation
// differences do not make two registrations different capabilities.
function normalizeCapabilityName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s·・\-_/\\()（）【】[\]{}'"“”‘’.,，。:：;；!！?？]+/g, "");
}

// ---- GitHub update check ----
// Read-only: fetches the repo's latest commit date from the public GitHub
// API and compares it with the registered install date. Never downloads,
// installs or updates anything; any failure is recorded as check_failed
// so the card can honestly say 无法检查.
type CapabilityRow = typeof schema.capabilityEntries.$inferSelect;
type UpdateStatus = "update_available" | "up_to_date" | "check_failed" | "unknown";

function parseGitHubRepo(sourceUrl: string): { owner: string; repo: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return null;
  }
  if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") {
    return null;
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  const owner = parts[0];
  const repoRaw = parts[1];
  if (!owner || !repoRaw) return null;
  return { owner, repo: repoRaw.replace(/\.git$/, "") };
}

async function fetchLatestCommitDate(owner: string, repo: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?per_page=1`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "muse-dashboard-capability-check",
        },
        signal: controller.signal,
      },
    );
    if (!res.ok) throw new Error(`GitHub 返回 ${res.status}`);
    const body: unknown = await res.json();
    if (!Array.isArray(body) || body.length === 0) throw new Error("仓库没有提交记录");
    const first = body[0] as {
      commit?: { committer?: { date?: unknown }; author?: { date?: unknown } };
    };
    const date = first.commit?.committer?.date ?? first.commit?.author?.date;
    if (typeof date !== "string" || Number.isNaN(new Date(date).getTime())) {
      throw new Error("提交日期读不出来");
    }
    return date;
  } finally {
    clearTimeout(timer);
  }
}

async function checkOneCapabilityUpdate(
  ctx: Ctx,
  row: CapabilityRow,
): Promise<{
  refKey: string;
  name: string;
  updateStatus: UpdateStatus;
  latestUpstreamAt: string | null;
  updateCheckedAt: string;
  message: string;
}> {
  const db = ctx.db<typeof schema>();
  const checkedAt = new Date();
  const name = row.name ?? row.refKey;
  let updateStatus: UpdateStatus;
  let latestUpstreamAt: string | null = row.latestUpstreamAt;
  let message: string;
  const repo = row.sourceUrl ? parseGitHubRepo(row.sourceUrl) : null;
  if (!repo) {
    updateStatus = "check_failed";
    message = "来源不是 GitHub 仓库链接，无法自动检查更新";
  } else {
    try {
      latestUpstreamAt = await fetchLatestCommitDate(repo.owner, repo.repo);
      const latestDay = latestUpstreamAt.slice(0, 10);
      if (!row.installedAt) {
        updateStatus = "unknown";
        message = `最新提交 ${latestDay}，但没登记安装日期，无法对比`;
      } else if (latestDay > row.installedAt) {
        updateStatus = "update_available";
        message = `有新版本：最新提交 ${latestDay}，晚于安装日期 ${row.installedAt}。点「更新到新版」Muse会自动审装，审出可疑才找你拍板`;
      } else {
        updateStatus = "up_to_date";
        message = `已是最新：最新提交 ${latestDay}，不晚于安装日期 ${row.installedAt}`;
      }
    } catch (error) {
      updateStatus = "check_failed";
      message = `无法检查更新（${error instanceof Error ? error.message : "网络错误"}），稍后再试`;
    }
  }
  await db
    .update(schema.capabilityEntries)
    .set({
      latestUpstreamAt,
      updateCheckedAt: checkedAt,
      updateStatus,
      updatedAt: checkedAt,
    })
    .where(eq(schema.capabilityEntries.id, row.id));
  return {
    refKey: row.refKey,
    name,
    updateStatus,
    latestUpstreamAt,
    updateCheckedAt: checkedAt.toISOString(),
    message,
  };
}

// Check every GitHub-installed capability with a repo link, five at a
// time: sequential checks could take 20 × 10s timeouts back to back and
// blow the action budget, while unbounded parallelism would hammer the
// GitHub API. Shared by checkAllCapabilityUpdates and
// initializeOptimizations so the two cannot drift.
async function checkAllCapabilityUpdateRows(ctx: Ctx): Promise<{
  checked: number;
  updateAvailable: string[];
  failed: string[];
}> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.capabilityEntries)
    .where(eq(schema.capabilityEntries.origin, "GitHub外装"))
    .orderBy(asc(schema.capabilityEntries.id));
  const eligible = rows.filter((r) => r.sourceUrl).slice(0, 20);
  const updateAvailable: string[] = [];
  const failed: string[] = [];
  for (let i = 0; i < eligible.length; i += 5) {
    const chunk = eligible.slice(i, i + 5);
    const results = await Promise.all(
      chunk.map((row) => checkOneCapabilityUpdate(ctx, row)),
    );
    for (const result of results) {
      if (result.updateStatus === "update_available") updateAvailable.push(result.name);
      if (result.updateStatus === "check_failed") failed.push(result.name);
    }
  }
  return { checked: eligible.length, updateAvailable, failed };
}

// ---- 能力库更新队列 helpers ----
type UpdateRequestRow = typeof schema.capabilityUpdateRequests.$inferSelect;

// Why an update stopped and asked the user to decide. The category is
// what approval memory compares: the user approving 继续更新 for one
// category must never be asked again for that same category
// (2026-12-25 实测回路：点继续→处理中→关掉重开又变回待拍板）.
const decisionReasonSchema = z.enum([
  "system_blocked",
  "suspicious_content",
  "missing_install",
  "local_changes",
  "needs_setup",
  "other",
]);
type DecisionReason = z.infer<typeof decisionReasonSchema>;

const DECISION_REASON_LABELS: Record<DecisionReason, string> = {
  system_blocked: "系统执行风险检查拦下",
  suspicious_content: "新版有可疑内容",
  missing_install: "找不到现有安装位置",
  local_changes: "本地改动会被新版覆盖",
  needs_setup: "需要新装依赖/改配置/跑安装或构建",
  other: "处理不了",
};

// Older rows (and agent write-backs that omit decisionReason) get
// their category inferred from the summary text, so approval memory
// still works for them. Order matters: a system-block summary often
// also mentions 可疑/投毒， and the block is the real stop reason.
function inferDecisionReason(summary: string | null): DecisionReason {
  const text = summary ?? "";
  if (/执行风险|风险检查|系统.*拦截|安全检查.*拦/.test(text)) {
    return "system_blocked";
  }
  if (/找不到.*安装|没有.*安装位置|无现有安装/.test(text)) {
    return "missing_install";
  }
  if (/本地改动|会被.*覆盖/.test(text)) return "local_changes";
  if (/新装依赖|改配置|安装脚本|构建脚本|编译新/.test(text)) {
    return "needs_setup";
  }
  if (/索要凭证|外发|混淆|远程代码|可疑/.test(text)) {
    return "suspicious_content";
  }
  return "other";
}

// The user already approved continuing past this exact stop reason
// and it stopped again for the same reason: closed for good, no
// retry/continue button, no bulk re-queue — until the upstream
// version changes.
function isApprovedRepeatBlock(row: {
  status: string;
  decisionApprovedAt: Date | null;
  approvedDecisionReason: DecisionReason | null;
  decisionReason: DecisionReason | null;
}): boolean {
  return (
    // Only a stopped request counts, and never permanently lock out retries on
    // generic/transient "other" failures (e.g. temporary network errors).
    (row.status === "failed" || row.status === "needs_decision") &&
    row.decisionApprovedAt !== null &&
    row.decisionReason !== null &&
    row.decisionReason !== "other" &&
    row.decisionReason === row.approvedDecisionReason
  );
}

const updateRequestSchema = z.object({
  id: z.number(),
  entryId: z.number().nullable(),
  refKey: z.string(),
  entryName: z.string(),
  sourceUrl: z.string().nullable(),
  type: z.enum(["update", "rollback"]),
  status: z.enum([
    "queued",
    "processing",
    "done",
    "needs_decision",
    "failed",
    "cancelled",
  ]),
  requestedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  fromVersion: z.string().nullable(),
  toVersion: z.string().nullable(),
  resultSummary: z.string().nullable(),
  decisionApprovedAt: z.string().nullable(),
  approvedDecisionReason: decisionReasonSchema.nullable(),
  decisionReason: decisionReasonSchema.nullable(),
  backupPath: z.string().nullable(),
  attempts: z.number(),
});
type UpdateRequestOut = z.infer<typeof updateRequestSchema>;

function serializeUpdateRequest(row: UpdateRequestRow): UpdateRequestOut {
  return {
    id: row.id,
    entryId: row.entryId,
    refKey: row.refKey,
    entryName: row.entryName,
    sourceUrl: row.sourceUrl,
    type: row.type,
    status: row.status,
    requestedAt: row.requestedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    fromVersion: row.fromVersion,
    toVersion: row.toVersion,
    resultSummary: row.resultSummary,
    decisionApprovedAt: row.decisionApprovedAt?.toISOString() ?? null,
    approvedDecisionReason: row.approvedDecisionReason,
    decisionReason: row.decisionReason,
    backupPath: row.backupPath,
    attempts: row.attempts,
  };
}

// Serialize queue writes in-process so a double-tap racing itself
// cannot slip two active rows past the check-then-insert (the partial
// unique index is the durable backstop).
let updateRequestChain: Promise<unknown> = Promise.resolve();
function withUpdateRequestLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = updateRequestChain.then(fn, fn);
  updateRequestChain = run.catch(() => undefined);
  return run;
}

async function findActiveUpdateRequest(
  ctx: Ctx,
  refKey: string,
): Promise<UpdateRequestRow | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.capabilityUpdateRequests)
    .where(
      and(
        eq(schema.capabilityUpdateRequests.refKey, refKey),
        inArray(schema.capabilityUpdateRequests.status, ["queued", "processing"]),
      ),
    )
    .orderBy(desc(schema.capabilityUpdateRequests.id))
    .limit(1);
  return row ?? null;
}

function buildUpdateTaskMessage(
  request: UpdateRequestRow,
  entry: CapabilityRow | null,
  previousSummary: string | null,
): string {
  const head =
    request.type === "rollback"
      ? `处理 Muse 仪表盘（空间 muse-yi-biao-pan）能力库的一条回滚请求：把「${request.entryName}」回滚到上一版。请求 id=${request.id}，refKey=${request.refKey}，备份位置 backupPath=${request.backupPath ?? "（未记录）"}，目标版本 toVersion=${request.toVersion ?? "（未记录）"}。`
      : `处理 Muse 仪表盘（空间 muse-yi-biao-pan）能力库的一条更新请求：你在页面点了「更新到新版」，把「${request.entryName}」更新到新版。请求 id=${request.id}，refKey=${request.refKey}，来源链接=${request.sourceUrl ?? entry?.sourceUrl ?? "（未记录）"}，当前安装日期/版本=${request.fromVersion ?? entry?.installedAt ?? entry?.version ?? "（未记录）"}，仓库最新提交=${entry?.latestUpstreamAt ?? "（未记录）"}。登记说明：${entry?.description ?? ""} 登记备注：${entry?.note ?? ""} 当前是否停用：${entry?.disabled ? "已停用（更新后保持停用）" : "启用中"}。`;
  const retryNote = previousSummary
    ? request.decisionApprovedAt
      ? `\n上一次处理结果：${previousSummary}。你已经在页面点「继续更新」拍板了（${request.decisionApprovedAt.toISOString()}，上次停下的原因类别=${request.approvedDecisionReason ?? "other"}），批准的是在安全边界内重新处理该上游内容，不是绕过系统执行风险检查，安全底线不解除。若上次是被系统执行风险检查拦下的，这次必须换只读路径：用 GitHub API tarball 只读获取新版（不用 git clone）、先列清单审文件列表、只把白名单文本/数据文件解到暂存目录审 diff 并以 0644 复制替换，全程不运行新版任何文件。不要把同一个问题再停回待拍板让你重点：还是同一原因类别处理不了就 mark failed（带 decisionReason），summary 写清已拍板仍被同一问题拦住、旧版没动、不用再点；只有出现不同类别的新问题才 mark needs_decision，并写明这是新问题、和上次已拍板的那个不同。不要拆命令或改写法绕过检查。`
      : `\n上一次处理结果：${previousSummary}。你已在页面再次确认重试，批准的是在安全边界内重新处理该上游内容，不是绕过系统执行风险检查，安全底线不解除。若上次是被系统执行风险检查拦下的，这次必须换只读路径：用 GitHub API tarball 只读获取新版（不用 git clone）、先列清单审文件列表、只把白名单文本/数据文件解到暂存目录审 diff 并以 0644 复制替换，全程不运行新版任何文件；再次被拦就 mark needs_decision（带 decisionReason=system_blocked）并写清被拦的具体步骤和文件，不要拆命令或改写法绕过。`
    : "";
  const body =
    request.type === "rollback"
      ? `步骤：1) 调 markCapabilityUpdateStatus({id:${request.id}, status:"processing"}) 认领，claimed=false 就立即退出不要双跑。2) 核对 backupPath 存在且在 ~/workspace/custom-skills/.backups/ 下，不存在就 mark failed 写清原因，不要乱恢复别的东西。3) 找到本机现有安装位置，先把当前版本另备份到 ~/workspace/custom-skills/.backups/<技能名>-pre-rollback-<YYYYMMDD-HHmm>/，再用 backupPath 的内容恢复到安装位置。4) 验证 SKILL.md 可读、文件清单对得上（程序类验证服务健康）；验证不过就恢复回滚前的当前版本并 mark failed。5) 成功调 markCapabilityUpdateStatus({id:${request.id}, status:"done", summary:"一句话回滚结果", toVersion:"${request.toVersion ?? ""}", backupPath:"回滚前那份备份的路径"})。已停用的项回滚后保持停用。`
      : `步骤：1) 调 markCapabilityUpdateStatus({id:${request.id}, status:"processing"}) 认领，claimed=false 就立即退出不要双跑。2) 按下面的安全底线拉新版到临时目录、审 diff、备份旧版、只装内容文件、验证。3) 成功调 markCapabilityUpdateStatus({id:${request.id}, status:"done", summary:"一句话写清这次更新改了什么", toVersion:"新版本日期YYYY-MM-DD或版本号", backupPath:"旧版备份路径"})；审出可疑或需要你拍板调 status:"needs_decision" 并带 decisionReason 类别、在 summary 写清原因、同时在主聊天通知你（你已拍板过的同一原因不要再 needs_decision，按上面说的 mark failed）；失败调 status:"failed" 并带 decisionReason、写清原因且保证旧版原样能用。不要只在聊天里汇报而不回写状态，页面靠回写显示进度。`;
  return `${head}${retryNote}\n${body}\n${UPDATE_SAFETY_INSTRUCTION}`;
}

// Spawn the background agent task for one queued request. If the task
// cannot even start, the request is marked failed in place (with the
// reason) so the card shows 失败+重试 instead of a queue entry that
// silently never moves; the daily-refresh sweep is the fallback for
// requests whose task died mid-flight.
async function spawnUpdateTask(
  ctx: Ctx,
  request: UpdateRequestRow,
  entry: CapabilityRow | null,
  previousSummary: string | null,
): Promise<UpdateRequestRow> {
  let failure: string | null = null;
  try {
    const result = await ctx.agent.spawnTask(
      buildUpdateTaskMessage(request, entry, previousSummary),
      {
        expectsAction: "markCapabilityUpdateStatus",
        dedupeKey: `capability-update-${request.id}-${request.attempts}-${request.requestedAt.getTime()}`,
      },
    );
    if (!result.ok) failure = result.error;
  } catch (error) {
    failure = error instanceof Error ? error.message : "后台任务启动失败";
  }
  if (!failure) return request;
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const [updated] = await db
    .update(schema.capabilityUpdateRequests)
    .set({
      status: "failed",
      finishedAt: now,
      resultSummary: `后台任务没启动起来：${failure}。点「重试」再试一次`,
    })
    .where(
      and(
        eq(schema.capabilityUpdateRequests.id, request.id),
        eq(schema.capabilityUpdateRequests.status, "queued"),
      ),
    )
    .returning();
  return updated ?? request;
}

// Create (or reuse) one update/rollback request and spawn its task.
// Caller validates eligibility; this owns dedupe + insert + spawn.
async function enqueueCapabilityUpdate(
  ctx: Ctx,
  args: {
    entry: CapabilityRow;
    type: "update" | "rollback";
    fromVersion: string | null;
    toVersion: string | null;
    backupPath: string | null;
    previousSummary: string | null;
    // Set only when this enqueue is the user tapping 继续更新 on a
    // needs_decision stop: approval memory for the new request.
    decisionApprovedAt?: Date | null;
    approvedDecisionReason?: DecisionReason | null;
  },
): Promise<{ request: UpdateRequestRow; alreadyQueued: boolean }> {
  const created = await withUpdateRequestLock(async () => {
    const active = await findActiveUpdateRequest(ctx, args.entry.refKey);
    if (active) {
      // A queued request nobody claimed for >30 minutes gets a fresh
      // task spawned (claim logic still prevents double-running);
      // a fresh one is simply returned so double-taps do nothing.
      const staleQueued =
        active.status === "queued" &&
        Date.now() - active.requestedAt.getTime() > 30 * 60_000;
      return { request: active, alreadyQueued: true, respawn: staleQueued };
    }
    const db = ctx.db<typeof schema>();
    try {
      const [row] = await db
        .insert(schema.capabilityUpdateRequests)
        .values({
          entryId: args.entry.id,
          refKey: args.entry.refKey,
          entryName: args.entry.name ?? args.entry.refKey,
          sourceUrl: args.entry.sourceUrl,
          type: args.type,
          status: "queued",
          requestedAt: new Date(),
          fromVersion: args.fromVersion,
          toVersion: args.toVersion,
          backupPath: args.backupPath,
          decisionApprovedAt: args.decisionApprovedAt ?? null,
          approvedDecisionReason: args.approvedDecisionReason ?? null,
          attempts: 0,
        })
        .returning();
      if (!row) throw new Error("排队没成功，再点一次");
      return { request: row, alreadyQueued: false, respawn: true };
    } catch (error) {
      // Partial-unique-index backstop: another writer won the race.
      const winner = await findActiveUpdateRequest(ctx, args.entry.refKey);
      if (winner) return { request: winner, alreadyQueued: true, respawn: false };
      throw error;
    }
  });
  if (!created.respawn) {
    return { request: created.request, alreadyQueued: created.alreadyQueued };
  }
  const spawned = await spawnUpdateTask(
    ctx,
    created.request,
    args.entry,
    args.previousSummary,
  );
  return { request: spawned, alreadyQueued: created.alreadyQueued };
}

async function loadCapabilityEntry(
  ctx: Ctx,
  refKey: string,
): Promise<CapabilityRow> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.capabilityEntries)
    .where(eq(schema.capabilityEntries.refKey, refKey))
    .limit(1);
  if (!row) throw new Error("没找到这条登记，先登记再更新");
  return row;
}

async function latestUpdateRequest(
  ctx: Ctx,
  refKey: string,
): Promise<UpdateRequestRow | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.capabilityUpdateRequests)
    .where(eq(schema.capabilityUpdateRequests.refKey, refKey))
    .orderBy(desc(schema.capabilityUpdateRequests.id))
    .limit(1);
  return row ?? null;
}

export const Actions = {
  getDashboard: defineAction({
    description:
      "Returns the latest dashboard snapshot (projects, tasks, skills, workspace dirs, services, spaces, memory overview), the capability-library registry entries, the user's pins and hand-added entries, and the refresh status.",
    request: z.object({}),
    response: z.object({
      snapshot: snapshotSchema.nullable(),
      quota: quotaSchema.nullable(),
      pins: z.array(
        z.object({
          id: z.number(),
          kind: z.enum(["project", "skill", "dir", "service", "task", "space"]),
          refKey: z.string(),
          label: z.string(),
        }),
      ),
      customEntries: z.array(
        z.object({
          id: z.number(),
          title: z.string(),
          note: z.string(),
          url: z.string().nullable(),
          createdAt: z.string(),
        }),
      ),
      capabilityEntries: z.array(capabilityEntrySchema),
      // Newest capability update/rollback requests first; the page
      // shows each item's latest request state in place and polls
      // getCapabilityUpdateStatus (lightweight) while any is active.
      capabilityUpdateRequests: z.array(updateRequestSchema),
      capabilityCategoryStates: z.array(
        z.object({ category: categorySchema, disabled: z.boolean() }),
      ),
      showSystemCapabilities: z.boolean(),
      // Newest service status transitions first （掉线/恢复前后对比）.
      serviceEvents: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          fromStatus: z.enum(["connected", "not_connected", "unknown", "missing"]),
          toStatus: z.enum(["connected", "not_connected", "unknown", "missing"]),
          changedAt: z.string(),
          acknowledgedAt: z.string().nullable(),
        }),
      ),
      status: refreshStatusSchema,
      sectionStatuses: z.object({
        quota: refreshStatusSchema,
        projects: refreshStatusSchema,
        tasks: refreshStatusSchema,
        spaces: refreshStatusSchema,
        dirs: refreshStatusSchema,
        services: refreshStatusSchema,
        memory: refreshStatusSchema,
      }),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [snapRow] = await db
        .select()
        .from(schema.snapshots)
        .where(eq(schema.snapshots.id, 1))
        .limit(1);
      let snapshot: Snapshot | null = null;
      if (snapRow) {
        try {
          const parsed = snapshotSchema.safeParse(JSON.parse(snapRow.payload));
          if (parsed.success) snapshot = parsed.data;
        } catch {
          snapshot = null;
        }
      }
      const [quotaRow] = await db
        .select()
        .from(schema.quotaState)
        .where(eq(schema.quotaState.id, 1))
        .limit(1);
      let quota: Quota | null = null;
      if (quotaRow) {
        try {
          const parsed = quotaSchema.safeParse(JSON.parse(quotaRow.payload));
          if (parsed.success) quota = parsed.data;
        } catch {
          quota = null;
        }
      }
      const pinRows = await db.select().from(schema.pins).orderBy(asc(schema.pins.id));
      const entryRows = await db
        .select()
        .from(schema.customEntries)
        .orderBy(asc(schema.customEntries.id));
      const capabilityRows = await db
        .select()
        .from(schema.capabilityEntries)
        .orderBy(asc(schema.capabilityEntries.id));
      const categoryStateRows = await db
        .select()
        .from(schema.capabilityCategoryStates);
      const updateRequestRows = await db
        .select()
        .from(schema.capabilityUpdateRequests)
        .orderBy(desc(schema.capabilityUpdateRequests.id))
        .limit(100);
      const [displayPref] = await db
        .select()
        .from(schema.capabilityDisplayPrefs)
        .where(eq(schema.capabilityDisplayPrefs.id, 1))
        .limit(1);
      const serviceEventRows = await db
        .select()
        .from(schema.serviceEvents)
        .orderBy(desc(schema.serviceEvents.id))
        .limit(40);
      return {
        snapshot,
        quota,
        pins: pinRows.map((p) => ({
          id: p.id,
          kind: p.kind,
          refKey: p.refKey,
          label: p.label,
        })),
        customEntries: entryRows.map((e) => ({
          id: e.id,
          title: e.title,
          note: e.note,
          url: e.url,
          createdAt: e.createdAt.toISOString(),
        })),
        capabilityEntries: capabilityRows.map((c) => ({
          id: c.id,
          refKey: c.refKey,
          name: c.name,
          category: c.category,
          origin: c.origin,
          description: c.description,
          sourceUrl: c.sourceUrl,
          installedAt: c.installedAt,
          version: c.version,
          status: c.status,
          note: c.note,
          disabled: c.disabled,
          lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
          useCount: c.useCount,
          latestUpstreamAt: c.latestUpstreamAt,
          updateCheckedAt: c.updateCheckedAt?.toISOString() ?? null,
          updateStatus: c.updateStatus,
          disabledAt: c.disabledAt?.toISOString() ?? null,
          disableExecutedAt: c.disableExecutedAt?.toISOString() ?? null,
          updatedAt: c.updatedAt.toISOString(),
        })),
        capabilityUpdateRequests: updateRequestRows.map(serializeUpdateRequest),
        capabilityCategoryStates: categoryStateRows.map((s) => ({
          category: s.category,
          disabled: s.disabled,
        })),
        showSystemCapabilities: displayPref?.showSystem ?? false,
        serviceEvents: serviceEventRows.map((e) => ({
          id: e.id,
          name: e.name,
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          changedAt: e.changedAt.toISOString(),
          acknowledgedAt: e.acknowledgedAt?.toISOString() ?? null,
        })),
        status: await refreshStatus(ctx, REFRESH_KEY),
        sectionStatuses: await (async () => {
          const [quota, projects, tasks, spaces, dirs, services, memory] =
            await Promise.all([
              refreshStatus(ctx, sectionKey("quota")),
              refreshStatus(ctx, sectionKey("projects")),
              refreshStatus(ctx, sectionKey("tasks")),
              refreshStatus(ctx, sectionKey("spaces")),
              refreshStatus(ctx, sectionKey("dirs")),
              refreshStatus(ctx, sectionKey("services")),
              refreshStatus(ctx, sectionKey("memory")),
            ]);
          return { quota, projects, tasks, spaces, dirs, services, memory };
        })(),
      };
    },
  }),

  refreshDashboard: defineAction({
    description:
      "Starts a background refresh of the dashboard snapshot: the user's agent re-reads goals, scheduled tasks, skills, workspace files, connected services and memory overview, then saves via saveSnapshot.",
    request: z.object({}),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx) {
      assertOwner(ctx);
      const status = await startBackgroundRefresh(ctx, REFRESH_KEY, {
        message: REFRESH_MESSAGE,
        expectsAction: "saveSnapshot",
        timeoutMs: 300_000,
        label: "仪表盘数据",
      });
      ctx.invalidateQueries();
      return { status };
    },
  }),

  saveSnapshot: defineAction({
    description:
      "Saves a freshly collected dashboard snapshot (called by the refresh task with real local data). Replaces the previous snapshot; pins and hand-added entries are untouched.",
    request: z.object({ snapshot: snapshotSchema }),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const status = await finishBackgroundRefresh(ctx, REFRESH_KEY, {
        data: args.snapshot,
        label: "仪表盘数据",
        isEmpty: (s) => s.skills.length === 0 && s.dirs.length === 0,
        save: async (s) => {
          await withSnapshotWriteLock(async () => {
            // 前后对比：先读旧快照的服务状态，写新快照后把变化记成
            // 掉线/恢复事件；没有旧快照就没有对比基准，不编造事件。
            const [oldRow] = await db
              .select()
              .from(schema.snapshots)
              .where(eq(schema.snapshots.id, 1))
              .limit(1);
            let oldServices: ServiceItem[] | null = null;
            if (oldRow) {
              try {
                const parsed = snapshotSchema.safeParse(JSON.parse(oldRow.payload));
                if (parsed.success) oldServices = parsed.data.services;
              } catch {
                oldServices = null;
              }
            }
            const collected = new Date(s.collectedAt);
            const collectedAt = Number.isNaN(collected.getTime())
              ? new Date()
              : collected;
            // Normalize an unparseable collectedAt in the payload too,
            // so the page never renders the raw broken string or
            // silently skips the staleness check.
            const payload = JSON.stringify({
              ...s,
              collectedAt: collectedAt.toISOString(),
            });
            await db
              .insert(schema.snapshots)
              .values({ id: 1, payload, collectedAt })
              .onConflictDoUpdate({
                target: schema.snapshots.id,
                set: { payload, collectedAt },
              });
            await recordServiceEvents(ctx, oldServices, s.services);
          });
        },
      });
      // A full refresh re-collected every snapshot section, so each
      // section's own status line truthfully shows this success time.
      if (!status.error) {
        for (const section of ["projects", "tasks", "spaces", "dirs", "services", "memory"] as const) {
          await finishBackgroundRefresh(ctx, sectionKey(section), {
            data: { section, ok: true },
            label: SECTION_LABEL[section],
            save: async () => {},
          });
        }
      }
      ctx.invalidateQueries();
      return { status };
    },
  }),

  refreshSection: defineAction({
    description:
      "Starts a scoped background refresh of one dashboard section (quota, projects, tasks, spaces health lights, workspace dirs, services or memory overview): the user's agent re-collects only that slice and writes it back via saveSnapshotSection or saveQuota. The section's status in getDashboard shows running, success time or failure.",
    request: z.object({ section: agentSectionSchema }),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const status = await startBackgroundRefresh(ctx, sectionKey(args.section), {
        message: SECTION_MESSAGES[args.section],
        expectsAction: args.section === "quota" ? "saveQuota" : "saveSnapshotSection",
        timeoutMs: 300_000,
        label: SECTION_LABEL[args.section],
      });
      ctx.invalidateQueries();
      return { status };
    },
  }),

  saveSnapshotSection: defineAction({
    description:
      "Merges one freshly collected dashboard section (projects, tasks, spaces, dirs, services or memory) into the stored snapshot, leaving other sections untouched; called by a per-section refresh task with real local data.",
    request: z.object({
      section: z.enum(["projects", "tasks", "spaces", "dirs", "services", "memory"]),
      data: z.object({
        projects: projectsSchema.optional(),
        tasks: tasksSchema.optional(),
        systemTaskCount: z.number().int().nonnegative().optional(),
        spaces: spacesSchema.optional(),
        dirs: dirsSchema.optional(),
        workspaceTotalBytes: z.number().int().nonnegative().optional(),
        workspaceFileCount: z.number().int().nonnegative().optional(),
        services: servicesSchema.optional(),
        memory: memorySchema.optional(),
      }),
    }),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx, args) {
      const required: Record<string, unknown> = {
        projects: args.data.projects,
        tasks: args.data.tasks,
        spaces: args.data.spaces,
        dirs: args.data.dirs,
        services: args.data.services,
        memory: args.data.memory,
      };
      if (required[args.section] === undefined) {
        throw new Error(`这次没带 ${SECTION_LABEL[args.section]} 的数据，没写入`);
      }
      // Companion fields the section's own numbers depend on: without
      // them the merged snapshot would pair fresh rows with stale
      // totals/counts and quietly misreport.
      if (args.section === "tasks" && args.data.systemTaskCount === undefined) {
        throw new Error("这次没带 systemTaskCount（系统任务数量），没写入，补上再重试");
      }
      if (
        args.section === "dirs" &&
        (args.data.workspaceTotalBytes === undefined ||
          args.data.workspaceFileCount === undefined)
      ) {
        throw new Error(
          "这次没带 workspaceTotalBytes/workspaceFileCount（工作区总量），没写入，补上再重试",
        );
      }
      const db = ctx.db<typeof schema>();
      const status = await finishBackgroundRefresh(ctx, sectionKey(args.section), {
        data: { section: args.section, ok: true },
        label: SECTION_LABEL[args.section],
        save: async () => {
          await withSnapshotWriteLock(async () => {
            const [snapRow] = await db
              .select()
              .from(schema.snapshots)
              .where(eq(schema.snapshots.id, 1))
              .limit(1);
            let base: Snapshot | null = null;
            if (snapRow) {
              try {
                const parsed = snapshotSchema.safeParse(JSON.parse(snapRow.payload));
                if (parsed.success) base = parsed.data;
              } catch {
                base = null;
              }
            }
            // Only the named section's slice is replaced. Fields for
            // other sections that happen to ride along in `data` are
            // ignored, so a scoped refresh can never overwrite a
            // section it did not collect (or log service events for
            // services it never checked).
            const section = args.section;
            const merged: Snapshot = {
              collectedAt: base?.collectedAt ?? new Date().toISOString(),
              workspaceTotalBytes:
                section === "dirs"
                  ? (args.data.workspaceTotalBytes ?? 0)
                  : (base?.workspaceTotalBytes ?? 0),
              workspaceFileCount:
                section === "dirs"
                  ? (args.data.workspaceFileCount ?? 0)
                  : (base?.workspaceFileCount ?? 0),
              projects:
                section === "projects"
                  ? (args.data.projects ?? [])
                  : (base?.projects ?? []),
              tasks:
                section === "tasks" ? (args.data.tasks ?? []) : (base?.tasks ?? []),
              systemTaskCount:
                section === "tasks"
                  ? (args.data.systemTaskCount ?? 0)
                  : (base?.systemTaskCount ?? 0),
              skills: base?.skills ?? [],
              dirs: section === "dirs" ? (args.data.dirs ?? []) : (base?.dirs ?? []),
              services:
                section === "services"
                  ? (args.data.services ?? [])
                  : (base?.services ?? []),
              spaces:
                section === "spaces" ? (args.data.spaces ?? []) : (base?.spaces ?? []),
              memory:
                section === "memory"
                  ? (args.data.memory ?? {
                      longTermEntries: 0,
                      dailyNoteCount: 0,
                      latestDailyDate: null,
                      lastUpdated: null,
                      peopleCount: 0,
                      groupsCount: 0,
                    })
                  : (base?.memory ?? {
                      longTermEntries: 0,
                      dailyNoteCount: 0,
                      latestDailyDate: null,
                      lastUpdated: null,
                      peopleCount: 0,
                      groupsCount: 0,
                    }),
            };
            // Only the refreshed slice is replaced; collectedAt stays the
            // full-snapshot time so overall staleness is never disguised.
            const mergedCollectedRaw = new Date(merged.collectedAt);
            const mergedCollected = Number.isNaN(mergedCollectedRaw.getTime())
              ? new Date()
              : mergedCollectedRaw;
            const payload = JSON.stringify({
              ...merged,
              collectedAt: mergedCollected.toISOString(),
            });
            await db
              .insert(schema.snapshots)
              .values({ id: 1, payload, collectedAt: mergedCollected })
              .onConflictDoUpdate({
                target: schema.snapshots.id,
                set: { payload, collectedAt: mergedCollected },
              });
            // 分区刷新换了服务列表时同样做前后对比记事件。
            if (section === "services" && args.data.services) {
              await recordServiceEvents(
                ctx,
                base?.services ?? null,
                args.data.services,
              );
            }
          });
        },
      });
      ctx.invalidateQueries();
      return { status };
    },
  }),

  saveQuota: defineAction({
    description:
      "Saves the quota-card state: Muse weekly quota, the non-expiring invite-reward pool (used % and remaining tokens from a real subscription-status check) plus GitHub Actions quota per account (github part is github_quota.py --json verbatim, snake_case). Called by the refresh task or the main conversation after a real check; never estimate or hardcode missing numbers.",
    request: z.object({ quota: quotaSchema }),
    response: z.object({
      ok: z.boolean(),
      accounts: z.number(),
      status: refreshStatusSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const status = await finishBackgroundRefresh(ctx, sectionKey("quota"), {
        data: { section: "quota", ok: true },
        label: SECTION_LABEL.quota,
        save: async () => {
          await db
            .insert(schema.quotaState)
            .values({ id: 1, payload: JSON.stringify(args.quota), updatedAt: new Date() })
            .onConflictDoUpdate({
              target: schema.quotaState.id,
              set: { payload: JSON.stringify(args.quota), updatedAt: new Date() },
            });
        },
      });
      ctx.invalidateQueries();
      return {
        ok: !status.error,
        accounts: args.quota.github.accounts.length,
        status,
      };
    },
  }),

  seedQuotaCard: defineAction({
    description:
      "Seeds the quota card with placeholder example data only if no quota state exists yet; never overwrites later refreshes.",
    request: z.object({}),
    response: z.object({ seeded: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.quotaState)
        .where(eq(schema.quotaState.id, 1))
        .limit(1);
      if (existing) return { seeded: false };
      const inserted = await db
        .insert(schema.quotaState)
        .values({
          id: 1,
          payload: JSON.stringify(QUOTA_SEED),
          updatedAt: new Date(),
        })
        .onConflictDoNothing({ target: schema.quotaState.id })
        .returning();
      if (inserted.length === 0) return { seeded: false };
      ctx.invalidateQueries();
      return { seeded: true };
    },
  }),

  togglePin: defineAction({
    description:
      "Pins or unpins a dashboard item (project, skill, directory, service, task or space) for the user; returns whether it is now pinned.",
    request: z.object({
      kind: z.enum(["project", "skill", "dir", "service", "task", "space"]),
      refKey: z.string().trim().min(1).max(200),
      label: z.string().trim().min(1).max(160),
    }),
    response: z.object({ pinned: z.boolean() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.pins)
        .where(and(eq(schema.pins.kind, args.kind), eq(schema.pins.refKey, args.refKey)))
        .limit(1);
      if (existing) {
        await db.delete(schema.pins).where(eq(schema.pins.id, existing.id));
        ctx.invalidateQueries();
        return { pinned: false };
      }
      // onConflictDoNothing: a double-tap racing itself must not throw
      // on the unique index; the pin exists either way.
      await db
        .insert(schema.pins)
        .values({ kind: args.kind, refKey: args.refKey, label: args.label })
        .onConflictDoNothing({
          target: [schema.pins.kind, schema.pins.refKey],
        });
      ctx.invalidateQueries();
      return { pinned: true };
    },
  }),

  addCustomEntry: defineAction({
    description:
      "Adds a hand-added entry to the dashboard (a name, optional note and optional link) that the user wants kept on the page.",
    request: z.object({
      title: z.string().trim().min(1, "先填个名字").max(60),
      note: z.string().trim().max(200).default(""),
      url: z.string().trim().max(500).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      let url: string | null = null;
      if (args.url) {
        let parsed: URL;
        try {
          parsed = new URL(args.url);
        } catch {
          throw new Error("链接格式不对，检查一下再存");
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("链接只支持 http 或 https 开头");
        }
        url = parsed.toString();
      }
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.customEntries)
        .values({ title: args.title, note: args.note, url })
        .returning();
      if (!inserted) throw new Error("保存失败，再试一次");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  deleteCustomEntry: defineAction({
    description: "Deletes a hand-added dashboard entry by id.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const deleted = await db
        .delete(schema.customEntries)
        .where(eq(schema.customEntries.id, args.id))
        .returning();
      ctx.invalidateQueries();
      return { ok: deleted.length > 0 };
    },
  }),

  upsertCapability: defineAction({
    description:
      "Registers or edits one capability-library entry (an external tool, a skill, a connected service or a space) with its category, origin, source link, install date, version and usage status; pass refKey to edit an existing item, omit it to register a new one.",
    request: z.object({
      refKey: z.string().trim().max(200).default(""),
      fields: capabilityFieldsSchema,
    }),
    response: z.object({ refKey: z.string() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const f = args.fields;
      const db = ctx.db<typeof schema>();
      const existingRows = await db.select().from(schema.capabilityEntries);
      const existing = args.refKey
        ? existingRows.find((r) => r.refKey === args.refKey)
        : undefined;
      const isDerivedRef = /^(skill|service|space):/.test(args.refKey);
      // Partial merge: an omitted field keeps the stored value, an
      // explicit empty string clears it. Editing a derived item
      // therefore does not freeze its snapshot name/category/
      // description into the registry unless the user changed them.
      const values = {
        name: f.name === undefined ? (existing?.name ?? null) : f.name || null,
        category: f.category ?? existing?.category ?? null,
        origin: f.origin ?? existing?.origin ?? null,
        description:
          f.description === undefined
            ? (existing?.description ?? null)
            : f.description || null,
        sourceUrl:
          f.sourceUrl === undefined
            ? (existing?.sourceUrl ?? null)
            : cleanSourceUrl(f.sourceUrl),
        installedAt:
          f.installedAt === undefined
            ? (existing?.installedAt ?? null)
            : f.installedAt || null,
        version:
          f.version === undefined ? (existing?.version ?? null) : f.version || null,
        status: f.status ?? existing?.status ?? null,
        note: f.note === undefined ? (existing?.note ?? null) : f.note || null,
        updatedAt: new Date(),
      };
      // A brand-new standalone registration needs a name, category and
      // origin, or the client cannot place it on any card (it would be
      // registered but invisible). Derived overrides may stay partial.
      if (!existing && !isDerivedRef) {
        if (!values.name) throw new Error("先填个名称");
        if (!values.category) throw new Error("先选个用途分类");
        if (!values.origin) throw new Error("先选个来历");
      }
      if (
        values.name &&
        values.origin &&
        (!existing || values.name !== existing.name || values.origin !== existing.origin)
      ) {
        // 防重复登记：同名（忽略大小写/空格/标点）同来历已有一条时
        // 不再新建、改名也不能撞上另一条，免得能力库越登记越重复；
        // 真要改就编辑那一条，已经重复的在能力库里预览合并。名称
        // 没变的编辑不查，免得已合并到同一张卡的多条登记互相挡路。
        const dupe = existingRows.find(
          (r) =>
            r.refKey !== args.refKey &&
            r.name &&
            r.origin === values.origin &&
            normalizeCapabilityName(r.name) ===
              normalizeCapabilityName(values.name ?? ""),
        );
        if (dupe) {
          throw new Error(
            `「${dupe.name}」已经登记过了（${dupe.refKey}），不用重复登记；要改信息就编辑那一条`,
          );
        }
      }
      const refKey =
        args.refKey ||
        `entry:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      await db
        .insert(schema.capabilityEntries)
        .values({ refKey, ...values })
        .onConflictDoUpdate({
          target: schema.capabilityEntries.refKey,
          set: values,
        });
      ctx.invalidateQueries();
      return { refKey };
    },
  }),

  deleteCapability: defineAction({
    description:
      "Removes a capability-library registry entry by refKey; for snapshot-derived items this clears the user's overrides back to defaults, for standalone registrations it unregisters the item.",
    request: z.object({ refKey: z.string().trim().min(1).max(200) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const deleted = await db
        .delete(schema.capabilityEntries)
        .where(eq(schema.capabilityEntries.refKey, args.refKey))
        .returning();
      ctx.invalidateQueries();
      return { ok: deleted.length > 0 };
    },
  }),

  seedCapabilityLibrary: defineAction({
    description:
      "Seeds the capability library once with placeholder example registrations; insert-or-ignore, so it never overwrites later edits.",
    request: z.object({}),
    response: z.object({ seeded: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      let seeded = 0;
      for (const item of CAPABILITY_SEED) {
        const inserted = await db
          .insert(schema.capabilityEntries)
          .values(item)
          .onConflictDoNothing({ target: schema.capabilityEntries.refKey })
          .returning();
        seeded += inserted.length;
      }
      ctx.invalidateQueries();
      return { seeded };
    },
  }),

  setCapabilityDisabled: defineAction({
    description:
      "Turns one capability-library item on or off by refKey and persists the switch. For system skills this is a soft switch only (the agent must not proactively use it and warns first); it does not uninstall anything.",
    request: z.object({
      refKey: z.string().trim().min(1).max(200),
      disabled: z.boolean(),
    }),
    response: z.object({ refKey: z.string(), disabled: z.boolean() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // Disabling starts a pending real-disable (for custom skills /
      // GitHub installs the agent still has to move/stop it, then call
      // markDisableExecuted); re-enabling clears that pending state.
      const linkage = args.disabled
        ? { disabledAt: now, disableExecutedAt: null }
        : { disabledAt: null, disableExecutedAt: null };
      await db
        .insert(schema.capabilityEntries)
        .values({
          refKey: args.refKey,
          disabled: args.disabled,
          ...linkage,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.capabilityEntries.refKey,
          set: { disabled: args.disabled, ...linkage, updatedAt: now },
        });
      ctx.invalidateQueries();
      return { refKey: args.refKey, disabled: args.disabled };
    },
  }),

  setCategoryDisabled: defineAction({
    description:
      "Turns a whole capability-library category （视频与媒体/文档与办公/项目与运营/生活服务/财务/健康/沟通与社交/系统与工具） on or off and persists the switch.",
    request: z.object({
      category: categorySchema,
      disabled: z.boolean(),
    }),
    response: z.object({ category: categorySchema, disabled: z.boolean() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.capabilityCategoryStates)
        .values({
          category: args.category,
          disabled: args.disabled,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.capabilityCategoryStates.category,
          set: { disabled: args.disabled, updatedAt: new Date() },
        });
      ctx.invalidateQueries();
      return { category: args.category, disabled: args.disabled };
    },
  }),

  setShowSystemCapabilities: defineAction({
    description:
      "Persists whether the capability library shows the system-built-in items; they are hidden by default so only custom skills, GitHub installs, connected services and built spaces are listed.",
    request: z.object({ showSystem: z.boolean() }),
    response: z.object({ showSystem: z.boolean() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.capabilityDisplayPrefs)
        .values({ id: 1, showSystem: args.showSystem, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.capabilityDisplayPrefs.id,
          set: { showSystem: args.showSystem, updatedAt: new Date() },
        });
      ctx.invalidateQueries();
      return { showSystem: args.showSystem };
    },
  }),

  logCapabilityUsage: defineAction({
    description:
      "Records one real use of a capability-library item (by id, refKey or name) after the agent actually uses it: increments the use count and updates last-used time, so 常用/偶尔/没用过 can be derived from real records instead of estimates. Pass usedAt only to backfill a past use.",
    request: z.object({
      id: z.number().int().positive().optional(),
      refKey: z.string().trim().max(200).optional(),
      name: z.string().trim().max(80).optional(),
      usedAt: z.string().trim().max(40).optional(),
    }),
    response: z.object({
      refKey: z.string(),
      name: z.string().nullable(),
      useCount: z.number(),
      lastUsedAt: z.string(),
    }),
    async handler(ctx, args) {
      if (!args.id && !args.refKey && !args.name) {
        throw new Error("要指明是哪一项：传 id、refKey 或名称");
      }
      const usedAt = args.usedAt ? new Date(args.usedAt) : new Date();
      if (Number.isNaN(usedAt.getTime())) throw new Error("usedAt 时间格式不对");
      if (usedAt.getTime() > Date.now() + 5 * 60_000) {
        throw new Error("usedAt 不能是未来时间");
      }
      const db = ctx.db<typeof schema>();
      let row: CapabilityRow | undefined;
      if (args.id) {
        [row] = await db
          .select()
          .from(schema.capabilityEntries)
          .where(eq(schema.capabilityEntries.id, args.id))
          .limit(1);
        if (!row) throw new Error("没找到这个 id 的能力登记");
      } else if (args.refKey) {
        [row] = await db
          .select()
          .from(schema.capabilityEntries)
          .where(eq(schema.capabilityEntries.refKey, args.refKey))
          .limit(1);
      } else if (args.name) {
        const named = await db
          .select()
          .from(schema.capabilityEntries)
          .where(eq(schema.capabilityEntries.name, args.name));
        if (named.length > 1) {
          // 同名多条时不猜记到哪条，免得使用记录记错对象；先在
          // 能力库里把重复的合并掉，或改传 refKey 指明。
          throw new Error(
            `有 ${named.length} 条登记都叫「${args.name}」（${named
              .map((r) => r.refKey)
              .join("、")}），请传 refKey 指明，或先在能力库合并重复项`,
          );
        }
        [row] = named;
        if (!row) {
          // No registry row under that name: resolve it against the
          // snapshot's derived items (skill slug, service name, space
          // name/slug) so the record lands on that item's override row.
          // The old fallback created a name-only entry:* row with no
          // category/origin, which no card ever displayed — the use
          // was recorded but invisible.
          const [snapRow] = await db
            .select()
            .from(schema.snapshots)
            .where(eq(schema.snapshots.id, 1))
            .limit(1);
          let snapshot: Snapshot | null = null;
          if (snapRow) {
            try {
              const parsed = snapshotSchema.safeParse(JSON.parse(snapRow.payload));
              if (parsed.success) snapshot = parsed.data;
            } catch {
              snapshot = null;
            }
          }
          const candidates = new Set<string>();
          if (snapshot) {
            for (const s of snapshot.skills) {
              if (s.name === args.name) candidates.add(`skill:${s.name}`);
            }
            for (const s of snapshot.services) {
              if (s.name === args.name) candidates.add(`service:${s.name}`);
            }
            for (const s of snapshot.spaces) {
              if (s.name === args.name || s.slug === args.name) {
                candidates.add(`space:${s.slug}`);
              }
            }
          }
          if (candidates.size > 1) {
            throw new Error(
              `「${args.name}」对应多项（${[...candidates].join("、")}），请传 refKey 指明`,
            );
          }
          const derivedRefKey = [...candidates][0];
          if (!derivedRefKey) {
            throw new Error(
              `没找到叫「${args.name}」的能力登记或技能/服务/空间，先登记再记使用，或传 refKey 指明`,
            );
          }
          [row] = await db
            .select()
            .from(schema.capabilityEntries)
            .where(eq(schema.capabilityEntries.refKey, derivedRefKey))
            .limit(1);
          if (!row) {
            const [inserted] = await db
              .insert(schema.capabilityEntries)
              .values({
                refKey: derivedRefKey,
                lastUsedAt: usedAt,
                useCount: 1,
                updatedAt: new Date(),
              })
              .onConflictDoUpdate({
                target: schema.capabilityEntries.refKey,
                set: {
                  lastUsedAt: sql`max(coalesce(${schema.capabilityEntries.lastUsedAt}, 0), ${usedAt.getTime()})`,
                  useCount: sql`${schema.capabilityEntries.useCount} + 1`,
                  updatedAt: new Date(),
                },
              })
              .returning();
            if (!inserted) throw new Error("记录使用失败，再试一次");
            ctx.invalidateQueries();
            return {
              refKey: inserted.refKey,
              name: inserted.name ?? args.name,
              useCount: inserted.useCount,
              lastUsedAt: (inserted.lastUsedAt ?? usedAt).toISOString(),
            };
          }
        }
      }
      if (!row) {
        // refKey given but no row yet: only derived items (skill:/
        // service:/space:) may get a fresh override row this way. An
        // unknown entry:* refKey is almost certainly a typo, and a
        // name-less row for it would be invisible on every card.
        if (!args.refKey || !/^(skill|service|space):/.test(args.refKey)) {
          throw new Error(
            `没找到登记 ${args.refKey ?? ""}，先登记再记使用（派生项用 skill:/service:/space: 开头的 refKey）`,
          );
        }
        const [inserted] = await db
          .insert(schema.capabilityEntries)
          .values({
            refKey: args.refKey,
            lastUsedAt: usedAt,
            useCount: 1,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: schema.capabilityEntries.refKey,
            set: {
              lastUsedAt: sql`max(coalesce(${schema.capabilityEntries.lastUsedAt}, 0), ${usedAt.getTime()})`,
              useCount: sql`${schema.capabilityEntries.useCount} + 1`,
              updatedAt: new Date(),
            },
          })
          .returning();
        if (!inserted) throw new Error("记录使用失败，再试一次");
        ctx.invalidateQueries();
        return {
          refKey: inserted.refKey,
          name: inserted.name,
          useCount: inserted.useCount,
          lastUsedAt: (inserted.lastUsedAt ?? usedAt).toISOString(),
        };
      }
      // Atomic increment: two uses logged at the same moment must both
      // count, and lastUsedAt only ever moves forward (backfills of
      // older uses do not rewind it).
      const [updated] = await db
        .update(schema.capabilityEntries)
        .set({
          lastUsedAt: sql`max(coalesce(${schema.capabilityEntries.lastUsedAt}, 0), ${usedAt.getTime()})`,
          useCount: sql`${schema.capabilityEntries.useCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(schema.capabilityEntries.id, row.id))
        .returning();
      if (!updated) throw new Error("记录使用失败，再试一次");
      ctx.invalidateQueries();
      return {
        refKey: updated.refKey,
        name: updated.name,
        useCount: updated.useCount,
        lastUsedAt: (updated.lastUsedAt ?? usedAt).toISOString(),
      };
    },
  }),

  checkCapabilityUpdate: defineAction({
    description:
      "Checks one GitHub-installed capability for updates: reads the source repo's latest commit date from the public GitHub API and compares it with the registered install date, marking 可更新 when newer. Checking never downloads anything; the user then taps 更新到新版 (requestCapabilityUpdate) to queue the audited update. Records 无法检查 honestly on failure.",
    request: z.object({ refKey: z.string().trim().min(1).max(200) }),
    response: z.object({
      refKey: z.string(),
      name: z.string(),
      updateStatus: z.enum(["update_available", "up_to_date", "check_failed", "unknown"]),
      latestUpstreamAt: z.string().nullable(),
      updateCheckedAt: z.string(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.capabilityEntries)
        .where(eq(schema.capabilityEntries.refKey, args.refKey))
        .limit(1);
      if (!row) throw new Error("没找到这条登记，先登记再检查更新");
      if (!row.sourceUrl) throw new Error("这条没登记来源链接，无法检查更新");
      const result = await checkOneCapabilityUpdate(ctx, row);
      ctx.invalidateQueries();
      return result;
    },
  }),

  checkAllCapabilityUpdates: defineAction({
    description:
      "Checks every GitHub-installed capability that has a repo link for updates (latest commit vs install date) and reports which have updates available and which could not be checked. Checking only marks 可更新; installing happens only when the user taps 更新到新版 (requestCapabilityUpdate), which queues an audited background update.",
    request: z.object({}),
    response: z.object({
      checked: z.number(),
      updateAvailable: z.array(z.string()),
      failed: z.array(z.string()),
    }),
    async handler(ctx) {
      assertOwner(ctx);
      const result = await checkAllCapabilityUpdateRows(ctx);
      ctx.invalidateQueries();
      return result;
    },
  }),

  requestCapabilityUpdate: defineAction({
    description:
      "Queues an update for one GitHub-installed capability that is confirmed to have a new version （页面点「更新到新版」/「继续更新」） and immediately starts a background agent task that claims the request, fetches the new version read-only via the GitHub API tarball (never git clone), audits the upstream diff (whitelist content files only, never runs install scripts), backs up the old version, installs, verifies and writes the outcome back via markCapabilityUpdateStatus. Tapping 继续更新 on a needs_decision stop records the approval (time + reason category) on the new request, so the same stop reason never bounces back to needs_decision asking again. If the same item already has a queued/processing request, that existing request is returned instead of queueing a duplicate.",
    request: z.object({ refKey: z.string().trim().min(1).max(200) }),
    response: z.object({
      request: updateRequestSchema,
      alreadyQueued: z.boolean(),
    }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const entry = await loadCapabilityEntry(ctx, args.refKey);
      const active = await findActiveUpdateRequest(ctx, entry.refKey);
      if (!active) {
        if (entry.origin !== "GitHub外装" || !entry.sourceUrl) {
          throw new Error("只有 GitHub 外装且登记了来源链接的项能这样更新");
        }
        if (!parseGitHubRepo(entry.sourceUrl)) {
          throw new Error("来源不是 GitHub 仓库链接，无法自动更新");
        }
        if (entry.updateStatus === "up_to_date") {
          throw new Error("已经是最新版，不用更新");
        }
        if (entry.updateStatus !== "update_available") {
          throw new Error("还没确认有新版，先点「检查更新」查一下");
        }
      }
      const previous = await latestUpdateRequest(ctx, entry.refKey);
      const toVersion = entry.latestUpstreamAt?.slice(0, 10) ?? null;
      // Already approved once and stopped again for the same reason
      // on this same upstream version: do not queue another round
      // and do not ask again. A newer upstream version reopens it.
      if (
        (previous?.status === "failed" ||
          previous?.status === "needs_decision") &&
        isApprovedRepeatBlock(previous) &&
        previous.toVersion !== null &&
        previous.toVersion === toVersion
      ) {
        throw new Error(
          "已经拍板处理过了，还是被同一个问题拦住，不用再点；旧版照常用，等新版再变或Muse在聊天里找到别的办法再处理",
        );
      }
      // A needs_decision row that already carries approval for the
      // same reason is a repeat stop, not a fresh decision: same
      // version was refused above, a newer version starts a fresh
      // cycle without carrying the old approval over.
      const approvingDecision =
        previous?.status === "needs_decision" &&
        !isApprovedRepeatBlock(previous);
      const { request, alreadyQueued } = await enqueueCapabilityUpdate(ctx, {
        entry,
        type: "update",
        fromVersion: entry.installedAt ?? entry.version,
        toVersion,
        backupPath: null,
        previousSummary:
          previous &&
          (previous.status === "needs_decision" || previous.status === "failed")
            ? previous.resultSummary
            : null,
        decisionApprovedAt: approvingDecision ? new Date() : null,
        approvedDecisionReason: approvingDecision
          ? (previous.decisionReason ??
            inferDecisionReason(previous.resultSummary))
          : null,
      });
      // No ctx.invalidateQueries() in the update flow: it reloads the
      // page in the shell webview, losing scroll position and the
      // expanded category/item the user just tapped (2026-12-25
      // 实测闪回). The page polls getCapabilityUpdateStatus and
      // patches its cache in place instead.
      return { request: serializeUpdateRequest(request), alreadyQueued };
    },
  }),

  requestAllCapabilityUpdates: defineAction({
    description:
      "Queues updates for every GitHub-installed capability confirmed to have a new version （页面点「一键全部更新」/「更新其余」）, spawning one audited background task per item; items already queued/processing are returned as-is, never duplicated, items waiting for the user's decision (needs_decision) are skipped — only the explicit 继续更新 on that item may resume them, a bulk tap must never silently approve a decision — and items already approved once and stopped again for the same reason on the same upstream version are skipped too, never re-queued in a loop.",
    request: z.object({}),
    response: z.object({
      requests: z.array(updateRequestSchema),
      queued: z.number(),
      alreadyQueued: z.number(),
      skippedNeedsDecision: z.array(z.string()),
      skippedApprovedBlocked: z.array(z.string()),
    }),
    async handler(ctx) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.capabilityEntries)
        .where(
          and(
            eq(schema.capabilityEntries.origin, "GitHub外装"),
            eq(schema.capabilityEntries.updateStatus, "update_available"),
          ),
        )
        .orderBy(asc(schema.capabilityEntries.id));
      const eligible = rows.filter(
        (r) => r.sourceUrl && parseGitHubRepo(r.sourceUrl),
      );
      const requests: UpdateRequestOut[] = [];
      let queued = 0;
      let alreadyQueued = 0;
      const skippedNeedsDecision: string[] = [];
      const skippedApprovedBlocked: string[] = [];
      for (const entry of eligible) {
        const previous = await latestUpdateRequest(ctx, entry.refKey);
        // 待拍板项绝不被一键全部更新顺手批准：只有你在该项下面
        // 明确点「继续更新」才能继续（2026-12-25 实测：顶部变回
        // 一键全部更新，点下去等于替你拍了板）。
        // 已拍板处理过、同一问题又拦住、同一上游版本：一键也不
        // 重排，免得又转一圈停回来（防反复拍板）。这一条先于
        // 待拍板判断：重复停的旧记录就算还挂着 needs_decision，
        // 也不再当成等拍板。
        if (
          (previous?.status === "failed" ||
            previous?.status === "needs_decision") &&
          isApprovedRepeatBlock(previous) &&
          previous.toVersion !== null &&
          previous.toVersion ===
            (entry.latestUpstreamAt?.slice(0, 10) ?? null)
        ) {
          skippedApprovedBlocked.push(entry.name ?? entry.refKey);
          requests.push(serializeUpdateRequest(previous));
          continue;
        }
        if (previous?.status === "needs_decision") {
          skippedNeedsDecision.push(entry.name ?? entry.refKey);
          requests.push(serializeUpdateRequest(previous));
          continue;
        }
        const result = await enqueueCapabilityUpdate(ctx, {
          entry,
          type: "update",
          fromVersion: entry.installedAt ?? entry.version,
          toVersion: entry.latestUpstreamAt?.slice(0, 10) ?? null,
          backupPath: null,
          previousSummary:
            previous?.status === "failed" ? previous.resultSummary : null,
        });
        requests.push(serializeUpdateRequest(result.request));
        if (result.alreadyQueued) alreadyQueued += 1;
        else queued += 1;
      }
      // No invalidateQueries: see requestCapabilityUpdate （防闪回）.
      return {
        requests,
        queued,
        alreadyQueued,
        skippedNeedsDecision,
        skippedApprovedBlocked,
      };
    },
  }),

  requestCapabilityRollback: defineAction({
    description:
      "Queues a rollback of one capability to the backup taken before its last successful update （页面点「回滚到上一版」） and starts a background agent task that restores the backup, verifies, and writes the outcome back via markCapabilityUpdateStatus. Refused when there is no backup or the item was already rolled back.",
    request: z.object({ refKey: z.string().trim().min(1).max(200) }),
    response: z.object({
      request: updateRequestSchema,
      alreadyQueued: z.boolean(),
    }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const entry = await loadCapabilityEntry(ctx, args.refKey);
      const active = await findActiveUpdateRequest(ctx, entry.refKey);
      if (active) {
        return { request: serializeUpdateRequest(active), alreadyQueued: true };
      }
      const db = ctx.db<typeof schema>();
      const [lastDoneUpdate] = await db
        .select()
        .from(schema.capabilityUpdateRequests)
        .where(
          and(
            eq(schema.capabilityUpdateRequests.refKey, entry.refKey),
            eq(schema.capabilityUpdateRequests.type, "update"),
            eq(schema.capabilityUpdateRequests.status, "done"),
            sql`${schema.capabilityUpdateRequests.backupPath} IS NOT NULL AND ${schema.capabilityUpdateRequests.backupPath} != ''`,
          ),
        )
        .orderBy(desc(schema.capabilityUpdateRequests.id))
        .limit(1);
      if (!lastDoneUpdate?.backupPath) {
        throw new Error("没有可回滚的上一版备份");
      }
      const [newerRollback] = await db
        .select({ id: schema.capabilityUpdateRequests.id })
        .from(schema.capabilityUpdateRequests)
        .where(
          and(
            eq(schema.capabilityUpdateRequests.refKey, entry.refKey),
            eq(schema.capabilityUpdateRequests.type, "rollback"),
            eq(schema.capabilityUpdateRequests.status, "done"),
            sql`${schema.capabilityUpdateRequests.id} > ${lastDoneUpdate.id}`,
          ),
        )
        .limit(1);
      const rolledBackSince = Boolean(newerRollback);
      if (rolledBackSince) {
        throw new Error("已经回滚到上一版了，没有更早的备份可回滚");
      }
      const { request, alreadyQueued } = await enqueueCapabilityUpdate(ctx, {
        entry,
        type: "rollback",
        fromVersion: entry.installedAt ?? entry.version,
        toVersion: lastDoneUpdate.fromVersion,
        backupPath: lastDoneUpdate.backupPath,
        previousSummary: null,
      });
      return { request: serializeUpdateRequest(request), alreadyQueued };
    },
  }),

  cancelCapabilityUpdate: defineAction({
    description:
      "Cancels a queued capability update/rollback request that has not started yet （页面点「取消排队」）. A request already processing cannot be cancelled; cancelling an already-cancelled request is a no-op success.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      request: updateRequestSchema,
      cancelled: z.boolean(),
    }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.capabilityUpdateRequests)
        .where(eq(schema.capabilityUpdateRequests.id, args.id))
        .limit(1);
      if (!row) throw new Error("没找到这条更新请求");
      if (row.status === "cancelled") {
        return { request: serializeUpdateRequest(row), cancelled: true };
      }
      const stuckProcessing =
        row.status === "processing" &&
        row.startedAt !== null &&
        Date.now() - row.startedAt.getTime() > 30 * 60 * 1000;
      if (row.status === "processing" && !stuckProcessing) {
        throw new Error("Muse已经开始处理了，取消不了；若卡住超过 30 分钟可再来取消重置");
      }
      if (row.status !== "queued" && !stuckProcessing) {
        throw new Error("这条请求已经有结果了，不用取消");
      }
      const [updated] = await db
        .update(schema.capabilityUpdateRequests)
        .set({
          status: "cancelled",
          finishedAt: new Date(),
          resultSummary: "你在页面取消了排队",
        })
        .where(
          and(
            eq(schema.capabilityUpdateRequests.id, row.id),
            eq(schema.capabilityUpdateRequests.status, "queued"),
          ),
        )
        .returning();
      if (!updated) {
        throw new Error("Muse刚开始处理，取消不了；等它出结果，更新完可以回滚");
      }
      return { request: serializeUpdateRequest(updated), cancelled: true };
    },
  }),

  getPendingCapabilityUpdates: defineAction({
    description:
      "Lists queued/processing capability update and rollback requests with requestedAt/startedAt so the agent can spot stuck ones (queued over 30 minutes or processing over 2 hours) during the daily-refresh fallback sweep and process or fail them via markCapabilityUpdateStatus.",
    request: z.object({}),
    response: z.object({
      pending: z.array(
        updateRequestSchema.extend({ action: z.string() }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.capabilityUpdateRequests)
        .where(
          inArray(schema.capabilityUpdateRequests.status, [
            "queued",
            "processing",
          ]),
        )
        .orderBy(asc(schema.capabilityUpdateRequests.id));
      return {
        pending: rows.map((row) => ({
          ...serializeUpdateRequest(row),
          action:
            row.type === "rollback"
              ? `认领后从 backupPath 恢复上一版并验证，完成后调 markCapabilityUpdateStatus 回写（id=${row.id}）`
              : `认领后用 GitHub API tarball 只读获取新版到临时目录（不用 git clone）、先列清单再只解白名单文件审 diff 防投毒、备份旧版、只装内容文件不跑脚本、验证，完成后调 markCapabilityUpdateStatus 回写（id=${row.id}）${
                  row.decisionApprovedAt
                    ? `。你已拍板继续（上次停下原因类别=${row.approvedDecisionReason ?? "other"}）：同一原因再处理不了就 mark failed 并带 decisionReason，不要再停回待拍板让你重点；只有不同类别的新问题才 mark needs_decision 并说明是新问题`
                    : ""
                }`,
        })),
      };
    },
  }),

  getCapabilityUpdateStatus: defineAction({
    description:
      "Lightweight poll of the newest capability update/rollback requests for the dashboard page, so update progress refreshes in place without re-reading the whole dashboard.",
    request: z.object({}),
    response: z.object({ requests: z.array(updateRequestSchema) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.capabilityUpdateRequests)
        .orderBy(desc(schema.capabilityUpdateRequests.id))
        .limit(100);
      return { requests: rows.map(serializeUpdateRequest) };
    },
  }),

  markCapabilityUpdateStatus: defineAction({
    description:
      "Agent write-back for a capability update/rollback request: status=processing claims it (claimed=false means another task already owns it — exit without changing anything; a processing request stuck over 2 hours may be re-claimed), done/needs_decision/failed record the outcome with a one-line summary and, for needs_decision/failed, a decisionReason category. If the user already approved continuing past that same category, a needs_decision write-back is closed as failed instead of asking for the same approval again; only a different category (a genuinely new issue) may ask again. An approved request (decisionApprovedAt set) that stopped as failed/needs_decision may still be written back done once the update was actually completed compliantly within the safety bounds (e.g. GitHub API tarball read-only fetch, whitelist copy only, no scripts run) — that records the fact, syncs the entry's installed date/version and clears its 可更新 mark; writing done twice is idempotent. Done also syncs the entry's installed date/version and clears its 可更新 mark (rollback restores the previous version mark).",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["processing", "done", "needs_decision", "failed"]),
      summary: z.string().trim().max(500).optional(),
      decisionReason: decisionReasonSchema.optional(),
      toVersion: z.string().trim().max(60).optional(),
      backupPath: z.string().trim().max(500).optional(),
      newInstalledAt: z
        .string()
        .trim()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "日期填 YYYY-MM-DD 这样的格式")
        .optional(),
    }),
    response: z.object({
      request: updateRequestSchema,
      claimed: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.capabilityUpdateRequests)
        .where(eq(schema.capabilityUpdateRequests.id, args.id))
        .limit(1);
      if (!row) throw new Error("没找到这条更新请求");
      const now = new Date();

      if (args.status === "processing") {
        const stuckProcessing =
          row.status === "processing" &&
          row.startedAt !== null &&
          now.getTime() - row.startedAt.getTime() > 2 * 60 * 60_000;
        if (row.status !== "queued" && !stuckProcessing) {
          // Already claimed (or already finished/cancelled): the
          // caller must exit without touching anything — 防双跑.
          return { request: serializeUpdateRequest(row), claimed: false };
        }
        const [claimed] = await db
          .update(schema.capabilityUpdateRequests)
          .set({
            status: "processing",
            startedAt: now,
            finishedAt: null,
            attempts: row.attempts + 1,
          })
          .where(
            and(
              eq(schema.capabilityUpdateRequests.id, row.id),
              eq(schema.capabilityUpdateRequests.status, row.status),
              eq(schema.capabilityUpdateRequests.attempts, row.attempts),
            ),
          )
          .returning();
        if (!claimed) {
          const [fresh] = await db
            .select()
            .from(schema.capabilityUpdateRequests)
            .where(eq(schema.capabilityUpdateRequests.id, row.id))
            .limit(1);
          return {
            request: serializeUpdateRequest(fresh ?? row),
            claimed: false,
          };
        }
        // No invalidateQueries anywhere in the update flow （防闪回）:
        // the page polls getCapabilityUpdateStatus instead.
        return { request: serializeUpdateRequest(claimed), claimed: true };
      }

      if (!args.summary) {
        throw new Error("回写结果要带一句话 summary，页面靠它告诉你发生了什么");
      }
      // Idempotent done: the same completion written back twice (e.g.
      // once by a data repair, once by the agent) returns the row
      // as-is instead of erroring or re-syncing the entry.
      if (row.status === "done" && args.status === "done") {
        return { request: serializeUpdateRequest(row), claimed: true };
      }
      // 已拍板请求合规完成后可回写 done：你已点「继续更新」拍板、
      // 请求因同一问题被关成 failed（或停在 needs_decision）后，
      // Muse在安全边界内把更新实际做完（如换 GitHub API tarball
      // 只读获取、只复制白名单不跑脚本），允许把这条已拍板请求
      // 回写 done 并同步版本，页面如实显示已更新完成、不用再点。
      // 没拍板过的 failed/needs_decision 不放行：那要你先在页面
      // 点继续/重试重新排队，不能绕过拍板直接记完成。
      const approvedDoneWriteback =
        args.status === "done" &&
        row.decisionApprovedAt !== null &&
        (row.status === "failed" || row.status === "needs_decision");
      if (args.status === "done" && row.status === "queued") {
        throw new Error("请先认领为 processing 再回写 done，不能跳过处理步骤");
      }
      if (
        args.status === "done" &&
        row.type === "update" &&
        (!args.backupPath?.trim() || !args.backupPath.includes(".backups/"))
      ) {
        throw new Error("更新完成回写必须提供 .backups/ 下的旧版备份路径");
      }
      if (
        row.status !== "processing" &&
        row.status !== "queued" &&
        !approvedDoneWriteback
      ) {
        throw new Error(
          `这条请求已经是 ${row.status}，不能再回写 ${args.status}`,
        );
      }
      if (approvedDoneWriteback) {
        // A newer request for the same item is already queued or
        // processing: that one owns the entry's version sync, so an
        // old approved row must not overwrite it with a stale done.
        const active = await findActiveUpdateRequest(ctx, row.refKey);
        if (active && active.id !== row.id) {
          throw new Error(
            "这一项已有新的更新请求在排队/处理，先处理那条，不要用旧的已拍板请求回写完成",
          );
        }
      }
      const toVersion = args.toVersion || row.toVersion;
      // 防反复拍板（服务端硬兜底，不只靠后台自觉）：你已为某个
      // 原因类别点过「继续更新」，这次又因同一类别停下，就直接
      // 关成 failed 写清不用再点，绝不弹回 needs_decision 让你
      // 重重点（2026-12-25 实测回路）。不同类别是新问题，可以
      // 再请拍板，但 summary 必须明说这是新问题。
      const decisionReason =
        args.status === "done"
          ? null
          : (args.decisionReason ?? inferDecisionReason(args.summary));
      let finalStatus = args.status;
      let finalSummary = args.summary;
      if (
        args.status === "needs_decision" &&
        row.decisionApprovedAt !== null &&
        decisionReason !== null &&
        decisionReason === row.approvedDecisionReason
      ) {
        finalStatus = "failed";
        finalSummary = `你已拍板继续，这次仍停在同一个问题上（${DECISION_REASON_LABELS[decisionReason]}），不再反复让你点「继续更新」。旧版原样没动、还能照常用，先放着；等新版再变，或Muse在聊天里找到别的办法，再处理。后台记录：${args.summary}（以上是后台原记录；结论就是不用再点。）`;
      } else if (
        args.status === "needs_decision" &&
        row.decisionApprovedAt !== null &&
        !args.summary.includes("新问题")
      ) {
        finalSummary = `这次是新问题（和上次已拍板的不是同一个）：${args.summary}`;
      }
      const [updated] = await db
        .update(schema.capabilityUpdateRequests)
        .set({
          status: finalStatus,
          finishedAt: now,
          resultSummary: finalSummary,
          decisionReason,
          toVersion,
          backupPath: args.backupPath || row.backupPath,
          startedAt: row.startedAt ?? now,
        })
        .where(
          and(
            eq(schema.capabilityUpdateRequests.id, row.id),
            inArray(
              schema.capabilityUpdateRequests.status,
              approvedDoneWriteback
                ? (["failed", "needs_decision"] as const)
                : (["queued", "processing"] as const),
            ),
          ),
        )
        .returning();
      if (!updated) throw new Error("这条请求状态刚变了，重新查一下再回写");

      if (args.status === "done") {
        const [entry] = await db
          .select()
          .from(schema.capabilityEntries)
          .where(eq(schema.capabilityEntries.refKey, row.refKey))
          .limit(1);
        if (entry) {
          const toIsDate = Boolean(toVersion && /^\d{4}-\d{2}-\d{2}$/.test(toVersion));
          const installedAt =
            args.newInstalledAt ??
            (toIsDate ? toVersion : now.toISOString().slice(0, 10));
          const latestDay = entry.latestUpstreamAt?.slice(0, 10) ?? null;
          await db
            .update(schema.capabilityEntries)
            .set({
              installedAt,
              // A date-shaped toVersion is the version baseline, not
              // a version label; only real version strings replace it.
              version: toVersion && !toIsDate ? toVersion : entry.version,
              updateStatus:
                latestDay && installedAt && latestDay > installedAt
                  ? "update_available"
                  : "up_to_date",
              latestUpstreamAt:
                row.type === "update" && toIsDate
                  ? (entry.latestUpstreamAt ?? toVersion)
                  : entry.latestUpstreamAt,
              updateCheckedAt: now,
              updatedAt: now,
            })
            .where(eq(schema.capabilityEntries.id, entry.id));
        }
      }
      return { request: serializeUpdateRequest(updated), claimed: true };
    },
  }),

  getPendingDisableActions: defineAction({
    description:
      "Lists capability items the user switched off whose real disable has not been executed yet (custom skills to move out of custom-skills, GitHub installs to stop), so the agent can execute them in chat and then call markDisableExecuted. System skills are soft-off and never appear here once their origin is known.",
    request: z.object({}),
    response: z.object({
      pending: z.array(
        z.object({
          id: z.number(),
          refKey: z.string(),
          name: z.string(),
          category: categorySchema.nullable(),
          origin: originSchema.nullable(),
          disabledAt: z.string().nullable(),
          action: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.capabilityEntries)
        .where(eq(schema.capabilityEntries.disabled, true))
        .orderBy(asc(schema.capabilityEntries.id));
      const pending = rows
        .filter((r) => !r.disableExecutedAt)
        .filter(
          (r) =>
            r.origin === "自定义技能" ||
            r.origin === "GitHub外装" ||
            // Toggled derived skill with no registry metadata yet: the
            // agent confirms whether it is custom (real disable) or
            // system (soft-off, just mark executed).
            (r.origin === null && r.refKey.startsWith("skill:")),
        )
        .map((r) => ({
          id: r.id,
          refKey: r.refKey,
          name: r.name ?? r.refKey.replace(/^(skill|service|space|entry):/, ""),
          category: r.category,
          origin: r.origin,
          disabledAt: r.disabledAt?.toISOString() ?? null,
          action:
            r.origin === "自定义技能"
              ? "把这个技能移出 ~/workspace/custom-skills/ 真正停用，完成后调 markDisableExecuted 回写"
              : r.origin === "GitHub外装"
                ? "停掉对应的外部服务/程序真正停用，完成后调 markDisableExecuted 回写"
                : "先确认是自定义技能还是系统技能：自定义就移出 custom-skills，系统技能是软开关无需真停用；处理完调 markDisableExecuted 回写",
        }));
      return { pending };
    },
  }),

  markDisableExecuted: defineAction({
    description:
      "Marks a switched-off capability's real disable as executed (custom skill moved out / external service stopped) by refKey or id, clearing it from the pending list and updating its card to 已真正停用.",
    request: z.object({
      refKey: z.string().trim().max(200).optional(),
      id: z.number().int().positive().optional(),
    }),
    response: z.object({ refKey: z.string(), disableExecutedAt: z.string() }),
    async handler(ctx, args) {
      if (!args.refKey && !args.id) throw new Error("要指明是哪一项：传 refKey 或 id");
      const db = ctx.db<typeof schema>();
      const [row] = args.id
        ? await db
            .select()
            .from(schema.capabilityEntries)
            .where(eq(schema.capabilityEntries.id, args.id))
            .limit(1)
        : await db
            .select()
            .from(schema.capabilityEntries)
            .where(eq(schema.capabilityEntries.refKey, args.refKey ?? ""))
            .limit(1);
      if (!row) throw new Error("没找到这条登记");
      if (!row.disabled) {
        throw new Error("这一项现在是开着的，没有待执行的真停用，不用回写");
      }
      const now = new Date();
      await db
        .update(schema.capabilityEntries)
        .set({ disableExecutedAt: now, updatedAt: now })
        .where(eq(schema.capabilityEntries.id, row.id));
      ctx.invalidateQueries();
      return { refKey: row.refKey, disableExecutedAt: now.toISOString() };
    },
  }),

  initializeOptimizations: defineAction({
    description:
      "One-time setup after the health/update/usage optimization ships: checks all GitHub-installed capabilities for updates (提示 only) and starts a snapshot refresh so service/task health fields are collected right away.",
    request: z.object({}),
    response: z.object({
      checked: z.number(),
      updateAvailable: z.array(z.string()),
      failed: z.array(z.string()),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const { checked, updateAvailable, failed } =
        await checkAllCapabilityUpdateRows(ctx);
      const status = await startBackgroundRefresh(ctx, REFRESH_KEY, {
        message: REFRESH_MESSAGE,
        expectsAction: "saveSnapshot",
        timeoutMs: 300_000,
        label: "仪表盘数据",
      });
      ctx.invalidateQueries();
      return { checked, updateAvailable, failed, status };
    },
  }),

  mergeCapabilities: defineAction({
    description:
      "Merges duplicate capability-library registrations into one kept item after the user previewed and confirmed in the dashboard: use counts are summed, notes concatenated, and a pending real-disable is never lost (if any merged row was switched off awaiting execution, the kept item stays off and pending). The preview fingerprint (each row's updatedAt at preview time) must still match, otherwise the merge is refused so a stale preview cannot merge the wrong things. Drop rows are deleted; a derived keep item (skill:/service:/space:) gets an override row holding the merged data.",
    request: z.object({
      keepRefKey: z.string().trim().min(1).max(200),
      dropRefKeys: z.array(z.string().trim().min(1).max(200)).min(1).max(10),
      preview: z
        .array(
          z.object({
            refKey: z.string().trim().min(1).max(200),
            updatedAt: z.string().max(60).nullable(),
          }),
        )
        .max(11),
    }),
    response: z.object({
      keepRefKey: z.string(),
      mergedCount: z.number(),
      useCount: z.number(),
      disabled: z.boolean(),
      pendingDisable: z.boolean(),
    }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const dropRefKeys = [...new Set(args.dropRefKeys)];
      if (dropRefKeys.includes(args.keepRefKey)) {
        throw new Error("保留项不能同时是要合并掉的项");
      }
      const db = ctx.db<typeof schema>();
      const allRows = await db.select().from(schema.capabilityEntries);
      const byRefKey = new Map(allRows.map((r) => [r.refKey, r]));
      const keepRow = byRefKey.get(args.keepRefKey);
      if (!keepRow && !/^(skill|service|space):/.test(args.keepRefKey)) {
        throw new Error("保留项的登记找不到了，刷新后再预览合并");
      }
      const dropRows: CapabilityRow[] = [];
      for (const refKey of dropRefKeys) {
        const row = byRefKey.get(refKey);
        if (!row) throw new Error(`要合并掉的登记 ${refKey} 找不到了，刷新后再预览`);
        dropRows.push(row);
      }
      // 防误合并：预览指纹必须恰好覆盖保留项和全部被合并项，少一条
      // 都拒绝（空预览不能绕过核对）；预览后任何一行被改过（开关、
      // 使用记录、编辑）也拒绝，让用户按最新数据重新预览确认。
      const previewKeys = args.preview.map((seen) => seen.refKey);
      const expectedKeys = [args.keepRefKey, ...dropRefKeys];
      if (
        previewKeys.length !== expectedKeys.length ||
        new Set(previewKeys).size !== previewKeys.length ||
        !expectedKeys.every((key) => previewKeys.includes(key))
      ) {
        throw new Error("合并预览不完整，请重新预览再确认合并");
      }
      for (const seen of args.preview) {
        const row = byRefKey.get(seen.refKey);
        const current = row ? row.updatedAt.toISOString() : null;
        if (current !== seen.updatedAt) {
          throw new Error("预览之后数据变了（可能刚开关或记了使用），请重新预览再合并");
        }
      }
      const rows: Array<CapabilityRow | undefined> = [keepRow, ...dropRows];
      const pick = <K extends keyof CapabilityRow>(key: K): CapabilityRow[K] | null => {
        for (const row of rows) {
          const value = row?.[key];
          if (value !== null && value !== undefined && value !== "") return value;
        }
        return null;
      };
      const notes = [
        ...new Set(
          rows
            .map((r) => r?.note?.trim())
            .filter((n): n is string => Boolean(n)),
        ),
      ];
      const installedDates = rows
        .map((r) => r?.installedAt)
        .filter((d): d is string => Boolean(d))
        .sort();
      const useCount = rows.reduce((sum, r) => sum + (r?.useCount ?? 0), 0);
      const lastUsedTimes = rows
        .map((r) => r?.lastUsedAt?.getTime())
        .filter((t): t is number => typeof t === "number");
      // 停用真闭环：任一行关着，合并后就关着；任一关着的行还没真正
      // 执行，合并后仍是待执行，绝不因合并把待办吞掉。
      const disabledRows = rows.filter(
        (r): r is CapabilityRow => Boolean(r?.disabled),
      );
      const disabled = disabledRows.length > 0;
      const disabledTimes = disabledRows
        .map((r) => r.disabledAt?.getTime())
        .filter((t): t is number => typeof t === "number");
      const pendingDisable =
        disabled && disabledRows.some((r) => !r.disableExecutedAt);
      const executedTimes = disabledRows
        .map((r) => r.disableExecutedAt?.getTime())
        .filter((t): t is number => typeof t === "number");
      const updateRow = rows
        .filter((r): r is CapabilityRow => Boolean(r?.updateCheckedAt))
        .sort(
          (a, b) =>
            (b.updateCheckedAt?.getTime() ?? 0) -
            (a.updateCheckedAt?.getTime() ?? 0),
        )[0];
      const now = new Date();
      // Keeping a derived card (skill:/service:/space:): its identity
      // fields come from the snapshot, so only the keep row's own
      // overrides may set them — a dropped registration must not
      // rename the card or change its origin/category out from under
      // the preview (which promises 分类/来历以保留项为准）.
      const keepIsDerived = /^(skill|service|space):/.test(args.keepRefKey);
      const merged = {
        name: keepIsDerived ? (keepRow?.name ?? null) : pick("name"),
        category: keepIsDerived ? (keepRow?.category ?? null) : pick("category"),
        origin: keepIsDerived ? (keepRow?.origin ?? null) : pick("origin"),
        description: pick("description"),
        sourceUrl: pick("sourceUrl"),
        installedAt: installedDates[0] ?? null,
        version: pick("version"),
        status: pick("status"),
        note: notes.length > 0 ? notes.join("；").slice(0, 600) : null,
        disabled: disabled ? true : keepRow?.disabled ?? false,
        disabledAt:
          disabled && disabledTimes.length > 0
            ? new Date(Math.min(...disabledTimes))
            : null,
        disableExecutedAt:
          disabled && !pendingDisable && executedTimes.length > 0
            ? new Date(Math.max(...executedTimes))
            : null,
        lastUsedAt:
          lastUsedTimes.length > 0 ? new Date(Math.max(...lastUsedTimes)) : null,
        useCount,
        latestUpstreamAt: updateRow?.latestUpstreamAt ?? pick("latestUpstreamAt"),
        updateCheckedAt: updateRow?.updateCheckedAt ?? null,
        updateStatus: updateRow?.updateStatus ?? null,
        updatedAt: now,
      };
      // 置顶跟着保留项走：被合并掉的派生项若有置顶且与保留项同类，
      // 迁过去（保留项已有置顶则删掉重复的那条）。Reads happen
      // first; every write then goes in one batch so a failure midway
      // cannot leave the keep row merged but the drop rows alive (or
      // vice versa).
      const keepPin = args.keepRefKey.match(/^(skill|service|space):(.+)$/);
      const statements: BatchItem<"sqlite">[] = [
        db
          .insert(schema.capabilityEntries)
          .values({ refKey: args.keepRefKey, ...merged })
          .onConflictDoUpdate({
            target: schema.capabilityEntries.refKey,
            set: merged,
          }),
      ];
      let keepPinTaken = false;
      if (keepPin) {
        const kind = keepPin[1] as "skill" | "service" | "space";
        const [existingKeepPin] = await db
          .select()
          .from(schema.pins)
          .where(
            and(eq(schema.pins.kind, kind), eq(schema.pins.refKey, keepPin[2] ?? "")),
          )
          .limit(1);
        keepPinTaken = Boolean(existingKeepPin);
      }
      for (const row of dropRows) {
        const dropPin = row.refKey.match(/^(skill|service|space):(.+)$/);
        if (keepPin && dropPin && keepPin[1] === dropPin[1]) {
          const kind = keepPin[1] as "skill" | "service" | "space";
          if (keepPinTaken) {
            statements.push(
              db
                .delete(schema.pins)
                .where(
                  and(
                    eq(schema.pins.kind, kind),
                    eq(schema.pins.refKey, dropPin[2] ?? ""),
                  ),
                ),
            );
          } else {
            statements.push(
              db
                .update(schema.pins)
                .set({ refKey: keepPin[2] ?? "" })
                .where(
                  and(
                    eq(schema.pins.kind, kind),
                    eq(schema.pins.refKey, dropPin[2] ?? ""),
                  ),
                ),
            );
            // A second dropped pin of the same kind would now collide
            // with the migrated one; delete instead of updating.
            keepPinTaken = true;
          }
        }
        statements.push(
          db
            .update(schema.capabilityUpdateRequests)
            .set({ refKey: args.keepRefKey, entryId: keepRow?.id ?? null })
            .where(eq(schema.capabilityUpdateRequests.refKey, row.refKey)),
        );
        statements.push(
          db
            .delete(schema.capabilityEntries)
            .where(eq(schema.capabilityEntries.id, row.id)),
        );
      }
      const [firstStatement, ...restStatements] = statements;
      if (firstStatement) await db.batch([firstStatement, ...restStatements]);
      ctx.invalidateQueries();
      return {
        keepRefKey: args.keepRefKey,
        mergedCount: dropRows.length,
        useCount,
        disabled: Boolean(merged.disabled),
        pendingDisable,
      };
    },
  }),

  ackServiceEvent: defineAction({
    description:
      "Marks a service status-change event （掉线/恢复） as seen when the user taps 知道了 on the dashboard alert, so the transition alert stops repeating while the plain disconnected state stays visible.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const updated = await db
        .update(schema.serviceEvents)
        .set({ acknowledgedAt: new Date() })
        .where(eq(schema.serviceEvents.id, args.id))
        .returning();
      ctx.invalidateQueries();
      return { ok: updated.length > 0 };
    },
  }),

  getDisabledCapabilities: defineAction({
    description:
      "Returns the current disabled list for the capability library: individually disabled items and whole disabled categories. The agent should check this before using a skill or tool; disabled system skills are soft-off (do not use proactively, warn the user first), and a disabled category means everything in it is off.",
    request: z.object({}),
    response: z.object({
      disabledItems: z.array(
        z.object({
          refKey: z.string(),
          name: z.string(),
          category: categorySchema.nullable(),
          origin: originSchema.nullable(),
          // Pending real-disable linkage, so the agent can see at a
          // glance which switched-off items still await execution.
          disabledAt: z.string().nullable(),
          disableExecutedAt: z.string().nullable(),
          pendingDisable: z.boolean(),
        }),
      ),
      disabledCategories: z.array(categorySchema),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.capabilityEntries)
        .where(eq(schema.capabilityEntries.disabled, true))
        .orderBy(asc(schema.capabilityEntries.id));
      const categoryRows = await db
        .select()
        .from(schema.capabilityCategoryStates)
        .where(eq(schema.capabilityCategoryStates.disabled, true));
      return {
        disabledItems: rows.map((r) => ({
          refKey: r.refKey,
          name: r.name ?? r.refKey.replace(/^(skill|service|space|entry):/, ""),
          category: r.category,
          origin: r.origin,
          disabledAt: r.disabledAt?.toISOString() ?? null,
          disableExecutedAt: r.disableExecutedAt?.toISOString() ?? null,
          pendingDisable:
            !r.disableExecutedAt &&
            (r.origin === "自定义技能" ||
              r.origin === "GitHub外装" ||
              // Same rule as getPendingDisableActions: a toggled
              // derived skill with no registry metadata yet still
              // needs the agent to confirm custom vs system.
              (r.origin === null && r.refKey.startsWith("skill:"))),
        })),
        disabledCategories: categoryRows.map((r) => r.category),
      };
    },
  }),
} satisfies ActionsModule;
