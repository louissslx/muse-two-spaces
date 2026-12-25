import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { Contracts } from "@space/privileged";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import * as schema from "./schema";
import { keeperScore } from "./shared";
import rules from "./rules.json";

// Two execution paths for filesystem work:
// 1. Direct: privileged handlers (fast, synchronous) when the runtime can
//    see the user's workspace.
// 2. Agent: when the privileged sandbox cannot see ~/workspace (observed in
//    audit: only ts-spaces is mounted), the user's own agent runs the
//    deterministic tools/cleanup_tool.py and relays JSON back through the
//    save* actions. The agent makes no judgement calls; protection rules
//    are enforced inside the script and re-checked here.
// NOTE: no ctx.invalidateQueries() anywhere in this file, on purpose.
// Observed on iPhone (2026-12-25, screen recording): when a background
// agent save-back (savePreviewResult etc.) pushed an invalidation, the
// shell reloaded the whole webview ~11s after tapping 看一眼 — skeleton
// screen, preview modal gone, scroll back to top. The client instead
// invalidates after its own mutations and polls the lightweight getOps
// action while a background op is pending, so completions update the
// page in place.
const SCRIPT = "~/workspace/ts-spaces/kong-jian-qing-li/tools/cleanup_tool.py";
const AGENT_PREAMBLE =
  "你是「空间清理」空间的后台执行者。只做下面这一件事：不要删除或移动任何未列出的文件，不要修改脚本，不要把结果发到聊天里，完成后按要求调用回写 action。";

const scanItemSchema = z.object({
  path: z.string(),
  name: z.string(),
  displayPath: z.string(),
  kind: z.enum(["file", "dir"]),
  tier: z.enum(["green", "yellow", "red"]),
  category: z.string(),
  reason: z.string(),
  size: z.number(),
  mtimeMs: z.number(),
  fileCount: z.number(),
  groupKey: z.string().nullable().default(null),
});
const scanResultSchema = z.object({
  scannedAtMs: z.number(),
  greenBytes: z.number(),
  yellowBytes: z.number(),
  greenCount: z.number(),
  yellowCount: z.number(),
  redCount: z.number(),
  truncatedNote: z.string().nullable(),
  totalBytes: z.number().default(0),
  topDirs: z
    .array(z.object({ name: z.string(), displayPath: z.string(), size: z.number() }))
    .default([]),
  dupWastedBytes: z.number().default(0),
  dupGroupCount: z.number().default(0),
  dupTruncated: z.boolean().default(false),
  inuseBytes: z.number().default(0),
  items: z.array(scanItemSchema).max(3000),
});
type ScanResult = z.infer<typeof scanResultSchema>;

const previewOut = z.object({
  kind: z.enum(["image", "video", "audio", "text", "dir", "other"]),
  mediaUrl: z.string().nullable(),
  text: z.string().nullable(),
  entries: z.array(
    z.object({ name: z.string(), kind: z.enum(["file", "dir"]), size: z.number() }),
  ),
  entryCount: z.number(),
  note: z.string().nullable(),
  size: z.number(),
  mtimeMs: z.number(),
  ok: z.boolean().default(true),
});
type PreviewOut = z.infer<typeof previewOut>;

const opResult = z.object({
  pending: z.boolean(),
  opId: z.number().nullable(),
  okCount: z.number(),
  failCount: z.number(),
  totalBytes: z.number(),
  errors: z.array(z.string()),
  trashIds: z.array(z.number()).default([]),
});
type OpResult = z.infer<typeof opResult>;

const stateResponse = z.object({
  scan: z
    .object({
      id: z.number(),
      scannedAtMs: z.number(),
      mode: z.enum(["direct", "agent"]),
      greenBytes: z.number(),
      yellowBytes: z.number(),
      greenCount: z.number(),
      yellowCount: z.number(),
      redCount: z.number(),
      truncatedNote: z.string().nullable(),
      totalBytes: z.number(),
      topDirs: z.array(
        z.object({ name: z.string(), displayPath: z.string(), size: z.number() }),
      ),
      dupWastedBytes: z.number(),
      dupGroupCount: z.number(),
      dupTruncated: z.boolean(),
      inuseBytes: z.number(),
      items: z.array(scanItemSchema.extend({ id: z.number(), previewed: z.boolean() })),
    })
    .nullable(),
  trend: z.array(
    z.object({
      scannedAtMs: z.number(),
      totalBytes: z.number(),
      cleanableBytes: z.number(),
      topDirs: z.array(
        z.object({ name: z.string(), displayPath: z.string(), size: z.number() }),
      ),
    }),
  ),
  thresholdBytes: z.number(),
  growthThresholdBytes: z.number(),
  dirThresholdBytes: z.number(),
  cleanableBytes: z.number(),
  overThreshold: z.boolean(),
  // Plain-language alerts computed from the real latest scan + the previous
  // snapshot: over the cleanable line, a single folder over its line, a
  // surge vs the previous scan, stale data, long-stored trash.
  alerts: z.array(
    z.object({
      level: z.enum(["warn", "info"]),
      title: z.string(),
      detail: z.string(),
    }),
  ),
  // Cleanup ledger: every item ever moved to trash, with its current state
  // (still recoverable / restored / truly deleted = space actually saved).
  ledger: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      displayPath: z.string(),
      kind: z.enum(["file", "dir"]),
      category: z.string(),
      size: z.number(),
      status: z.enum(["in_trash", "restored", "purged"]),
      trashedAtMs: z.number(),
      resolvedAtMs: z.number().nullable(),
    }),
  ),
  ledgerSummary: z.object({
    purgedBytes: z.number(),
    purgedCount: z.number(),
    inTrashBytes: z.number(),
    inTrashCount: z.number(),
    restoredBytes: z.number(),
    restoredCount: z.number(),
  }),
  trash: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      displayPath: z.string(),
      kind: z.enum(["file", "dir"]),
      tier: z.enum(["green", "yellow", "red"]),
      category: z.string(),
      size: z.number(),
      trashedAtMs: z.number(),
    }),
  ),
  log: z.array(
    z.object({
      id: z.number(),
      action: z.enum(["trash", "restore", "purge", "scan"]),
      name: z.string(),
      displayPath: z.string(),
      size: z.number(),
      detail: z.string().nullable(),
      createdAtMs: z.number(),
    }),
  ),
  ops: z.array(
    z.object({
      id: z.number(),
      kind: z.enum(["scan", "preview", "trash", "restore", "purge"]),
      status: z.enum(["pending", "done", "failed"]),
      result: z.string().nullable(),
      createdAtMs: z.number(),
      finishedAtMs: z.number().nullable(),
    }),
  ),
  freedBytes: z.number(),
  trashBytes: z.number(),
  // True for non-owner viewers: state is emptied so no paths leak, and the
  // client shows a plain restricted notice instead of the cleanup UI.
  restricted: z.boolean(),
});

// This space can move and permanently delete the owner's files, so every
// user-facing action requires a verified owner identity (the owner, their
// agent delegate, or their schedule). A missing viewer is never trusted.
// The save* callbacks are exempt: background tasks return without a viewer
// and are gated by the pending-op token instead.
function assertOwner(ctx: Ctx): void {
  if (!ctx.viewer?.isOwner) {
    throw new Error("只有空间主人可以执行清理操作。");
  }
}

function restrictedState(): z.infer<typeof stateResponse> {
  return {
    scan: null,
    trend: [],
    thresholdBytes: DEFAULT_THRESHOLD_BYTES,
    growthThresholdBytes: DEFAULT_GROWTH_THRESHOLD_BYTES,
    dirThresholdBytes: DEFAULT_DIR_THRESHOLD_BYTES,
    cleanableBytes: 0,
    overThreshold: false,
    alerts: [],
    ledger: [],
    ledgerSummary: {
      purgedBytes: 0,
      purgedCount: 0,
      inTrashBytes: 0,
      inTrashCount: 0,
      restoredBytes: 0,
      restoredCount: 0,
    },
    trash: [],
    log: [],
    ops: [],
    freedBytes: 0,
    trashBytes: 0,
    restricted: true,
  };
}

const DEFAULT_THRESHOLD_BYTES = 500 * 1024 * 1024;
// Surge line: total occupancy up more than this since the previous scan.
// Single-folder line: one top folder bigger than this gets called out.
const DEFAULT_GROWTH_THRESHOLD_BYTES = 100 * 1024 * 1024;
const DEFAULT_DIR_THRESHOLD_BYTES = 1024 * 1024 * 1024;
const STALE_SCAN_MS = 7 * 24 * 60 * 60 * 1000;

function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / 1024 / 1024)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function parseTopDirs(json: string): { name: string; displayPath: string; size: number }[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (d): d is { name: string; displayPath: string; size: number } =>
        typeof d === "object" &&
        d !== null &&
        typeof (d as { name?: unknown }).name === "string" &&
        typeof (d as { size?: unknown }).size === "number",
    );
  } catch {
    return [];
  }
}

async function loadSettingBytes(
  ctx: Ctx,
  key: string,
  fallback: number,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, key))
    .limit(1);
  const value = row ? Number(row.value) : NaN;
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function loadThreshold(ctx: Ctx): Promise<number> {
  return loadSettingBytes(ctx, "thresholdBytes", DEFAULT_THRESHOLD_BYTES);
}

function opExpiryMs(op: { kind: string; payload: string }): number {
  if (op.kind === "preview") return 3 * 60 * 1000;
  try {
    if ((JSON.parse(op.payload) as { direct?: boolean }).direct) return 5 * 60 * 1000;
  } catch { /* fall through */ }
  return 15 * 60 * 1000;
}

