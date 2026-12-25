import { z, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";
import { UPDATE_SAFETY_INSTRUCTION } from "./prompts";

export function normalizeCapabilityName(name: string): string {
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
export type CapabilityRow = typeof schema.capabilityEntries.$inferSelect;
type UpdateStatus = "update_available" | "up_to_date" | "check_failed" | "unknown";

export function parseGitHubRepo(sourceUrl: string): { owner: string; repo: string } | null {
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

export async function checkOneCapabilityUpdate(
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
export async function checkAllCapabilityUpdateRows(ctx: Ctx): Promise<{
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
export const decisionReasonSchema = z.enum([
  "system_blocked",
  "suspicious_content",
  "missing_install",
  "local_changes",
  "needs_setup",
  "other",
]);
type DecisionReason = z.infer<typeof decisionReasonSchema>;

export const DECISION_REASON_LABELS: Record<DecisionReason, string> = {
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
export function inferDecisionReason(summary: string | null): DecisionReason {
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
export function isApprovedRepeatBlock(row: {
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

export const updateRequestSchema = z.object({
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
  approvedRepeatBlock: z.boolean(),
});
export type UpdateRequestOut = z.infer<typeof updateRequestSchema>;

export function serializeUpdateRequest(row: UpdateRequestRow): UpdateRequestOut {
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
    approvedRepeatBlock: isApprovedRepeatBlock(row),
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

export async function findActiveUpdateRequest(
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
export async function enqueueCapabilityUpdate(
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

export async function loadCapabilityEntry(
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

export async function latestUpdateRequest(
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

