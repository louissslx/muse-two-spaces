import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { Contracts } from "@space/privileged";
import { desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

// Two execution paths for filesystem work:
// 1. Direct: privileged handlers (fast, synchronous) when the runtime can
//    see the user's workspace.
// 2. Agent: when the privileged sandbox cannot see ~/workspace (observed in
//    audit: only ts-spaces is mounted), the user's own agent runs the
//    deterministic tools/cleanup_tool.py and relays JSON back through the
//    save* actions. The agent makes no judgement calls; protection rules
//    are enforced inside the script and re-checked here.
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
});
type PreviewOut = z.infer<typeof previewOut>;

const opResult = z.object({
  pending: z.boolean(),
  opId: z.number().nullable(),
  okCount: z.number(),
  failCount: z.number(),
  totalBytes: z.number(),
  errors: z.array(z.string()),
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
  cleanableBytes: z.number(),
  overThreshold: z.boolean(),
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
});

const DEFAULT_THRESHOLD_BYTES = 500 * 1024 * 1024;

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

async function loadThreshold(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, "thresholdBytes"))
    .limit(1);
  const value = row ? Number(row.value) : NaN;
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_THRESHOLD_BYTES;
}

async function loadState(ctx: Ctx): Promise<z.infer<typeof stateResponse>> {
  const db = ctx.db<typeof schema>();
  // Expire stale pending ops so the UI never spins forever.
  const opRows = await db.select().from(schema.ops).orderBy(desc(schema.ops.id)).limit(8);
  for (const op of opRows) {
    if (op.status === "pending" && Date.now() - op.createdAt.getTime() > 15 * 60 * 1000) {
      await db
        .update(schema.ops)
        .set({
          status: "failed",
          result: JSON.stringify({ error: "后台处理超时，请重试" }),
          finishedAt: new Date(),
        })
        .where(eq(schema.ops.id, op.id));
      op.status = "failed";
      op.result = JSON.stringify({ error: "后台处理超时，请重试" });
      op.finishedAt = new Date();
    }
  }
  const [run] = await db.select().from(schema.scanRuns).orderBy(desc(schema.scanRuns.id)).limit(1);
  let scan: z.infer<typeof stateResponse>["scan"] = null;
  if (run) {
    const rows = await db
      .select()
      .from(schema.scanItems)
      .where(eq(schema.scanItems.runId, run.id))
      .orderBy(desc(schema.scanItems.size));
    scan = {
      id: run.id,
      scannedAtMs: run.scannedAt.getTime(),
      mode: run.mode,
      greenBytes: run.greenBytes,
      yellowBytes: run.yellowBytes,
      greenCount: run.greenCount,
      yellowCount: run.yellowCount,
      redCount: run.redCount,
      truncatedNote: run.truncatedNote,
      totalBytes: run.totalBytes,
      topDirs: parseTopDirs(run.topDirs),
      dupWastedBytes: run.dupWastedBytes,
      dupGroupCount: run.dupGroupCount,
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
  const purged = await db
    .select()
    .from(schema.trashItems)
    .where(eq(schema.trashItems.status, "purged"));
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
  const cleanableBytes = run ? run.greenBytes + run.yellowBytes : 0;
  return {
    scan,
    trend: trendRows
      .filter((r) => r.totalBytes > 0)
      .reverse()
      .map((r) => ({
        scannedAtMs: r.scannedAt.getTime(),
        totalBytes: r.totalBytes,
        cleanableBytes: r.greenBytes + r.yellowBytes,
        topDirs: parseTopDirs(r.topDirs),
      })),
    thresholdBytes,
    cleanableBytes,
    overThreshold: Boolean(run) && cleanableBytes > thresholdBytes,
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
    freedBytes: purged.reduce((sum, r) => sum + r.size, 0),
    trashBytes: trashRows.reduce((sum, r) => sum + r.size, 0),
  };
}

async function saveScan(ctx: Ctx, result: ScanResult, mode: "direct" | "agent") {
  const db = ctx.db<typeof schema>();
  const [run] = await db
    .insert(schema.scanRuns)
    .values({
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
    })
    .returning();
  if (!run) throw new Error("扫描结果保存失败");
  await db.delete(schema.scanItems);
  const chunk = 200;
  for (let i = 0; i < result.items.length; i += chunk) {
    await db.insert(schema.scanItems).values(
      result.items.slice(i, i + chunk).map((item) => ({ runId: run.id, ...item })),
    );
  }
  return run;
}

async function startAgentOp(
  ctx: Ctx,
  kind: "scan" | "preview" | "trash" | "restore" | "purge",
  payload: unknown,
  message: (opId: number) => string,
  expectsAction: string,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const [op] = await db
    .insert(schema.ops)
    .values({
      kind,
      status: "pending",
      payload: JSON.stringify(payload),
      createdAt: new Date(),
    })
    .returning();
  if (!op) throw new Error("后台任务创建失败");
  const spawned = await ctx.agent.spawnTask(message(op.id), {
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
  ctx.invalidateQueries();
  return op.id;
}

async function finishOp(ctx: Ctx, opId: number, result: unknown) {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.ops)
    .set({ status: "done", result: JSON.stringify(result), finishedAt: new Date() })
    .where(eq(schema.ops.id, opId));
  ctx.invalidateQueries();
}

function decodeJsonFile(base64: string): unknown {
  const text = new TextDecoder().decode(
    Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
  );
  return JSON.parse(text);
}

interface TrashRowPayload {
  id: number;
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
  for (const result of results) {
    const row = byPath.get(result.path);
    if (!row) continue;
    if (result.ok && result.trashPath) {
      okCount += 1;
      totalBytes += result.size;
      movedPaths.push(row.path);
      await db.insert(schema.trashItems).values({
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
      });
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
  if (movedPaths.length > 0) {
    const samePath = await db
      .select({ id: schema.scanItems.id })
      .from(schema.scanItems)
      .where(inArray(schema.scanItems.path, movedPaths));
    if (samePath.length > 0)
      await db.delete(schema.scanItems).where(
        inArray(
          schema.scanItems.id,
          samePath.map((r) => r.id),
        ),
      );
  }
  ctx.invalidateQueries();
  return { pending: false, opId: null, okCount, failCount: errors.length, totalBytes, errors };
}

async function applyRestoreResults(
  ctx: Ctx,
  rows: RestoreRowPayload[],
  results: { trashPath: string; ok: boolean; error: string | null }[],
): Promise<OpResult> {
  const db = ctx.db<typeof schema>();
  const byTrashPath = new Map(rows.map((r) => [r.trashPath, r]));
  const errors: string[] = [];
  let okCount = 0;
  let totalBytes = 0;
  for (const result of results) {
    const row = byTrashPath.get(result.trashPath);
    if (!row) continue;
    if (result.ok) {
      okCount += 1;
      totalBytes += row.size;
      await db
        .update(schema.trashItems)
        .set({ status: "restored", resolvedAt: new Date() })
        .where(eq(schema.trashItems.id, row.id));
      await db.insert(schema.cleanupLog).values({
        action: "restore",
        name: row.name,
        displayPath: row.displayPath,
        size: row.size,
        detail: row.category,
        createdAt: new Date(),
      });
    } else {
      errors.push(`${row.name}：${result.error ?? "恢复失败"}`);
    }
  }
  ctx.invalidateQueries();
  return { pending: false, opId: null, okCount, failCount: errors.length, totalBytes, errors };
}

async function applyPurgeResults(
  ctx: Ctx,
  rows: RestoreRowPayload[],
  results: { trashPath: string; ok: boolean; freedBytes: number; error: string | null }[],
): Promise<OpResult> {
  const db = ctx.db<typeof schema>();
  const byTrashPath = new Map(rows.map((r) => [r.trashPath, r]));
  const errors: string[] = [];
  let okCount = 0;
  let totalBytes = 0;
  for (const result of results) {
    const row = byTrashPath.get(result.trashPath);
    if (!row) continue;
    if (result.ok) {
      okCount += 1;
      totalBytes += result.freedBytes;
      await db
        .update(schema.trashItems)
        .set({ status: "purged", size: result.freedBytes, resolvedAt: new Date() })
        .where(eq(schema.trashItems.id, row.id));
      await db.insert(schema.cleanupLog).values({
        action: "purge",
        name: row.name,
        displayPath: row.displayPath,
        size: result.freedBytes,
        detail: row.category,
        createdAt: new Date(),
      });
    } else {
      errors.push(`${row.name}：${result.error ?? "彻底删除失败"}`);
    }
  }
  ctx.invalidateQueries();
  return { pending: false, opId: null, okCount, failCount: errors.length, totalBytes, errors };
}

function looksRestricted(results: { ok: boolean; error: string | null }[]): boolean {
  return (
    results.length > 0 &&
    results.every(
      (r) => !r.ok && r.error !== null && /不存在|不在|找不到/.test(r.error),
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
async function runScan(ctx: Ctx): Promise<boolean> {
  let restricted = false;
  try {
    const result = await ctx.executePrivileged(Contracts.scan, {});
    const wsRoot = result.rootStatus.find((r) => r.root.endsWith("/workspace"));
    restricted = !wsRoot || !wsRoot.exists || wsRoot.entries <= 1;
    if (!restricted) {
      await saveScan(ctx, scanResultSchema.parse(result), "direct");
      ctx.invalidateQueries();
      return false;
    }
  } catch {
    restricted = true;
  }
  if (restricted) {
    await startAgentOp(
      ctx,
      "scan",
      {},
      (opId) =>
        `${AGENT_PREAMBLE}\n1. 运行只读扫描：python3 ${SCRIPT} scan --out /tmp/kong-jian-qing-li-op${opId}-scan.json\n2. 调用 saveScanResult，参数 opId=${opId}，resultFile 传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-scan.json"}。不要自己改写或摘录 JSON 内容。`,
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
      return loadState(ctx);
    },
  }),

  scan: defineAction({
    description:
      "Read-only scan of the user's Muse workspace, classified into green/yellow/red tiers, with trend snapshot and duplicate detection. Runs directly when possible, otherwise via a background agent task; never deletes anything.",
    request: z.object({}),
    response: stateResponse,
    privileged: [Contracts.scan],
    async handler(ctx) {
      await runScan(ctx);
      return loadState(ctx);
    },
  }),

  setThreshold: defineAction({
    description:
      "Sets the cleanable-space reminder threshold in MB (default 500). The weekly scheduled check only reminds the user when cleanable space exceeds it; it never deletes anything.",
    request: z.object({ thresholdMB: z.number().int().min(50).max(102400) }),
    response: z.object({ ok: z.boolean(), thresholdBytes: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const thresholdBytes = args.thresholdMB * 1024 * 1024;
      await db
        .insert(schema.settings)
        .values({ key: "thresholdBytes", value: String(thresholdBytes) })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: String(thresholdBytes) },
        });
      ctx.invalidateQueries();
      return { ok: true, thresholdBytes };
    },
  }),

  scheduledScanCheck: defineAction({
    description:
      "For the weekly scheduled task: runs a read-only scan and reports whether cleanable space exceeds the reminder threshold (shouldRemind). Reminder only; never deletes anything. If pending is true, the scan is running in the background — check getState shortly after for the final numbers.",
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
      summary: z.string(),
    }),
    privileged: [Contracts.scan],
    async handler(ctx) {
      const pending = await runScan(ctx);
      const state = await loadState(ctx);
      const fmt = (bytes: number) =>
        bytes >= 1024 * 1024 * 1024
          ? `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
          : `${Math.round(bytes / 1024 / 1024)} MB`;
      const over = !pending && state.overThreshold;
      return {
        pending,
        scannedAtMs: state.scan ? state.scan.scannedAtMs : null,
        totalBytes: state.scan ? state.scan.totalBytes : 0,
        cleanableBytes: state.cleanableBytes,
        thresholdBytes: state.thresholdBytes,
        overThreshold: state.overThreshold,
        shouldRemind: over,
        dupWastedBytes: state.scan ? state.scan.dupWastedBytes : 0,
        summary: pending
          ? "扫描已在后台进行，完成后查看空间清理空间的最新结果再判断是否提醒。"
          : over
            ? `可清理量 ${fmt(state.cleanableBytes)} 已超过提醒阈值 ${fmt(state.thresholdBytes)}，建议打开「空间清理」勾选清理（重复副本可省 ${fmt(state.scan?.dupWastedBytes ?? 0)}）。`
            : `可清理量 ${fmt(state.cleanableBytes)}，未超过提醒阈值 ${fmt(state.thresholdBytes)}，无需提醒。`,
      };
    },
  }),

  saveScanResult: defineAction({
    description:
      "Saves a workspace scan result produced by the background agent task running tools/cleanup_tool.py.",
    request: z.object({ opId: z.number().int().positive(), resultFile: z.string() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const result = scanResultSchema.parse(decodeJsonFile(args.resultFile));
      await saveScan(ctx, result, "agent");
      await finishOp(ctx, args.opId, {
        greenBytes: result.greenBytes,
        yellowBytes: result.yellowBytes,
        greenCount: result.greenCount,
        yellowCount: result.yellowCount,
        redCount: result.redCount,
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
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.scanItems)
        .where(eq(schema.scanItems.id, args.itemId))
        .limit(1);
      if (!item) throw new Error("该项已不在最新扫描结果里，请重新扫描");
      try {
        const preview = await ctx.executePrivileged(Contracts.preview, {
          path: item.path,
          fromTrash: false,
        });
        await markPreviewed(ctx, item.path);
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
          },
        };
      } catch {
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
          },
        };
      } catch {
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
      metaFile: z.string(),
      mediaFile: z.string().nullable(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [op] = await db.select().from(schema.ops).where(eq(schema.ops.id, args.opId)).limit(1);
      if (!op) throw new Error("预览任务不存在");
      const payload = JSON.parse(op.payload) as { itemPath?: string };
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
      };
      if (payload.itemPath) await markPreviewed(ctx, payload.itemPath);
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
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.scanItems)
        .where(inArray(schema.scanItems.id, args.itemIds));
      if (rows.length === 0) throw new Error("所选项已不在最新扫描结果里，请重新扫描");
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
      const payloadRows: TrashRowPayload[] = selected.map((r) => ({
        id: r.id,
        path: r.path,
        name: r.name,
        displayPath: r.displayPath,
        kind: r.kind,
        tier: r.tier,
        category: r.category,
      }));
      try {
        const { results } = await ctx.executePrivileged(Contracts.moveToTrash, {
          items: payloadRows.map((r) => ({ path: r.path, kind: r.kind })),
        });
        if (!looksRestricted(results)) return applyMoveResults(ctx, payloadRows, results);
      } catch {
        // fall through to agent path
      }
      const opId = await startFileOp(ctx, "trash", payloadRows, "move", {
        items: payloadRows.map((r) => ({ path: r.path, kind: r.kind })),
      });
      return { pending: true, opId, okCount: 0, failCount: 0, totalBytes: 0, errors: [] };
    },
  }),

  restoreTrash: defineAction({
    description: "Restores selected trash items back to their original locations.",
    request: z.object({ trashIds: z.array(z.number().int().positive()).min(1).max(2000) }),
    response: opResult,
    privileged: [Contracts.restoreTrash],
    async handler(ctx, args) {
      const rows = await activeTrashRows(ctx, args.trashIds);
      try {
        const { results } = await ctx.executePrivileged(Contracts.restoreTrash, {
          items: rows.map((r) => ({ trashPath: r.trashPath, originalPath: r.originalPath })),
        });
        if (!looksRestricted(results)) return applyRestoreResults(ctx, rows, results);
      } catch {
        // fall through to agent path
      }
      const opId = await startFileOp(ctx, "restore", rows, "restore", {
        items: rows.map((r) => ({ trashPath: r.trashPath, originalPath: r.originalPath })),
      });
      return { pending: true, opId, okCount: 0, failCount: 0, totalBytes: 0, errors: [] };
    },
  }),

  purgeTrash: defineAction({
    description:
      "Permanently deletes selected trash items, truly freeing the space. Irreversible; the UI requires a second confirmation.",
    request: z.object({ trashIds: z.array(z.number().int().positive()).min(1).max(2000) }),
    response: opResult,
    privileged: [Contracts.purgeTrash],
    async handler(ctx, args) {
      const rows = await activeTrashRows(ctx, args.trashIds);
      try {
        const { results } = await ctx.executePrivileged(Contracts.purgeTrash, {
          items: rows.map((r) => ({ trashPath: r.trashPath })),
        });
        if (!looksRestricted(results)) return applyPurgeResults(ctx, rows, results);
      } catch {
        // fall through to agent path
      }
      const opId = await startFileOp(ctx, "purge", rows, "purge", {
        items: rows.map((r) => ({ trashPath: r.trashPath })),
      });
      return { pending: true, opId, okCount: 0, failCount: 0, totalBytes: 0, errors: [] };
    },
  }),

  saveOpResult: defineAction({
    description:
      "Saves move/restore/purge results produced by the background agent task running tools/cleanup_tool.py.",
    request: z.object({ opId: z.number().int().positive(), resultFile: z.string() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [op] = await db.select().from(schema.ops).where(eq(schema.ops.id, args.opId)).limit(1);
      if (!op) throw new Error("后台任务不存在");
      const payload = JSON.parse(op.payload) as { rows: unknown[] };
      const decoded = decodeJsonFile(args.resultFile) as { results: unknown[] };
      let summary: OpResult;
      if (op.kind === "trash") {
        summary = await applyMoveResults(
          ctx,
          payload.rows as TrashRowPayload[],
          decoded.results as Parameters<typeof applyMoveResults>[2],
        );
      } else if (op.kind === "restore") {
        summary = await applyRestoreResults(
          ctx,
          payload.rows as RestoreRowPayload[],
          decoded.results as Parameters<typeof applyRestoreResults>[2],
        );
      } else if (op.kind === "purge") {
        summary = await applyPurgeResults(
          ctx,
          payload.rows as RestoreRowPayload[],
          decoded.results as Parameters<typeof applyPurgeResults>[2],
        );
      } else {
        throw new Error("任务类型不匹配");
      }
      await finishOp(ctx, args.opId, summary);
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
  ctx.invalidateQueries();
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
    { itemPath: fromTrash ? undefined : itemPath, itemId },
    (opId) =>
      `${AGENT_PREAMBLE}\n1. 把下面 JSON 原样写入 /tmp/kong-jian-qing-li-op${opId}-request.json：\n${JSON.stringify({ path: itemPath, fromTrash })}\n2. 运行：python3 ${SCRIPT} preview --request /tmp/kong-jian-qing-li-op${opId}-request.json --out /tmp/kong-jian-qing-li-op${opId}-meta.json --media-out /tmp/kong-jian-qing-li-op${opId}-media.bin\n3. 读 meta.json 确认 hasMedia，然后调用 savePreviewResult，参数 opId=${opId}，metaFile 传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-meta.json"}，mediaFile 在 hasMedia 为 true 时传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-media.bin"}，否则传 null。`,
    "savePreviewResult",
  );
}

async function startFileOp(
  ctx: Ctx,
  kind: "trash" | "restore" | "purge",
  rows: unknown[],
  command: "move" | "restore" | "purge",
  request: unknown,
): Promise<number> {
  return startAgentOp(
    ctx,
    kind,
    { rows },
    (opId) =>
      `${AGENT_PREAMBLE}\n用户已在界面里勾选并确认了下面这些项。\n1. 把下面 JSON 原样写入 /tmp/kong-jian-qing-li-op${opId}-request.json：\n${JSON.stringify(request)}\n2. 运行：python3 ${SCRIPT} ${command} --request /tmp/kong-jian-qing-li-op${opId}-request.json --out /tmp/kong-jian-qing-li-op${opId}-result.json\n3. 调用 saveOpResult，参数 opId=${opId}，resultFile 传 {"$file": "/tmp/kong-jian-qing-li-op${opId}-result.json"}。脚本会再次校验保护清单，被拒绝的项如实回传，不要绕过。`,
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
