import { useState, type ReactNode } from "react";
import { ChevronDown, Pin, PinOff, RefreshCw } from "lucide-react";

import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import type { api, ApiResponse } from "./api";

export const FIELDS = actionFields<typeof Actions>();

export type Dashboard = ApiResponse<typeof api, "getDashboard">;
export type Snapshot = NonNullable<Dashboard["snapshot"]>;
export type Quota = NonNullable<Dashboard["quota"]>;
export type GithubQuotaAccount = Quota["github"]["accounts"][number];
export type PinKind = Dashboard["pins"][number]["kind"];
export type CapabilityUpdateRequest = Dashboard["capabilityUpdateRequests"][number];

// Only http(s) links ever render as anchors, whatever ended up stored.
export function safeHref(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? url
      : null;
  } catch {
    return null;
  }
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = units[0] ?? "KB";
  for (const u of units) {
    unit = u;
    if (value < 1000) break;
    value /= 1024;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function fmtDay(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function daysSince(iso: string | null, now: number): number | null {
  if (!iso) return null;
  const t = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.floor((now - t) / 86_400_000);
}

// 页签/主题记忆：存本机 localStorage，存储不可用时只在本次会话生效，
// 绝不因为存不进去就报错或白屏。
export const TAB_KEY = "muse-yi-biao-pan-tab";
export const THEME_KEY = "muse-yi-biao-pan-theme";
export const DUP_IGNORE_KEY = "muse-yi-biao-pan-dup-ignore";

export function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function storageSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 存储不可用时仅本次会话生效
  }
}

// 展开状态/滚动位置存 sessionStorage：页面若被外壳重载（更新回写
// 曾触发整页失效闪回顶部，2026-12-25 实测），重载后回到原处、
// 原展开项，而不是分类全收起跳回开头。关掉空间再开是新会话，
// 不会带着旧位置。
export const CAP_OPEN_CATS_KEY = "muse-yi-biao-pan-cap-open-cats";
export const CAP_OPEN_ITEM_KEY = "muse-yi-biao-pan-cap-open-item";
export const SCROLL_KEY = "muse-yi-biao-pan-scroll";
export function sessionGet(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
export function sessionSet(key: string, value: string) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // 存储不可用时仅本次会话生效
  }
}

export type ThemePref = "system" | "light" | "dark";