async function expireStaleOps(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const pending = await db
    .select()
    .from(schema.ops)
    .where(eq(schema.ops.status, "pending"));
  for (const op of pending) {
    if (Date.now() - op.createdAt.getTime() > opExpiryMs(op)) {
      await db
        .update(schema.ops)
        .set({
          status: "failed",
          result: JSON.stringify({ error: "后台处理超时，请重试" }),
          finishedAt: new Date(),
        })
        .where(and(eq(schema.ops.id, op.id), eq(schema.ops.status, "pending")));
    }
  }
}

async function loadState(ctx: Ctx): Promise<z.infer<typeof stateResponse>> {
  const db = ctx.db<typeof schema>();
  await expireStaleOps(ctx);
  const opRows = await db.select().from(schema.ops).orderBy(desc(schema.ops.id)).limit(8);
  const [run] = await db.select().from(schema.scanRuns).orderBy(desc(schema.scanRuns.id)).limit(1);
  let scan: z.infer<typeof stateResponse>["scan"] = null;
  let droppedLegacyBytes = 0;
  if (run) {
    const allRows = await db
      .select()
      .from(schema.scanItems)
      .where(eq(schema.scanItems.runId, run.id))
      .orderBy(desc(schema.scanItems.size));
    // Legacy scans may list paths that are hard-protected under current
    // rules (e.g. .space-build marked green). Hide them and deduct their
    // bytes from the displayed totals; a rescan replaces them entirely.
    const rows = allRows.filter((r) => !isForbiddenStoredPath(r.path, r.name));
    const dropped = allRows.filter((r) => isForbiddenStoredPath(r.path, r.name));
    const droppedGreen = dropped
      .filter((r) => r.tier === "green" && r.category !== "重复副本")
      .reduce((sum, r) => sum + r.size, 0);
    const droppedYellow = dropped
      .filter((r) => r.tier === "yellow" && r.category !== "重复副本" && r.category !== "依赖包（在用）")
      .reduce((sum, r) => sum + r.size, 0);
    droppedLegacyBytes = droppedGreen + droppedYellow;
    scan = {
      id: run.id,
      scannedAtMs: run.scannedAt.getTime(),
      mode: run.mode,
      greenBytes: Math.max(0, run.greenBytes - droppedGreen),
      yellowBytes: Math.max(0, run.yellowBytes - droppedYellow),
      greenCount: Math.max(0, run.greenCount - dropped.filter((r) => r.tier === "green").length),
      yellowCount: Math.max(0, run.yellowCount - dropped.filter((r) => r.tier === "yellow" && r.category !== "重复副本").length),
      redCount: rows.filter((r) => r.tier === "red").length,
      truncatedNote:
        [run.truncatedNote, dropped.length > 0
          ? `已按新保护规则隐藏 ${dropped.length} 项旧扫描结果，重新扫描看最新`
          : null].filter(Boolean).join("；") || null,
      totalBytes: run.totalBytes,
      topDirs: parseTopDirs(run.topDirs),
      dupWastedBytes: run.dupWastedBytes,
      dupGroupCount: run.dupGroupCount,
      dupTruncated: run.dupTruncated === 1,
      inuseBytes: run.inuseBytes,
      items: rows.map((r) => ({
        id: r.id,
        path: r.path,
        name: r.name,
        displayPath: r.displayPath,
        kind: r.kind,
        tier: r.tier,
        category: r.category,
        reason: r.reason,
        size: r.size,
        mtimeMs: r.mtimeMs,
        fileCount: r.fileCount,
        groupKey: r.groupKey,
        previewed: r.previewedAt !== null,
      })),
    };
  }
  const trashRows = await db
    .select()
    .from(schema.trashItems)
    .where(eq(schema.trashItems.status, "in_trash"))
    .orderBy(desc(schema.trashItems.trashedAt));
  const [purgedAgg] = await db
    .select({
      bytes: sql<number>`coalesce(sum(${schema.trashItems.size}), 0)`,
      count: sql<number>`count(*)`,
    })
    .from(schema.trashItems)
    .where(eq(schema.trashItems.status, "purged"));
  const ledgerRows = await db
    .select()
    .from(schema.trashItems)
    .orderBy(desc(schema.trashItems.trashedAt))
    .limit(200);
  const [restoredAgg] = await db
    .select({
      bytes: sql<number>`coalesce(sum(${schema.trashItems.size}), 0)`,
      count: sql<number>`count(*)`,
    })
    .from(schema.trashItems)
    .where(eq(schema.trashItems.status, "restored"));
  const logRows = await db
    .select()
    .from(schema.cleanupLog)
    .orderBy(desc(schema.cleanupLog.id))
    .limit(100);
  const trendRows = await db
    .select()
    .from(schema.scanRuns)
    .orderBy(desc(schema.scanRuns.id))
    .limit(30);
  const thresholdBytes = await loadThreshold(ctx);
  const growthThresholdBytes = await loadSettingBytes(
    ctx,
    "growthThresholdBytes",
    DEFAULT_GROWTH_THRESHOLD_BYTES,
  );
  const dirThresholdBytes = await loadSettingBytes(
    ctx,
    "dirThresholdBytes",
    DEFAULT_DIR_THRESHOLD_BYTES,
  );
  const cleanableBytes = run
    ? Math.max(0, run.greenBytes + run.yellowBytes - droppedLegacyBytes)
    : 0;

  // Alerts from real scan data only. Surge needs two snapshots; with fewer,
  // no surge claim is made (the UI says data is still accumulating).
  const alerts: { level: "warn" | "info"; title: string; detail: string }[] = [];
  if (run) {
    const scannedAtMs = run.scannedAt.getTime();
    if (cleanableBytes > thresholdBytes) {
      alerts.push({
        level: "warn",
        title: "能清的东西有点多了",
        detail: `现在能清 ${fmtBytes(cleanableBytes)}，超过了你定的提醒线 ${fmtBytes(thresholdBytes)}。往下勾选就能清，先进回收站，还能反悔。`,
      });
    }
    const bigDirs = parseTopDirs(run.topDirs).filter(
      (d) => d.size > dirThresholdBytes,
    );
    const topBigDir = bigDirs[0];
    if (topBigDir) {
      const top = topBigDir;
      alerts.push({
        level: "warn",
        title: `有个文件夹特别大：${top.displayPath}`,
        detail:
          `它占了 ${fmtBytes(top.size)}，超过单文件夹提醒线 ${fmtBytes(dirThresholdBytes)}` +
          (bigDirs.length > 1 ? `；另外还有 ${bigDirs.length - 1} 个文件夹也超线。` : "。") +
          "大文件榜里能看到里面最大的文件。",
      });
    }
    const snapshots = trendRows.filter((r) => r.totalBytes > 0);
    const latest = snapshots[0];
    const previous = snapshots[1];
    if (latest && previous && latest.id === run.id) {
      const delta = latest.totalBytes - previous.totalBytes;
      if (delta > growthThresholdBytes) {
        const before = new Map(
          parseTopDirs(previous.topDirs).map((d) => [d.displayPath, d.size]),
        );
        // Only folders present in both snapshots can be blamed for growth;
        // a folder newly entering the top list is not "all new growth".
        const fastest = parseTopDirs(latest.topDirs)
          .filter((d) => before.has(d.displayPath))
          .map((d) => ({ ...d, delta: d.size - (before.get(d.displayPath) ?? 0) }))
          .sort((a, b) => b.delta - a.delta)[0];
        alerts.push({
          level: "warn",
          title: "占用涨得有点快",
          detail:
            `比上次扫描多了 ${fmtBytes(delta)}（你定的暴涨线是 ${fmtBytes(growthThresholdBytes)}），现在可见总量 ${fmtBytes(latest.totalBytes)}。` +
            (fastest && fastest.delta > 0
              ? `涨得最快的是 ${fastest.displayPath}，多了 ${fmtBytes(fastest.delta)}。`
              : "涨幅分散在多个文件夹里，没有单个文件夹明显暴涨。"),
        });
      }
    }
    if (Date.now() - scannedAtMs > STALE_SCAN_MS) {
      const days = Math.floor((Date.now() - scannedAtMs) / (24 * 60 * 60 * 1000));
      alerts.push({
        level: "info",
        title: "下面的数字有点旧了",
        detail: `上次扫描是 ${days} 天前，文件可能已经变了。点右上角「重新扫描」看最新的。`,
      });
    }
  }
  const staleTrash = trashRows.filter(
    (r) => Date.now() - r.trashedAt.getTime() > 30 * 24 * 60 * 60 * 1000,
  );
  if (staleTrash.length > 0) {
    alerts.push({
      level: "info",
      title: "回收站里有放了很久的东西",
      detail: `${staleTrash.length} 项在回收站放超过 30 天了，占 ${fmtBytes(staleTrash.reduce((s, r) => s + r.size, 0))}。确定不要了，可以去回收站彻底删除，空间才真省下来。`,
    });
  }

  return {
    scan,
    trend: trendRows
      .filter((r) => r.totalBytes > 0)
      .reverse()
      .map((r) => ({
        scannedAtMs: r.scannedAt.getTime(),
        totalBytes: r.totalBytes,
        cleanableBytes:
          run && r.id === run.id
            ? cleanableBytes
            : r.greenBytes + r.yellowBytes,
        topDirs: parseTopDirs(r.topDirs),
      })),
    thresholdBytes,
    growthThresholdBytes,
    dirThresholdBytes,
    cleanableBytes,
    overThreshold: Boolean(run) && cleanableBytes > thresholdBytes,
    alerts,
    ledger: ledgerRows.map((r) => ({
      id: r.id,
      name: r.name,
      displayPath: r.displayPath,
      kind: r.kind,
      category: r.category,
      size: r.size,
      status: r.status,
      trashedAtMs: r.trashedAt.getTime(),
      resolvedAtMs: r.resolvedAt ? r.resolvedAt.getTime() : null,
    })),
    ledgerSummary: {
      purgedBytes: purgedAgg?.bytes ?? 0,
      purgedCount: purgedAgg?.count ?? 0,
      inTrashBytes: trashRows.reduce((sum, r) => sum + r.size, 0),
      inTrashCount: trashRows.length,
      restoredBytes: restoredAgg?.bytes ?? 0,
      restoredCount: restoredAgg?.count ?? 0,
    },
    trash: trashRows.map((r) => ({
      id: r.id,
      name: r.name,
      displayPath: r.displayPath,
      kind: r.kind,
      tier: r.tier,
      category: r.category,
      size: r.size,
      trashedAtMs: r.trashedAt.getTime(),
    })),
    log: logRows.map((r) => ({
      id: r.id,
      action: r.action,
      name: r.name,
      displayPath: r.displayPath,
      size: r.size,
      detail: r.detail,
      createdAtMs: r.createdAt.getTime(),
    })),
    ops: opRows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      result: r.result,
      createdAtMs: r.createdAt.getTime(),
      finishedAtMs: r.finishedAt ? r.finishedAt.getTime() : null,
    })),
    freedBytes: purgedAgg?.bytes ?? 0,
    trashBytes: trashRows.reduce((sum, r) => sum + r.size, 0),
    restricted: false,
  };
}

