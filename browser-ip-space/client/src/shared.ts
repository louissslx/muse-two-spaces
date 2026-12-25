import { api, type ApiResponse } from "./api";

export type Status = ApiResponse<typeof api, "getStatus">;
export type Measurement = Status["history"][number];
export type BlockLog = Status["blockLogs"][number];
export type Channel = Measurement["channel"];
export type Env = Status["preference"]["env"];
export type Preference = Status["preference"];
export type LogChannel = BlockLog["channel"];

export const CHANNEL_LABEL: Record<LogChannel, string> = {
  vm: "虚拟机出口",
  browser_env2: "云浏览器 · 环境2（住宅）",
  browser_env1: "云浏览器 · 环境1（机房）",
  phone: "手机浏览器",
  other: "其他",
};

export const LOG_STATUS_LABEL: Record<BlockLog["status"], string> = {
  open: "未解决",
  watching: "观察中",
  resolved: "已解决",
};

/** 2026-12-14 19:05 (GMT+8), viewer-local with the offset named. */
export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const offsetPart = new Intl.DateTimeFormat("en", { timeZoneName: "shortOffset" })
    .formatToParts(d)
    .find((p) => p.type === "timeZoneName")?.value;
  return offsetPart ? `${base} (${offsetPart})` : base;
}

/** 2026-11-29 — for measurements where only the date is known. Stored at
 *  UTC noon, so the UTC date is the recorded date in every timezone. */
export function fmtDateOnly(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** 12-14 19:23 — short viewer-local stamp for tight status lines. */
export function fmtMonthDayTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export type BrowserMeasureState = Status["browserMeasure"];

/** Privacy mask: keep the prefix for recognition, hide the tail so a
 *  screenshot never exposes the full egress IP. Handles compound values
 *  like "203.0.113.10 / .11" by masking every IPv4 occurrence. */
export function maskIp(ip: string | null | undefined, masked: boolean): string {
  if (!ip) return "";
  if (!masked) return ip;
  let out = ip
    .replace(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}/g, "$1.$2.$3.***")
    .replace(/\/\s*\.\d{1,3}/g, "/ .***");
  if (out.includes(":")) {
    const parts = out.split(":");
    out = `${parts.slice(0, 3).join(":")}:****`;
  }
  if (out === ip && !ip.includes(".")) {
    out = ip.slice(0, Math.max(4, Math.floor(ip.length / 2))) + "***";
  }
  return out;
}

/** 刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 约 15 天前 — how stale a
 *  measurement is. dateOnly records only know the day, so they report
 *  whole days instead of a fake-precise hour count. */
export function fmtAge(iso: string, now = Date.now(), dateOnly = false): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const sec = Math.max(0, Math.floor((now - t) / 1000));
  if (dateOnly) {
    const day = Math.max(0, Math.floor(sec / 86400));
    return day === 0 ? "今天" : `约 ${day} 天前`;
  }
  if (sec < 60) return "刚刚";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  return `${day} 天前`;
}

/** A measurement older than this is labeled 数据较旧 and prompts a re-measure. */
export const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export function isStale(iso: string, now = Date.now()): boolean {
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && now - t > STALE_AFTER_MS;
}

/** Display form of an IPPure-style score: at most one decimal place
 *  (8 → "8", 8.04 → "8", 8.123 → "8.1"). Display only; the stored
 *  value is never rounded. */
export function fmtRiskScore(score: number): string {
  const rounded = Math.round(score * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** Risk tone for an IPPure-style score: low is clean. */
export function riskTone(score: number | null): "ok" | "warn" | "alert" | "neutral" {
  if (score === null) return "neutral";
  if (score <= 20) return "ok";
  if (score <= 60) return "warn";
  return "alert";
}

/** Whole days since a measurement, never negative (clock skew guard). */
export function staleDaysOf(iso: string, now = Date.now()): number {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((now - t) / (24 * 60 * 60 * 1000)));
}

/** One-tap diagnostic summary for pasting into chat. Always masked:
 *  never contains a complete real IP, whatever the page toggle says. */
export function buildDiagnosticSummary(status: Status): string {
  const pref = status.preference;
  const envName = pref.env === "browser_env2" ? "住宅环境（环境2）" : "机房环境（环境1）";
  const current = pref.env === "browser_env2" ? status.latest.browser_env2 : status.latest.browser_env1;
  const vm = status.latest.vm;
  const unresolved = status.blockLogs.filter((l) => l.status !== "resolved");
  const lines = [
    "【浏览器/IP 状态诊断摘要】",
    `- 当前默认环境：${envName}`,
    `- 当前出口纯净度：${
      current
        ? `${current.riskScore !== null ? `IPPure ${fmtRiskScore(current.riskScore)}%` : "未记分数"}${current.riskLabel ? `（${current.riskLabel}）` : ""} · ${current.location ?? "地区未知"} · ${fmtAge(current.measuredAt, Date.now(), current.measuredDateOnly)}实测`
        : "未实测"
    }`,
    `- 当前脱敏 IP：${current?.ip ? maskIp(current.ip, true) : "未记录"}`,
    `- 虚拟机出口（池内轮换）：${
      vm ? `${maskIp(vm.ip, true) || "未记录"} · ${vm.location ?? "地区未知"} · ${fmtAge(vm.measuredAt)}实测` : "未实测"
    }`,
    `- 未闭环被拦站点：${
      unresolved.length > 0
        ? unresolved
            .slice(0, 5)
            .map((l) => `${l.site}（${CHANNEL_LABEL[l.channel]}：${l.symptom}）`)
            .join("；")
        : "无"
    }`,
  ];
  return lines.join("\n");
}

export interface SiteBlockStat {
  site: string;
  count: number;
  unresolvedCount: number;
  lastOccurredAt: string;
  lastChannel: LogChannel;
  lastSymptom: string;
  lastResolution: string | null;
}

/** Aggregate block logs per site (case-insensitive) so repeat offenders
 *  surface first in the site archive. */
export function aggregateSiteBlocks(logs: BlockLog[]): SiteBlockStat[] {
  const map = new Map<string, SiteBlockStat>();
  for (const log of logs) {
    const key = log.site.trim().toLowerCase();
    if (!key) continue;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, {
        site: log.site.trim(),
        count: 1,
        unresolvedCount: log.status === "resolved" ? 0 : 1,
        lastOccurredAt: log.occurredAt,
        lastChannel: log.channel,
        lastSymptom: log.symptom,
        lastResolution: log.resolution,
      });
    } else {
      prev.count += 1;
      if (log.status !== "resolved") prev.unresolvedCount += 1;
      if (new Date(log.occurredAt).getTime() > new Date(prev.lastOccurredAt).getTime()) {
        prev.lastOccurredAt = log.occurredAt;
        prev.lastChannel = log.channel;
        prev.lastSymptom = log.symptom;
        prev.lastResolution = log.resolution;
      }
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.count - a.count || new Date(b.lastOccurredAt).getTime() - new Date(a.lastOccurredAt).getTime(),
  );
}