export function initialTheme(): ThemePref {
  const saved = storageGet(THEME_KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

export function initialTab(): TabKey {
  const saved = storageGet(TAB_KEY);
  return saved === "projects" || saved === "capability" || saved === "files"
    ? saved
    : "now";
}


export type TabKey = "now" | "projects" | "capability" | "files";

export function tabForTarget(target: string): TabKey {
  if (
    target.startsWith("item-project-") ||
    target.startsWith("item-task-") ||
    target.startsWith("item-space-") ||
    ["sec-projects", "sec-tasks", "sec-spaces"].includes(target)
  )
    return "projects";
  if (
    target.startsWith("item-skill-") ||
    target.startsWith("item-service-") ||
    target.startsWith("item-cap-") ||
    ["sec-capabilities", "sec-services"].includes(target)
  )
    return "capability";
  if (
    target.startsWith("item-dir-") ||
    ["sec-dirs", "sec-memory"].includes(target)
  )
    return "files";
  return "now";
}


export type PinPropsFn = (
  kind: PinKind,
  refKey: string,
  label: string,
) => { pinned: boolean; label: string; onToggle: () => void };

// Equal-height skeleton: the page keeps its shape while loading, so

export type AgentSection =
  | "quota"
  | "projects"
  | "tasks"
  | "spaces"
  | "dirs"
  | "services"
  | "memory";

// Per-section quick-refresh button state. Every button does real work:
// agent sections re-collect that slice, 概览 re-collects everything,
// 置顶/能力库 re-read stored rows (能力库 also checks GitHub updates).
export interface SectionRefreshProp {
  ariaLabel: string;
  running: boolean;
  disabled: boolean;
  statusText: string;
  statusTone: "dim" | "error";
  onClick: () => void;
}

// Turn the refresh machinery's English failure into plain Chinese.
export function refreshErrorText(error: string, label: string): string {
  if (error.includes("could not start"))
    return `${label}刷新没启动起来，先看原来的数据，过会儿再点`;
  if (error.includes("found no data") || error.includes("no data"))
    return `这次没查到${label}的数据，先看原来的，过会儿再点`;
  if (error.includes("taking longer"))
    return `${label}刷新比平时慢，可能还在跑，先看原来的数据`;
  if (error.includes("didn't finish") || error.includes("did not finish"))
    return `${label}上次刷新没跑完，先看原来的数据，再点一次`;
  if (error.includes("saving"))
    return `${label}查到了但没存上，先看原来的数据，再点一次`;
  return `${label}刷新没成功，先看原来的数据，再点一次`;
}

export function Section({
  id,
  icon,
  title,
  aside,
  refresh,
  collapsible,
  defaultOpen = true,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: string;
  aside?: string;
  refresh?: SectionRefreshProp;
  collapsible?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyVisible = !collapsible || open;
  return (
    <section id={id} className="mt-6 scroll-mt-20">
      <div className="mb-2 flex items-center gap-x-2">
        <span className="shrink-0 text-[var(--accent)]">{icon}</span>
        <h2 className="shrink-0 text-base font-semibold">{title}</h2>
        {aside && (
          <span className="min-w-0 truncate text-xs text-[var(--dim)]">{aside}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {refresh && (
            <button
              type="button"
              aria-label={refresh.ariaLabel}
              onClick={refresh.onClick}
              disabled={refresh.disabled}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs text-[var(--accent)] disabled:opacity-50"
            >
              <RefreshCw size={13} className={refresh.running ? "animate-spin" : ""} />
              {refresh.running ? "刷新中" : "刷新"}
            </button>
          )}
          {collapsible && (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "收起" : "展开"}${title}`}
              onClick={() => setOpen((v) => !v)}
              className="rounded-full p-1.5 text-[var(--dim)]"
            >
              <ChevronDown size={18} className={open ? "rotate-180" : ""} />
            </button>
          )}
        </span>
      </div>
      {refresh?.statusText ? (
        <p
          role="status"
          className={`mb-2 truncate text-xs ${
            refresh.statusTone === "error"
              ? "text-red-600 dark:text-red-400"
              : "text-[var(--dim)]"
          }`}
        >
          {refresh.statusText}
        </p>
      ) : null}
      {bodyVisible && children}
    </section>
  );
}

export function PinButton({
  pinned,
  label,
  onToggle,
}: {
  pinned: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={pinned ? `取消置顶${label}` : `置顶${label}`}
      aria-pressed={pinned}
      onClick={onToggle}
      className={`shrink-0 rounded-full p-2 ${
        pinned ? "text-[var(--accent)]" : "text-[var(--dim)] opacity-60"
      }`}
    >
      {pinned ? <Pin size={17} fill="currentColor" /> : <PinOff size={17} />}
    </button>
  );
}


// ---- 空间健康灯 ----
// Green: data is recent and its refresh task (if any) last ran fine.
// Yellow: not checked yet / task never ran or unknown / data over a
// month old. Red: its refresh task failed. A space with no scheduled
// task is normal (manual spaces), not a problem by itself.
export type SpaceItem = Snapshot["spaces"][number];
export interface SpaceHealth {
  level: "green" | "yellow" | "red";
  label: string;
  detail: string;
}
export function spaceHealth(space: SpaceItem, now: number): SpaceHealth {
  const dataDays = daysSince(space.dataUpdatedAt ?? null, now);
  const dataText =
    space.dataUpdatedAt === undefined
      ? "数据更新时间还没查过"
      : space.dataUpdatedAt === null
        ? "没有自己的数据文件，靠打开时更新"
        : `数据最近更新 ${fmtDateTime(space.dataUpdatedAt)}${
          dataDays !== null && dataDays >= 1 ? `（${dataDays} 天前）` : ""
        }`;
  const taskText =
    space.taskStatus === "success"
      ? `自动刷新上次成功${space.taskLastRunAt ? `（${fmtDateTime(space.taskLastRunAt)}）` : ""}`
      : space.taskStatus === "failed"
        ? `自动刷新上次失败${space.taskLastRunAt ? `（${fmtDateTime(space.taskLastRunAt)}）` : ""}`
        : space.taskStatus === "never"
          ? "自动刷新任务还没跑过"
          : space.taskStatus === "unknown"
            ? "自动刷新跑没跑查不到"
            : space.taskStatus === "none"
              ? "没有自动刷新，靠打开时更新"
              : "自动刷新情况还没查过";
  const detail = [dataText, taskText, space.healthNote ?? ""]
    .filter(Boolean)
    .join(" · ");
  if (space.taskStatus === "failed") {
    return { level: "red", label: "要注意", detail };
  }
  // dataUpdatedAt === null means the collector checked and this space
  // has no app.db (a static/manual space) — that is normal, not stale.
  // Only undefined (snapshot predates the health fields) is 没查过.
  if (
    space.taskStatus === undefined ||
    space.taskStatus === "never" ||
    space.taskStatus === "unknown" ||
    space.dataUpdatedAt === undefined ||
    (dataDays !== null && dataDays > 30)
  ) {
    return {
      level: "yellow",
      label:
        space.taskStatus === undefined && space.dataUpdatedAt === undefined
          ? "还没查过"
          : "有点旧",
      detail,
    };
  }
  return { level: "green", label: "正常", detail };
}
export function HealthDot({ level }: { level: "green" | "yellow" | "red" }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
        level === "red"
          ? "bg-red-500"
          : level === "yellow"
            ? "bg-amber-500"
            : "bg-emerald-500"
      }`}
    />
  );
}