// A stored scan row from before a protection-rule change must never be
// shown or acted on if its path is protected under current rules. The
// rule lists come from rules.json, the single source shared with
// privileged.ts and tools/cleanup_tool.py; only guard-specific checks
// (scan roots, own space, version/goal subtrees) stay local.
const escapeRegExp = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const segAlt = (values: string[]) => values.map(escapeRegExp).join("|");
const PROTECTED_SEGMENT_RE = new RegExp(
  `(^|/)(${segAlt(rules.protectedSegments)})(/|$)|(^|/)${rules.spaceBuildSegPattern.slice(1)}`,
  "i",
);
const CREDENTIAL_NAME_RE = new RegExp(rules.credentialNamePattern, "i");
const PROTECTED_WS_DIR_RE = new RegExp(
  `/workspace/(${segAlt(rules.protectedWsDirs)})(/|$)`,
);
const PINNED_YOUR_FILES_RE = new RegExp(
  `/workspace/your_files/(${segAlt(rules.pinnedYourFilesSubs)})(/|$)`,
  "i",
);
const SPACE_ALLOWED_UNITS = new Set(rules.spaceAllowedUnits);
const PROTECTED_PROJECT_MD_RE = new RegExp(
  `/workspace/(${segAlt(rules.protectedProjects)})/[^/]+\\.md$`,
  "i",
);

