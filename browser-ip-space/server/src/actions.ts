// Actions for 浏览器/IP 状态.
//
// Two egresses, measured honestly and always labeled with when:
// - vm: the virtual machine / server-action egress pool (Cloudflare WARP,
//   rotates per request). measureVmNow fetches a public IP-echo API from
//   this action, so the answer is the egress a website would see.
// - browser_env2 / browser_env1: the cloud browser's two environments. The
//   space cannot read that egress itself; requestBrowserMeasure spawns an
//   agent task that opens ippure.com in the cloud browser and writes the
//   result back through recordMeasurement. If ippure's daily free quota
//   is exhausted or it shows no IP type, the same browser task falls back
//   to ip-api.com (hosting/proxy flags), then ipwho.is (connection.type),
//   recording by real type with no risk score — never an invented one.
//   A space-dispatched task cannot
//   always pin which environment it lands in (verified 2026-12-26), so the
//   rule is 测到什么记什么，不冒记： the measured IP type decides the
//   channel （住宅→browser_env2, 机房/代理→browser_env1), never the
//   user's selection. Manual 补录 uses the same action.
//
// The user's own phone IP is never measured or stored. There is no
// restart-VM, node-picker, or auto-rotate action: the platform does not
// offer them, and the UI says so instead of faking controls.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const channelSchema = z.enum(["vm", "browser_env2", "browser_env1"]);
const envSchema = z.enum(["browser_env2", "browser_env1"]);

const preferenceSchema = z.object({
  env: envSchema,
  updatedAt: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  notifyFailed: z.boolean(),
});

type Preference = z.infer<typeof preferenceSchema>;

async function readPreference(ctx: Ctx): Promise<Preference> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.envPreference).where(eq(schema.envPreference.id, 1)).limit(1);
  if (!row) return { env: "browser_env2", updatedAt: null, confirmedAt: null, notifyFailed: false };
  return {
    env: row.env,
    updatedAt: row.updatedAt.toISOString(),
    confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    notifyFailed: row.notifyFailed === 1,
  };
}
// --- Owner / agent-callback authorization (R1) ---
// SDK contract (server-contract.d.ts): ctx.viewer.isOwner is true only for
// the owner on the page or their Muse acting for them (delegate
// "agent"/"schedule"). A task this space itself starts via
// ctx.agent.spawnTask runs its expectsAction callback with NO ctx.viewer.
// So a blanket requireOwner would kill recordMeasurement /
// confirmEnvPreference callbacks. Those two accept owner OR a no-viewer
// callback, but only while a matching request is actually outstanding
// (validated in each handler); a present-but-non-owner viewer (peer,
// share-link guest, onBehalfOf connection) is always rejected.
function isOwnerViewer(ctx: Ctx): boolean {
  return ctx.viewer?.isOwner === true;
}

function requireOwner(ctx: Ctx): void {
  if (!isOwnerViewer(ctx)) throw new Error("仅空间主人可执行此操作");
}

function isAgentCallback(ctx: Ctx): boolean {
  return ctx.viewer == null;
}

const META_SEEDED = "measurements_seeded";
const META_BROWSER_MEASURE_AT = "browser_measure_requested_at";
const META_BROWSER_MEASURE_DONE_AT = "browser_measure_completed_at";
const META_BROWSER_MEASURE_FAILED = "browser_measure_failed";
const META_BROWSER_MEASURE_ENV = "browser_measure_target_env";
const META_BROWSER_MEASURE_ERROR = "browser_measure_error";
const BROWSER_MEASURE_COOLDOWN_MS = 60 * 1000;
// A no-viewer recordMeasurement callback is only trusted while a browser
// measure request is recent.
const BROWSER_MEASURE_CALLBACK_WINDOW_MS = 30 * 60 * 1000;

const browserMeasureSchema = z.object({
  requestedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  failed: z.boolean(),
  error: z.string().nullable(),
});
type BrowserMeasureState = z.infer<typeof browserMeasureSchema>;

async function getMeta(ctx: Ctx, key: string): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.appMeta).where(eq(schema.appMeta.key, key)).limit(1);
  return row?.value ?? null;
}

async function setMeta(ctx: Ctx, key: string, value: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  await db
    .insert(schema.appMeta)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: schema.appMeta.key, set: { value, updatedAt: now } });
}

async function readBrowserMeasureState(ctx: Ctx): Promise<BrowserMeasureState> {
  const [requestedAt, completedAt, failed, error] = await Promise.all([
    getMeta(ctx, META_BROWSER_MEASURE_AT),
    getMeta(ctx, META_BROWSER_MEASURE_DONE_AT),
    getMeta(ctx, META_BROWSER_MEASURE_FAILED),
    getMeta(ctx, META_BROWSER_MEASURE_ERROR),
  ]);
  return {
    requestedAt: requestedAt || null,
    completedAt: completedAt || null,
    failed: failed === "1",
    error: error || null,
  };
}

// Lenient agent-callback inputs (ch.12 R-12-1): agents routinely send
// null for fields the page did not show, a string score, or a loose
// timestamp; strict Zod rejected the whole write-back silently.
const optStr = (max: number) =>
  z.preprocess(
    (v) => (v === null || v === "" ? undefined : v),
    z.string().trim().max(max).optional(),
  );

const optRiskScore = z.preprocess(
  (v) => {
    if (v === null || v === undefined || v === "") return undefined;
    if (typeof v === "string") {
      const cleaned = v.trim().replace(/%$/, "").trim();
      const n = Number(cleaned);
      return Number.isNaN(n) ? v : n;
    }
    return v;
  },
  z.number().min(0).max(100).optional(),
);

