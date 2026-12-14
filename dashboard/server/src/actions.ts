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
import { asc, and, eq } from "drizzle-orm";
import * as schema from "./schema";

const REFRESH_KEY = "dashboard";

const projectsSchema = z
  .array(
    z.object({
      slug: z.string().min(1).max(120),
      title: z.string().min(1).max(120),
      status: z.enum(["进行中", "等待中", "已完成", "已暂停"]),
      attention: z.string().max(300),
      detail: z.string().max(500),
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
      // left)"). The source rounds Y (e.g. X B), so the client labels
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

// First real reading, supplied 2026-12-14: Muse free weekly quota 95%
// (checked 21:11 CST, resets 12-20 00:23, invite reward 0% used) and
// github_quota.py --json output at 21:33 CST (your-github-account runs-estimate
// because the billing API needs the user scope the token lacks;
// your-github-account locked, token not yet filled). Seeded once by seedQuotaCard
// only when no quota row exists, so later refreshes are never overwritten.
const QUOTA_SEED: Quota = {
  checked_at: "2026-12-14T21:33:03+08:00",
  muse: {
    plan_label: "免费周额度",
    used_pct: 95,
    reset_at: "2026-12-20T00:23:00+08:00",
    invite_reward_used_pct: 0,
    invite_reward_remaining_tokens: null,
    checked_at: "2026-12-14T21:11:00+08:00",
    note: "",
  },
  github: {
    checked_at: "2026-12-14T21:33:03+08:00",
    accounts: [
      {
        login: "your-github-account",
        role: "编译主力",
        connector: "custom.github-billing",
        status: "ok",
        manual_status: null,
        minutes_used: 1270,
        mac_minutes: 127,
        runs: 61,
        runs_success: 16,
        runs_failure: 45,
        gross_usd: 10.16,
        included_usd_ref: 12,
        used_pct: 84.7,
        estimate: true,
        source: "runs-estimate",
        alert_level: "warn",
        alert_message: "额度过七成，注意节奏",
        message:
          "账单接口404(令牌缺 user scope),暂按本月编译记录估算;补 user 权限后出官方数",
        note: "EnergyOS 云编译账号",
        checked_at: "2026-12-14T21:32:58+08:00",
      },
      {
        login: "your-github-account",
        role: "旧账号",
        connector: "custom.github-billing-2",
        // Token connected and verified (login=your-github-account); billing API
        // 404s for the missing user scope, same as your-github-account, so this
        // is "locked, official numbers pending user scope" — not
        // not_connected.
        status: "error",
        manual_status: "locked",
        message: "令牌已连通，账单接口404(缺 user scope)，补 user 权限后核官方数",
        note: "Actions 额度 2026-12-12 用尽/账单锁定，不再用于编译；令牌已连通，待补 user 权限核官方数",
        checked_at: "2026-12-14T21:33:03+08:00",
      },
    ],
  },
};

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
});

// Fields a registration/edit may set. Empty string clears a field back to
// the derived default (or blank for standalone entries).
const capabilityFieldsSchema = z.object({
  name: z.string().trim().max(80).default(""),
  category: categorySchema,
  origin: originSchema,
  description: z.string().trim().max(200).default(""),
  sourceUrl: z.string().trim().max(500).default(""),
  installedAt: z
    .string()
    .trim()
    .max(20)
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, "日期填 YYYY-MM-DD 这样的格式")
    .default(""),
  version: z.string().trim().max(40).default(""),
  status: capabilityStatusSchema,
  note: z.string().trim().max(300).default(""),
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

// Real registrations known at build time (2026-12-11), seeded once by
// seedCapabilityLibrary. Insert-or-ignore by refKey: re-running never
// overwrites the user's later edits, and deleting a row stays deleted
// because the seed only runs once after submit.
const CAPABILITY_SEED: Array<{
  refKey: string;
  name: string;
  category: z.infer<typeof categorySchema>;
  origin: z.infer<typeof originSchema>;
  description: string;
  sourceUrl: string | null;
  installedAt: string | null;
  version: string | null;
  status: z.infer<typeof capabilityStatusSchema>;
  note: string | null;
}> = [
  {
    refKey: "entry:concat",
    name: "Concat 视频编辑器",
    category: "视频与媒体",
    origin: "GitHub外装",
    description: "开源视频剪辑软件，带 MCP 接口，小弟能直接操作时间线剪辑导出。",
    sourceUrl: "https://github.com/jub0t/Concat.git",
    installedAt: "2026-12-02",
    version: "v0.2.13",
    status: "偶尔",
    note: "装在 ~/workspace/concat/，置顶视频的拼接导出用过它。",
  },
  {
    refKey: "service:微信桥",
    name: "微信桥",
    category: "沟通与社交",
    origin: "GitHub外装",
    description: "把 Muse 接到微信的桥，走腾讯 iLink 协议，扫码登录。",
    sourceUrl: "https://github.com/gfydfhcf/wechat-ilink-muse-bridge.git",
    installedAt: "2026-11-29",
    version: null,
    status: "常用",
    note: "已连接，轮询运行中。限制：独立机器人身份、不能发语音、登录可能过期需重扫。",
  },
  {
    refKey: "skill:concat-video-editing",
    name: "Concat 视频剪辑技能",
    category: "视频与媒体",
    origin: "自定义技能",
    description: "小弟为 Concat 写的自定义技能，配合 Concat 做剪辑、转场、字幕与导出。",
    sourceUrl: null,
    installedAt: "2026-12-02",
    version: null,
    status: "偶尔",
    note: "技能名 concat-video-editing，放在 ~/workspace/custom-skills/。",
  },
  {
    refKey: "service:GitHub",
    name: "GitHub",
    category: "系统与工具",
    origin: "已连接服务",
    description: "已连接账号 your-github-account，可读写授权的仓库、Issue 与 PR。",
    sourceUrl: null,
    installedAt: "2026-12-11",
    version: null,
    status: "偶尔",
    note: "仓库尚未选定授权范围；男团项目资料不上传 GitHub。",
  },
  {
    refKey: "service:Canva 可画",
    name: "Canva 可画",
    category: "视频与媒体",
    origin: "已连接服务",
    description: "已连接，可做设计、海报与导出。",
    sourceUrl: null,
    installedAt: "2026-11-29",
    version: null,
    status: "偶尔",
    note: null,
  },
  {
    refKey: "service:Google 日历",
    name: "Google 日历",
    category: "文档与办公",
    origin: "已连接服务",
    description: "日历服务，尚未连接。",
    sourceUrl: null,
    installedAt: null,
    version: null,
    status: "没用过",
    note: "未连接，连接后刷新会自动更新状态。",
  },
  {
    refKey: "space:kong-jian-qing-li",
    name: "空间清理",
    category: "系统与工具",
    origin: "我们建的空间",
    description: "扫描工作区可清理文件，分级预览、勾选回收，可恢复。",
    sourceUrl: null,
    installedAt: "2026-12-11",
    version: null,
    status: "偶尔",
    note: null,
  },
  {
    refKey: "space:muse-yi-biao-pan",
    name: "Muse 仪表盘",
    category: "系统与工具",
    origin: "我们建的空间",
    description: "就是这个空间：项目、任务、能力库、文件、服务与记忆总览。",
    sourceUrl: null,
    installedAt: "2026-12-11",
    version: null,
    status: "常用",
    note: null,
  },
  {
    refKey: "space:star-signal-xing-xun",
    name: "示例项目",
    category: "项目与运营",
    origin: "我们建的空间",
    description: "男团项目的驾驶舱空间：总览、招募、演出、财务、素材与决策日志。",
    sourceUrl: null,
    installedAt: "2026-12-11",
    version: null,
    status: "偶尔",
    note: null,
  },
];

// Muse quota (weekly + invite reward) is only ever written from a real
// subscription-status check by the refresh agent — never hardcoded,
// never estimated from the percentage. Shared by the full refresh and
// the quota-section quick refresh so the two can never drift apart.
const MUSE_QUOTA_INSTRUCTION =
  "Muse 额度（免费周额度+邀请奖励额度，两行一起查）：先调 getDashboard 读现有 quota，再真的运行 subscription-status status 实查（不要凭记忆、不要写死、不要估算）。输出里 Usage 是免费周额度已用百分比，Weekly limit resets 是重置时间，Additional tokens 一行就是邀请奖励额度：X% used 写 invite_reward_used_pct，括号里的 Y tokens left 换算成数字写 invite_reward_remaining_tokens（B=十亿、M=百万、K=千，如 X B 写 <换算后的数字>、1.5M 写 1500000；源头本身是约数，照原样换算，不要自己推总池子）。plan_label 保留现有写法（如「免费周额度」），note 没有新情况就保留现有。查到了才更新 muse 并写新的 checked_at；输出里没有 Additional tokens 一行时 invite_reward_used_pct 与 invite_reward_remaining_tokens 都写 null（表示这次没查到邀请奖励，不许拿旧数冒充新数）；命令跑不了或查不到时把现有 muse 原样保留、checked_at 不动（页面会按 checked_at 标旧），绝不估算、绝不编数。";

const REFRESH_MESSAGE = `刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的状态快照。只读采集，不要修改、移动或删除任何文件，不要编造数据；查不到或无法确认的就如实标注或省略。采集完调用 saveSnapshot 写入完整快照，字段按其 schema。界面语言是中文，说明文字用中文。

采集内容：
1. projects：读 ~/workspace/goals/ 下每个目标的 GOAL.md，并结合你对用户近况的记忆判断状态。title 用中文短名（如「示例项目」「示例保号目标」），status 只能是 进行中/等待中/已完成/已暂停，attention 写一句当前需要注意或等用户决定的事（没有就写空字符串），detail 写一两句现状。已完成或已被后续目标取代的如实标已完成。不要写完整手机号、地址、账号凭证等敏感信息，号码只写尾号。
2. tasks：用 cron.list（include_disabled=true）。只列用户自己的提醒/任务（is_system=false 且不是 heartbeat，含仪表盘每日刷新 muse-dashboard-daily-refresh），title 用任务标题，scheduleLabel 用中文描述排期（如「2027-03-06 10:00 一次性提醒」），nextRun 写下次运行的 ISO 时间或 null，enabled 如实。再用 cron.runs 查每个任务最近一次运行做健康检查：lastRunStatus 填 success（成功）/failed（失败）/never（从没跑过，未到期的一次性提醒填 never）/unknown（本应跑过却查不到，如实填 unknown，不要猜成功），lastRunAt 写最近运行的 ISO 时间或 null，lastRunDetail 一句说明（失败写原因摘要，没有就空字符串）。systemTaskCount 填其余系统任务的数量。
3. skills：/opt/muse/skills 下每个目录是一个内置技能（custom=false），~/workspace/custom-skills 下的是自定义技能（custom=true）。每个技能给一句中文说明（看它的 SKILL.md 标题和开头概括，不要照抄英文长句）。技能的用途分类（视频与媒体/文档与办公/项目与运营/生活服务/财务/健康/沟通与社交/系统与工具）由页面按技能名归类，你不用填；能力库的登记条目（外装工具、状态标记等）存在独立表里，刷新不要动它。
4. dirs 与工作区总量：统计 ~/workspace 下各顶层目录（跳过隐藏目录），字节数为文件实际字节合计，排除 node_modules、.hatch-browser、.git。只收 >=100KB 的目录，外加 goals、your_files、custom-skills（再小也收）。每个目录给中文说明（它装的是什么）、bytes、fileCount、largestFiles（最大的 5 个文件，name 写相对 ~/workspace 的路径）。workspaceTotalBytes/workspaceFileCount 是同一口径下全部顶层目录的合计。
5. services：按连接器实际状态列，八个都列全，名称固定用这些写法以便能力库合并：按实际已连接服务列。已连接的标 connected（GitHub 2026-12-11 已连接账号 your-github-account，note 注明仓库授权范围是否已选定）；微信桥看 hooks.list 里 wechat-ilink-watch 是否 enabled（enabled 标 connected 并在 note 写轮询状态，不存在或已停用标 not_connected）；Gmail 邮件与 Google 日历没连就标 not_connected 并注明未连接，不要编造未读数。健康检查口径：查不到、无法确认的标 unknown 并在 note 说明，不要假装已连接，也不要把未知标成断开。
6. spaces（带健康灯数据）：ls ~/workspace/ts-spaces/，每个空间读其 space.json 的 name，slug 用目录名（应含空间清理、Muse 仪表盘、示例项目等全部空间）。每个空间再填：dataUpdatedAt=该空间 app.db 文件的修改时间 ISO（只 stat 看时间，绝不打开或查询数据库；没有 app.db 就填 null 并在 healthNote 说明）；taskLabel/taskStatus/taskLastRunAt=这个空间自己的定时刷新任务——用 cron.list 按任务 id/标题与空间 slug 或名称对应（如 muse-dashboard-daily-refresh 对应本仪表盘、jian-kang-daily-refresh 对应健康空间、kong-jian-qing-li-weekly-scan 对应空间清理），再用 cron.runs 查最近一次运行：success 成功/failed 失败/never 从没跑过/unknown 查不到；没有对应定时任务的空间 taskStatus 填 none、taskLabel 填 null（这是正常情况，不要编任务）。healthNote 一句大白话说明（如「每天自动刷新」「靠手动打开更新」），查不到就如实写查不到。
7. memory：只报概况——~/MEMORY.md 中以「- 」开头的条目数、~/memory/ 下日记（YYYY-MM-DD.md）篇数与最新日期、MEMORY.md 修改时间、~/memory/people 与 ~/memory/groups 下除 INDEX.md 外的档案数。不要把记忆正文写进快照。
8. collectedAt 写采集时刻的 ISO 时间。
9. 额度卡（与快照分开存，另调 saveQuota）：跑 python3 ~/workspace/tools/github-quota/github_quota.py --json，把输出的 checked_at 与 accounts 原样放进 saveQuota 的 github 字段（snake_case 不要改名、不要自己算百分比；脚本报 not_connected/error 就如实传，查不到不编数）。${MUSE_QUOTA_INSTRUCTION}saveQuota 的 checked_at 写本次额度采集时刻。额度采集失败不要影响 saveSnapshot，快照照常写入。`;

// ---- 分区快速刷新 (per-section quick refresh) ----
// Each section header has its own refresh button. Snapshot sections and
// the quota card are re-collected by the user's agent with a scoped
// assignment (only that slice), then merged back via saveSnapshotSection
// / saveQuota, so a button never pretends: its status line shows running,
// the real success time, or a plain-language failure. Overview refresh is
// the full refreshDashboard; 置顶 re-reads its DB rows and 能力库 re-reads
// usage records + checks GitHub updates synchronously on the client.
const agentSectionSchema = z.enum([
  "quota",
  "projects",
  "tasks",
  "spaces",
  "dirs",
  "services",
  "memory",
]);
type AgentSection = z.infer<typeof agentSectionSchema>;
const SECTION_LABEL: Record<AgentSection, string> = {
  quota: "额度",
  projects: "项目与目标",
  tasks: "定时任务",
  spaces: "我的空间",
  dirs: "工作区文件",
  services: "已连接服务",
  memory: "记忆概览",
};
function sectionKey(section: AgentSection): string {
  return `section-${section}`;
}
const SECTION_COMMON =
  "只读采集，不要修改、移动或删除任何文件，不要编造数据；查不到或无法确认的就如实标注。只采集下面这一区，不要顺带重采其他区。采集完必须调用指定 action 写入，并看返回的 status：status.error 不为空说明没写成功，修正后重试一次。界面语言是中文，说明文字用中文。";
const SECTION_MESSAGES: Record<AgentSection, string> = {
  quota: `快速刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的「额度」一区。${SECTION_COMMON}
1. 跑 python3 ~/workspace/tools/github-quota/github_quota.py --json，把输出的 checked_at 与 accounts 原样放进 saveQuota 的 github 字段（snake_case 不要改名、不要自己算百分比；脚本报 not_connected/error 就如实传，查不到不编数）。
2. ${MUSE_QUOTA_INSTRUCTION}
3. saveQuota 的 checked_at 写本次额度采集时刻。GitHub 重置日（每月1日00:00 UTC）由页面自己算，不用你填。`,
  projects: `快速刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的「项目与目标」一区。${SECTION_COMMON}
读 ~/workspace/goals/ 下每个目标的 GOAL.md，并结合你对用户近况的记忆判断状态。title 用中文短名（如「示例项目」「示例保号目标」），status 只能是 进行中/等待中/已完成/已暂停，attention 写一句当前需要注意或等用户决定的事（没有就写空字符串），detail 写一两句现状。已完成或已被后续目标取代的如实标已完成。不要写完整手机号、地址、账号凭证等敏感信息，号码只写尾号。
写入：saveSnapshotSection，参数 { section: "projects", data: { projects: [...] } }。`,
  tasks: `快速刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的「定时任务」一区。${SECTION_COMMON}
用 cron.list（include_disabled=true）。只列用户自己的提醒/任务（is_system=false 且不是 heartbeat，含仪表盘每日刷新 muse-dashboard-daily-refresh），title 用任务标题，scheduleLabel 用中文描述排期（如「2027-03-06 10:00 一次性提醒」），nextRun 写下次运行的 ISO 时间或 null，enabled 如实。再用 cron.runs 查每个任务最近一次运行做健康检查：lastRunStatus 填 success（成功）/failed（失败）/never（从没跑过，未到期的一次性提醒填 never）/unknown（本应跑过却查不到，如实填 unknown，不要猜成功），lastRunAt 写最近运行的 ISO 时间或 null，lastRunDetail 一句说明（失败写原因摘要，没有就空字符串）。systemTaskCount 填其余系统任务的数量。
写入：saveSnapshotSection，参数 { section: "tasks", data: { tasks: [...], systemTaskCount: 数字 } }。`,
  spaces: `快速刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的「我的空间」健康灯一区。${SECTION_COMMON}
ls ~/workspace/ts-spaces/，每个空间读其 space.json 的 name，slug 用目录名（应含空间清理、Muse 仪表盘、示例项目等全部空间）。每个空间再填：dataUpdatedAt=该空间 app.db 文件的修改时间 ISO（只 stat 看时间，绝不打开或查询数据库；没有 app.db 就填 null 并在 healthNote 说明）；taskLabel/taskStatus/taskLastRunAt=这个空间自己的定时刷新任务——用 cron.list 按任务 id/标题与空间 slug 或名称对应（如 muse-dashboard-daily-refresh 对应本仪表盘、jian-kang-daily-refresh 对应健康空间、kong-jian-qing-li-weekly-scan 对应空间清理），再用 cron.runs 查最近一次运行：success 成功/failed 失败/never 从没跑过/unknown 查不到；没有对应定时任务的空间 taskStatus 填 none、taskLabel 填 null（这是正常情况，不要编任务）。healthNote 一句大白话说明（如「每天自动刷新」「靠手动打开更新」），查不到就如实写查不到。
写入：saveSnapshotSection，参数 { section: "spaces", data: { spaces: [...] } }。`,
  dirs: `快速刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的「工作区文件」一区。${SECTION_COMMON}
统计 ~/workspace 下各顶层目录（跳过隐藏目录），字节数为文件实际字节合计，排除 node_modules、.hatch-browser、.git。只收 >=100KB 的目录，外加 goals、your_files、custom-skills（再小也收）。每个目录给中文说明（它装的是什么）、bytes、fileCount、largestFiles（最大的 5 个文件，name 写相对 ~/workspace 的路径）。workspaceTotalBytes/workspaceFileCount 是同一口径下全部顶层目录的合计。
写入：saveSnapshotSection，参数 { section: "dirs", data: { dirs: [...], workspaceTotalBytes: 数字, workspaceFileCount: 数字 } }。`,
  services: `快速刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的「已连接服务」一区。${SECTION_COMMON}
按连接器实际状态列，八个都列全，名称固定用这些写法以便能力库合并：按实际已连接服务列。已连接的标 connected（GitHub 已连接账号 your-github-account，note 注明仓库授权范围是否已选定）；微信桥看 hooks.list 里 wechat-ilink-watch 是否 enabled（enabled 标 connected 并在 note 写轮询状态，不存在或已停用标 not_connected）；Gmail 邮件与 Google 日历没连就标 not_connected 并注明未连接，不要编造未读数。查不到、无法确认的标 unknown 并在 note 说明，不要假装已连接，也不要把未知标成断开。
写入：saveSnapshotSection，参数 { section: "services", data: { services: [...] } }。`,
  memory: `快速刷新 Muse 仪表盘（空间 muse-yi-biao-pan）的「记忆概览」一区。${SECTION_COMMON}
只报概况——~/MEMORY.md 中以「- 」开头的条目数、~/memory/ 下日记（YYYY-MM-DD.md）篇数与最新日期、MEMORY.md 修改时间、~/memory/people 与 ~/memory/groups 下除 INDEX.md 外的档案数。不要把记忆正文写进快照。
写入：saveSnapshotSection，参数 { section: "memory", data: { memory: { longTermEntries, dailyNoteCount, latestDailyDate, lastUpdated, peopleCount, groupsCount } } }。`,
};

// Serialize snapshot merges so two section refreshes finishing at the
// same moment cannot overwrite each other's slice.
let snapshotWriteChain: Promise<unknown> = Promise.resolve();
function withSnapshotWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = snapshotWriteChain.then(fn, fn);
  snapshotWriteChain = run.catch(() => undefined);
  return run;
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
        message = `有新版本：最新提交 ${latestDay}，晚于安装日期 ${row.installedAt}。只提示，不会自动更新`;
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
      capabilityCategoryStates: z.array(
        z.object({ category: categorySchema, disabled: z.boolean() }),
      ),
      showSystemCapabilities: z.boolean(),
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
      const [displayPref] = await db
        .select()
        .from(schema.capabilityDisplayPrefs)
        .where(eq(schema.capabilityDisplayPrefs.id, 1))
        .limit(1);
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
        })),
        capabilityCategoryStates: categoryStateRows.map((s) => ({
          category: s.category,
          disabled: s.disabled,
        })),
        showSystemCapabilities: displayPref?.showSystem ?? false,
        status: await refreshStatus(ctx, REFRESH_KEY),
        sectionStatuses: {
          quota: await refreshStatus(ctx, sectionKey("quota")),
          projects: await refreshStatus(ctx, sectionKey("projects")),
          tasks: await refreshStatus(ctx, sectionKey("tasks")),
          spaces: await refreshStatus(ctx, sectionKey("spaces")),
          dirs: await refreshStatus(ctx, sectionKey("dirs")),
          services: await refreshStatus(ctx, sectionKey("services")),
          memory: await refreshStatus(ctx, sectionKey("memory")),
        },
      };
    },
  }),

  refreshDashboard: defineAction({
    description:
      "Starts a background refresh of the dashboard snapshot: the user's agent re-reads goals, scheduled tasks, skills, workspace files, connected services and memory overview, then saves via saveSnapshot.",
    request: z.object({}),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx) {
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
          const collected = new Date(s.collectedAt);
          await db
            .insert(schema.snapshots)
            .values({
              id: 1,
              payload: JSON.stringify(s),
              collectedAt: Number.isNaN(collected.getTime()) ? new Date() : collected,
            })
            .onConflictDoUpdate({
              target: schema.snapshots.id,
              set: {
                payload: JSON.stringify(s),
                collectedAt: Number.isNaN(collected.getTime()) ? new Date() : collected,
              },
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
            const merged: Snapshot = {
              collectedAt: base?.collectedAt ?? new Date().toISOString(),
              workspaceTotalBytes:
                args.data.workspaceTotalBytes ?? base?.workspaceTotalBytes ?? 0,
              workspaceFileCount:
                args.data.workspaceFileCount ?? base?.workspaceFileCount ?? 0,
              projects: args.data.projects ?? base?.projects ?? [],
              tasks: args.data.tasks ?? base?.tasks ?? [],
              systemTaskCount: args.data.systemTaskCount ?? base?.systemTaskCount ?? 0,
              skills: base?.skills ?? [],
              dirs: args.data.dirs ?? base?.dirs ?? [],
              services: args.data.services ?? base?.services ?? [],
              spaces: args.data.spaces ?? base?.spaces ?? [],
              memory: args.data.memory ??
                base?.memory ?? {
                  longTermEntries: 0,
                  dailyNoteCount: 0,
                  latestDailyDate: null,
                  lastUpdated: null,
                  peopleCount: 0,
                  groupsCount: 0,
                },
            };
            // Only the refreshed slice is replaced; collectedAt stays the
            // full-snapshot time so overall staleness is never disguised.
            await db
              .insert(schema.snapshots)
              .values({
                id: 1,
                payload: JSON.stringify(merged),
                collectedAt: new Date(merged.collectedAt),
              })
              .onConflictDoUpdate({
                target: schema.snapshots.id,
                set: { payload: JSON.stringify(merged) },
              });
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
      "Seeds the quota card with the first real reading (2026-12-14) only if no quota state exists yet; never overwrites later refreshes.",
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
      await db.insert(schema.quotaState).values({
        id: 1,
        payload: JSON.stringify(QUOTA_SEED),
        updatedAt: new Date(),
      });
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
      await db
        .insert(schema.pins)
        .values({ kind: args.kind, refKey: args.refKey, label: args.label });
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
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.customEntries)
        .where(eq(schema.customEntries.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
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
      const f = args.fields;
      if (!f.name) throw new Error("先填个名称");
      const values = {
        name: f.name,
        category: f.category,
        origin: f.origin,
        description: f.description || null,
        sourceUrl: cleanSourceUrl(f.sourceUrl),
        installedAt: f.installedAt || null,
        version: f.version || null,
        status: f.status,
        note: f.note || null,
        updatedAt: new Date(),
      };
      const db = ctx.db<typeof schema>();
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
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.capabilityEntries)
        .where(eq(schema.capabilityEntries.refKey, args.refKey));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  seedCapabilityLibrary: defineAction({
    description:
      "Seeds the capability library once with the real registrations known at build time (Concat, the WeChat bridge, the custom skill, connected services and built spaces); insert-or-ignore, so it never overwrites later edits.",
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
        [row] = await db
          .select()
          .from(schema.capabilityEntries)
          .where(eq(schema.capabilityEntries.name, args.name))
          .limit(1);
      }
      if (!row) {
        // Derived item (system/custom skill, service, space) with no
        // registry row yet: create a minimal override row to hold the
        // usage record; the client merges it by refKey or name.
        const refKey =
          args.refKey ??
          `entry:log-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        const [inserted] = await db
          .insert(schema.capabilityEntries)
          .values({
            refKey,
            name: args.name ?? null,
            lastUsedAt: usedAt,
            useCount: 1,
            updatedAt: new Date(),
          })
          .returning();
        if (!inserted) throw new Error("记录使用失败，再试一次");
        ctx.invalidateQueries();
        return {
          refKey: inserted.refKey,
          name: inserted.name,
          useCount: inserted.useCount,
          lastUsedAt: usedAt.toISOString(),
        };
      }
      const lastUsedAt =
        row.lastUsedAt && row.lastUsedAt.getTime() > usedAt.getTime()
          ? row.lastUsedAt
          : usedAt;
      const useCount = row.useCount + 1;
      await db
        .update(schema.capabilityEntries)
        .set({ lastUsedAt, useCount, updatedAt: new Date() })
        .where(eq(schema.capabilityEntries.id, row.id));
      ctx.invalidateQueries();
      return {
        refKey: row.refKey,
        name: row.name,
        useCount,
        lastUsedAt: lastUsedAt.toISOString(),
      };
    },
  }),

  checkCapabilityUpdate: defineAction({
    description:
      "Checks one GitHub-installed capability for updates: reads the source repo's latest commit date from the public GitHub API and compares it with the registered install date, marking 可更新 when newer. Read-only提示 only — it never downloads or updates anything, and records 无法检查 honestly on failure.",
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
      "Checks every GitHub-installed capability that has a repo link for updates (latest commit vs install date) and reports which have updates available and which could not be checked.提示 only, never auto-updates.",
    request: z.object({}),
    response: z.object({
      checked: z.number(),
      updateAvailable: z.array(z.string()),
      failed: z.array(z.string()),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.capabilityEntries)
        .where(eq(schema.capabilityEntries.origin, "GitHub外装"))
        .orderBy(asc(schema.capabilityEntries.id));
      const eligible = rows.filter((r) => r.sourceUrl).slice(0, 20);
      const updateAvailable: string[] = [];
      const failed: string[] = [];
      for (const row of eligible) {
        const result = await checkOneCapabilityUpdate(ctx, row);
        if (result.updateStatus === "update_available") updateAvailable.push(result.name);
        if (result.updateStatus === "check_failed") failed.push(result.name);
      }
      ctx.invalidateQueries();
      return { checked: eligible.length, updateAvailable, failed };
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
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.capabilityEntries)
        .where(eq(schema.capabilityEntries.origin, "GitHub外装"))
        .orderBy(asc(schema.capabilityEntries.id));
      const eligible = rows.filter((r) => r.sourceUrl).slice(0, 20);
      const updateAvailable: string[] = [];
      const failed: string[] = [];
      for (const row of eligible) {
        const result = await checkOneCapabilityUpdate(ctx, row);
        if (result.updateStatus === "update_available") updateAvailable.push(result.name);
        if (result.updateStatus === "check_failed") failed.push(result.name);
      }
      const status = await startBackgroundRefresh(ctx, REFRESH_KEY, {
        message: REFRESH_MESSAGE,
        expectsAction: "saveSnapshot",
        timeoutMs: 300_000,
        label: "仪表盘数据",
      });
      ctx.invalidateQueries();
      return { checked: eligible.length, updateAvailable, failed, status };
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
        })),
        disabledCategories: categoryRows.map((r) => r.category),
      };
    },
  }),
} satisfies ActionsModule;