function isForbiddenStoredPath(itemPath: string, name: string): boolean {
  if (!/^\/[^/]+(\/[^/]+)*\/(workspace|\.cache|\.npm|\.bun\/install\/cache)\//.test(itemPath))
    return true;
  if (/(^|\/)\.\.(\/|$)/.test(itemPath)) return true;
  if (PROTECTED_SEGMENT_RE.test(itemPath)) return true;
  if (/(^|\/)config(\/|$)/.test(itemPath) && !/\/workspace\/ts-spaces\//.test(itemPath))
    return true;
  if (CREDENTIAL_NAME_RE.test(name)) return true;
  // User archive, pinned deliverables (your_files/keep|archive) and
  // system-managed data dirs are hard-protected in both engines; stored
  // or relayed rows pointing there are dropped here too.
  if (PROTECTED_WS_DIR_RE.test(itemPath)) return true;
  if (/\/workspace\/ts-spaces\/kong-jian-qing-li(\/|$)/.test(itemPath))
    return true;
  if (PINNED_YOUR_FILES_RE.test(itemPath)) return true;
  if (PROTECTED_PROJECT_MD_RE.test(itemPath)) return true;
  const spaceMatch = itemPath.match(/\/workspace\/ts-spaces\/[^/]+\/(.+)$/);
  if (spaceMatch) {
    const rest = (spaceMatch[1] ?? "").split("/");
    if (!rest.some((seg) => SPACE_ALLOWED_UNITS.has(seg))) return true;
  }
  if (/\/workspace\/(space-versions|file-versions)\/[^/]+\/.+/.test(itemPath)) return true;
  if (/\/workspace\/goals\/[^/]+\/(files|hidden_files|references|briefs|crons)(\/|$)/.test(itemPath))
    return true;
  return false;
}

const GREEN_CATEGORIES = new Set([
  "缓存", "历史版本", "审计截图", "临时文件", "生成记录",
]);

// A scan result relayed by a background task is untrusted input: drop any
// item that points at protected locations, claims green for a category
// that is never green, or has impossible numbers, and recompute totals
// from the surviving items when the list was not truncated.
function validateScanResult(result: ScanResult): ScanResult {
  const seen = new Set<string>();
  let dropped = 0;
  const items = result.items.filter((item) => {
    const okPath =
      !isForbiddenStoredPath(item.path, item.name) &&
      !/\/ts-spaces\/[^/]+\/?$/.test(item.path) &&
      !item.path.endsWith("/workspace") &&
      Number.isFinite(item.size) && item.size >= 0 && item.size < 2 ** 42 &&
      Number.isFinite(item.mtimeMs) && item.mtimeMs >= 0 &&
      (item.tier !== "green" || GREEN_CATEGORIES.has(item.category));
    const key = `${item.tier}:${item.path}`;
    if (!okPath || seen.has(key)) {
      dropped += 1;
      return false;
    }
    seen.add(key);
    return true;
  });
  const counted = items.filter(
    (i) => i.tier !== "red" && i.category !== "重复副本" && i.category !== "依赖包（在用）",
  );
  const listedGreen = counted.filter((i) => i.tier === "green");
  const listedYellow = counted.filter((i) => i.tier === "yellow");
  const sum = (list: typeof counted) => list.reduce((acc, i) => acc + i.size, 0);
  const truncated = result.truncatedNote !== null;
  return {
    ...result,
    items,
    greenBytes: truncated
      ? Math.max(result.greenBytes, sum(listedGreen))
      : sum(listedGreen),
    yellowBytes: truncated
      ? Math.max(result.yellowBytes, sum(listedYellow))
      : sum(listedYellow),
    greenCount: truncated ? Math.max(result.greenCount, listedGreen.length) : listedGreen.length,
    yellowCount: truncated
      ? Math.max(result.yellowCount, listedYellow.length)
      : listedYellow.length +
        items.filter((i) => i.category === "依赖包（在用）").length,
    inuseBytes: sum(items.filter((i) => i.category === "依赖包（在用）")),
    truncatedNote:
      [result.truncatedNote, dropped > 0 ? `已拦截 ${dropped} 项疑似受保护路径` : null]
        .filter(Boolean)
        .join("；") || null,
  };
}

async function saveScan(ctx: Ctx, rawResult: ScanResult, mode: "direct" | "agent") {
  const result = validateScanResult(rawResult);
  const db = ctx.db<typeof schema>();
  // One batch: new run + replace items + retention pruning, so a crash
  // never leaves a run with half its items. Items reference the new run
  // via a subquery inside the same transaction.
  const batchItems: Parameters<typeof db.batch>[0][number][] = [
    db.insert(schema.scanRuns).values({
      scannedAt: new Date(result.scannedAtMs),
      greenBytes: result.greenBytes,
      yellowBytes: result.yellowBytes,
      greenCount: result.greenCount,
      yellowCount: result.yellowCount,
      redCount: result.redCount,
      truncatedNote: result.truncatedNote,
      mode,
      totalBytes: result.totalBytes,
      topDirs: JSON.stringify(result.topDirs),
      dupWastedBytes: result.dupWastedBytes,
      dupGroupCount: result.dupGroupCount,
      dupTruncated: result.dupTruncated ? 1 : 0,
      inuseBytes: result.inuseBytes,
    }),
    db.delete(schema.scanItems),
  ];
  const chunk = 200;
  for (let i = 0; i < result.items.length; i += chunk) {
    batchItems.push(
      db.insert(schema.scanItems).values(
        result.items.slice(i, i + chunk).map((item) => ({
          runId: sql`(select max(id) from scan_runs)`,
          ...item,
        })) as never,
      ),
    );
  }
  // Retention: keep the newest 60 snapshots, 500 log rows, 100 finished ops.
  batchItems.push(
    db.run(sql`delete from scan_runs where id not in (select id from scan_runs order by id desc limit 60)`),
    db.run(sql`delete from cleanup_log where id not in (select id from cleanup_log order by id desc limit 500)`),
    db.run(sql`delete from ops where status != 'pending' and id not in (select id from ops where status != 'pending' order by id desc limit 100)`),
  );
  const [first, ...rest] = batchItems;
  if (first) await db.batch([first, ...rest]);
  const [run] = await db.select().from(schema.scanRuns).orderBy(desc(schema.scanRuns.id)).limit(1);
  if (!run) throw new Error("扫描结果保存失败");
  return run;
}

function newToken(): string {
  return crypto.randomUUID();
}

// Starts a background op, or returns the identical pending one (dedupe:
// double taps and retries never spawn a second mover for the same work).
// Every op carries a token the save-back must present, so a stale or
// replayed result cannot finish a different op.
async function startAgentOp(
  ctx: Ctx,
  kind: "scan" | "preview" | "trash" | "restore" | "purge",
  payload: Record<string, unknown>,
  message: (opId: number, token: string) => string,
  expectsAction: string,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  await expireStaleOps(ctx);
  const payloadJson = JSON.stringify(payload);
  const pending = await db
    .select()
    .from(schema.ops)
    .where(and(eq(schema.ops.kind, kind), eq(schema.ops.status, "pending")));
  for (const op of pending) {
    try {
      const existing = JSON.parse(op.payload) as Record<string, unknown>;
      const { token: _t, ...rest } = existing;
      if (JSON.stringify(rest) === payloadJson) return op.id;
    } catch { /* keep looking */ }
  }
  const token = newToken();
  const [op] = await db
    .insert(schema.ops)
    .values({
      kind,
      status: "pending",
      payload: JSON.stringify({ ...payload, token }),
      createdAt: new Date(),
    })
    .returning();
  if (!op) throw new Error("后台任务创建失败");
  const spawned = await ctx.agent.spawnTask(message(op.id, token), {
    expectsAction,
    dedupeKey: `kong-jian-qing-li-${kind}-${op.id}`,
  });
  if (!spawned.ok) {
    await db
      .update(schema.ops)
      .set({
        status: "failed",
        result: JSON.stringify({ error: "后台任务启动失败，请重试" }),
        finishedAt: new Date(),
      })
      .where(eq(schema.ops.id, op.id));
    throw new Error("后台任务启动失败，请重试");
  }
  return op.id;
}

// Finishes an op exactly once: a replayed save-back for an already
// finished op is a no-op (returns false), never a second application.
async function finishOp(ctx: Ctx, opId: number, result: unknown): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const updated = await db
    .update(schema.ops)
    .set({ status: "done", result: JSON.stringify(result), finishedAt: new Date() })
    .where(and(eq(schema.ops.id, opId), eq(schema.ops.status, "pending")))
    .returning({ id: schema.ops.id });
  return updated.length > 0;
}

async function loadPendingOp(
  ctx: Ctx,
  opId: number,
  kind: string,
  token: string | undefined,
): Promise<{ payload: Record<string, unknown> } | null> {
  const db = ctx.db<typeof schema>();
  const [op] = await db.select().from(schema.ops).where(eq(schema.ops.id, opId)).limit(1);
  if (!op) throw new Error("后台任务不存在");
  if (op.kind !== kind) throw new Error("任务类型不匹配");
  if (op.status !== "pending") return null; // already applied: replay
  const payload = JSON.parse(op.payload) as Record<string, unknown>;
  if (typeof payload.token === "string" && payload.token !== token)
    throw new Error("任务令牌不匹配，已拒绝回写");
  return { payload };
}

// Direct (privileged) file ops take the same pending-op lock, so two
// concurrent requests of the same kind cannot interleave moves.
async function acquireDirectLock(
  ctx: Ctx,
  kind: "trash" | "restore" | "purge",
): Promise<number> {
  const db = ctx.db<typeof schema>();
  await expireStaleOps(ctx);
  const pending = await db
    .select({ id: schema.ops.id })
    .from(schema.ops)
    .where(and(eq(schema.ops.kind, kind), eq(schema.ops.status, "pending")))
    .limit(1);
  if (pending.length > 0)
    throw new Error("已有同类操作正在处理，等它完成再试");
  const [op] = await db
    .insert(schema.ops)
    .values({
      kind,
      status: "pending",
      payload: JSON.stringify({ direct: true, token: newToken() }),
      createdAt: new Date(),
    })
    .returning();
  if (!op) throw new Error("操作锁创建失败");
  return op.id;
}

// The direct lock is internal bookkeeping, not a user operation. When the
// work falls through to a background agent op, delete the lock row instead
// of finishing it: a done lock row with no counts was picked up by the
// client as a completed move and toasted 「已移入回收站 0 项，共 0 B」
// while the real move was still running in the background (2026-12-25).
async function releaseDirectLock(ctx: Ctx, lockId: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .delete(schema.ops)
    .where(and(eq(schema.ops.id, lockId), eq(schema.ops.status, "pending")));
}

function decodeJsonFile(base64: string): unknown {
  const text = new TextDecoder().decode(
    Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
  );
  return JSON.parse(text);
}

interface TrashRowPayload {
  id: number;
  // Optional only for pending ops created before this field existed.
  runId?: number;
  path: string;
  name: string;
  displayPath: string;
  kind: "file" | "dir";
  tier: "green" | "yellow" | "red";
  category: string;
}
interface RestoreRowPayload {
  id: number;
  trashPath: string;
  originalPath: string;
  name: string;
  displayPath: string;
  size: number;
  category: string;
}

async function applyMoveResults(
  ctx: Ctx,
  rows: TrashRowPayload[],
  results: { path: string; ok: boolean; trashPath: string | null; size: number; error: string | null }[],
): Promise<OpResult> {
  const db = ctx.db<typeof schema>();
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const errors: string[] = [];
  let okCount = 0;
  let totalBytes = 0;
  const movedPaths: string[] = [];
  const trashIds: number[] = [];
  const seenPaths = new Set<string>();
  for (const result of results) {
    const row = byPath.get(result.path);
    if (!row) continue;
    seenPaths.add(result.path);
    if (result.ok && result.trashPath) {
      const existing = await db
        .select({ id: schema.trashItems.id })
        .from(schema.trashItems)
        .where(eq(schema.trashItems.trashPath, result.trashPath))
        .limit(1);
      if (existing.length > 0) continue; // replayed result: already recorded
      okCount += 1;
      totalBytes += result.size;
      movedPaths.push(row.path);
      const [inserted] = await db.insert(schema.trashItems).values({
        originalPath: row.path,
        displayPath: row.displayPath,
        trashPath: result.trashPath,
        name: row.name,
        kind: row.kind,
        tier: row.tier,
        category: row.category,
        size: result.size,
        status: "in_trash",
        trashedAt: new Date(),
      }).returning({ id: schema.trashItems.id });
      if (inserted) trashIds.push(inserted.id);
      await db.insert(schema.cleanupLog).values({
        action: "trash",
        name: row.name,
        displayPath: row.displayPath,
        size: result.size,
        detail: row.category,
        createdAt: new Date(),
      });
    } else {
      errors.push(`${row.name}：${result.error ?? "移动失败"}`);
    }
  }
  // A partial result must never read as full success: rows the engine
  // never reported on are failures, named in the toast.
  for (const row of rows) {
    if (!seenPaths.has(row.path)) errors.push(`${row.name}：后台没有返回处理结果，请重新扫描确认`);
  }
  if (movedPaths.length > 0) {
    const movedRows = rows.filter((r) => movedPaths.includes(r.path));
    let sourceRunIds = [
      ...new Set(
        movedRows
          .map((r) => r.runId)
          .filter((runId): runId is number => typeof runId === "number"),
      ),
    ];
    if (sourceRunIds.length === 0) {
      // Pending ops created before runId was recorded: infer it only from
      // the exact selected row ids. If a rescan replaced those rows, do not
      // guess by path and risk deleting/deducting the new scan's items.
      const selectedRows = await db
        .select({ runId: schema.scanItems.runId })
        .from(schema.scanItems)
        .where(inArray(schema.scanItems.id, movedRows.map((r) => r.id)));
      sourceRunIds = [...new Set(selectedRows.map((r) => r.runId))];
    }
    if (sourceRunIds.length > 0) {
      const runItems = await db
        .select({
          id: schema.scanItems.id,
          runId: schema.scanItems.runId,
          path: schema.scanItems.path,
          tier: schema.scanItems.tier,
          category: schema.scanItems.category,
          size: schema.scanItems.size,
        })
        .from(schema.scanItems)
        .where(inArray(schema.scanItems.runId, sourceRunIds));
      // Remove exact-path rows in every tier, plus rows nested inside a
      // moved directory: they physically rode along and must not remain as
      // stale selectable items or keep inflating the headline totals.
      const removedItems = runItems.filter((item) =>
        movedRows.some(
          (row) =>
            item.path === row.path ||
            (row.kind === "dir" && item.path.startsWith(row.path + "/")),
        ),
      );
      if (removedItems.length > 0) {
        const [latestRun] = await db
          .select({ id: schema.scanRuns.id })
          .from(schema.scanRuns)
          .orderBy(desc(schema.scanRuns.id))
          .limit(1);
        let dropGreenBytes = 0;
        let dropGreenCount = 0;
        let dropYellowBytes = 0;
        let dropYellowCount = 0;
        let dropRedCount = 0;
        let dropInuseBytes = 0;
        if (latestRun) {
          for (const item of removedItems) {
            if (item.runId !== latestRun.id) continue;
            if (item.tier === "green" && item.category !== "重复副本") {
              dropGreenBytes += item.size;
              dropGreenCount += 1;
            } else if (item.tier === "yellow" && item.category !== "重复副本") {
              if (item.category === "依赖包（在用）") {
                dropInuseBytes += item.size;
              } else {
                dropYellowBytes += item.size;
              }
              dropYellowCount += 1;
            } else if (item.tier === "red") {
              dropRedCount += 1;
            }
          }
        }
        const deleteRemoved = db.delete(schema.scanItems).where(
          inArray(
            schema.scanItems.id,
            removedItems.map((r) => r.id),
          ),
        );
        const hasDeduction =
          latestRun &&
          (dropGreenBytes > 0 ||
            dropGreenCount > 0 ||
            dropYellowBytes > 0 ||
            dropYellowCount > 0 ||
            dropRedCount > 0 ||
            dropInuseBytes > 0);
        if (hasDeduction) {
          // Relative SQL updates, batched with the row deletion: concurrent
          // move results cannot overwrite each other's deduction with a
          // stale absolute total, and a crash cannot split the two writes.
          await db.batch([
            deleteRemoved,
            db
              .update(schema.scanRuns)
              .set({
                greenBytes: sql`max(0, ${schema.scanRuns.greenBytes} - ${dropGreenBytes})`,
                greenCount: sql`max(0, ${schema.scanRuns.greenCount} - ${dropGreenCount})`,
                yellowBytes: sql`max(0, ${schema.scanRuns.yellowBytes} - ${dropYellowBytes})`,
                yellowCount: sql`max(0, ${schema.scanRuns.yellowCount} - ${dropYellowCount})`,
                redCount: sql`max(0, ${schema.scanRuns.redCount} - ${dropRedCount})`,
                inuseBytes: sql`max(0, ${schema.scanRuns.inuseBytes} - ${dropInuseBytes})`,
              })
              .where(eq(schema.scanRuns.id, latestRun.id)),
          ]);
        } else {
          await deleteRemoved;
        }
      }
    }
  }
  return { pending: false, opId: null, okCount, failCount: errors.length, totalBytes, errors, trashIds };
}

async function applyRestoreResults(
  ctx: Ctx,
  rows: RestoreRowPayload[],
  results: { trashPath: string; ok: boolean; error: string | null; restoredPath?: string | null }[],
): Promise<OpResult> {
  const db = ctx.db<typeof schema>();
  const byTrashPath = new Map(rows.map((r) => [r.trashPath, r]));
  const errors: string[] = [];
  let okCount = 0;
  let totalBytes = 0;
  const seenTrashPaths = new Set<string>();
  for (const result of results) {
    const row = byTrashPath.get(result.trashPath);
    if (!row) continue;
    seenTrashPaths.add(result.trashPath);
    if (result.ok) {
      const updated = await db
        .update(schema.trashItems)
        .set({ status: "restored", resolvedAt: new Date() })
        .where(and(eq(schema.trashItems.id, row.id), eq(schema.trashItems.status, "in_trash")))
        .returning({ id: schema.trashItems.id });
      if (updated.length === 0) continue; // replay
      okCount += 1;
      totalBytes += row.size;
      await db.insert(schema.cleanupLog).values({
        action: "restore",
        name: row.name,
        displayPath: row.displayPath,
        size: row.size,
        detail: result.restoredPath && result.restoredPath !== row.originalPath
          ? row.originalPath === row.trashPath
            ? `原位置未知，已恢复到 ${result.restoredPath}`
            : `原位置已有同名文件，已恢复到 ${result.restoredPath}`
          : row.category,
        createdAt: new Date(),
      });
      if (result.restoredPath && result.restoredPath !== row.originalPath)
        errors.push(row.originalPath === row.trashPath
          ? `${row.name}：原位置未知，已恢复到 ${result.restoredPath}`
          : `${row.name}：原位置已有同名文件，已恢复到 ${result.restoredPath}`);
    } else {
      errors.push(`${row.name}：${result.error ?? "恢复失败"}`);
    }
  }
  for (const row of rows) {
    if (!seenTrashPaths.has(row.trashPath))
      errors.push(`${row.name}：后台没有返回处理结果，还在回收站里`);
  }
  const failCount = rows.length - okCount > 0 ? errors.filter((e) => !e.includes("已恢复到")).length : 0;
  return { pending: false, opId: null, okCount, failCount, totalBytes, errors, trashIds: [] };
}

async function applyPurgeResults(
  ctx: Ctx,
  rows: RestoreRowPayload[],
  results: { trashPath: string; ok: boolean; freedBytes: number; error: string | null }[],
  // Only the agent path may confirm a zombie row: the direct privileged
  // sandbox can also answer "not found" for files it simply cannot see.
  // A direct all-missing batch falls through to the agent via
  // looksRestricted; a mixed direct batch keeps the missing row for retry.
  allowMissing = false,
): Promise<OpResult> {
  const db = ctx.db<typeof schema>();
  const byTrashPath = new Map(rows.map((r) => [r.trashPath, r]));
  const errors: string[] = [];
  let okCount = 0;
  let totalBytes = 0;
  const seenTrashPaths = new Set<string>();
  for (const result of results) {
    const row = byTrashPath.get(result.trashPath);
    if (!row) continue;
    seenTrashPaths.add(result.trashPath);
    if (result.ok) {
      const updated = await db
        .update(schema.trashItems)
        .set({ status: "purged", size: result.freedBytes, resolvedAt: new Date() })
        .where(and(eq(schema.trashItems.id, row.id), eq(schema.trashItems.status, "in_trash")))
        .returning({ id: schema.trashItems.id });
      if (updated.length === 0) continue; // replay
      okCount += 1;
      totalBytes += result.freedBytes;
      await db.insert(schema.cleanupLog).values({
        action: "purge",
        name: row.name,
        displayPath: row.displayPath,
        size: result.freedBytes,
        detail: row.category,
        createdAt: new Date(),
      });
    } else if (
      allowMissing &&
      result.error &&
      /^文件已不存在|ENOENT/.test(result.error)
    ) {
      // File already disappeared from disk outside the space (e.g. manual rm
      // or crash after unlink): mark purged with 0 freed bytes so the zombie
      // row does not stay stuck in the trash tab forever.
      const updated = await db
        .update(schema.trashItems)
        .set({ status: "purged", size: 0, resolvedAt: new Date() })
        .where(and(eq(schema.trashItems.id, row.id), eq(schema.trashItems.status, "in_trash")))
        .returning({ id: schema.trashItems.id });
      if (updated.length > 0) {
        okCount += 1;
        await db.insert(schema.cleanupLog).values({
          action: "purge",
          name: row.name,
          displayPath: row.displayPath,
          size: 0,
          detail: `${row.category}（磁盘文件已不存在，仅清理记录）`,
          createdAt: new Date(),
        });
      }
    } else {
      errors.push(`${row.name}：${result.error ?? "彻底删除失败"}`);
    }
  }
  for (const row of rows) {
    if (!seenTrashPaths.has(row.trashPath))
      errors.push(`${row.name}：后台没有返回处理结果，还在回收站里`);
  }
  return { pending: false, opId: null, okCount, failCount: errors.length, totalBytes, errors, trashIds: [] };
}

function looksRestricted(results: { ok: boolean; error: string | null }[]): boolean {
  return (
    results.length > 0 &&
    results.every(
      (r) =>
        !r.ok &&
        r.error !== null &&
        !/不在可清理范围内|受保护|符号链接|特殊文件|根目录/.test(r.error) &&
        /不存在|找不到|ENOENT|EACCES|EPERM/.test(r.error),
    )
  );
}

async function mediaUrlFor(
  ctx: Ctx,
  kind: string,
  contentType: string | null,
  dataBase64: string | null,
  blobKey: string,
): Promise<string | null> {
  if (!dataBase64 || !contentType) return null;
  void kind;
  const bytes = Uint8Array.from(atob(dataBase64), (c) => c.charCodeAt(0));
  await ctx.blobs.put(blobKey, bytes, { contentType });
  return ctx.blobs.getUrl(blobKey);
}

const previewResponse = z.object({
  pending: z.boolean(),
  opId: z.number().nullable(),
  preview: previewOut.nullable(),
});

// Returns true when the scan was handed to a background agent task.
// A scan already pending is reused (no double scan); a direct-scan
// timeout is reported, not retried through a second full agent scan.
async function runScan(ctx: Ctx): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  await expireStaleOps(ctx);
  const pendingScan = await db
    .select({ id: schema.ops.id })
    .from(schema.ops)
    .where(and(eq(schema.ops.kind, "scan"), eq(schema.ops.status, "pending")))
    .limit(1);
  if (pendingScan.length > 0) return true;
  let restricted = false;
  try {
    const result = await ctx.executePrivileged(Contracts.scan, {});
    const wsRoot = result.rootStatus.find((r) => r.root.endsWith("/workspace"));
    restricted = !wsRoot || !wsRoot.exists || wsRoot.entries <= 1;
    if (!restricted) {
      await saveScan(ctx, scanResultSchema.parse(result), "direct");
      return false;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (/timeout|timed out|超时/i.test(message))
      throw new Error("扫描超时了，没有重复启动第二次扫描。稍后再点重新扫描。");
    restricted = true;
  }
  if (restricted) {
    await startAgentOp(
      ctx,
      "scan",
      {},
      (opId, token) =>
        `${AGENT_PREAMBLE}\n1. 运行只读扫描：python3 ${SCRIPT} scan --out /tmp/kong-jian-qing-li-op${opId}-scan.json\n2. 调用 saveScanResult，参数 opId=${opId}，token="${token}"，resultFile 传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-scan.json"}。不要自己改写或摘录 JSON 内容。`,
      "saveScanResult",
    );
  }
  return true;
}

export const Actions = {
  getState: defineAction({
    description:
      "Returns the latest workspace scan, trash contents, cleanup log, background op status and freed-space totals.",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx) {
      if (!ctx.viewer?.isOwner) return restrictedState();
      return loadState(ctx);
    },
  }),

  getOps: defineAction({
    description:
      "Lightweight background-op status (latest 8 ops) so the page can poll for preview/scan/move completion without refetching the full scan state.",
    request: z.object({}),
    response: z.object({
      ops: z.array(
        z.object({
          id: z.number(),
          kind: z.enum(["scan", "preview", "trash", "restore", "purge"]),
          status: z.enum(["pending", "done", "failed"]),
          result: z.string().nullable(),
          createdAtMs: z.number(),
          finishedAtMs: z.number().nullable(),
        }),
      ),
    }),
    async handler(ctx) {
      assertOwner(ctx);
      await expireStaleOps(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.ops)
        .orderBy(desc(schema.ops.id))
        .limit(8);
      return {
        ops: rows.map((op) => ({
          id: op.id,
          kind: op.kind,
          status: op.status,
          result: op.result,
          createdAtMs: op.createdAt.getTime(),
          finishedAtMs: op.finishedAt ? op.finishedAt.getTime() : null,
        })),
      };
    },
  }),

  scan: defineAction({
    description:
      "Read-only scan of the user's Muse workspace, classified into green/yellow/red tiers, with trend snapshot and duplicate detection. Runs directly when possible, otherwise via a background agent task; never deletes anything.",
    request: z.object({}),
    response: stateResponse,
    privileged: [Contracts.scan],
    async handler(ctx) {
      assertOwner(ctx);
      await runScan(ctx);
      return loadState(ctx);
    },
  }),

  setThreshold: defineAction({
    description:
      "Sets the reminder lines in MB: cleanable-space line (default 500), surge line vs the previous scan (default 100), and single-folder line (default 1024). The weekly scheduled check only reminds the user when a line is crossed; it never deletes anything.",
    request: z.object({
      thresholdMB: z.number().int().min(50).max(102400),
      growthMB: z.number().int().min(10).max(102400).optional(),
      dirMB: z.number().int().min(100).max(102400).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      thresholdBytes: z.number(),
      growthThresholdBytes: z.number(),
      dirThresholdBytes: z.number(),
    }),
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const save = async (key: string, bytes: number) => {
        await db
          .insert(schema.settings)
          .values({ key, value: String(bytes) })
          .onConflictDoUpdate({
            target: schema.settings.key,
            set: { value: String(bytes) },
          });
      };
      const thresholdBytes = args.thresholdMB * 1024 * 1024;
      await save("thresholdBytes", thresholdBytes);
      if (args.growthMB !== undefined)
        await save("growthThresholdBytes", args.growthMB * 1024 * 1024);
      if (args.dirMB !== undefined)
        await save("dirThresholdBytes", args.dirMB * 1024 * 1024);
      return {
        ok: true,
        thresholdBytes,
        growthThresholdBytes: await loadSettingBytes(
          ctx,
          "growthThresholdBytes",
          DEFAULT_GROWTH_THRESHOLD_BYTES,
        ),
        dirThresholdBytes: await loadSettingBytes(
          ctx,
          "dirThresholdBytes",
          DEFAULT_DIR_THRESHOLD_BYTES,
        ),
      };
    },
  }),

  scheduledScanCheck: defineAction({
    description:
      "For the weekly scheduled task: runs a read-only scan and reports whether any reminder line is crossed — cleanable space, a single huge folder, or a surge vs the previous scan (shouldRemind, with plain-language alerts). Reminder only; never deletes anything. If pending is true, the scan is running in the background — check getState shortly after for the final numbers.",
    request: z.object({}),
    response: z.object({
      pending: z.boolean(),
      scannedAtMs: z.number().nullable(),
      totalBytes: z.number(),
      cleanableBytes: z.number(),
      thresholdBytes: z.number(),
      overThreshold: z.boolean(),
      shouldRemind: z.boolean(),
      dupWastedBytes: z.number(),
      alerts: z.array(z.string()),
      summary: z.string(),
    }),
    privileged: [Contracts.scan],
    async handler(ctx) {
      assertOwner(ctx);
      const pending = await runScan(ctx);
      const state = await loadState(ctx);
      const fmt = (bytes: number) =>
        bytes >= 1024 * 1024 * 1024
          ? `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
          : `${Math.round(bytes / 1024 / 1024)} MB`;
      const warnAlerts = state.alerts.filter((a) => a.level === "warn");
      const staleTrash = state.trash.filter(
        (t) => Date.now() - t.trashedAtMs > 30 * 24 * 60 * 60 * 1000,
      );
      const trashNote =
        state.trashBytes > 0
          ? staleTrash.length > 0
            ? `回收站待释放 ${fmt(state.trashBytes)}（含 ${staleTrash.length} 项放超 30 天）。`
            : `回收站待释放 ${fmt(state.trashBytes)}。`
          : "";
      // Pending scan: base the reminder on the latest completed scan so a
      // crossed line is never silently dropped while scanning.
      const over = warnAlerts.length > 0;
      return {
        pending,
        scannedAtMs: state.scan ? state.scan.scannedAtMs : null,
        totalBytes: state.scan ? state.scan.totalBytes : 0,
        cleanableBytes: state.cleanableBytes,
        thresholdBytes: state.thresholdBytes,
        overThreshold: state.overThreshold,
        shouldRemind: over,
        dupWastedBytes: state.scan ? state.scan.dupWastedBytes : 0,
        alerts: warnAlerts.map((a) => `${a.title}：${a.detail}`),
        summary: pending
          ? over
            ? `新扫描还在后台进行；按上次扫描结果已经超线（${warnAlerts.map((a) => a.title).join("；")}），能清 ${fmt(state.cleanableBytes)}。${trashNote}等扫描完成后用 getState 复核再提醒用户。`
            : `扫描已在后台进行，${trashNote}完成后查看空间清理空间的最新结果再判断是否提醒；不要因为 pending 就放弃这次提醒判断。`
          : over
            ? `${warnAlerts.map((a) => a.title).join("；")}。能清 ${fmt(state.cleanableBytes)}（提醒线 ${fmt(state.thresholdBytes)}），重复文件可省 ${fmt(state.scan?.dupWastedBytes ?? 0)}。${trashNote}建议打开「空间清理」看提醒、勾选清理。`
            : `能清 ${fmt(state.cleanableBytes)}，没超过提醒线 ${fmt(state.thresholdBytes)}，占用也没暴涨，无需提醒。${trashNote}`,
      };
    },
  }),

  saveScanResult: defineAction({
    description:
      "Saves a workspace scan result produced by the background agent task running tools/cleanup_tool.py.",
    request: z.object({
      opId: z.number().int().positive(),
      token: z.string().optional(),
      resultFile: z.string(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const pending = await loadPendingOp(ctx, args.opId, "scan", args.token);
      if (!pending) return { ok: true }; // replayed save-back
      const rawResult = scanResultSchema.parse(decodeJsonFile(args.resultFile));
      const validated = validateScanResult(rawResult);
      await saveScan(ctx, validated, "agent");
      await finishOp(ctx, args.opId, {
        greenBytes: validated.greenBytes,
        yellowBytes: validated.yellowBytes,
        greenCount: validated.greenCount,
        yellowCount: validated.yellowCount,
        redCount: validated.redCount,
      });
      return { ok: true };
    },
  }),

  previewItem: defineAction({
    description:
      "Previews one scanned item (image/video/audio/text/directory) and marks it previewed, unlocking selection of yellow/red items.",
    request: z.object({ itemId: z.number().int().positive() }),
    response: previewResponse,
    privileged: [Contracts.preview],
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.scanItems)
        .where(eq(schema.scanItems.id, args.itemId))
        .limit(1);
      if (!item) throw new Error("该项已不在最新扫描结果里，请重新扫描");
      if (isForbiddenStoredPath(item.path, item.name))
        throw new Error("该项按新保护规则已受保护，不能预览清理，请重新扫描");
      try {
        const preview = await ctx.executePrivileged(Contracts.preview, {
          path: item.path,
          fromTrash: false,
        });
        // The privileged sandbox often cannot see ~/workspace at all: it
        // answers ok=false「文件已不存在」instead of throwing, so without
        // this check every preview dead-ends at 0 B. Like move/restore/
        // purge (looksRestricted), hand not-found previews to the agent
        // path, which can see the real files; a genuinely deleted file
        // comes back with the same honest note from there.
        if (!preview.ok && /不存在|不在|找不到/.test(preview.note ?? "")) {
          const opId = await startPreviewOp(ctx, item.path, false, item.id);
          return { pending: true, opId, preview: null };
        }
        // Failed previews never unlock selection.
        if (preview.ok) await markPreviewed(ctx, item.path);
        return {
          pending: false,
          opId: null,
          preview: {
            kind: preview.kind,
            mediaUrl: await mediaUrlFor(
              ctx,
              preview.kind,
              preview.contentType,
              preview.dataBase64,
              `preview/${item.id}-${preview.size}`,
            ),
            text: preview.text,
            entries: preview.entries,
            entryCount: preview.entryCount,
            note: preview.note,
            size: preview.size,
            mtimeMs: preview.mtimeMs,
            ok: preview.ok,
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "";
        if (/受保护|符号链接|特殊文件|根目录|后台任务启动失败/.test(message)) throw err;
        const opId = await startPreviewOp(ctx, item.path, false, item.id);
        return { pending: true, opId, preview: null };
      }
    },
  }),

  previewTrashItem: defineAction({
    description: "Previews one item currently in the trash bin.",
    request: z.object({ trashId: z.number().int().positive() }),
    response: previewResponse,
    privileged: [Contracts.preview],
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.trashItems)
        .where(eq(schema.trashItems.id, args.trashId))
        .limit(1);
      if (!item || item.status !== "in_trash") throw new Error("该项已不在回收站里");
      try {
        const preview = await ctx.executePrivileged(Contracts.preview, {
          path: item.trashPath,
          fromTrash: true,
        });
        // Same restricted-sandbox fallback as previewItem: the trash dir
        // is outside the privileged mount, so not-found means "cannot
        // see it from here", not "gone" — let the agent path answer.
        if (!preview.ok && /不存在|不在|找不到/.test(preview.note ?? "")) {
          const opId = await startPreviewOp(ctx, item.trashPath, true, null);
          return { pending: true, opId, preview: null };
        }
        return {
          pending: false,
          opId: null,
          preview: {
            kind: preview.kind,
            mediaUrl: await mediaUrlFor(
              ctx,
              preview.kind,
              preview.contentType,
              preview.dataBase64,
              `preview/trash-${item.id}-${preview.size}`,
            ),
            text: preview.text,
            entries: preview.entries,
            entryCount: preview.entryCount,
            note: preview.note,
            size: preview.size,
            mtimeMs: preview.mtimeMs,
            ok: preview.ok,
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "";
        if (/受保护|符号链接|特殊文件|严格子目录|后台任务启动失败/.test(message)) throw err;
        const opId = await startPreviewOp(ctx, item.trashPath, true, null);
        return { pending: true, opId, preview: null };
      }
    },
  }),

  savePreviewResult: defineAction({
    description:
      "Saves a preview produced by the background agent task (metadata JSON file plus optional media file).",
    request: z.object({
      opId: z.number().int().positive(),
      token: z.string().optional(),
      metaFile: z.string(),
      mediaFile: z.string().nullable(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const pending = await loadPendingOp(ctx, args.opId, "preview", args.token);
      if (!pending) return { ok: true };
      const payload = pending.payload as { itemPath?: string; fromTrash?: boolean };
      const meta = z
        .object({
          kind: z.enum(["image", "video", "audio", "text", "dir", "other"]),
          contentType: z.string().nullable(),
          hasMedia: z.boolean(),
          text: z.string().nullable(),
          entries: z.array(
            z.object({ name: z.string(), kind: z.enum(["file", "dir"]), size: z.number() }),
          ),
          entryCount: z.number(),
          note: z.string().nullable(),
          size: z.number(),
          mtimeMs: z.number(),
          ok: z.boolean().default(false),
        })
        .parse(decodeJsonFile(args.metaFile));
      const preview: PreviewOut = {
        kind: meta.kind,
        mediaUrl: await mediaUrlFor(
          ctx,
          meta.kind,
          meta.contentType,
          meta.hasMedia ? args.mediaFile : null,
          `preview/op-${args.opId}-${meta.size}`,
        ),
        text: meta.text,
        entries: meta.entries,
        entryCount: meta.entryCount,
        note: meta.note,
        size: meta.size,
        mtimeMs: meta.mtimeMs,
        ok: meta.ok,
      };
      if (meta.ok && payload.itemPath && !payload.fromTrash)
        await markPreviewed(ctx, payload.itemPath);
      await finishOp(ctx, args.opId, { preview });
      return { ok: true };
    },
  }),

  moveToTrash: defineAction({
    description:
      "Moves user-selected scanned items into the recoverable trash bin. Yellow/red items must have been previewed first; protected paths are refused.",
    request: z.object({ itemIds: z.array(z.number().int().positive()).min(1).max(2000) }),
    response: opResult,
    privileged: [Contracts.moveToTrash],
    async handler(ctx, args) {
      assertOwner(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scanItems)
        .where(inArray(schema.scanItems.id, args.itemIds));
      if (rows.length === 0) throw new Error("所选项已不在最新扫描结果里，请重新扫描");
      const forbidden = rows.filter((r) => isForbiddenStoredPath(r.path, r.name));
      if (forbidden.length > 0)
        throw new Error(`有 ${forbidden.length} 项按新保护规则已受保护（如空间构建目录），已拒绝移动，请重新扫描`);
      const byPath = new Map<string, (typeof rows)[number]>();
      for (const row of rows) {
        const existing = byPath.get(row.path);
        if (!existing || (existing.tier === "red" && row.tier !== "red")) byPath.set(row.path, row);
      }
      const selected = [...byPath.values()].filter(
        (row) =>
          ![...byPath.values()].some(
            (other) => other.path !== row.path && row.path.startsWith(other.path + "/"),
          ),
      );
      const unpreviewed = selected.filter(
        (r) => r.tier !== "green" && r.category !== "重复副本" && r.previewedAt === null,
      );
      if (unpreviewed.length > 0)
        throw new Error(`有 ${unpreviewed.length} 项谨慎/大文件还没预览过，先逐个点开预览再勾选`);
      // Keeper enforcement: never trash every copy of a duplicate group,
      // even if copies were selected from BigFiles/TierSection rather than DupSection.
      const keeperWarnings: string[] = [];
      if (selected.length > 0) {
        const allCopies = await db
          .select()
          .from(schema.scanItems)
          .where(eq(schema.scanItems.category, "重复副本"));
        const byGroup = new Map<string, typeof allCopies>();
        for (const copy of allCopies) {
          if (!copy.groupKey) continue;
          const list = byGroup.get(copy.groupKey) ?? [];
          list.push(copy);
          byGroup.set(copy.groupKey, list);
        }
        const selectedPaths = new Set(selected.map((r) => r.path));
        const keeperPaths = new Set<string>();
        for (const copies of byGroup.values()) {
          if (copies.length < 2) continue;
          if (!copies.every((c) => selectedPaths.has(c.path))) continue;
          const keeper = [...copies].sort(
            (a, b) =>
              keeperScore(a.displayPath, a.name) - keeperScore(b.displayPath, b.name) ||
              a.mtimeMs - b.mtimeMs,
          )[0];
          if (keeper) {
            keeperPaths.add(keeper.path);
            keeperWarnings.push(`「${keeper.name}」是重复文件，已自动保留一份没删`);
          }
        }
        if (keeperPaths.size > 0) {
          for (let i = selected.length - 1; i >= 0; i -= 1) {
            if (keeperPaths.has(selected[i]?.path ?? "")) selected.splice(i, 1);
          }
          if (selected.length === 0)
            throw new Error(keeperWarnings.join("；") + "。其余副本可以勾选清理。");
        }
      }
      const payloadRows: TrashRowPayload[] = selected.map((r) => ({
        id: r.id,
        runId: r.runId,
        path: r.path,
        name: r.name,
        displayPath: r.displayPath,
        kind: r.kind,
        tier: r.tier,
        category: r.category,
      }));
      const lockId = await acquireDirectLock(ctx, "trash");
      try {
        const { results } = await ctx.executePrivileged(Contracts.moveToTrash, {
          items: payloadRows.map((r) => ({ path: r.path, kind: r.kind })),
        });
        if (!looksRestricted(results)) {
          const applied = await applyMoveResults(ctx, payloadRows, results);
          // direct:true marks this lock row as already reported through
          // the mutation response, so the client never toasts it twice.
          await finishOp(ctx, lockId, { ...applied, direct: true });
          return { ...applied, errors: [...keeperWarnings, ...applied.errors] };
        }
      } catch (err) {
        if (
          err instanceof Error &&
          /已有同类操作|受保护|符号链接|特殊文件|根目录|后台任务启动失败/.test(err.message)
        ) {
          await releaseDirectLock(ctx, lockId);
          throw err;
        }
        // fall through to agent path
      }
      let opId: number;
      try {
        opId = await startFileOp(
          ctx,
          "trash",
          payloadRows,
          "move",
          { items: payloadRows.map((r) => ({ path: r.path, kind: r.kind })) },
          keeperWarnings,
        );
      } finally {
        await releaseDirectLock(ctx, lockId);
      }
      return {
        pending: true, opId, okCount: 0, failCount: 0, totalBytes: 0,
        errors: keeperWarnings, trashIds: [],
      };
    },
  }),

  restoreTrash: defineAction({
    description: "Restores selected trash items back to their original locations.",
    request: z.object({ trashIds: z.array(z.number().int().positive()).min(1).max(2000) }),
    response: opResult,
    privileged: [Contracts.restoreTrash],
    async handler(ctx, args) {
      assertOwner(ctx);
      const rows = await activeTrashRows(ctx, args.trashIds);
      const lockId = await acquireDirectLock(ctx, "restore");
      try {
        const { results } = await ctx.executePrivileged(Contracts.restoreTrash, {
          items: rows.map((r) => ({ trashPath: r.trashPath, originalPath: r.originalPath })),
        });
        if (!looksRestricted(results)) {
          const applied = await applyRestoreResults(ctx, rows, results);
          await finishOp(ctx, lockId, { ...applied, direct: true });
          return applied;
        }
      } catch (err) {
        if (
          err instanceof Error &&
          /已有同类操作|受保护|符号链接|特殊文件|根目录|原位置已有同名|后台任务启动失败/.test(
            err.message,
          )
        ) {
          await releaseDirectLock(ctx, lockId);
          throw err;
        }
      }
      let opId: number;
      try {
        opId = await startFileOp(ctx, "restore", rows, "restore", {
          items: rows.map((r) => ({ trashPath: r.trashPath, originalPath: r.originalPath })),
        });
      } finally {
        await releaseDirectLock(ctx, lockId);
      }
      return { pending: true, opId, okCount: 0, failCount: 0, totalBytes: 0, errors: [], trashIds: [] };
    },
  }),

  reconcileTrash: defineAction({
    description:
      "Reconciles physical trash directory with DB rows: registers orphan files, clears ghost rows. Never deletes physical files.",
    request: z.object({}),
    response: z.object({
      restricted: z.boolean(),
      registered: z.number(),
      ghostsCleared: z.number(),
      physical: z.number(),
    }),
    privileged: [Contracts.listTrash],
    async handler(ctx) {
      assertOwner(ctx);
      const { restricted, entries } = await ctx.executePrivileged(Contracts.listTrash, {});
      if (restricted) return { restricted: true, registered: 0, ghostsCleared: 0, physical: 0 };
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.trashItems).where(eq(schema.trashItems.status, "in_trash"));
      const byTrashPath = new Map(rows.map((r) => [r.trashPath, r]));
      const physicalPaths = new Set(entries.map((e) => e.trashPath));
      let registered = 0;
      for (const e of entries) {
        if (byTrashPath.has(e.trashPath)) continue;
        await db.insert(schema.trashItems).values({
          originalPath: e.trashPath,
          displayPath: "回收站对账补登（原位置未知，恢复时会进 restored/）",
          trashPath: e.trashPath,
          name: e.name,
          kind: e.kind,
          tier: "yellow",
          category: "对账补登",
          size: e.size,
          status: "in_trash",
          trashedAt: new Date(e.mtimeMs || Date.now()),
        });
        registered += 1;
      }
      let ghostsCleared = 0;
      for (const row of rows) {
        if (physicalPaths.has(row.trashPath)) continue;
        const updated = await db.update(schema.trashItems)
          .set({ status: "purged", resolvedAt: new Date() })
          .where(and(eq(schema.trashItems.id, row.id), eq(schema.trashItems.status, "in_trash")))
          .returning({ id: schema.trashItems.id });
        if (updated.length > 0) {
          ghostsCleared += 1;
          await db.insert(schema.cleanupLog).values({
            action: "purge", name: row.name, displayPath: row.displayPath, size: 0,
            detail: "对账清幽灵行：磁盘文件已不存在，仅清理记录", createdAt: new Date(),
          });
        }
      }
      return { restricted: false, registered, ghostsCleared, physical: entries.length };
    },
  }),

  purgeTrash: defineAction({
    description:
      "Permanently deletes selected trash items, truly freeing the space. Irreversible; the UI requires a second confirmation.",
    request: z.object({ trashIds: z.array(z.number().int().positive()).min(1).max(2000) }),
    response: opResult,
    privileged: [Contracts.purgeTrash],
    async handler(ctx, args) {
      assertOwner(ctx);
      const rows = await activeTrashRows(ctx, args.trashIds);
      const lockId = await acquireDirectLock(ctx, "purge");
      try {
        const { results } = await ctx.executePrivileged(Contracts.purgeTrash, {
          items: rows.map((r) => ({ trashPath: r.trashPath })),
        });
        if (!looksRestricted(results)) {
          const applied = await applyPurgeResults(ctx, rows, results);
          await finishOp(ctx, lockId, { ...applied, direct: true });
          return applied;
        }
      } catch (err) {
        if (
          err instanceof Error &&
          /已有同类操作|受保护|符号链接|特殊文件|根目录|不在回收站|后台任务启动失败/.test(
            err.message,
          )
        ) {
          await releaseDirectLock(ctx, lockId);
          throw err;
        }
      }
      let opId: number;
      try {
        opId = await startFileOp(ctx, "purge", rows, "purge", {
          items: rows.map((r) => ({ trashPath: r.trashPath })),
        });
      } finally {
        await releaseDirectLock(ctx, lockId);
      }
      return { pending: true, opId, okCount: 0, failCount: 0, totalBytes: 0, errors: [], trashIds: [] };
    },
  }),

  saveOpResult: defineAction({
    description:
      "Saves move/restore/purge results produced by the background agent task running tools/cleanup_tool.py.",
    request: z.object({
      opId: z.number().int().positive(),
      token: z.string().optional(),
      resultFile: z.string(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [op] = await db.select().from(schema.ops).where(eq(schema.ops.id, args.opId)).limit(1);
      if (!op) throw new Error("后台任务不存在");
      const pending = await loadPendingOp(ctx, args.opId, op.kind, args.token);
      if (!pending) return { ok: true }; // replayed save-back
      const payload = pending.payload as { rows: unknown[]; warnings?: unknown };
      const warnings = Array.isArray(payload.warnings)
        ? payload.warnings.filter((w): w is string => typeof w === "string")
        : [];
      // The relayed result file is untrusted shape-wise: validate before
      // applying, so a malformed file can never write undefined sizes or
      // half-recorded trash rows.
      const decoded = decodeJsonFile(args.resultFile);
      let summary: OpResult;
      if (op.kind === "trash") {
        const parsed = z
          .object({
            results: z.array(
              z.object({
                path: z.string(),
                ok: z.boolean(),
                trashPath: z.string().nullable(),
                size: z.number().finite().min(0),
                error: z.string().nullable(),
              }),
            ),
          })
          .parse(decoded);
        const safeResults = parsed.results.map((r) => {
          if (
            r.ok &&
            (!r.trashPath ||
              /(^|\/)\.\.(\/|$)/.test(r.trashPath) ||
              !/\/\.local\/share\/kong-jian-qing-li\/trash\/[^/]+\/[^/]+$/.test(
                r.trashPath,
              ))
          ) {
            return {
              ...r,
              ok: false,
              trashPath: null,
              error: "回收站路径校验未通过，已拒绝入库",
            };
          }
          return r;
        });
        summary = await applyMoveResults(
          ctx,
          payload.rows as TrashRowPayload[],
          safeResults,
        );
      } else if (op.kind === "restore") {
        const parsed = z
          .object({
            results: z.array(
              z.object({
                trashPath: z.string(),
                ok: z.boolean(),
                error: z.string().nullable(),
                restoredPath: z.string().nullable().optional(),
              }),
            ),
          })
          .parse(decoded);
        summary = await applyRestoreResults(
          ctx,
          payload.rows as RestoreRowPayload[],
          parsed.results,
        );
      } else if (op.kind === "purge") {
        const parsed = z
          .object({
            results: z.array(
              z.object({
                trashPath: z.string(),
                ok: z.boolean(),
                freedBytes: z.number().finite().min(0),
                error: z.string().nullable(),
              }),
            ),
          })
          .parse(decoded);
        summary = await applyPurgeResults(
          ctx,
          payload.rows as RestoreRowPayload[],
          parsed.results,
          true,
        );
      } else {
        throw new Error("任务类型不匹配");
      }
      await finishOp(ctx, args.opId, {
        ...summary,
        errors: [...warnings, ...summary.errors],
      });
      return { ok: true };
    },
  }),
} satisfies ActionsModule;


async function markPreviewed(ctx: Ctx, itemPath: string) {
  const db = ctx.db<typeof schema>();
  const samePath = await db
    .select({ id: schema.scanItems.id })
    .from(schema.scanItems)
    .where(eq(schema.scanItems.path, itemPath));
  if (samePath.length > 0) {
    await db
      .update(schema.scanItems)
      .set({ previewedAt: new Date() })
      .where(
        inArray(
          schema.scanItems.id,
          samePath.map((r) => r.id),
        ),
      );
  }
}

async function startPreviewOp(
  ctx: Ctx,
  itemPath: string,
  fromTrash: boolean,
  itemId: number | null,
): Promise<number> {
  return startAgentOp(
    ctx,
    "preview",
    // itemPath always present: pending-op dedupe compares payloads, and
    // trash previews (itemId null) would otherwise all collide into one
    // op and return whichever item was previewed first.
    { itemPath, itemId, fromTrash },
    (opId, token) =>
      `${AGENT_PREAMBLE}\n1. 把下面 JSON 原样写入 /tmp/kong-jian-qing-li-op${opId}-request.json：\n${JSON.stringify({ path: itemPath, fromTrash })}\n2. 运行：python3 ${SCRIPT} preview --request /tmp/kong-jian-qing-li-op${opId}-request.json --out /tmp/kong-jian-qing-li-op${opId}-meta.json --media-out /tmp/kong-jian-qing-li-op${opId}-media.bin\n3. 读 meta.json 确认 hasMedia，然后调用 savePreviewResult，参数 opId=${opId}，token="${token}"，metaFile 传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-meta.json"}，mediaFile 在 hasMedia 为 true 时传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-media.bin"}，否则传 null。`,
    "savePreviewResult",
  );
}

async function startFileOp(
  ctx: Ctx,
  kind: "trash" | "restore" | "purge",
  rows: unknown[],
  command: "move" | "restore" | "purge",
  request: unknown,
  warnings: string[] = [],
): Promise<number> {
  return startAgentOp(
    ctx,
    kind,
    // warnings (e.g. duplicate keeper kept) ride along so the completion
    // toast can explain why fewer items moved than were selected.
    { rows, warnings },
    (opId, token) =>
      `${AGENT_PREAMBLE}\n用户已在界面里勾选并确认了下面这些项。\n1. 把下面 JSON 原样写入 /tmp/kong-jian-qing-li-op${opId}-request.json：\n${JSON.stringify(request)}\n2. 运行：python3 ${SCRIPT} ${command} --request /tmp/kong-jian-qing-li-op${opId}-request.json --out /tmp/kong-jian-qing-li-op${opId}-result.json\n3. 调用 saveOpResult，参数 opId=${opId}，token="${token}"，resultFile 传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-result.json"}。脚本会再次校验保护清单，被拒绝的项如实回传，不要绕过。`,
    "saveOpResult",
  );
}

async function activeTrashRows(ctx: Ctx, trashIds: number[]): Promise<RestoreRowPayload[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.trashItems)
    .where(inArray(schema.trashItems.id, trashIds));
  const active = rows.filter((r) => r.status === "in_trash");
  if (active.length === 0) throw new Error("所选项已不在回收站里");
  return active.map((r) => ({
    id: r.id,
    trashPath: r.trashPath,
    originalPath: r.originalPath,
    name: r.name,
    displayPath: r.displayPath,
    size: r.size,
    category: r.category,
  }));
}
