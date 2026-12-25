import type { ApiResponse } from "./api";
import type { api } from "./api";

export type State = ApiResponse<typeof api, "getState">;
export type Item = NonNullable<State["scan"]>["items"][number];
export type TrashItem = State["trash"][number];
export type Preview = NonNullable<ApiResponse<typeof api, "previewItem">["preview"]>;
export type Tier = Item["tier"];
export type Tab = "clean" | "trash" | "log";

export const INUSE_CATEGORY = "依赖包（在用）";

export const TIER_META: Record<Tier, { label: string; desc: string; color: string }> = {
  green: {
    label: "放心清",
    desc: "缓存之类，删了会自动重新生成，勾上就能清",
    color: "var(--green)",
  },
  yellow: {
    label: "先看再决定",
    desc: "可能是你要留的东西，点开看过、确认不要了再勾",
    color: "var(--amber)",
  },
  red: {
    label: "最大的文件",
    desc: "占地方的大块头，先看过才能勾",
    color: "var(--red)",
  },
};

export function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function fmtDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

export function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  return `${fmtDate(ms)} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

export function fmtAgo(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60 * 60 * 1000) return "刚刚";
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  const days = Math.floor(diff / (24 * 60 * 60 * 1000));
  return days <= 30 ? `${days} 天前` : fmtDate(ms);
}

export function parentDir(displayPath: string): string {
  const idx = displayPath.lastIndexOf("/");
  return idx > 0 ? displayPath.slice(0, idx) : displayPath;
}

// Keeper preference: your_files/ copy wins, feed/ copies demoted; depth
// and machine-generated names break ties. Mirrored server-side in
// privileged.ts / actions.ts / cleanup_tool.py — keep all four identical.
export function keeperScore(item: Item): number {
  let score = item.displayPath.split("/").length;
  if (/\/workspace\/your_files\//.test(item.displayPath)) score -= 100;
  else if (/\/workspace\/feed\//.test(item.displayPath)) score += 100;
  if (/^\d{6,}_[0-9a-f]+\./i.test(item.name)) score += 10;
  if (/data\/media\//.test(item.displayPath)) score += 5;
  return score;
}

// API calls get a client-side timeout so a stuck request surfaces as a
// clear message instead of an endless spinner. The server op may still
// finish in the background; the page refresh shows the real result.
export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${label}等太久了，后台可能还在处理，稍后刷新页面看结果`)),
        ms,
      ),
    ),
  ]);
}
