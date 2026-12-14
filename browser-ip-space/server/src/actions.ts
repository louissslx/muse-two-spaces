// Actions for 浏览器/IP 状态.
//
// Two egresses, measured honestly and always labeled with when:
// - vm: the virtual machine / server-action egress pool (Cloudflare WARP,
//   rotates per request). measureVmNow fetches a public IP-echo API from
//   this action, so the answer is the egress a website would see.
// - browser_env2 / browser_env1: the cloud browser's two environments. The
//   space cannot read that egress itself; requestBrowserMeasure spawns an
//   agent task that opens ippure.com in the cloud browser and writes the
//   result back through recordMeasurement. Manual 补录 uses the same action.
//
// The user's own phone IP is never measured or stored. There is no
// restart-VM, node-picker, or auto-rotate action: the platform does not
// offer them, and the UI says so instead of faking controls.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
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

// Shared version: no seed measurements. Each user records their own real measurements.
const SEED_MEASUREMENTS: Array<typeof schema.measurements.$inferInsert> = [];

async function seedIfEmpty(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db.select({ id: schema.measurements.id }).from(schema.measurements).limit(1);
  if (existing.length === 0 && SEED_MEASUREMENTS.length > 0) {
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

async function fetchJson(url: string, timeoutMs = 8000): Promise<Record<string, unknown>> {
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

// ip-api first (richest: proxy/hosting flags), then ipwho.is, then ipify
// (IP only). Each was probed live at build time; see DATA-PLAN.md.
async function readVmEgress(): Promise<EgressReading> {
  try {
    const d = await fetchJson(
      "http://ip-api.com/json/?fields=status,country,regionName,city,isp,org,as,query,proxy,hosting",
    );
    const ip = str(d, "query");
    if (d["status"] !== "success" || !ip) throw new Error("ip-api 未返回有效结果");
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
  } catch {
    // fall through to the next source
  }
  try {
    const d = await fetchJson("https://ipwho.is/");
    const ip = str(d, "ip");
    if (!ip || d["success"] === false) throw new Error("ipwho.is 未返回有效结果");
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
  } catch {
    // fall through to the last source
  }
  const d = await fetchJson("https://api.ipify.org?format=json");
  const ip = str(d, "ip");
  if (!ip) throw new Error("三个 IP 查询源都没返回结果，稍后再试");
  return { ip, location: null, isp: null, org: null, asn: null, ipType: null, source: "api.ipify.org 实测" };
}

export const Actions = {
  getStatus: defineAction({
    description:
      "Returns the latest egress measurement per channel （虚拟机 / 云浏览器环境2 / 环境1), recent measurement history, and the block log.",
    request: z.object({}),
    response: z.object({
      latest: z.object({
        vm: measurementSchema.nullable(),
        browser_env2: measurementSchema.nullable(),
        browser_env1: measurementSchema.nullable(),
      }),
      history: z.array(measurementSchema),
      blockLogs: z.array(blockLogSchema),
      preference: preferenceSchema,
    }),
    async handler(ctx) {
      await seedIfEmpty(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.measurements)
        .orderBy(desc(schema.measurements.measuredAt), desc(schema.measurements.id))
        .limit(60);
      const logs = await db
        .select()
        .from(schema.blockLogs)
        .orderBy(desc(schema.blockLogs.occurredAt), desc(schema.blockLogs.id))
        .limit(100);
      const latestOf = (channel: z.infer<typeof channelSchema>) =>
        rows.find((r) => r.channel === channel) ?? null;
      const vm = latestOf("vm");
      const env2 = latestOf("browser_env2");
      const env1 = latestOf("browser_env1");
      return {
        latest: {
          vm: vm ? toMeasurement(vm) : null,
          browser_env2: env2 ? toMeasurement(env2) : null,
          browser_env1: env1 ? toMeasurement(env1) : null,
        },
        history: rows.map(toMeasurement),
        blockLogs: logs.map(toBlockLog),
        preference: await readPreference(ctx),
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
      "Triggers the agent to open ippure.com in the cloud browser, measure its egress (default Environment 2, and Environment 1 if reachable), and write results back via recordMeasurement.",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    async handler(ctx) {
      const pref = await readPreference(ctx);
      const prefName = pref.env === "browser_env2" ? "Environment 2（住宅）" : "Environment 1（机房）";
      let result;
      try {
        result = await ctx.agent.spawnTask(
        [
          "任务：实测云浏览器的出口 IP，并把结果写回「浏览器/IP 状态」空间。",
          `做法：用云浏览器打开 https://ippure.com/ ，读页面显示的出口 IP、IP 类型（住宅/机房/代理）、IPPure 系数、运营商与地区。用户当前选的环境是 ${prefName}，先测这个，channel 填 ${pref.env}；如果能切换到另一个环境再测一次，channel 填另一个。切不了就只测当前环境，不要硬凑。`,
          "回写：每测到一个环境就调用 recordMeasurement 一次：channel 按上面填，ip/location/isp/ipType 照页面填，riskScore 填 IPPure 系数数字（如 8 或 86），riskLabel 填页面给的等级词（如 极度纯净），source 填「ippure.com 实测」，measuredAt 填实测时刻的 ISO 时间，note 填一句补充（如与上次比变没变）。页面没给的字段留空，不要编。",
          "只测云浏览器自己的出口，不要测用户的手机 IP。测完不用在聊天里汇报，写回空间即可。",
        ].join("\n"),
          { expectsAction: "recordMeasurement" },
        );
      } catch {
        return { ok: false, error: "触发没成功，稍后再试，或直接在聊天里说「测一下浏览器 IP」" };
      }
      if (!result.ok) {
        return { ok: false, error: "触发没成功，稍后再试，或直接在聊天里说「测一下浏览器 IP」" };
      }
      return { ok: true, error: null };
    },
  }),

  recordMeasurement: defineAction({
    description:
      "Records one egress measurement for a channel (vm / browser_env2 / browser_env1); used by the browser-measure agent task and by manual 补录 in the UI.",
    request: z.object({
      channel: channelSchema,
      ip: z.string().trim().max(64).optional(),
      location: z.string().trim().max(80).optional(),
      isp: z.string().trim().max(80).optional(),
      org: z.string().trim().max(80).optional(),
      asn: z.string().trim().max(20).optional(),
      ipType: z.string().trim().max(40).optional(),
      riskScore: z.number().min(0).max(100).optional(),
      riskLabel: z.string().trim().max(20).optional(),
      source: z.string().trim().min(1).max(40).default("手动补录"),
      note: z.string().trim().max(300).optional(),
      measuredAt: z.string().datetime().optional(),
      measuredDateOnly: z.boolean().optional(),
    }),
    response: z.object({ measurement: measurementSchema }),
    async handler(ctx, args) {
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
      ctx.invalidateQueries();
      return { measurement: toMeasurement(inserted) };
    },
  }),

  deleteMeasurement: defineAction({
    description: "Deletes one measurement row by id (for fixing a wrong manual entry).",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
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
      occurredAt: z.string().datetime().optional(),
    }),
    response: z.object({ blockLog: blockLogSchema }),
    async handler(ctx, args) {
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
      let notified = false;
      try {
        const result = await ctx.agent.spawnTask(
          [
            `用户指令（来自「浏览器/IP 状态」空间按钮）：以后云浏览器任务默认用 ${envName}。`,
            `请把这条记为长期默认：更新 ~/TOOLS.md 里「云浏览器默认」那一行（没有就加一行），写明默认走 ${envName} 及今天日期；之后开浏览器任务时选这个环境。`,
            `记好后调用 confirmEnvPreference，env 填 ${args.env}，回写空间确认。聊天里一句确认即可，不要长篇汇报。`,
          ].join("\n"),
          { expectsAction: "confirmEnvPreference" },
        );
        notified = result.ok;
      } catch {
        notified = false;
      }
      if (!notified) {
        await db
          .update(schema.envPreference)
          .set({ notifyFailed: 1 })
          .where(eq(schema.envPreference.id, 1));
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
    request: z.object({ env: envSchema }),
    response: z.object({ ok: z.boolean(), preference: preferenceSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.envPreference).where(eq(schema.envPreference.id, 1)).limit(1);
      if (row && row.env === args.env) {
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
      const db = ctx.db<typeof schema>();
      await db.delete(schema.blockLogs).where(eq(schema.blockLogs.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