const optIsoDate = z.preprocess(
  (v) => {
    if (v === null || v === undefined || v === "") return undefined;
    if (typeof v === "string") {
      const d = new Date(v.trim());
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    return v;
  },
  z.string().datetime({ offset: true }).optional(),
);

// 测到什么记什么，不冒记： the measured IP type decides the channel.
// 住宅→browser_env2, 机房/代理→browser_env1. Anything else (missing,
// "原生IP" alone, unrecognized wording) is unclear and must not be
// guessed into a channel by an agent callback.
function classifyIpType(ipType: string | undefined): "residential" | "datacenter" | null {
  if (!ipType) return null;
  const hasDatacenter = ipType.includes("机房") || ipType.includes("代理");
  const hasResidential = ipType.includes("住宅") && !ipType.includes("非住宅");
  if (hasDatacenter && hasResidential) return null;
  if (hasDatacenter) return "datacenter";
  if (hasResidential) return "residential";
  return null;
}

function browserMeasureInProgress(state: BrowserMeasureState, now = Date.now()): boolean {
  if (!state.requestedAt || state.failed) return false;
  const req = new Date(state.requestedAt).getTime();
  if (Number.isNaN(req) || now - req >= BROWSER_MEASURE_COOLDOWN_MS) return false;
  const done = state.completedAt ? new Date(state.completedAt).getTime() : 0;
  return done < req;
}

const logChannelSchema = z.enum(["vm", "browser_env2", "browser_env1", "phone", "other"]);
const logStatusSchema = z.enum(["open", "watching", "resolved"]);

const measurementSchema = z.object({
  id: z.number(),
  channel: channelSchema,
  ip: z.string().nullable(),
  location: z.string().nullable(),
  isp: z.string().nullable(),
  org: z.string().nullable(),
  asn: z.string().nullable(),
  ipType: z.string().nullable(),
  riskScore: z.number().nullable(),
  riskLabel: z.string().nullable(),
  source: z.string(),
  note: z.string().nullable(),
  measuredAt: z.string(),
  measuredDateOnly: z.boolean(),
});

const blockLogSchema = z.object({
  id: z.number(),
  site: z.string(),
  channel: logChannelSchema,
  symptom: z.string(),
  resolution: z.string().nullable(),
  status: logStatusSchema,
  occurredAt: z.string(),
});

type MeasurementRow = typeof schema.measurements.$inferSelect;
type BlockLogRow = typeof schema.blockLogs.$inferSelect;

function toMeasurement(row: MeasurementRow): z.infer<typeof measurementSchema> {
  return {
    id: row.id,
    channel: row.channel,
    ip: row.ip,
    location: row.location,
    isp: row.isp,
    org: row.org,
    asn: row.asn,
    ipType: row.ipType,
    riskScore: row.riskScore,
    riskLabel: row.riskLabel,
    source: row.source,
    note: row.note,
    measuredAt: row.measuredAt.toISOString(),
    measuredDateOnly: row.measuredDateOnly === 1,
  };
}

function toBlockLog(row: BlockLogRow): z.infer<typeof blockLogSchema> {
  return {
    id: row.id,
    site: row.site,
    channel: row.channel,
    symptom: row.symptom,
    resolution: row.resolution,
    status: row.status,
    occurredAt: row.occurredAt.toISOString(),
  };
}

// Real measurements taken before this space existed, seeded once (only when
// the table is empty) with their real timestamps. Browser IPs were not
// recorded then, so ip stays null rather than invented.
const SEED_MEASUREMENTS: Array<typeof schema.measurements.$inferInsert> = [
  {
    channel: "browser_env2",
    ip: null,
    location: "美国宾夕法尼亚州",
    isp: "Verizon",
    org: null,
    asn: null,
    ipType: "原生住宅 IP",
    riskScore: 8,
    riskLabel: "极度纯净",
    source: "ippure.com 实测",
    note: "默认环境。同页另有一个 Cloudflare 系数 99% 与 8% 矛盾，以 IPPure 系数 8% 为准，复测时再核。",
    measuredAt: new Date("2026-11-29T12:00:00Z"),
    measuredDateOnly: 1,
  },
  {
    channel: "browser_env1",
    ip: null,
    location: null,
    isp: "Cloudflare",
    org: null,
    asn: null,
    ipType: "机房 IP",
    riskScore: 86,
    riskLabel: "极度风险",
    source: "ippure.com 实测",
    note: "登录类站点慎用，容易被风控拦。",
    measuredAt: new Date("2026-11-29T12:00:00Z"),
    measuredDateOnly: 1,
  },
  {
    channel: "vm",
    ip: "203.0.113.10 / .11",
    location: "美国丹佛",
    isp: "Cloudflare, Inc.",
    org: "Cloudflare WARP",
    asn: "AS13335",
    ipType: "代理（WARP）",
    riskScore: null,
    riskLabel: null,
    source: "虚拟机内实测",
    note: "出口在地址池里轮换，每次请求可能不同。",
    measuredAt: new Date("2026-12-14T19:05:00+08:00"),
  },
];

// Seed exactly once in the space's lifetime (R3): the app_meta flag is
// claimed atomically first, so deleting all history later never
// resurrects the seed rows and concurrent first opens cannot double-seed.
// Only the owner triggers seeding; a guest opening a fresh space writes
// nothing.
async function seedIfEmpty(ctx: Ctx): Promise<void> {
  if (!isOwnerViewer(ctx)) return;
  const db = ctx.db<typeof schema>();
  const claimed = await db
    .insert(schema.appMeta)
    .values({ key: META_SEEDED, value: "1", updatedAt: new Date() })
    .onConflictDoNothing()
    .returning();
  if (claimed.length === 0) return;
  const existing = await db.select({ id: schema.measurements.id }).from(schema.measurements).limit(1);
  if (existing.length === 0) {
    await db.insert(schema.measurements).values(SEED_MEASUREMENTS);
  }
}

interface EgressReading {
  ip: string;
  location: string | null;
  isp: string | null;
  org: string | null;
  asn: string | null;
  ipType: string | null;
  source: string;
}

async function fetchJson(url: string, timeoutMs = 4000): Promise<Record<string, unknown>> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} 返回 ${res.status}`);
  const data: unknown = await res.json();
  if (typeof data !== "object" || data === null) throw new Error(`${url} 返回格式不对`);
  return data as Record<string, unknown>;
}

function str(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const COUNTRY_ZH: Record<string, string> = {
  "United States": "美国",
  China: "中国",
  Japan: "日本",
  Singapore: "新加坡",
  "Hong Kong": "香港",
  Taiwan: "台湾",
  "South Korea": "韩国",
  "United Kingdom": "英国",
  Germany: "德国",
  Netherlands: "荷兰",
};

function joinLocation(parts: Array<string | null>): string | null {
  parts = parts.map((p) => (p ? (COUNTRY_ZH[p] ?? p) : p));
  const kept = parts.filter((p): p is string => Boolean(p));
  return kept.length ? kept.join(" · ") : null;
}

// One source's error item ("ip-api: …"), capped at 40 chars including
// the source prefix: fetch failures embed the full request URL, and the
// aggregated message lands in a one-line UI slot.
function shortError(source: string, e: unknown): string {
  const item = `${source}: ${e instanceof Error ? e.message : "失败"}`;
  return item.length > 40 ? `${item.slice(0, 39)}…` : item;
}

// ip-api first (richest: proxy/hosting flags), then ipwho.is, then ipify
// (IP only). Each was probed live at build time; see DATA-PLAN.md.
// Timeouts are tight (4s/4s/3s, worst case ~11s) so the button never
// hangs, and all three sources' errors are aggregated for diagnosis.
async function readVmEgress(): Promise<EgressReading> {
  const errors: string[] = [];
  try {
    const d = await fetchJson(
      "http://ip-api.com/json/?fields=status,country,regionName,city,isp,org,as,query,proxy,hosting",
      4000,
    );
    const ip = str(d, "query");
    if (d["status"] !== "success" || !ip) throw new Error("未返回有效结果");
    const org = str(d, "org");
    const ipType =
      org?.includes("WARP") || d["proxy"] === true
        ? "代理（WARP）"
        : d["hosting"] === true
          ? "机房 IP"
          : "普通宽带";
    return {
      ip,
      location: joinLocation([str(d, "country"), str(d, "regionName"), str(d, "city")]),
      isp: str(d, "isp"),
      org,
      asn: str(d, "as")?.split(" ")[0] ?? null,
      ipType,
      source: "ip-api.com 实测",
    };
  } catch (e) {
    errors.push(shortError("ip-api", e));
  }
  try {
    const d = await fetchJson("https://ipwho.is/", 4000);
    const ip = str(d, "ip");
    if (!ip || d["success"] === false) throw new Error("未返回有效结果");
    const conn =
      typeof d["connection"] === "object" && d["connection"] !== null
        ? (d["connection"] as Record<string, unknown>)
        : {};
    const asnRaw = conn["asn"];
    return {
      ip,
      location: joinLocation([str(d, "country"), str(d, "region"), str(d, "city")]),
      isp: str(conn, "isp"),
      org: str(conn, "org"),
      asn: typeof asnRaw === "number" ? `AS${asnRaw}` : null,
      ipType: str(conn, "org")?.includes("Cloudflare") ? "代理（WARP）" : null,
      source: "ipwho.is 实测",
    };
  } catch (e) {
    errors.push(shortError("ipwho.is", e));
  }
  try {
    const d = await fetchJson("https://api.ipify.org?format=json", 3000);
    const ip = str(d, "ip");
    if (!ip) throw new Error("未返回有效结果");
    return { ip, location: null, isp: null, org: null, asn: null, ipType: null, source: "api.ipify.org 实测" };
  } catch (e) {
    errors.push(shortError("ipify", e));
    throw new Error(`三个 IP 查询源均失败（${errors.join("；")}）`);
  }
}

// Shared browser-measure trigger for the manual button and the weekly
// patrol: persists the in-progress state first (so a page refresh still
// shows it), enforces the 60s anti-double-tap cooldown while a request
// is outstanding, and marks failed when spawning itself fails.
async function triggerBrowserMeasure(
  ctx: Ctx,
  mode: "manual" | "patrol",
): Promise<{ ok: boolean; skipped: boolean; error: string | null; browserMeasure: BrowserMeasureState }> {
  const pref = await readPreference(ctx);
  const prev = await readBrowserMeasureState(ctx);
  const prevEnv = await getMeta(ctx, META_BROWSER_MEASURE_ENV);
  if (browserMeasureInProgress(prev) && prevEnv === pref.env) {
    return { ok: true, skipped: true, error: null, browserMeasure: prev };
  }
  const prefName = pref.env === "browser_env2" ? "Environment 2（住宅）" : "Environment 1（机房）";
  // 测到什么记什么，不冒记 (user-approved 2026-12-26): a task this space
  // dispatches cannot reliably pin the browser environment — the pinned
  // instruction came back "无法指定或确认住宅环境，未打开测量" on a real
  // tap, while the same pin works from the main chat. So the dispatch now
  // states a preference (pin browser="cloud 2"/"cloud 1" when possible)
  // but never gives up when pinning fails: it measures whatever egress it
  // lands on and records by the measured IP type （住宅→browser_env2,
  // 机房/代理→browser_env1). recordMeasurement hard-rejects a channel that
  // contradicts ipType, and an unclear type goes through
  // reportBrowserMeasureFailure instead of a guessed write. Still a
  // single browser task: asking for both environments in one dispatch
  // once stalled >5 minutes with no write-back.
  const prefCloud = pref.env === "browser_env2" ? "cloud 2" : "cloud 1";
  // 备用测法 (user-approved 2026-12-26): ippure.com is free but caps each
  // visitor IP per day; a real tap came back "次数用完" and recorded
  // nothing. Instead of failing, the same single browser task switches
  // site: ip-api.com's hosting/proxy flags, then ipwho.is's
  // connection.type. The ipType wording must keep 住宅/机房/代理 so the
  // recordMeasurement channel hard-check recognizes it （普通宽带 would
  // be rejected as unclear for an agent callback), and riskScore /
  // riskLabel stay empty — the fallback sites have no IPPure score.
  const targetLabel = mode === "patrol" ? "默认环境" : "用户所选环境";
  const fallbackLines = [
    "备用测法（ippure 测不了才用，不要直接报失败）：若 ippure.com 显示当天免费次数用完（quota exhausted 之类提示），或页面没显示 IP 类型、类型判不清，就在同一个浏览器任务里改开 http://ip-api.com/json/?fields=status,country,regionName,city,isp,org,as,query,proxy,hosting 判类型，不要新开第二个浏览器任务。判型只看 hosting / proxy 两个字段：hosting=true 判机房；proxy=true 且 hosting 不是 true 判代理；hosting 与 proxy 都是 false 判住宅。IP 看 query，运营商看 isp，地区用 country / regionName / city 拼起来填 location。",
    "若 ip-api.com 打不开、读不到内容，或 proxy / hosting 字段缺失读不到，再在同一个浏览器任务里改开 https://ipwho.is/ ，读 connection.type 判类型：hosting 判机房，isp 判住宅，其他值一律判不清、不要猜。IP 看 ip，运营商看 connection.isp，地区用 country / region / city 拼起来填 location。",
    `备用回写：仍按测到的真实类型记——住宅记 browser_env2，机房/代理记 browser_env1，不冒记，只调用 recordMeasurement 一次。ipType 必须原样写「住宅IP（备用测法）」「机房IP（备用测法）」或「代理IP（备用测法）」三选一，不许写「普通宽带」这类说法（页面核对不认，会拒绝记入）。riskScore 与 riskLabel 留空不要填：备用网站没有 IPPure 系数，不许编系数或等级词。source 按实际用的网站写「ip-api.com 备用测法」或「ipwho.is 备用测法」，measuredAt 填实测时刻的 ISO 时间（可带 +08:00 时区偏移），页面没给的字段留空。note 必须写清：ippure 当天次数用完（或没显示类型）改用备用测法、这次没有系数、实际测到哪类、与${targetLabel}是否一致；不一致就用大白话写明已按真实类型记到对应那一栏。`,
  ];
  const nowIso = new Date().toISOString();
  // Open the write-back window BEFORE spawning (manual and patrol share
  // this path): the no-viewer callback is only trusted while requestedAt
  // is recent, so a patrol dispatched first and stamped later would have
  // its Monday-morning write-back rejected. Clearing completedAt keeps
  // "pending" unambiguous even under clock skew.
  await setMeta(ctx, META_BROWSER_MEASURE_AT, nowIso);
  await setMeta(ctx, META_BROWSER_MEASURE_ENV, pref.env);
  await setMeta(ctx, META_BROWSER_MEASURE_DONE_AT, "");
  await setMeta(ctx, META_BROWSER_MEASURE_FAILED, "0");
  await setMeta(ctx, META_BROWSER_MEASURE_ERROR, "");
  ctx.invalidateQueries();
  const lines =
    mode === "patrol"
      ? [
          "任务：每周低频巡检——实测云浏览器出口 IP，并把结果写回「浏览器/IP 状态」空间。",
          `当前默认环境是 ${prefName}，优先测它：能指定环境时，开浏览器任务请明确指定 browser="${prefCloud}"（对应关系：住宅环境 browser_env2 = cloud 2，机房环境 browser_env1 = cloud 1）。只开一个浏览器任务，不要为了巡检额外再测一遍。`,
          "指定不了也不要放弃：空间派出的任务有时没法指定或确认浏览器环境，这时就用能打开的云浏览器测完。测到什么记什么，绝不冒记——不要为了对上默认环境，把结果记进另一栏。",
          "做法：打开 https://ippure.com/ ，读页面显示的出口 IP、IP 类型（住宅/机房/代理）、IPPure 系数、运营商与地区。",
          "回写：按测到的真实类型选 channel——住宅 IP 记 browser_env2，机房 IP 或代理 IP 记 browser_env1。调用 recordMeasurement 一次：ip/location/isp 照页面填，ipType 必须照页面填清类型（如「住宅IP」「机房IP」「代理IP」），riskScore 填 IPPure 系数数字，riskLabel 填页面等级词，source 填「ippure.com 每周巡检」，measuredAt 填实测时刻的 ISO 时间（可带 +08:00 时区偏移）。页面没给的字段留空，不要编。",
          "备注 note 必须写清实际测到哪类、与默认环境是否一致；不一致就用大白话写明，如「本次想测默认的住宅环境，实际测到机房 IP，已按真实类型记到机房那一栏」。",
          ...fallbackLines,
          "提醒规则（正常测完并回写时）：仅当 ippure 测到住宅 IP（记入 browser_env2）且 IPPure 系数 > 40 时，才在聊天里发一句简短提醒（如「每周例行巡检：住宅环境 IPPure 系数升至 XX%，建议留意登录风控」）；备用测法没有系数，不发提醒；住宅系数正常（<= 40）、或这次实际测到的是机房/代理 IP 时，静默写回，不要在聊天里汇报，更不要把机房的高系数误报成住宅风险。",
          "ippure 与两个备用网站都判不清或测不了时才不许硬记：不要调用 recordMeasurement，改调用 reportBrowserMeasureFailure，reason 用一句话写清原因（如「ippure 次数用完，两个备用网站也判不清类型，未记入页面」），并在聊天里如实回报巡检没测成，不要干等超时。",
          "只测云浏览器自己的出口，不要测用户的手机 IP。",
        ]
      : [
          "任务：实测云浏览器出口 IP，并把结果写回「浏览器/IP 状态」空间。只开一个浏览器任务，不要测两遍、不要开第二个浏览器任务。",
          `用户当前选的是 ${prefName}，优先测它：能指定环境时，开浏览器任务请明确指定 browser="${prefCloud}"（对应关系：住宅环境 browser_env2 = cloud 2，机房环境 browser_env1 = cloud 1）。`,
          "指定不了也不要放弃：空间派出的任务有时没法指定或确认浏览器环境，这时就用能打开的云浏览器测完。测到什么记什么，绝不冒记——不要为了对上用户选的环境，把结果记进另一栏。",
          "做法：打开 https://ippure.com/ ，读页面显示的出口 IP、IP 类型（住宅/机房/代理）、IPPure 系数、运营商与地区。",
          "回写：按测到的真实类型选 channel——住宅 IP 记 browser_env2，机房 IP 或代理 IP 记 browser_env1。调用 recordMeasurement 一次：ip/location/isp 照页面填，ipType 必须照页面填清类型（如「住宅IP」「机房IP」「代理IP」），riskScore 填 IPPure 系数数字（如 8 或 86），riskLabel 填页面等级词（如 极度纯净），source 填「ippure.com 实测」，measuredAt 填实测时刻的 ISO 时间（可带 +08:00 时区偏移）。页面没给的字段留空，不要编。",
          `备注 note 必须写清实际测到哪类、与用户所选是否一致：一致就写「实际测到${pref.env === "browser_env2" ? "住宅" : "机房"} IP，与所选环境一致」；不一致就用大白话写明，如「本次想测${prefName}，实际测到另一类 IP，已按真实类型记到对应那一栏」。`,
          ...fallbackLines,
          "ippure 与两个备用网站都判不清或测不了时才不许硬记：不要调用 recordMeasurement，改调用 reportBrowserMeasureFailure，reason 用一句话写清原因（如「ippure 次数用完，两个备用网站也判不清类型，未记入页面」），让页面立刻显示原因，不要干等超时。",
          "只测云浏览器自己的出口，不要测用户的手机 IP。测完回写后不用在聊天里汇报，写回空间即可。",
        ];
  let result;
  try {
    result = await ctx.agent.spawnTask(lines.join("\n"), { expectsAction: "recordMeasurement" });
  } catch {
    result = null;
  }
  if (!result?.ok) {
    await setMeta(ctx, META_BROWSER_MEASURE_FAILED, "1");
    ctx.invalidateQueries();
    return {
      ok: false,
      skipped: false,
      error: "触发没成功，稍后再试，或直接在聊天里说「测一下浏览器 IP」",
      browserMeasure: await readBrowserMeasureState(ctx),
    };
  }
  return { ok: true, skipped: false, error: null, browserMeasure: await readBrowserMeasureState(ctx) };
}

export const Actions = {
  getStatus: defineAction({
    description:
      "Returns the latest egress measurement per channel （虚拟机 / 云浏览器环境2 / 环境1), recent measurement history, the block log, and whether the viewer is the owner (non-owners get a redacted read-only view).",
    request: z.object({}),
    response: z.object({
      isOwner: z.boolean(),
      latest: z.object({
        vm: measurementSchema.nullable(),
        browser_env2: measurementSchema.nullable(),
        browser_env1: measurementSchema.nullable(),
      }),
      history: z.array(measurementSchema),
      blockLogs: z.array(blockLogSchema),
      preference: preferenceSchema,
      browserMeasure: browserMeasureSchema,
    }),
    async handler(ctx) {
      await seedIfEmpty(ctx);
      const isOwner = isOwnerViewer(ctx);
      const db = ctx.db<typeof schema>();
      // Latest per channel queried independently (R2): high-frequency VM
      // measurements can never push the browser channels out of a shared
      // top-60 window.
      const latestByChannel = async (channel: z.infer<typeof channelSchema>) => {
        const [row] = await db
          .select()
          .from(schema.measurements)
          .where(eq(schema.measurements.channel, channel))
          .orderBy(desc(schema.measurements.measuredAt), desc(schema.measurements.id))
          .limit(1);
        return row ?? null;
      };
      const [vm, env2, env1, rows, logs, preference, browserMeasure] = await Promise.all([
        latestByChannel("vm"),
        latestByChannel("browser_env2"),
        latestByChannel("browser_env1"),
        db
          .select()
          .from(schema.measurements)
          .orderBy(desc(schema.measurements.measuredAt), desc(schema.measurements.id))
          .limit(60),
        isOwner
          ? db
              .select()
              .from(schema.blockLogs)
              .orderBy(desc(schema.blockLogs.occurredAt), desc(schema.blockLogs.id))
              .limit(100)
          : Promise.resolve([] as BlockLogRow[]),
        readPreference(ctx),
        readBrowserMeasureState(ctx),
      ]);
      // Visitor strategy B (redacted read-only): current environment and
      // scores stay visible; IPs, notes and the block log do not leave
      // the server.
      const redact = (m: z.infer<typeof measurementSchema> | null) =>
        !m || isOwner ? m : { ...m, ip: null, note: null };
      return {
        isOwner,
        latest: {
          vm: redact(vm ? toMeasurement(vm) : null),
          browser_env2: redact(env2 ? toMeasurement(env2) : null),
          browser_env1: redact(env1 ? toMeasurement(env1) : null),
        },
        history: rows.map((r) => redact(toMeasurement(r)) as z.infer<typeof measurementSchema>),
        blockLogs: logs.map(toBlockLog),
        preference,
        browserMeasure: isOwner ? browserMeasure : { ...browserMeasure, error: null },
      };
    },
  }),

  measureVmNow: defineAction({
    description:
      "Measures the virtual machine egress IP right now via a public IP-echo API and appends it to the history; on failure keeps old rows and reports the error.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      measurement: measurementSchema.nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx) {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      try {
        const reading = await readVmEgress();
        const [inserted] = await db
          .insert(schema.measurements)
          .values({
            channel: "vm",
            ip: reading.ip,
            location: reading.location,
            isp: reading.isp,
            org: reading.org,
            asn: reading.asn,
            ipType: reading.ipType,
            riskScore: null,
            riskLabel: null,
            source: reading.source,
            note: "出口在地址池里轮换，每次请求可能不同。",
            measuredAt: new Date(),
          })
          .returning();
        if (!inserted) throw new Error("实测结果没存上");
        ctx.invalidateQueries();
        return { ok: true, measurement: toMeasurement(inserted), error: null };
      } catch (e) {
        return {
          ok: false,
          measurement: null,
          error: e instanceof Error ? e.message : "实测失败，稍后再试",
        };
      }
    },
  }),

  requestBrowserMeasure: defineAction({
    description:
      "Triggers the agent to open ippure.com in the cloud browser and measure its egress in a single browser task, preferring the currently selected environment (browser_env2 residential via browser=\"cloud 2\", browser_env1 datacenter via browser=\"cloud 1\") but recording whatever is actually measured into the matching channel — residential into browser_env2, datacenter/proxy into browser_env1, never into the wrong channel. If ippure.com's daily free quota is exhausted or it shows no IP type, the same browser task falls back to ip-api.com (hosting/proxy flags), then ipwho.is (connection.type), recording by real type with no risk score; only if both fallbacks are unclear is the failure reported via reportBrowserMeasureFailure instead of recorded. Persisted in-progress state with a 60s anti-double-tap cooldown per selected environment.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      skipped: z.boolean(),
      error: z.string().nullable(),
      browserMeasure: browserMeasureSchema,
    }),
    async handler(ctx) {
      requireOwner(ctx);
      return triggerBrowserMeasure(ctx, "manual");
    },
  }),

  weeklyBrowserPatrol: defineAction({
    description:
      "Weekly low-frequency patrol (scheduled): measures the cloud browser egress via the agent, preferring the current default environment (residential browser=\"cloud 2\" / datacenter browser=\"cloud 1\") but recording whatever is actually measured into the matching channel; the agent only reminds the user in chat when an actually-measured residential IP's IPPure score exceeds 40, otherwise it stays silent (a datacenter result is never misreported as residential risk). If ippure.com's daily free quota is exhausted or it shows no IP type, the same browser task falls back to ip-api.com (hosting/proxy flags), then ipwho.is (connection.type), recording by real type with no risk score and no reminder; only if both fallbacks are unclear is the failure reported, never guessed into a channel.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      skipped: z.boolean(),
      error: z.string().nullable(),
      browserMeasure: browserMeasureSchema,
    }),
    async handler(ctx) {
      // Schedule invocations run as the owner (delegate "schedule",
      // isOwner true); page visitors cannot trigger a patrol.
      requireOwner(ctx);
      return triggerBrowserMeasure(ctx, "patrol");
    },
  }),

  recordMeasurement: defineAction({
    description:
      "Records one egress measurement for a channel (vm / browser_env2 / browser_env1); used by the browser-measure agent task and by manual 补录 in the UI. The channel must match the measured IP type （住宅→browser_env2, 机房/代理→browser_env1); a mismatched write is rejected so a result is never recorded into the wrong channel.",
    request: z.object({
      channel: channelSchema,
      ip: optStr(64),
      location: optStr(80),
      isp: optStr(80),
      org: optStr(80),
      asn: optStr(20),
      ipType: optStr(40),
      riskScore: optRiskScore,
      riskLabel: optStr(20),
      source: z.preprocess(
        (v) => (v === null || v === undefined || v === "" ? "手动补录" : v),
        z.string().trim().min(1).max(40),
      ),
      note: optStr(300),
      measuredAt: optIsoDate,
      measuredDateOnly: z.boolean().optional(),
    }),
    response: z.object({ measurement: measurementSchema }),
    async handler(ctx, args) {
      const isCallback = !isOwnerViewer(ctx);
      if (isCallback) {
        // Agent callback path: spawnTask callbacks carry no ctx.viewer.
        // Trust one only for a browser channel while a measure request
        // is recent; a present non-owner viewer is always rejected. The
        // channel no longer has to equal the selected environment —
        // 测到什么记什么 — but it must match the measured IP type below.
        const state = isAgentCallback(ctx) ? await readBrowserMeasureState(ctx) : null;
        const reqMs = state?.requestedAt ? new Date(state.requestedAt).getTime() : 0;
        const callbackOk =
          state !== null &&
          args.channel !== "vm" &&
          reqMs > 0 &&
          Date.now() - reqMs < BROWSER_MEASURE_CALLBACK_WINDOW_MS;
        if (!callbackOk) throw new Error("仅空间主人可执行此操作");
      }
      // 不冒记硬校验： channel must match the measured IP type. Applies to
      // agent callbacks and manual 补录 alike — a datacenter result filed
      // under 住宅 (or vice versa) is exactly the 记串 this prevents, and
      // the error names the right channel so the caller can retry there.
      // An unclear type is only rejected for agent callbacks (they must
      // report failure instead of guessing); the owner may still 补录 a
      // row whose type wording the classifier does not know.
      if (args.channel !== "vm") {
        const kind = classifyIpType(args.ipType);
        if (isCallback && kind === null) {
          throw new Error(
            "没填清 IP 类型（住宅/机房/代理），判不清不要硬记，请调用 reportBrowserMeasureFailure 如实回报",
          );
        }
        if (kind === "residential" && args.channel !== "browser_env2") {
          throw new Error("测到的是住宅 IP，不能记入机房栏，请改记 browser_env2（测到什么记什么，不冒记）");
        }
        if (kind === "datacenter" && args.channel !== "browser_env1") {
          throw new Error("测到的是机房/代理 IP，不能记入住宅栏，请改记 browser_env1（测到什么记什么，不冒记）");
        }
      }
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.measurements)
        .values({
          channel: args.channel,
          ip: args.ip || null,
          location: args.location || null,
          isp: args.isp || null,
          org: args.org || null,
          asn: args.asn || null,
          ipType: args.ipType || null,
          riskScore: args.riskScore ?? null,
          riskLabel: args.riskLabel || null,
          source: args.source,
          note: args.note || null,
          measuredAt: args.measuredAt ? new Date(args.measuredAt) : new Date(),
          measuredDateOnly: args.measuredDateOnly ? 1 : 0,
        })
        .returning();
      if (!inserted) throw new Error("记录没存上");
      if (args.channel === "browser_env2" || args.channel === "browser_env1") {
        await setMeta(ctx, META_BROWSER_MEASURE_DONE_AT, new Date().toISOString());
        await setMeta(ctx, META_BROWSER_MEASURE_FAILED, "0");
        await setMeta(ctx, META_BROWSER_MEASURE_ERROR, "");
      }
      ctx.invalidateQueries();
      return { measurement: toMeasurement(inserted) };
    },
  }),

  reportBrowserMeasureFailure: defineAction({
    description:
      "Agent callback: records that a browser measurement failed or its IP type could not be determined, so the UI stops waiting immediately and shows the honest reason instead of a guessed record.",
    request: z.object({
      reason: z.string().trim().min(1).max(160),
    }),
    response: z.object({ ok: z.boolean(), browserMeasure: browserMeasureSchema }),
    async handler(ctx, args) {
      if (!isOwnerViewer(ctx)) {
        const state = isAgentCallback(ctx) ? await readBrowserMeasureState(ctx) : null;
        const reqMs = state?.requestedAt ? new Date(state.requestedAt).getTime() : 0;
        const callbackOk =
          state !== null && reqMs > 0 && Date.now() - reqMs < BROWSER_MEASURE_CALLBACK_WINDOW_MS;
        if (!callbackOk) throw new Error("仅空间主人可执行此操作");
      }
      await setMeta(ctx, META_BROWSER_MEASURE_FAILED, "1");
      await setMeta(ctx, META_BROWSER_MEASURE_ERROR, args.reason);
      ctx.invalidateQueries();
      return { ok: true, browserMeasure: await readBrowserMeasureState(ctx) };
    },
  }),

  deleteMeasurement: defineAction({
    description: "Deletes one measurement row by id (for fixing a wrong manual entry).",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.measurements).where(eq(schema.measurements.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addBlockLog: defineAction({
    description:
      "Adds a block-log entry: which site blocked or challenged which channel, the symptom, and how it was handled.",
    request: z.object({
      site: z.string().trim().min(1, "站点不能为空").max(120),
      channel: logChannelSchema,
      symptom: z.string().trim().min(1, "症状不能为空").max(300),
      resolution: z.string().trim().max(300).optional(),
      status: logStatusSchema.default("open"),
      occurredAt: z.string().datetime({ offset: true }).optional(),
    }),
    response: z.object({ blockLog: blockLogSchema }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.blockLogs)
        .values({
          site: args.site,
          channel: args.channel,
          symptom: args.symptom,
          resolution: args.resolution || null,
          status: args.status,
          occurredAt: args.occurredAt ? new Date(args.occurredAt) : new Date(),
        })
        .returning();
      if (!inserted) throw new Error("日志没存上");
      ctx.invalidateQueries();
      return { blockLog: toBlockLog(inserted) };
    },
  }),

  updateBlockLog: defineAction({
    description: "Updates a block-log entry's status and/or resolution note.",
    request: z.object({
      id: z.number().int().positive(),
      status: logStatusSchema.optional(),
      resolution: z.string().trim().max(300).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.blockLogs.$inferInsert> = {};
      if (args.status) patch.status = args.status;
      if (args.resolution !== undefined) patch.resolution = args.resolution || null;
      if (Object.keys(patch).length) {
        await db.update(schema.blockLogs).set(patch).where(eq(schema.blockLogs.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setEnvPreference: defineAction({
    description:
      "Records the user's chosen cloud-browser environment (browser_env2 住宅 / browser_env1 机房) and instructs the agent to make it the standing default for future browser tasks; the agent confirms back via confirmEnvPreference.",
    request: z.object({ env: envSchema }),
    response: z.object({
      ok: z.boolean(),
      preference: preferenceSchema,
      notified: z.boolean(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      // Re-tapping the already-confirmed environment is a no-op: no new
      // agent task, no state churn (the UI also guards this).
      const existing = await readPreference(ctx);
      if (existing.env === args.env && existing.confirmedAt) {
        return { ok: true, preference: existing, notified: true, error: null };
      }
      const now = new Date();
      await db
        .insert(schema.envPreference)
        .values({ id: 1, env: args.env, updatedAt: now, confirmedAt: null, notifyFailed: 0 })
        .onConflictDoUpdate({
          target: schema.envPreference.id,
          set: { env: args.env, updatedAt: now, confirmedAt: null, notifyFailed: 0 },
        });
      ctx.invalidateQueries();
      const envName = args.env === "browser_env2" ? "Environment 2（住宅环境）" : "Environment 1（机房环境）";
      const envCloud = args.env === "browser_env2" ? "cloud 2" : "cloud 1";
      // Carry this switch's updatedAt so the agent can detect an out-of-order
      // dispatch: rapid toggling once left TOOLS.md naming the datacenter
      // env while the space's final choice was residential.
      const dispatchedUpdatedAt = now.toISOString();
      let notified = false;
      try {
        const result = await ctx.agent.spawnTask(
          [
            `用户指令（来自「浏览器/IP 状态」空间按钮）：以后云浏览器任务默认用 ${envName}，开浏览器任务时必须明确指定 browser="${envCloud}"（对应关系写死：住宅环境 browser_env2 = cloud 2，机房环境 browser_env1 = cloud 1），不要靠平台默认挑环境。本次派单对应的空间 preference：env=${args.env}，updatedAt=${dispatchedUpdatedAt}。`,
            `防乱序核对（先做这一步）：更新 ~/TOOLS.md 之前，先调用 getStatus 核对空间当前 preference——preference.env 必须仍等于 ${args.env}，且 preference.updatedAt 不早于 ${dispatchedUpdatedAt}。若 env 已变成另一个、或 updatedAt 比派单所带值更早，说明本次派单已过期（用户又切换过）：不要写 TOOLS.md、不要调用 confirmEnvPreference 确认这个旧选择，在聊天里一句说明本次环境切换派单已过期、按空间当前选择为准即可。`,
            `核对通过才记为长期默认：更新 ~/TOOLS.md 里「云浏览器默认」那一行（没有就加一行），写明默认走 ${envName}（browser="${envCloud}"）及今天日期；之后开浏览器任务时按该 cloud 名称指定。`,
            `记好后调用 confirmEnvPreference，env 填 ${args.env}，expectedUpdatedAt 填 ${dispatchedUpdatedAt}，回写空间确认。聊天里一句确认即可，不要长篇汇报。`,
          ].join("\n"),
          { expectsAction: "confirmEnvPreference" },
        );
        notified = result.ok;
      } catch {
        notified = false;
      }
      if (!notified) {
        // Only mark THIS request failed: a slow failure from an earlier
        // tap must not overwrite a newer successful switch.
        await db
          .update(schema.envPreference)
          .set({ notifyFailed: 1 })
          .where(and(eq(schema.envPreference.id, 1), eq(schema.envPreference.updatedAt, now)));
        ctx.invalidateQueries();
      }
      return {
        ok: true,
        preference: await readPreference(ctx),
        notified,
        // Short enough to stay on one line in the UI's reserved slot.
        error: notified ? null : "通知没成功，在聊天里说一声即可",
      };
    },
  }),

  confirmEnvPreference: defineAction({
    description:
      "Agent callback: confirms the chosen browser environment has been recorded as the standing default, stamping confirmed_at so the space shows 已同步.",
    request: z.object({ env: envSchema, expectedUpdatedAt: optIsoDate }),
    response: z.object({ ok: z.boolean(), preference: preferenceSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.envPreference).where(eq(schema.envPreference.id, 1)).limit(1);
      const timeMatches =
        !args.expectedUpdatedAt ||
        (row !== undefined && row.updatedAt.toISOString() === args.expectedUpdatedAt);
      if (!isOwnerViewer(ctx)) {
        // Agent callback (no ctx.viewer) is trusted only while this exact
        // environment switch is still awaiting confirmation.
        const callbackOk =
          isAgentCallback(ctx) &&
          row !== undefined &&
          row.env === args.env &&
          row.confirmedAt === null &&
          timeMatches;
        if (!callbackOk) throw new Error("仅空间主人可执行此操作");
      }
      if (row && row.env === args.env && timeMatches) {
        await db
          .update(schema.envPreference)
          .set({ confirmedAt: new Date(), notifyFailed: 0 })
          .where(eq(schema.envPreference.id, 1));
        ctx.invalidateQueries();
      }
      return { ok: true, preference: await readPreference(ctx) };
    },
  }),

  deleteBlockLog: defineAction({
    description: "Deletes one block-log entry by id.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.blockLogs).where(eq(schema.blockLogs.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  teachSiteRule: defineAction({
    description:
      "Instructs the agent to remember a per-site egress rule in ~/TOOLS.md based on block-log experience (owner only).",
    request: z.object({
      site: z.string().trim().min(1).max(120),
      recommendedEnv: z.enum(["browser_env2", "browser_env1", "phone"]),
      reason: z.string().trim().max(200).optional(),
    }),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      // Strip newlines/control chars so a site or reason string can never
      // smuggle extra instruction lines into the agent task.
      const clean = (v: string) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
      const site = clean(args.site);
      const reason = args.reason ? clean(args.reason) : "";
      if (!site) return { ok: false, error: "站点不能为空" };
      const envLabel =
        args.recommendedEnv === "browser_env2"
          ? "Environment 2（住宅环境）"
          : args.recommendedEnv === "browser_env1"
            ? "Environment 1（机房环境）"
            : "手机浏览器（用户自行接管）";
      try {
        const result = await ctx.agent.spawnTask(
          [
            `用户指令（来自「浏览器/IP 状态」空间站点风控档案）：以后访问站点「${site}」时，优先使用 ${envLabel}。`,
            reason ? `原因记录：${reason}` : "",
            "请把这条站点规则记入 ~/TOOLS.md 的「站点出口规则」小节（没有就新建小节），写明站点名、推荐环境与今天日期；后续任务访问该站点时自动按此规则执行。聊天里一句简短确认即可。",
          ]
            .filter(Boolean)
            .join("\n"),
        );
        if (!result.ok) return { ok: false, error: "通知助手记规则没成功，可直接在聊天里说一声" };
        return { ok: true, error: null };
      } catch {
        return { ok: false, error: "通知助手记规则没成功，可直接在聊天里说一声" };
      }
    },
  }),
} satisfies ActionsModule;
