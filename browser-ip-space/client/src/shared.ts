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

/** 刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 15 天前 — how stale a measurement is. */
export function fmtAge(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const sec = Math.max(0, Math.floor((now - t) / 1000));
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

/** Risk tone for an IPPure-style score: low is clean. */
export function riskTone(score: number | null): "ok" | "warn" | "alert" | "neutral" {
  if (score === null) return "neutral";
  if (score <= 20) return "ok";
  if (score <= 60) return "warn";
  return "alert";
}
