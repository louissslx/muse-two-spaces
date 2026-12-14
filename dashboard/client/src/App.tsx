import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshStatusLine, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
AlarmClock,
Blocks,
Brain,
ChevronDown,
CircleCheck,
ExternalLink,
FolderOpen,
Gauge,
LayoutGrid,
Pencil,
Pin,
PinOff,
Plug,
Plus,
RefreshCw,
Search,
Target,
Trash2,
TriangleAlert,
} from "lucide-react";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Snapshot = NonNullable<Dashboard["snapshot"]>;
type Quota = NonNullable<Dashboard["quota"]>;
type GithubQuotaAccount = Quota["github"]["accounts"][number];
type PinKind = Dashboard["pins"][number]["kind"];

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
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

function fmtDateTime(iso: string | null): string {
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

function fmtDay(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function daysSince(iso: string | null, now: number): number | null {
  if (!iso) return null;
  const t = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.floor((now - t) / 86_400_000);
}

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export function App() {
  const queryClient = useQueryClient();
  const dashboard = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
    refetchInterval: (query) => (query.state.data?.status.running ? 5000 : false),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["dashboard"] });

  const refresh = useMutation({
    mutationFn: () => api.refreshDashboard({}),
    onError: () => {},
    onSettled: invalidate,
  });
  const togglePin = useMutation({
    mutationFn: (args: { kind: PinKind; refKey: string; label: string }) =>
      api.togglePin(args),
    onSettled: invalidate,
  });

  const data = dashboard.data;
  const snapshot = data?.snapshot ?? null;
  const pinSet = useMemo(
    () => new Set((data?.pins ?? []).map((p) => `${p.kind}:${p.refKey}`)),
    [data?.pins],
  );
  const pinProps = (kind: PinKind, refKey: string, label: string) => ({
    pinned: pinSet.has(`${kind}:${refKey}`),
    label,
    onToggle: () => togglePin.mutate({ kind, refKey, label }),
  });
  const capabilities = useMemo(
    () =>
      snapshot
        ? buildCapabilities(
            snapshot,
            data?.capabilityEntries ?? [],
            data?.capabilityCategoryStates ?? [],
          )
        : [],
    [snapshot, data?.capabilityEntries, data?.capabilityCategoryStates],
  );

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        {/* 数据更新时间 + 手动刷新 */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-4">
          <p className="text-sm text-[var(--dim)]">
            {snapshot ? (
              <>
                数据更新于{" "}
                <span className="mono text-[var(--text)]">
                  {fmtDateTime(snapshot.collectedAt)}
                </span>
                ，每天自动刷新一次
              </>
            ) : (
              "还没有采集到数据"
            )}
          </p>
          <button
            type="button"
            onClick={() => refresh.mutate()}
            disabled={refresh.isPending || data?.status.running}
            className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            <RefreshCw size={15} className={data?.status.running ? "animate-spin" : ""} />
            {data?.status.running ? "刷新中…" : "手动刷新"}
          </button>
        </div>
        <RefreshStatusLine
          status={data?.status}
          mutation={refresh}
          locale="zh-CN"
          text={{
            refreshing: "正在重新采集…",
            updated: "已更新 {time}",
            lastUpdated: "上次更新 {time}",
            failed: "这次刷新没成功，先看上次的数据",
            slow: "刷新比平时慢，可能还在跑",
          }}
          className="mt-1 min-h-4 text-xs text-[var(--dim)]"
        />

        {dashboard.isPending && <DashboardSkeleton />}
        {dashboard.error && (
          <p className="py-16 text-center text-[var(--dim)]">
            没加载出来，检查网络后下拉重试
          </p>
        )}

        {data && !snapshot && (
          <>
            <QuotaSection quota={data.quota} />
            <div className="mt-10 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center">
            <p className="text-base font-medium">仪表盘还没数据</p>
            <p className="mt-2 text-sm text-[var(--dim)]">
              点上面的「手动刷新」，小弟会把项目、任务、技能、文件这些现况采集进来。
            </p>
            </div>
          </>
        )}

        {data && snapshot && (
          <>
            <NavChips />
            <QuotaSection quota={data.quota} />
            <Overview
              snapshot={snapshot}
              capabilities={capabilities}
              status={data.status}
              quota={data.quota}
            />
            <PinnedSection data={data} onChanged={invalidate} />
            <ProjectsSection snapshot={snapshot} pinProps={pinProps} />
            <TasksSection snapshot={snapshot} pinProps={pinProps} />
            <SpacesSection snapshot={snapshot} pinProps={pinProps} />
            <CapabilitySection
              capabilities={capabilities}
              showSystem={data.showSystemCapabilities}
              pinProps={pinProps}
              onChanged={invalidate}
            />
            <DirsSection snapshot={snapshot} pinProps={pinProps} />
            <ServicesSection snapshot={snapshot} pinProps={pinProps} />
            <MemorySection snapshot={snapshot} />
          </>
        )}
      </main>
    </div>
  );
}

type PinPropsFn = (
  kind: PinKind,
  refKey: string,
  label: string,
) => { pinned: boolean; label: string; onToggle: () => void };

// Equal-height skeleton: the page keeps its shape while loading, so
// content arriving does not shove everything down.
function DashboardSkeleton() {
  return (
    <div aria-label="正在加载" className="mt-4 space-y-2.5">
      <div className="h-9 rounded-full bg-[var(--surface)]" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-[112px] rounded-[var(--radius)] bg-[var(--surface)] sm:h-[92px]" />
      ))}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-[104px] rounded-[var(--radius)] bg-[var(--surface)]" />
        ))}
      </div>
      <p className="pt-2 text-center text-sm text-[var(--dim)]">正在加载，马上好…</p>
    </div>
  );
}

function NavChips() {
  const items: Array<[string, string]> = [
    ["额度", "sec-quota"],
    ["概览", "sec-overview"],
    ["置顶", "sec-pinned"],
    ["项目", "sec-projects"],
    ["任务", "sec-tasks"],
    ["空间", "sec-spaces"],
    ["能力库", "sec-capabilities"],
    ["文件", "sec-dirs"],
    ["服务", "sec-services"],
    ["记忆", "sec-memory"],
  ];
  return (
    <nav
      aria-label="分区导航"
      className="sticky top-0 z-10 -mx-4 mt-4 flex h-[52px] items-center gap-1.5 overflow-x-auto bg-[var(--bg)]/90 px-4 py-2 backdrop-blur [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {items.map(([label, id]) => (
        <button
          key={id}
          type="button"
          onClick={() => scrollToId(id)}
          className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-sm text-[var(--dim)]"
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

function Section({
  id,
  icon,
  title,
  aside,
  hint,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: string;
  aside?: string;
  // One plain-language line saying what this section is for.
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="mt-8 scroll-mt-16">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="translate-y-0.5 text-[var(--accent)]">{icon}</span>
        <h2 className="shrink-0 text-lg font-semibold">{title}</h2>
        {aside && <span className="min-w-0 text-xs text-[var(--dim)]">{aside}</span>}
      </div>
      {hint && <p className="mb-3 text-xs leading-5 text-[var(--dim)]">{hint}</p>}
      {!hint && <div className="mb-2" />}
      {children}
    </section>
  );
}

function PinButton({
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

// ---- 额度卡 (quota card, multi-account) ----
// Fixed-height rows so adding an account or refreshing numbers never
// shifts the layout. Status colours by used %: <70 green, 70-85 yellow,
// 85-95 orange, >=95 red; locked grey; not-connected dashed.
function fmtPct(pct: number): string {
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

function quotaBarColor(pct: number): string {
  if (pct >= 95) return "bg-red-500";
  if (pct >= 85) return "bg-orange-500";
  if (pct >= 70) return "bg-amber-400";
  return "bg-emerald-500";
}

function quotaTextColor(pct: number): string {
  if (pct >= 95) return "text-red-600 dark:text-red-400";
  if (pct >= 85) return "text-orange-600 dark:text-orange-400";
  if (pct >= 70) return "text-amber-600 dark:text-amber-400";
  return "text-emerald-600 dark:text-emerald-400";
}

function isStaleQuota(checkedAt: string | null | undefined, now: number): boolean {
  if (!checkedAt) return false;
  const t = new Date(checkedAt).getTime();
  return !Number.isNaN(t) && now - t > 26 * 3_600_000;
}

function QuotaBar({ pct, colorClass }: { pct: number; colorClass: string }) {
  return (
    <div
      className="h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"
      role="progressbar"
      aria-valuenow={Math.round(Math.min(100, Math.max(0, pct)))}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={`h-full rounded-full ${colorClass}`}
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </div>
  );
}

// One fixed-height quota row: title line, bar, two-line detail.
function QuotaRow({
  title,
  badge,
  right,
  bar,
  detail,
  dashed,
  dimmed,
}: {
  title: string;
  badge?: string;
  right: ReactNode;
  bar: ReactNode;
  detail: string;
  dashed?: boolean;
  dimmed?: boolean;
}) {
  return (
    <div
      className={`flex h-[112px] flex-col justify-center gap-1.5 rounded-[var(--radius)] px-4 sm:h-[92px] ${
        dashed
          ? "border border-dashed border-[var(--border)]"
          : "bg-[var(--surface)]"
      } ${dimmed ? "opacity-70" : ""}`}
    >
      <div className="flex items-baseline gap-2">
        <p className="min-w-0 truncate text-sm font-semibold">{title}</p>
        {badge && (
          <span className="shrink-0 rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs text-[var(--dim)]">
            {badge}
          </span>
        )}
        <span className="mono ml-auto shrink-0 text-base font-semibold">{right}</span>
      </div>
      {bar}
      <p className="line-clamp-2 min-h-10 text-xs leading-5 text-[var(--dim)] sm:min-h-5">
        {detail}
      </p>
    </div>
  );
}

function githubAccountDetail(a: GithubQuotaAccount): string {
  if (a.manual_status === "locked") {
    const tail =
      a.status === "not_connected"
        ? "令牌待填，填后可核实数"
        : a.message || "待补 user 权限核官方数";
    return `额度用尽，不再编译 · ${tail}`;
  }
  if (a.status === "not_connected") {
    return a.message || "待填令牌，填完自动出数";
  }
  if (a.status === "error") {
    return a.message || "查询出错，刷新后再看";
  }
  const parts: string[] = [];
  if (a.runs != null) {
    parts.push(
      `本月 ${a.runs} 轮（成功 ${a.runs_success ?? 0} · 失败 ${a.runs_failure ?? 0}）`,
    );
  }
  if (a.mac_minutes != null) parts.push(`mac 分钟 ${a.mac_minutes}`);
  if (a.gross_usd != null) {
    parts.push(
      `${a.estimate ? "估算" : "已用"} $${a.gross_usd.toFixed(2)}${
        a.included_usd_ref != null ? `/$${a.included_usd_ref} 参考` : ""
      }`,
    );
  } else if (a.minutes_used != null) {
    parts.push(
      `已用 ${a.minutes_used} 分钟${
        a.included_minutes != null ? `/${a.included_minutes} 分钟` : ""
      }`,
    );
  }
  if (a.estimate) {
    parts.push("按本月编译记录估的，不是官方账单数");
  } else if (a.alert_message) {
    parts.push(a.alert_message);
  }
  return parts.join(" · ") || "暂无用量数据";
}

function QuotaSection({ quota }: { quota: Dashboard["quota"] }) {
  const [showAddHelp, setShowAddHelp] = useState(false);
  const now = Date.now();
  const muse = quota?.muse ?? null;
  const accounts = quota?.github.accounts ?? [];
  const stale =
    quota !== null &&
    (isStaleQuota(quota.checked_at, now) ||
      isStaleQuota(muse?.checked_at, now) ||
      accounts.some((a) => isStaleQuota(a.checked_at, now)));

  return (
    <Section
      id="sec-quota"
      icon={<Gauge size={19} />}
      title="额度"
      hint="还剩多少、什么时候重置，一眼看清。百分比是已经用掉的。"
      aside={
        quota
          ? `查于 ${fmtDateTime(quota.checked_at)}${stale ? " · 已旧，刷新后更新" : ""} · 每日刷新顺带查`
          : "还没查过"
      }
    >
      {!quota ? (
        <div className="flex h-[112px] flex-col items-center justify-center rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 text-center sm:h-[92px]">
          <p className="text-sm font-medium">额度还没采集</p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            点上面的「手动刷新」，或在聊天里让小弟查一次，就会显示在这里。
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {muse ? (
            <QuotaRow
              title="Muse"
              badge={muse.plan_label}
              right={
                <span className={quotaTextColor(muse.used_pct)}>
                  {fmtPct(muse.used_pct)}
                </span>
              }
              bar={<QuotaBar pct={muse.used_pct} colorClass={quotaBarColor(muse.used_pct)} />}
              detail={[
                muse.reset_at ? `${fmtDateTime(muse.reset_at)} 重置` : "",
                muse.invite_reward_used_pct !== null
                  ? `邀请奖励已用 ${fmtPct(muse.invite_reward_used_pct)}`
                  : "",
                `${fmtDateTime(muse.checked_at)} 实查${isStaleQuota(muse.checked_at, now) ? " · 已旧" : ""}`,
                muse.note,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          ) : (
            <QuotaRow
              title="Muse"
              right={<span className="text-[var(--dim)]">未查</span>}
              bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
              detail="还没查到 Muse 额度，在聊天里让小弟查一次写入"
              dashed
            />
          )}

          <p className="pt-1 text-sm font-medium text-[var(--dim)]">
            GitHub 编译额度
            <span className="ml-2 text-xs font-normal">
              查于 {fmtDateTime(quota.github.checked_at)}
            </span>
          </p>
          {accounts.map((a) => {
            const locked = a.manual_status === "locked";
            const pct = a.used_pct ?? null;
            if (locked) {
              return (
                <QuotaRow
                  key={a.login}
                  title={a.login}
                  badge={a.role || undefined}
                  right={<span className="text-[var(--dim)]">已锁定</span>}
                  bar={<QuotaBar pct={100} colorClass="bg-zinc-400 dark:bg-zinc-600" />}
                  detail={githubAccountDetail(a)}
                  dimmed
                />
              );
            }
            if (a.status !== "ok" || pct === null) {
              return (
                <QuotaRow
                  key={a.login}
                  title={a.login}
                  badge={a.role || undefined}
                  right={
                    <span className="text-sm text-[var(--dim)]">
                      {a.status === "not_connected" ? "待填令牌" : "查不到"}
                    </span>
                  }
                  bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
                  detail={githubAccountDetail(a)}
                  dashed={a.status === "not_connected"}
                />
              );
            }
            return (
              <QuotaRow
                key={a.login}
                title={a.login}
                badge={a.role || undefined}
                right={
                  <span className={quotaTextColor(pct)}>
                    {fmtPct(pct)}
                    {a.estimate && (
                      <span className="ml-1 rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--warn)]">
                        估算·非官方账单数
                      </span>
                    )}
                  </span>
                }
                bar={<QuotaBar pct={pct} colorClass={quotaBarColor(pct)} />}
                detail={`${githubAccountDetail(a)}${
                  isStaleQuota(a.checked_at, now) ? " · 已旧" : ""
                }`}
              />
            );
          })}

          <button
            type="button"
            onClick={() => setShowAddHelp((v) => !v)}
            aria-expanded={showAddHelp}
            className="flex h-11 w-full items-center justify-center gap-1.5 rounded-[var(--radius)] border border-dashed border-[var(--border)] text-sm text-[var(--dim)]"
          >
            <Plus size={15} /> 加账号
          </button>
          {showAddHelp && (
            <p className="rounded-[var(--radius)] bg-[var(--surface)] p-4 text-sm leading-6 text-[var(--dim)]">
              加第三个账号不用改页面：在聊天里跟小弟说一声，他会发一个填写链接，你按提示登录
              GitHub、生成一串钥匙粘进去就行，填完这里自动多一行。两个账号都快用完时，小弟也会主动提醒你加。
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

// ---- 健康告警 ----
// Real checks over the latest snapshot + registry, not static text:
// expected-connected services, task last-run outcomes, data staleness,
// project attention items, available updates, pending real-disables and
// 90-day-unused capabilities. Unknown is reported as unknown.
// ---- 空间健康灯 ----
// Green: data is recent and its refresh task (if any) last ran fine.
// Yellow: not checked yet / task never ran or unknown / data over a
// month old. Red: its refresh task failed. A space with no scheduled
// task is normal (manual spaces), not a problem by itself.
type SpaceItem = Snapshot["spaces"][number];
interface SpaceHealth {
  level: "green" | "yellow" | "red";
  label: string;
  detail: string;
}
function spaceHealth(space: SpaceItem, now: number): SpaceHealth {
  const dataDays = daysSince(space.dataUpdatedAt ?? null, now);
  const dataText =
    space.dataUpdatedAt == null
      ? "数据更新时间还没查过"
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
  if (
    space.taskStatus === undefined ||
    space.taskStatus === "never" ||
    space.taskStatus === "unknown" ||
    space.dataUpdatedAt == null ||
    (dataDays !== null && dataDays > 30)
  ) {
    return {
      level: "yellow",
      label:
        space.taskStatus === undefined && space.dataUpdatedAt == null
          ? "还没查过"
          : "有点旧",
      detail,
    };
  }
  return { level: "green", label: "正常", detail };
}
function HealthDot({ level }: { level: "green" | "yellow" | "red" }) {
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

interface HealthAlert {
  level: "red" | "yellow";
  title: string;
  detail: string;
  target: string;
}

// Services that should stay connected for THIS user; fill in after
// inspecting their setup. Empty in the exported template.
const EXPECTED_CONNECTED: string[] = [];

function buildHealthAlerts(
  snapshot: Snapshot,
  capabilities: CapabilityItem[],
  status: Dashboard["status"],
  now: number,
  quota: Dashboard["quota"],
): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  // Quota thresholds 70/85/95: >=95 red, 85-95 yellow here (the card
  // itself shows the full green/yellow/orange/red scale). A locked old
  // account alone is known state, not an alert; all accounts locked or
  // >=95 means it is time to add another account.
  if (quota?.muse) {
    const pct = quota.muse.used_pct;
    if (pct >= 85) {
      alerts.push({
        level: pct >= 95 ? "red" : "yellow",
        title: `Muse ${quota.muse.plan_label}已用 ${fmtPct(pct)}`,
        detail: `${quota.muse.reset_at ? `${fmtDateTime(quota.muse.reset_at)} 重置，` : ""}${pct >= 95 ? "省着用，大工程先攒批" : "注意节奏"}`,
        target: "sec-quota",
      });
    }
  }
  if (quota) {
    const accounts = quota.github.accounts;
    for (const a of accounts) {
      if (a.manual_status === "locked") continue;
      const pct = a.used_pct ?? null;
      if (a.status === "ok" && pct !== null && pct >= 85) {
        alerts.push({
          level: pct >= 95 ? "red" : "yellow",
          title: `GitHub ${a.login} 编译额度已用 ${fmtPct(pct)}${a.estimate ? "（估算）" : ""}`,
          detail: pct >= 95 ? "立即停编译或切账号" : "额度紧张，攒批编译",
          target: "sec-quota",
        });
      } else if (a.status === "error") {
        alerts.push({
          level: "yellow",
          title: `GitHub ${a.login} 额度查不到`,
          detail: a.message || "查询出错，刷新后再看",
          target: "sec-quota",
        });
      }
    }
    const usable = accounts.filter(
      (a) =>
        a.manual_status !== "locked" &&
        a.status === "ok" &&
        (a.used_pct ?? 0) < 95,
    );
    if (accounts.length > 0 && usable.length === 0) {
      alerts.push({
        level: "red",
        title: "GitHub 编译账号全都用不了了",
        detail: "全部账号已锁定或额度≥95%，该加第三个账号了，在聊天里让小弟发令牌链接",
        target: "sec-quota",
      });
    }
  }
  for (const name of EXPECTED_CONNECTED) {
    const svc = snapshot.services.find((s) => s.name === name);
    if (!svc) {
      alerts.push({
        level: "yellow",
        title: `${name} 状态未知`,
        detail: "这次采集里没有这项，刷新后确认是否还连着",
        target: "sec-services",
      });
    } else if (svc.status === "not_connected") {
      alerts.push({
        level: "red",
        title: `${name} 已断开`,
        detail: `相关功能暂时用不了${svc.note ? `（${svc.note}）` : ""}，在聊天里让小弟排查或去设置重连`,
        target: "sec-services",
      });
    } else if (svc.status === "unknown") {
      alerts.push({
        level: "yellow",
        title: `${name} 状态未知`,
        detail: svc.note || "这次采集无法确认连接状态，刷新后再看",
        target: "sec-services",
      });
    }
  }
  for (const t of snapshot.tasks) {
    if (t.lastRunStatus === "failed") {
      alerts.push({
        level: "red",
        title: `定时任务「${t.title}」最近一次运行失败`,
        detail: `${t.lastRunAt ? `${fmtDateTime(t.lastRunAt)} · ` : ""}${t.lastRunDetail || "原因未记录"}，在聊天里让小弟查运行记录`,
        target: "sec-tasks",
      });
    } else if (t.enabled && (t.lastRunStatus === "unknown" || t.lastRunStatus === undefined)) {
      // A future one-time reminder has legitimately never run; only
      // recurring/already-due tasks with no record are worth flagging.
      const nextMs = t.nextRun ? new Date(t.nextRun).getTime() : Number.NaN;
      const futureOneTime =
        t.scheduleLabel.includes("一次性") && !Number.isNaN(nextMs) && nextMs > now;
      if (!futureOneTime) {
        alerts.push({
          level: "yellow",
          title: `定时任务「${t.title}」最近运行状态未知`,
          detail: "这次采集没查到运行记录，刷新后确认",
          target: "sec-tasks",
        });
      }
    }
  }
  const collectedMs = new Date(snapshot.collectedAt).getTime();
  const ageHours = Number.isNaN(collectedMs) ? null : (now - collectedMs) / 3_600_000;
  if (status.error) {
    alerts.push({
      level: ageHours !== null && ageHours > 48 ? "red" : "yellow",
      title: "最近一次数据刷新失败",
      detail: `${status.error}，页面先显示上次采集的数据`,
      target: "sec-overview",
    });
  } else if (ageHours !== null && ageHours > 48) {
    alerts.push({
      level: "red",
      title: "仪表盘数据已过期",
      detail: `上次采集是 ${Math.floor(ageHours / 24)} 天前，每日自动刷新可能没跑起来，点手动刷新试试`,
      target: "sec-overview",
    });
  } else if (ageHours !== null && ageHours > 26) {
    alerts.push({
      level: "yellow",
      title: "仪表盘数据有点旧",
      detail: `上次采集在 ${Math.floor(ageHours)} 小时前，正常应每天刷新一次`,
      target: "sec-overview",
    });
  }
  for (const sp of snapshot.spaces) {
    const h = spaceHealth(sp, now);
    if (h.level === "red") {
      alerts.push({
        level: "red",
        title: `空间「${sp.name}」自动刷新失败了`,
        detail: `${h.detail}，在聊天里让小弟查一下`,
        target: "sec-spaces",
      });
    } else if (h.label === "有点旧") {
      alerts.push({
        level: "yellow",
        title: `空间「${sp.name}」数据有点旧`,
        detail: h.detail,
        target: "sec-spaces",
      });
    }
  }
  for (const p of snapshot.projects) {
    if (p.attention.trim()) {
      alerts.push({
        level: "yellow",
        title: p.title,
        detail: p.attention,
        target: `item-project-${p.slug}`,
      });
    }
  }
  for (const c of capabilities) {
    if (c.updateStatus === "update_available") {
      alerts.push({
        level: "yellow",
        title: `${c.name} 有新版本`,
        detail: `仓库最新提交 ${fmtDay(c.latestUpstreamAt)}，晚于安装日期 ${fmtDay(c.installedAt)}；只提示不自动更新，你点头小弟再升`,
        target: "sec-capabilities",
      });
    }
    if (
      c.disabled &&
      !c.disableExecutedAt &&
      (c.origin === "自定义技能" || c.origin === "GitHub外装")
    ) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 已停用，待真正${c.origin === "自定义技能" ? "移走" : "停服务"}`,
        detail: "开关已关，在聊天里让小弟执行真停用并回写",
        target: "sec-capabilities",
      });
    }
    if (c.staleDays !== null && !c.disabled) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 已 ${c.staleDays} 天没用过`,
        detail: "超过 90 天未用，可以考虑停用或卸载，能力库别越堆越臃肿",
        target: "sec-capabilities",
      });
    }
  }
  return alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === "red" ? -1 : 1));
}

function Overview({
  snapshot,
  capabilities,
  status,
  quota,
}: {
  snapshot: Snapshot;
  capabilities: CapabilityItem[];
  status: Dashboard["status"];
  quota: Dashboard["quota"];
}) {
  const activeProjects = snapshot.projects.filter((p) => p.status === "进行中").length;
  const enabledTasks = snapshot.tasks.filter((t) => t.enabled).length;
  const externalCount = capabilities.filter((c) => c.origin === "GitHub外装").length;
  const connected = snapshot.services.filter((s) => s.status === "connected").length;
  const alerts = buildHealthAlerts(snapshot, capabilities, status, Date.now(), quota);
  const hasRed = alerts.some((a) => a.level === "red");

  const stats: Array<{ value: string; label: string; sub: string; target: string }> = [
    {
      value: String(activeProjects),
      label: "进行中项目",
      sub: `共 ${snapshot.projects.length} 个目标`,
      target: "sec-projects",
    },
    {
      value: String(enabledTasks),
      label: "定时任务",
      sub: snapshot.tasks[0]?.nextRun
        ? `下个 ${fmtDateTime(snapshot.tasks[0].nextRun)}`
        : "暂无排期",
      target: "sec-tasks",
    },
    {
      value: String(capabilities.length),
      label: "能力库",
      sub: `${snapshot.skills.length} 个技能 · ${externalCount} 个外装`,
      target: "sec-capabilities",
    },
    {
      value: fmtBytes(snapshot.workspaceTotalBytes),
      label: "工作区文件",
      sub: `${snapshot.workspaceFileCount.toLocaleString("zh-CN")} 个文件`,
      target: "sec-dirs",
    },
    {
      value: String(connected),
      label: "已连接服务",
      sub: `共列 ${snapshot.services.length} 个`,
      target: "sec-services",
    },
  ];

  return (
    <section id="sec-overview" className="mt-5 scroll-mt-16">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {stats.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => scrollToId(s.target)}
            aria-label={`查看${s.label}`}
            className="flex h-[104px] flex-col rounded-[var(--radius)] bg-[var(--surface)] p-4 text-left"
          >
            <p className="mono truncate text-3xl font-semibold text-[var(--accent)]">{s.value}</p>
            <p className="mt-1 text-sm font-medium">{s.label}</p>
            <p className="line-clamp-2 text-xs leading-4 text-[var(--dim)]">{s.sub}</p>
          </button>
        ))}
        <button
          type="button"
          onClick={() => scrollToId("sec-spaces")}
          aria-label="查看我的空间健康情况"
          className="flex h-[104px] flex-col rounded-[var(--radius)] bg-[var(--surface)] p-4 text-left"
        >
          <p className="mono text-3xl font-semibold text-[var(--accent)]">
            {snapshot.spaces.length}
          </p>
          <p className="mt-1 text-sm font-medium">我的空间</p>
          <p className="line-clamp-2 text-xs leading-4 text-[var(--dim)]">
            {snapshot.spaces.length === 0
              ? "暂无"
              : (() => {
                  const hs = snapshot.spaces.map((sp) => spaceHealth(sp, Date.now()));
                  const ok = hs.filter((h) => h.level === "green").length;
                  const bad = hs.length - ok;
                  return bad === 0
                    ? "全部正常，点开看每个空间"
                    : `${ok} 个正常 · ${bad} 个要注意，点开看`;
                })()}
          </p>
        </button>
      </div>

      {alerts.length === 0 ? (
        <div className="mt-3 rounded-[var(--radius)] bg-[var(--good-bg)] p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-[var(--good)]">
            <CircleCheck size={16} /> 一切正常
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            服务连接、定时任务、每个空间的数据新旧都查过了，没问题。检查于{" "}
            <span className="mono">{fmtDateTime(snapshot.collectedAt)}</span>
            （数据采集时刻）
          </p>
        </div>
      ) : (
        <div
          className={`mt-3 rounded-[var(--radius)] p-4 ${
            hasRed ? "bg-red-100 dark:bg-red-950/60" : "bg-[var(--warn-bg)]"
          }`}
        >
          <p
            className={`flex items-center gap-1.5 text-sm font-semibold ${
              hasRed ? "text-red-700 dark:text-red-300" : "text-[var(--warn)]"
            }`}
          >
            <TriangleAlert size={16} /> 有 {alerts.length} 件事要注意
            <span className="text-xs font-normal text-[var(--dim)]">
              检查于 {fmtDateTime(snapshot.collectedAt)}
            </span>
          </p>
          <ul className="mt-2 space-y-1.5">
            {alerts.map((a) => (
              <li key={`${a.title}-${a.detail}`}>
                <button
                  type="button"
                  onClick={() => scrollToId(a.target)}
                  className="text-left text-sm"
                >
                  <span
                    aria-hidden
                    className={`mr-1.5 inline-block h-2 w-2 rounded-full align-middle ${
                      a.level === "red" ? "bg-red-500" : "bg-amber-500"
                    }`}
                  />
                  <span className="font-medium">{a.title}</span>
                  <span className="text-[var(--dim)]"> — {a.detail}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const KIND_LABEL: Record<PinKind, string> = {
  project: "项目",
  skill: "技能",
  dir: "目录",
  service: "服务",
  task: "任务",
  space: "空间",
};

function PinnedSection({
  data,
  onChanged,
}: {
  data: Dashboard;
  onChanged: () => void;
}) {
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const [formError, setFormError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const addEntry = useMutation({
    mutationFn: () => api.addCustomEntry({ title: title.trim(), note: note.trim(), url: url.trim() }),
    onSuccess: () => {
      setTitle("");
      setNote("");
      setUrl("");
      setFormError("");
      setShowForm(false);
      onChanged();
    },
    onError: (error) => setFormError(error.message),
  });
  const deleteEntry = useMutation({
    mutationFn: (id: number) => api.deleteCustomEntry({ id }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      onChanged();
    },
    onError: (error) => setFormError(error.message),
  });
  const unpin = useMutation({
    mutationFn: (args: { kind: PinKind; refKey: string; label: string }) =>
      api.togglePin(args),
    onSettled: onChanged,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      setFormError("先填个名字");
      return;
    }
    addEntry.mutate();
  };

  const empty = data.pins.length === 0 && data.customEntries.length === 0;

  return (
    <Section id="sec-pinned" icon={<Pin size={18} />} title="我的置顶" aside="自己往里加" hint="常用的东西钉在这里，下次打开一眼找到。">
      <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        {empty && (
          <p className="text-sm text-[var(--dim)]">
            还没置顶。看到常用的项目、技能或目录，点它右边的图钉就能钉到这里；也可以自己加一条。
          </p>
        )}
        {data.pins.length > 0 && (
          <ul className="divide-y divide-[var(--border)]">
            {data.pins.map((pin) => (
              <li key={pin.id} className="flex items-center gap-2 py-2">
                <span className="rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs text-[var(--dim)]">
                  {KIND_LABEL[pin.kind]}
                </span>
                <button
                  type="button"
                  onClick={() => scrollToId(`item-${pin.kind}-${pin.refKey}`)}
                  className="min-w-0 flex-1 truncate text-left text-sm font-medium"
                >
                  {pin.label}
                </button>
                <button
                  type="button"
                  aria-label={`取消置顶${pin.label}`}
                  onClick={() =>
                    unpin.mutate({ kind: pin.kind, refKey: pin.refKey, label: pin.label })
                  }
                  className="shrink-0 rounded-full p-2 text-[var(--accent)]"
                >
                  <Pin size={16} fill="currentColor" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {data.customEntries.length > 0 && (
          <ul className="divide-y divide-[var(--border)]">
            {data.customEntries.map((entry) => (
              <li key={entry.id} className="flex items-start gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  {entry.url ? (
                    <a
                      href={entry.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-sm font-medium text-[var(--accent)]"
                    >
                      {entry.title}
                      <ExternalLink size={13} />
                    </a>
                  ) : (
                    <p className="text-sm font-medium">{entry.title}</p>
                  )}
                  {entry.note && (
                    <p className="mt-0.5 text-xs text-[var(--dim)]">{entry.note}</p>
                  )}
                </div>
                {confirmDeleteId === entry.id ? (
                  <span className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => deleteEntry.mutate(entry.id)}
                      className="rounded-full bg-red-600 px-2.5 py-1 text-xs font-medium text-white"
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-full border border-[var(--border)] px-2.5 py-1 text-xs"
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    aria-label={`删除${entry.title}`}
                    onClick={() => setConfirmDeleteId(entry.id)}
                    className="shrink-0 rounded-full p-2 text-[var(--dim)]"
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {showForm ? (
          <form onSubmit={submit} className="mt-3 space-y-2">
            <input
              {...FIELDS.addCustomEntry.title}
              aria-label="条目名字"
              placeholder="名字，比如：升降桌下单核对单"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
            />
            <input
              {...FIELDS.addCustomEntry.note}
              aria-label="备注"
              placeholder="备注（可不填）"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
            />
            <input
              {...FIELDS.addCustomEntry.url}
              aria-label="链接"
              placeholder="链接 https://…（可不填）"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm"
            />
            {formError && (
              <p role="alert" className="text-sm text-red-500">
                {formError}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={addEntry.isPending}
                className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
              >
                {addEntry.isPending ? "保存中…" : "加到置顶"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setFormError("");
                }}
                className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm"
              >
                取消
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="mt-3 inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-3.5 py-1.5 text-sm text-[var(--accent)]"
          >
            <Plus size={15} /> 自己加一条
          </button>
        )}
        {!showForm && formError && (
          <p role="alert" className="mt-2 text-sm text-red-500">
            {formError}
          </p>
        )}
      </div>
    </Section>
  );
}

const STATUS_STYLE: Record<Snapshot["projects"][number]["status"], string> = {
  进行中: "bg-[var(--good-bg)] text-[var(--good)]",
  等待中: "bg-[var(--warn-bg)] text-[var(--warn)]",
  已完成: "bg-[var(--surface-alt)] text-[var(--dim)]",
  已暂停: "bg-[var(--surface-alt)] text-[var(--dim)]",
};

function ProjectsSection({
  snapshot,
  pinProps,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
}) {
  const order = { 进行中: 0, 等待中: 1, 已暂停: 2, 已完成: 3 } as const;
  const projects = [...snapshot.projects].sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      Number(b.attention.trim() !== "") - Number(a.attention.trim() !== ""),
  );
  return (
    <Section
      id="sec-projects"
      icon={<Target size={18} />}
      title="项目与目标"
      hint="正在推进的事，黄字是等你拍板或要注意的。"
      aside={`${snapshot.projects.length} 个`}
    >
      <div className="space-y-2.5">
        {projects.map((p) => (
          <article
            key={p.slug}
            id={`item-project-${p.slug}`}
            className="scroll-mt-16 rounded-[var(--radius)] bg-[var(--surface)] p-4"
          >
            <div className="flex items-start gap-2">
              <h3 className="min-w-0 flex-1 text-base font-semibold">{p.title}</h3>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[p.status]}`}
              >
                {p.status}
              </span>
              <PinButton {...pinProps("project", p.slug, p.title)} />
            </div>
            {p.attention.trim() && (
              <p className="mt-1.5 flex items-start gap-1.5 text-sm text-[var(--warn)]">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" />
                {p.attention}
              </p>
            )}
            {p.detail && <p className="mt-1.5 text-sm text-[var(--dim)]">{p.detail}</p>}
          </article>
        ))}
        {projects.length === 0 && (
          <p className="rounded-[var(--radius)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
            暂无目标
          </p>
        )}
      </div>
    </Section>
  );
}

function TasksSection({
  snapshot,
  pinProps,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
}) {
  return (
    <Section
      id="sec-tasks"
      icon={<AlarmClock size={18} />}
      title="定时任务"
      hint="到点自动提醒或自动干活的安排，上次跑没跑成功写在每行下面。"
      aside={`另有 ${snapshot.systemTaskCount} 个系统任务未列出`}
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        {snapshot.tasks.length === 0 ? (
          <p className="text-sm text-[var(--dim)]">暂无你自己的提醒或定时任务</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {snapshot.tasks.map((t) => (
              <li
                key={t.id}
                id={`item-task-${t.id}`}
                className="flex scroll-mt-16 items-start gap-2 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {t.title}
                    {!t.enabled && <span className="ml-2 text-xs text-[var(--dim)]">已停用</span>}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {t.scheduleLabel}
                    {t.nextRun && (
                      <>
                        {" · 下次 "}
                        <span className="mono">{fmtDateTime(t.nextRun)}</span>
                      </>
                    )}
                  </p>
                  <p
                    className={`mt-0.5 text-xs ${
                      t.lastRunStatus === "failed"
                        ? "font-medium text-red-600 dark:text-red-400"
                        : "text-[var(--dim)]"
                    }`}
                  >
                    {t.lastRunStatus === "success"
                      ? `上次跑成功了${t.lastRunAt ? `（${fmtDateTime(t.lastRunAt)}）` : ""}`
                      : t.lastRunStatus === "failed"
                        ? `上次跑失败了${t.lastRunAt ? `（${fmtDateTime(t.lastRunAt)}）` : ""}${t.lastRunDetail ? ` — ${t.lastRunDetail}` : ""}`
                        : t.lastRunStatus === "never" ||
                            (t.scheduleLabel.includes("一次性") &&
                              t.nextRun &&
                              new Date(t.nextRun).getTime() > Date.now())
                          ? "还没到时间，没跑过"
                          : "上次跑没跑查不到，刷新后再看"}
                  </p>
                </div>
                <PinButton {...pinProps("task", t.id, t.title)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

function SpacesSection({
  snapshot,
  pinProps,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
}) {
  const now = Date.now();
  const healths = snapshot.spaces.map((sp) => spaceHealth(sp, now));
  const okCount = healths.filter((h) => h.level === "green").length;
  return (
    <Section
      id="sec-spaces"
      icon={<LayoutGrid size={18} />}
      title="我的空间"
      aside={
        snapshot.spaces.length
          ? `${snapshot.spaces.length} 个 · ${okCount} 个正常`
          : undefined
      }
      hint="绿灯是正常，黄灯是数据有点旧或还没查过，红灯是自动刷新失败了。"
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-1">
        {snapshot.spaces.length === 0 ? (
          <p className="py-3 text-sm text-[var(--dim)]">暂无空间</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {snapshot.spaces.map((sp, i) => {
              const h = healths[i] ?? spaceHealth(sp, now);
              return (
                <li
                  key={sp.slug}
                  id={`item-space-${sp.slug}`}
                  className="flex min-h-[68px] scroll-mt-16 items-center gap-2.5 py-2.5"
                >
                  <HealthDot level={h.level} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-sm font-semibold">{sp.name}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-xs font-medium ${
                          h.level === "red"
                            ? "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"
                            : h.level === "yellow"
                              ? "bg-[var(--warn-bg)] text-[var(--warn)]"
                              : "bg-[var(--good-bg)] text-[var(--good)]"
                        }`}
                      >
                        {h.label}
                      </span>
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--dim)]">
                      {h.detail}
                    </p>
                  </div>
                  <PinButton {...pinProps("space", sp.slug, sp.name)} />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}

// ---- 能力库 ----
// Eight use-categories × five origins. Snapshot items (skills, services,
// spaces) are classified here by name; registry entries from the server
// (GitHub installs, hand registrations, metadata overrides) merge over
// them by refKey or name, so each capability shows exactly once and a
// snapshot refresh never wipes registrations or status marks.

type CapabilityEntry = Dashboard["capabilityEntries"][number];
type CapabilityCategory = NonNullable<CapabilityEntry["category"]>;
type CapabilityOrigin = NonNullable<CapabilityEntry["origin"]>;
type CapabilityStatus = NonNullable<CapabilityEntry["status"]>;

const CAPABILITY_CATEGORIES: CapabilityCategory[] = [
  "视频与媒体",
  "文档与办公",
  "项目与运营",
  "生活服务",
  "财务",
  "健康",
  "沟通与社交",
  "系统与工具",
];
const CAPABILITY_ORIGINS: CapabilityOrigin[] = [
  "系统自带",
  "自定义技能",
  "GitHub外装",
  "已连接服务",
  "我们建的空间",
];
const CAPABILITY_STATUSES: CapabilityStatus[] = ["常用", "偶尔", "没用过", "待更新"];

// System skill name -> [Chinese display name, category].
const SKILL_META: Record<string, [string, CapabilityCategory]> = {
  "advertising-campaigns": ["广告投放", "项目与运营"],
  "business-finance": ["小生意财务", "财务"],
  "custom-connector-setup": ["自定义连接器", "系统与工具"],
  "customer-outreach": ["客户外联", "项目与运营"],
  "device-data": ["设备数据", "系统与工具"],
  documents: ["文档处理", "文档与办公"],
  "email-management": ["邮件管理", "文档与办公"],
  "event-tickets": ["活动票务", "生活服务"],
  "file-hosting": ["文件托管", "系统与工具"],
  "financial-planning": ["财务规划", "财务"],
  "fitness-tracking": ["运动健康追踪", "健康"],
  "flight-booking": ["机票预订", "生活服务"],
  "flight-tracking": ["航班追踪", "生活服务"],
  "food-ordering": ["外卖点餐", "生活服务"],
  forget: ["遗忘记忆", "系统与工具"],
  "form-design": ["表单设计", "文档与办公"],
  generate_podcast: ["播客制作", "视频与媒体"],
  goals: ["目标管理", "项目与运营"],
  groceries: ["买菜购物", "生活服务"],
  "health-review": ["健康档案", "健康"],
  "home-control": ["智能家居", "系统与工具"],
  "home-search": ["找房", "生活服务"],
  "hotel-booking": ["酒店预订", "生活服务"],
  "image-search": ["图片搜索", "视频与媒体"],
  "knowledge-organization": ["知识整理", "文档与办公"],
  "live-page-checks": ["实时页面核查", "生活服务"],
  marketplaces: ["二手交易", "生活服务"],
  "media-library": ["照片库", "视频与媒体"],
  "meeting-follow-up": ["会议跟进", "文档与办公"],
  messaging: ["代发消息", "沟通与社交"],
  "mortgage-comparison": ["房贷比较", "财务"],
  "muse-early-access": ["抢先体验", "系统与工具"],
  "muse-feedback": ["反馈提交", "系统与工具"],
  muse_db: ["内部数据查询", "系统与工具"],
  "music-discovery": ["音乐发现", "沟通与社交"],
  "place-discovery": ["找地点", "生活服务"],
  "proactive-work": ["主动跟进", "项目与运营"],
  "remember-products": ["记住商品", "生活服务"],
  "restaurant-reservations": ["餐厅订位", "生活服务"],
  scheduling: ["日程协调", "文档与办公"],
  "self-awareness": ["自我认知", "系统与工具"],
  "share-ideas": ["分享想法", "沟通与社交"],
  shopping: ["购物", "生活服务"],
  "smb-product-shots": ["商品图优化", "视频与媒体"],
  "social-content-performance": ["社交内容分析", "项目与运营"],
  "social-publishing": ["社交发布", "沟通与社交"],
  "spoken-audio": ["语音朗读", "视频与媒体"],
  "store-operations": ["店铺运营", "项目与运营"],
  "subscription-status": ["订阅状态", "财务"],
  "task-management": ["待办管理", "项目与运营"],
  "transcribe-recordings": ["录音转文字", "视频与媒体"],
  translation: ["翻译", "文档与办公"],
  "trip-planning": ["行程规划", "生活服务"],
  "trip-transport": ["旅行交通", "生活服务"],
  "wearables-comms": ["智能眼镜通讯", "沟通与社交"],
  "wide-research": ["深度调研", "文档与办公"],
  "workout-planning": ["健身计划", "健康"],
  "concat-video-editing": ["Concat 视频剪辑技能", "视频与媒体"],
  "muse-video-prompt-skill": ["长视频技能", "视频与媒体"],
  "ui-ux-pro-max": ["UI/UX 审美库", "系统与工具"],
};

const SERVICE_CATEGORY: Record<string, CapabilityCategory> = {
  "Canva 可画": "视频与媒体",
  Facebook: "沟通与社交",
  Instagram: "沟通与社交",
  Threads: "沟通与社交",
  GitHub: "系统与工具",
  "Gmail 邮件": "文档与办公",
  "Google 日历": "文档与办公",
};

const SPACE_CATEGORY: Record<string, CapabilityCategory> = {};

interface CapabilityItem {
  refKey: string;
  registryRefKey: string | null;
  standalone: boolean;
  name: string;
  subName: string | null;
  category: CapabilityCategory;
  origin: CapabilityOrigin;
  description: string;
  sourceUrl: string | null;
  installedAt: string | null;
  version: string | null;
  status: CapabilityStatus;
  // True when status is the registered estimate (no real usage record
  // yet); with records, status is derived from lastUsedAt/useCount.
  statusEstimated: boolean;
  note: string | null;
  disabled: boolean;
  categoryDisabled: boolean;
  connection: "connected" | "not_connected" | "unknown" | null;
  lastUsedAt: string | null;
  useCount: number;
  latestUpstreamAt: string | null;
  updateCheckedAt: string | null;
  updateStatus: CapabilityEntry["updateStatus"];
  disableExecutedAt: string | null;
  // Days since last use (or install, if never used) when >90 and not a
  // system built-in; null otherwise. Drives the 建议停用 health alert.
  staleDays: number | null;
  pin: { kind: PinKind; refKey: string; label: string } | null;
}

const CAPABILITY_DEFAULTS = {
  statusEstimated: true,
  lastUsedAt: null,
  useCount: 0,
  latestUpstreamAt: null,
  updateCheckedAt: null,
  updateStatus: null,
  disableExecutedAt: null,
  staleDays: null,
} as const;

function buildCapabilities(
  snapshot: Snapshot,
  entries: CapabilityEntry[],
  categoryStates: Dashboard["capabilityCategoryStates"],
): CapabilityItem[] {
  const disabledCategories = new Set(
    categoryStates.filter((s) => s.disabled).map((s) => s.category),
  );
  const items: CapabilityItem[] = [];
  for (const s of snapshot.skills) {
    const meta = SKILL_META[s.name];
    items.push({
      refKey: `skill:${s.name}`,
      registryRefKey: null,
      standalone: false,
      name: meta?.[0] ?? s.name,
      subName: meta && meta[0] !== s.name ? s.name : null,
      category: meta?.[1] ?? "系统与工具",
      origin: s.custom ? "自定义技能" : "系统自带",
      description: s.description,
      sourceUrl: null,
      installedAt: null,
      version: null,
      status: "没用过",
      note: null,
      disabled: false,
      categoryDisabled: false,
      connection: null,
      ...CAPABILITY_DEFAULTS,
      pin: { kind: "skill", refKey: s.name, label: meta?.[0] ?? s.name },
    });
  }
  for (const s of snapshot.services) {
    items.push({
      refKey: `service:${s.name}`,
      registryRefKey: null,
      standalone: false,
      name: s.name,
      subName: null,
      category: SERVICE_CATEGORY[s.name] ?? "系统与工具",
      origin: "已连接服务",
      description: s.note,
      sourceUrl: null,
      installedAt: null,
      version: null,
      status: "没用过",
      note: null,
      disabled: false,
      categoryDisabled: false,
      connection: s.status,
      ...CAPABILITY_DEFAULTS,
      pin: { kind: "service", refKey: s.name, label: s.name },
    });
  }
  for (const s of snapshot.spaces) {
    items.push({
      refKey: `space:${s.slug}`,
      registryRefKey: null,
      standalone: false,
      name: s.name,
      subName: s.slug,
      category: SPACE_CATEGORY[s.slug] ?? "系统与工具",
      origin: "我们建的空间",
      description: "",
      sourceUrl: null,
      installedAt: null,
      version: null,
      status: "没用过",
      note: null,
      disabled: false,
      categoryDisabled: false,
      connection: null,
      ...CAPABILITY_DEFAULTS,
      pin: { kind: "space", refKey: s.slug, label: s.name },
    });
  }

  const byRefKey = new Map(items.map((i) => [i.refKey, i]));
  const byName = new Map<string, CapabilityItem>();
  for (const item of items) {
    if (!byName.has(item.name)) byName.set(item.name, item);
    if (item.subName && !byName.has(item.subName)) byName.set(item.subName, item);
  }

  for (const entry of entries) {
    const target =
      byRefKey.get(entry.refKey) ??
      (entry.name ? byName.get(entry.name) : undefined) ??
      // Registrations named like "muse-video-prompt-skill 长视频技能"
      // still merge into the skill item whose slug they contain.
      (entry.name
        ? items.find((i) => i.subName && entry.name?.includes(i.subName))
        : undefined);
    if (target) {
      target.registryRefKey = entry.refKey;
      if (entry.name) target.name = entry.name;
      if (entry.category) target.category = entry.category;
      if (entry.origin) target.origin = entry.origin;
      if (entry.description) target.description = entry.description;
      if (entry.sourceUrl) target.sourceUrl = entry.sourceUrl;
      if (entry.installedAt) target.installedAt = entry.installedAt;
      if (entry.version) target.version = entry.version;
      if (entry.status) target.status = entry.status;
      if (entry.note) target.note = entry.note;
      if (entry.disabled != null) target.disabled = entry.disabled;
      target.lastUsedAt = entry.lastUsedAt;
      target.useCount = entry.useCount;
      target.latestUpstreamAt = entry.latestUpstreamAt;
      target.updateCheckedAt = entry.updateCheckedAt;
      target.updateStatus = entry.updateStatus;
      target.disableExecutedAt = entry.disableExecutedAt;
    } else if (entry.name && entry.category && entry.origin) {
      const text = `${entry.description ?? ""} ${entry.note ?? ""}`;
      items.push({
        refKey: entry.refKey,
        registryRefKey: entry.refKey,
        standalone: true,
        name: entry.name,
        subName: null,
        category: entry.category,
        origin: entry.origin,
        description: entry.description ?? "",
        sourceUrl: entry.sourceUrl,
        installedAt: entry.installedAt,
        version: entry.version,
        status: entry.status ?? "没用过",
        statusEstimated: true,
        note: entry.note,
        disabled: entry.disabled ?? false,
        categoryDisabled: false,
        connection:
          entry.origin === "已连接服务"
            ? text.includes("未连接") || text.includes("尚未连接")
              ? "not_connected"
              : "connected"
            : null,
        lastUsedAt: entry.lastUsedAt,
        useCount: entry.useCount,
        latestUpstreamAt: entry.latestUpstreamAt,
        updateCheckedAt: entry.updateCheckedAt,
        updateStatus: entry.updateStatus,
        disableExecutedAt: entry.disableExecutedAt,
        staleDays: null,
        pin: null,
      });
    }
  }
  const now = Date.now();
  for (const item of items) {
    item.categoryDisabled = disabledCategories.has(item.category);
    // Status from real usage records when they exist; otherwise keep the
    // registered estimate and mark it as such on the card.
    const usedDays = daysSince(item.lastUsedAt, now);
    if (item.useCount > 0 && usedDays !== null) {
      item.statusEstimated = false;
      item.status =
        usedDays > 90
          ? "没用过"
          : item.useCount >= 5 && usedDays <= 30
            ? "常用"
            : "偶尔";
    }
    if (item.origin !== "系统自带") {
      const idleDays = usedDays ?? daysSince(item.installedAt, now);
      if (idleDays !== null && idleDays > 90) item.staleDays = idleDays;
    }
  }
  return items;
}

const ORIGIN_ORDER: Record<CapabilityOrigin, number> = {
  GitHub外装: 0,
  自定义技能: 1,
  已连接服务: 2,
  我们建的空间: 3,
  系统自带: 4,
};
const STATUS_ORDER: Record<CapabilityStatus, number> = {
  常用: 0,
  偶尔: 1,
  待更新: 2,
  没用过: 3,
};
const STATUS_STYLE_CAP: Record<CapabilityStatus, string> = {
  常用: "bg-[var(--good-bg)] text-[var(--good)]",
  偶尔: "bg-[var(--surface-alt)] text-[var(--accent)]",
  没用过: "bg-[var(--surface-alt)] text-[var(--dim)]",
  待更新: "bg-[var(--warn-bg)] text-[var(--warn)]",
};

function EnableSwitch({
  enabled,
  label,
  onToggle,
}: {
  enabled: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
        enabled ? "bg-[var(--accent)]" : "bg-[var(--border)]"
      }`}
      style={{ minHeight: "1.5rem" }}
    >
      <span
        aria-hidden
        className="absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all"
        style={{ left: enabled ? "1.375rem" : "0.125rem" }}
      />
    </button>
  );
}

// Honest wording for what the switch actually does per origin, including
// the pending → executed linkage for custom skills / GitHub installs.
function disabledHint(item: CapabilityItem): string {
  switch (item.origin) {
    case "系统自带":
      return "软开关：小弟不再主动使用它，相关请求会先提醒你已停用；系统技能本身卸载不了。";
    case "自定义技能":
      return item.disableExecutedAt
        ? `已停用 · 小弟已真正移走（${fmtDay(item.disableExecutedAt)}回写）`
        : "已停用，待小弟在聊天中真正移走（移出 custom-skills 后回写完成）";
    case "GitHub外装":
      return item.disableExecutedAt
        ? `已停用 · 小弟已真正停服务（${fmtDay(item.disableExecutedAt)}回写）`
        : "已停用，待小弟在聊天中真正停服务（停掉后回写完成）";
    case "已连接服务":
      return "卡片开关只是标记；真正断开请到 Muse 设置的已连接服务里操作。";
    case "我们建的空间":
      return "已标记停用；空间本身还在，需要删除在聊天里跟小弟说。";
  }
}

function CapabilitySection({
  capabilities,
  showSystem,
  pinProps,
  onChanged,
}: {
  capabilities: CapabilityItem[];
  showSystem: boolean;
  pinProps: PinPropsFn;
  onChanged: () => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CapabilityCategory | "全部">("全部");
  const [origin, setOrigin] = useState<CapabilityOrigin | "全部">("全部");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [toggleError, setToggleError] = useState("");
  const [checkMessage, setCheckMessage] = useState("");
  const [staleOnly, setStaleOnly] = useState(false);

  const toggleItem = useMutation({
    mutationFn: (args: { refKey: string; disabled: boolean }) =>
      api.setCapabilityDisabled(args),
    onSuccess: () => setToggleError(""),
    onError: (error) => setToggleError(error.message),
    onSettled: onChanged,
  });
  const toggleCategory = useMutation({
    mutationFn: (args: { category: CapabilityCategory; disabled: boolean }) =>
      api.setCategoryDisabled(args),
    onSuccess: () => setToggleError(""),
    onError: (error) => setToggleError(error.message),
    onSettled: onChanged,
  });
  const toggleShowSystem = useMutation({
    mutationFn: (show: boolean) => api.setShowSystemCapabilities({ showSystem: show }),
    onSuccess: () => setToggleError(""),
    onError: (error) => setToggleError(error.message),
    onSettled: onChanged,
  });
  const checkOne = useMutation({
    mutationFn: (refKey: string) => api.checkCapabilityUpdate({ refKey }),
    onSuccess: (result) => {
      setToggleError("");
      setCheckMessage(`${result.name}：${result.message}`);
    },
    onError: (error) => setToggleError(error.message),
    onSettled: onChanged,
  });
  const checkAll = useMutation({
    mutationFn: () => api.checkAllCapabilityUpdates({}),
    onSuccess: (result) => {
      setToggleError("");
      setCheckMessage(
        `查了 ${result.checked} 个外装：${
          result.updateAvailable.length > 0
            ? `${result.updateAvailable.join("、")} 有新版本`
            : "都没有新版本"
        }${result.failed.length > 0 ? `；${result.failed.join("、")} 无法检查` : ""}。只提示，不会自动更新。`,
      );
    },
    onError: (error) => setToggleError(error.message),
    onSettled: onChanged,
  });
  const checkableCount = capabilities.filter(
    (c) => c.origin === "GitHub外装" && c.sourceUrl,
  ).length;

  // System-built-in items (57) are hidden by default; the choice is
  // persisted server-side. Counts and search follow the visible scope.
  const systemCount = capabilities.filter((c) => c.origin === "系统自带").length;
  const visible = useMemo(
    () => (showSystem ? capabilities : capabilities.filter((c) => c.origin !== "系统自带")),
    [capabilities, showSystem],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visible
      .filter(
        (c) => !staleOnly || c.staleDays !== null || c.useCount === 0,
      )
      .filter((c) => category === "全部" || c.category === category)
      .filter((c) => origin === "全部" || c.origin === origin)
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          (c.subName ?? "").toLowerCase().includes(q) ||
          c.description.includes(q) ||
          (c.note ?? "").includes(q) ||
          c.category.includes(q) ||
          c.origin.includes(q),
      )
      .sort(
        (a, b) =>
          ORIGIN_ORDER[a.origin] - ORIGIN_ORDER[b.origin] ||
          STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
          a.name.localeCompare(b.name, "zh-CN"),
      );
  }, [visible, query, category, origin, staleOnly]);

  const countBy = (
    source: CapabilityItem[],
    pick: (c: CapabilityItem) => string,
  ) => {
    const map = new Map<string, number>();
    for (const c of source) map.set(pick(c), (map.get(pick(c)) ?? 0) + 1);
    return map;
  };
  // Category counts follow the visible scope; origin counts keep the
  // system total visible on its chip so the hidden amount is clear.
  const categoryCounts = countBy(visible, (c) => c.category);
  const originCounts = countBy(capabilities, (c) => c.origin);
  const externalCount = originCounts.get("GitHub外装") ?? 0;

  const chipClass = (active: boolean) =>
    `rounded-full px-2.5 py-1 text-xs font-medium ${
      active
        ? "bg-[var(--accent)] text-[var(--on-accent)]"
        : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
    }`;

  return (
    <Section
      id="sec-capabilities"
      icon={<Blocks size={18} />}
      title="能力库"
      hint="小弟会用的本事和工具都在这，用过几次、多久没用写在每行。"
      aside={
        showSystem
          ? `共 ${capabilities.length} 项 · GitHub 外装 ${externalCount} 项`
          : `显示 ${visible.length} 项 · 已隐藏 ${systemCount} 项系统自带`
      }
    >
      <div className="mb-2.5 flex items-center gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">显示系统自带</p>
          <p className="text-xs text-[var(--dim)]">
            {showSystem
              ? `正在显示全部 ${capabilities.length} 项，含 ${systemCount} 项系统自带`
              : `已隐藏 ${systemCount} 项系统自带，只看自定义、外装、已连接服务和空间`}
          </p>
        </div>
        <EnableSwitch
          enabled={showSystem}
          label={showSystem ? "隐藏系统自带" : "显示系统自带"}
          onToggle={() => {
            if (showSystem && origin === "系统自带") setOrigin("全部");
            toggleShowSystem.mutate(!showSystem);
          }}
        />
      </div>
      {(() => {
        const used = visible.filter((c) => c.useCount > 0);
        const stale = visible.filter((c) => c.staleDays !== null && !c.disabled);
        const noRecord = visible.filter((c) => c.useCount === 0);
        return (
          <div className="mb-2.5 flex min-h-[64px] flex-wrap items-center gap-x-4 gap-y-1 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-2.5 text-sm">
            <span>
              用过 <strong className="mono">{used.length}</strong> 项
            </span>
            <span className={stale.length ? "font-medium text-[var(--warn)]" : ""}>
              超过 90 天没用 <strong className="mono">{stale.length}</strong> 项
            </span>
            <span className="text-[var(--dim)]">
              还没有使用记录 <strong className="mono">{noRecord.length}</strong> 项
            </span>
            <button
              type="button"
              aria-pressed={staleOnly}
              onClick={() => setStaleOnly((v) => !v)}
              className={`ml-auto rounded-full px-3 py-1 text-xs font-medium ${
                staleOnly
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border border-[var(--border)] text-[var(--accent)]"
              }`}
            >
              {staleOnly ? "看全部" : "只看久未用/没记录"}
            </button>
            <span className="w-full text-xs text-[var(--dim)]">
              没记录不等于没用过——小弟用的时候会记一笔，记上了这里就准了。久未用的可以考虑停用，别让能力库越堆越多。
            </span>
          </div>
        );
      })()}
      <details className="mb-2.5 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-2.5">
        <summary className="cursor-pointer text-sm font-medium">
          开关和状态怎么算？点开看
        </summary>
        <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
          每项和每整类都能用开关停用。系统自带的开关是「软开关」：小弟不再主动用它，你开口要用到时会先提醒你已停用，它本身卸载不了。自定义技能和外装工具关掉后，卡片会标「待小弟真正移走/停服务」，小弟在聊天里执行完会回写。已连接服务真正断开要去设置里操作。状态有真实使用记录时按记录算（用过几次、最近哪天），没记录时标「估算」。外装工具可以检查有没有新版本，只提示，绝不自动更新。
        </p>
      </details>
      {toggleError && (
        <p role="alert" className="mb-2.5 text-sm text-red-500">
          没保存成功：{toggleError}
        </p>
      )}
      {checkMessage && (
        <p role="status" className="mb-2.5 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-2.5 text-sm">
          {checkMessage}
        </p>
      )}
      <label className="mb-2.5 flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1">
        <Search size={16} className="shrink-0 text-[var(--dim)]" />
        <input
          aria-label="搜索能力库"
          placeholder="搜能力，比如：视频、微信、购物"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full bg-transparent text-sm outline-none"
        />
      </label>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="按用途分类筛选">
        <button
          type="button"
          aria-pressed={category === "全部"}
          onClick={() => setCategory("全部")}
          className={chipClass(category === "全部")}
        >
          全部 {visible.length}
        </button>
        {CAPABILITY_CATEGORIES.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={category === c}
            onClick={() => setCategory(category === c ? "全部" : c)}
            className={chipClass(category === c)}
          >
            {c} {categoryCounts.get(c) ?? 0}
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="按来历筛选">
        <button
          type="button"
          aria-pressed={origin === "全部"}
          onClick={() => setOrigin("全部")}
          className={chipClass(origin === "全部")}
        >
          全部来历
        </button>
        {CAPABILITY_ORIGINS.map((o) => (
          <button
            key={o}
            type="button"
            aria-pressed={origin === o}
            onClick={() => {
              if (o === "系统自带" && origin !== o && !showSystem) {
                toggleShowSystem.mutate(true);
              }
              setOrigin(origin === o ? "全部" : o);
            }}
            className={chipClass(origin === o)}
          >
            {o} {originCounts.get(o) ?? 0}
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            setShowAdd((v) => !v);
            setEditingKey(null);
          }}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm text-[var(--accent)]"
        >
          <Plus size={15} /> 登记新能力
        </button>
        {checkableCount > 0 && (
          <button
            type="button"
            onClick={() => checkAll.mutate()}
            disabled={checkAll.isPending}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm text-[var(--accent)] disabled:opacity-50"
          >
            <RefreshCw size={15} className={checkAll.isPending ? "animate-spin" : ""} />
            {checkAll.isPending ? "检查中…" : `检查全部外装更新（${checkableCount}）`}
          </button>
        )}
      </div>
      {showAdd && (
        <CapabilityForm
          initial={null}
          onDone={() => setShowAdd(false)}
          onChanged={onChanged}
        />
      )}

      {filtered.length === 0 ? (
        <div className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
          <p>
            这个筛选下没有能力。
            {!showSystem && `（另有 ${systemCount} 项系统自带已隐藏，不在搜索范围内）`}
          </p>
          <div className="mt-2 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setCategory("全部");
                setOrigin("全部");
                setStaleOnly(false);
              }}
              className="text-[var(--accent)]"
            >
              重置筛选
            </button>
            {!showSystem && (
              <button
                type="button"
                onClick={() => toggleShowSystem.mutate(true)}
                className="text-[var(--accent)]"
              >
                显示系统自带再搜
              </button>
            )}
          </div>
        </div>
      ) : (
        CAPABILITY_CATEGORIES.filter(
          (c) => category === "全部" || category === c,
        ).map((c) => {
          const group = filtered.filter((i) => i.category === c);
          if (group.length === 0) return null;
          return (
            <div key={c} className="mt-4">
              <div className="mb-1.5 flex items-center gap-2">
                <h3 className="text-sm font-semibold">
                  {c}
                  <span className="ml-2 text-xs font-normal text-[var(--dim)]">
                    {group.length} 项
                    {group[0]?.categoryDisabled ? " · 整类已停用" : ""}
                  </span>
                </h3>
                <span className="ml-auto text-xs text-[var(--dim)]">整类</span>
                <EnableSwitch
                  enabled={!group[0]?.categoryDisabled}
                  label={
                    group[0]?.categoryDisabled
                      ? `启用整类${c}`
                      : `停用整类${c}`
                  }
                  onToggle={() =>
                    toggleCategory.mutate({
                      category: c,
                      disabled: !group[0]?.categoryDisabled,
                    })
                  }
                />
              </div>
              <div className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-1">
                <ul className="divide-y divide-[var(--border)]">
                  {group.map((item) => (
                    <li
                      key={item.refKey}
                      id={
                        item.pin?.kind === "skill"
                          ? `item-skill-${item.pin.refKey}`
                          : `item-cap-${item.refKey}`
                      }
                      className="scroll-mt-16 py-2.5"
                    >
                      <div className="flex items-start gap-1.5">
                        <div
                          className={`min-w-0 flex-1 ${
                            item.disabled || item.categoryDisabled
                              ? "opacity-50"
                              : item.status === "没用过"
                                ? "opacity-60"
                                : ""
                          }`}
                        >
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="text-sm font-semibold">{item.name}</span>
                            {item.subName && (
                              <span className="mono text-xs text-[var(--dim)]">
                                {item.subName}
                              </span>
                            )}
                            <span
                              className={`rounded px-1.5 py-0.5 text-xs ${
                                item.origin === "系统自带"
                                  ? "bg-[var(--surface-alt)] text-[var(--dim)]"
                                  : "bg-[var(--surface-alt)] font-medium text-[var(--accent)]"
                              }`}
                            >
                              {item.origin}
                            </span>
                            <span
                              className={`rounded-full px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLE_CAP[item.status]}`}
                            >
                              {item.status}
                              {item.statusEstimated ? " · 估算" : ""}
                            </span>
                            {item.updateStatus === "update_available" && (
                              <span className="rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--warn)]">
                                可更新 · 最新 {fmtDay(item.latestUpstreamAt)}
                              </span>
                            )}
                            {item.staleDays !== null && !item.disabled && (
                              <span className="rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--warn)]">
                                {item.staleDays} 天没用了
                              </span>
                            )}
                            {item.useCount === 0 && item.staleDays === null && (
                              <span className="rounded-full border border-[var(--border)] px-1.5 py-0.5 text-xs text-[var(--dim)]">
                                还没有使用记录
                              </span>
                            )}
                            {item.useCount > 0 && item.staleDays === null && (
                              <span className="rounded-full bg-[var(--good-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--good)]">
                                用过 {item.useCount} 次
                              </span>
                            )}
                            {item.connection && (
                              <span className="text-xs text-[var(--dim)]">
                                {item.connection === "connected"
                                  ? "● 已连接"
                                  : item.connection === "unknown"
                                    ? "◐ 状态未知"
                                    : "○ 未连接"}
                              </span>
                            )}
                            {(item.disabled || item.categoryDisabled) && (
                              <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
                                {item.disabled ? "已停用" : "已停用 · 整类"}
                              </span>
                            )}
                          </p>
                          {item.description && (
                            <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--dim)]">
                              {item.description}
                            </p>
                          )}
                          {(item.installedAt || item.version || item.sourceUrl) && (
                            <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--dim)]">
                              {item.installedAt && (
                                <span>
                                  {item.origin === "已连接服务" ? "连接" : "安装"}{" "}
                                  <span className="mono">{item.installedAt}</span>
                                </span>
                              )}
                              {item.version && <span className="mono">{item.version}</span>}
                              {item.sourceUrl && (
                                <a
                                  href={item.sourceUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)]"
                                >
                                  来源 <ExternalLink size={12} />
                                </a>
                              )}
                            </p>
                          )}
                          <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--dim)]">
                            <span>
                              {item.useCount > 0
                                ? `最近一次用是 ${fmtDay(item.lastUsedAt)}，一共用过 ${item.useCount} 次`
                                : "还没有使用记录，用一次就会记上"}
                            </span>
                            {item.origin === "GitHub外装" && item.sourceUrl && (
                              <>
                                <span>
                                  {item.updateStatus === "update_available"
                                    ? `有新版本（最新提交 ${fmtDay(item.latestUpstreamAt)}）`
                                    : item.updateStatus === "up_to_date"
                                      ? `已是最新（最新提交 ${fmtDay(item.latestUpstreamAt)}）`
                                      : item.updateStatus === "check_failed"
                                        ? "上次无法检查更新"
                                        : item.updateStatus === "unknown"
                                          ? `最新提交 ${fmtDay(item.latestUpstreamAt)}，无安装日期无法对比`
                                          : "还没检查过更新"}
                                  {item.updateCheckedAt
                                    ? ` · ${fmtDay(item.updateCheckedAt)}查`
                                    : ""}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`检查${item.name}的更新`}
                                  onClick={() =>
                                    checkOne.mutate(item.registryRefKey ?? item.refKey)
                                  }
                                  disabled={checkOne.isPending}
                                  className="font-medium text-[var(--accent)] disabled:opacity-50"
                                  style={{ minHeight: "1.25rem" }}
                                >
                                  检查更新
                                </button>
                              </>
                            )}
                          </p>
                          {item.note && (
                            <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--dim)]">{item.note}</p>
                          )}
                          {(item.disabled || item.categoryDisabled) && (
                            <p className="mt-0.5 text-xs text-[var(--warn)]">
                              {disabledHint(item)}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <div className="flex items-center">
                            {item.pin && (
                              <PinButton
                                {...pinProps(item.pin.kind, item.pin.refKey, item.pin.label)}
                              />
                            )}
                            <button
                              type="button"
                              aria-label={`编辑${item.name}`}
                              aria-expanded={editingKey === item.refKey}
                              onClick={() => {
                                setEditingKey(editingKey === item.refKey ? null : item.refKey);
                                setShowAdd(false);
                              }}
                              className="shrink-0 rounded-full p-2 text-[var(--dim)]"
                            >
                              <Pencil size={16} />
                            </button>
                          </div>
                          <EnableSwitch
                            enabled={!item.disabled}
                            label={item.disabled ? `启用${item.name}` : `停用${item.name}`}
                            onToggle={() =>
                              toggleItem.mutate({
                                refKey: item.registryRefKey ?? item.refKey,
                                disabled: !item.disabled,
                              })
                            }
                          />
                        </div>
                      </div>
                      {editingKey === item.refKey && (
                        <CapabilityForm
                          initial={item}
                          onDone={() => setEditingKey(null)}
                          onChanged={onChanged}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          );
        })
      )}
    </Section>
  );
}

function CapabilityForm({
  initial,
  onDone,
  onChanged,
}: {
  initial: CapabilityItem | null;
  onDone: () => void;
  onChanged: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [category, setCategory] = useState<CapabilityCategory>(
    initial?.category ?? "系统与工具",
  );
  const [origin, setOrigin] = useState<CapabilityOrigin>(
    initial?.origin ?? "GitHub外装",
  );
  const [status, setStatus] = useState<CapabilityStatus>(initial?.status ?? "偶尔");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [sourceUrl, setSourceUrl] = useState(initial?.sourceUrl ?? "");
  const [installedAt, setInstalledAt] = useState(initial?.installedAt ?? "");
  const [version, setVersion] = useState(initial?.version ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [formError, setFormError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = useMutation({
    mutationFn: () =>
      api.upsertCapability({
        refKey: initial ? (initial.registryRefKey ?? initial.refKey) : "",
        fields: {
          name: name.trim(),
          category,
          origin,
          description: description.trim(),
          sourceUrl: sourceUrl.trim(),
          installedAt,
          version: version.trim(),
          status,
          note: note.trim(),
        },
      }),
    onSuccess: () => {
      onChanged();
      onDone();
    },
    onError: (error) => setFormError(error.message),
  });
  const remove = useMutation({
    mutationFn: () =>
      api.deleteCapability({ refKey: initial?.registryRefKey ?? "" }),
    onSuccess: () => {
      onChanged();
      onDone();
    },
    onError: (error) => setFormError(error.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setFormError("先填个名称");
      return;
    }
    save.mutate();
  };

  const inputClass =
    "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm";
  const labelClass = "mb-1 block text-xs text-[var(--dim)]";

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-2.5 rounded-[var(--radius)] bg-[var(--surface)] p-4"
      aria-label={initial ? `编辑${initial.name}` : "登记新能力"}
    >
      <p className="text-sm font-semibold">
        {initial ? `编辑「${initial.name}」` : "登记新能力"}
      </p>
      <div>
        <label htmlFor="cap-name" className={labelClass}>
          名称
        </label>
        <input
          id="cap-name"
          {...FIELDS.upsertCapability.fields.name}
          aria-label="能力名称"
          placeholder="比如：Concat 视频编辑器"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div>
          <label htmlFor="cap-category" className={labelClass}>
            用途分类
          </label>
          <select
            id="cap-category"
            aria-label="用途分类"
            value={category}
            onChange={(e) => setCategory(e.target.value as CapabilityCategory)}
            className={inputClass}
          >
            {CAPABILITY_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="cap-origin" className={labelClass}>
            来历
          </label>
          <select
            id="cap-origin"
            aria-label="来历"
            value={origin}
            onChange={(e) => setOrigin(e.target.value as CapabilityOrigin)}
            className={inputClass}
          >
            {CAPABILITY_ORIGINS.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="cap-status" className={labelClass}>
            状态
          </label>
          <select
            id="cap-status"
            aria-label="状态"
            value={status}
            onChange={(e) => setStatus(e.target.value as CapabilityStatus)}
            className={inputClass}
          >
            {CAPABILITY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="cap-desc" className={labelClass}>
          一句话用途
        </label>
        <input
          id="cap-desc"
          {...FIELDS.upsertCapability.fields.description}
          aria-label="一句话用途"
          placeholder="它是干什么的"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor="cap-date" className={labelClass}>
            安装/连接日期
          </label>
          <input
            id="cap-date"
            {...FIELDS.upsertCapability.fields.installedAt}
            type="date"
            aria-label="安装或连接日期"
            value={installedAt}
            onChange={(e) => setInstalledAt(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="cap-version" className={labelClass}>
            版本
          </label>
          <input
            id="cap-version"
            {...FIELDS.upsertCapability.fields.version}
            aria-label="版本"
            placeholder="比如 v0.2.13"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            className={inputClass}
          />
        </div>
      </div>
      <div>
        <label htmlFor="cap-source" className={labelClass}>
          来源链接
        </label>
        <input
          id="cap-source"
          {...FIELDS.upsertCapability.fields.sourceUrl}
          aria-label="来源链接"
          placeholder="https://github.com/…（可不填）"
          value={sourceUrl}
          onChange={(e) => setSourceUrl(e.target.value)}
          className={inputClass}
        />
      </div>
      <div>
        <label htmlFor="cap-note" className={labelClass}>
          备注
        </label>
        <input
          id="cap-note"
          {...FIELDS.upsertCapability.fields.note}
          aria-label="备注"
          placeholder="限制、装在哪、注意事项（可不填）"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className={inputClass}
        />
      </div>
      {formError && (
        <p role="alert" className="text-sm text-red-500">
          {formError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={save.isPending}
          className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
        >
          {save.isPending ? "保存中…" : initial ? "保存" : "登记"}
        </button>
        <button
          type="button"
          onClick={onDone}
          className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm"
        >
          取消
        </button>
        {initial?.registryRefKey &&
          (confirmDelete ? (
            <>
              <button
                type="button"
                onClick={() => remove.mutate()}
                disabled={remove.isPending}
                className="rounded-full bg-red-600 px-3.5 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {initial.standalone ? "确认删除登记" : "确认恢复默认"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-full border border-[var(--border)] px-3.5 py-1.5 text-sm"
              >
                再想想
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="ml-auto inline-flex items-center gap-1 text-sm text-red-500"
            >
              <Trash2 size={15} />
              {initial.standalone ? "删除登记" : "恢复默认"}
            </button>
          ))}
      </div>
    </form>
  );
}

function DirsSection({
  snapshot,
  pinProps,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const max = Math.max(1, ...snapshot.dirs.map((d) => d.bytes));
  return (
    <Section
      id="sec-dirs"
      icon={<FolderOpen size={18} />}
      title="工作区文件"
      hint="小弟电脑里各文件夹占多大，点一行看里面最大的文件。"
      
      aside={`${fmtBytes(snapshot.workspaceTotalBytes)} · ${snapshot.workspaceFileCount.toLocaleString("zh-CN")} 个文件（不含 node_modules 等缓存）`}
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <ul className="divide-y divide-[var(--border)]">
          {snapshot.dirs.map((d) => {
            const open = expanded === d.name;
            return (
              <li key={d.name} id={`item-dir-${d.name}`} className="scroll-mt-16 py-2.5">
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-label={`${open ? "收起" : "展开"}目录 ${d.name} 的大文件`}
                    onClick={() => setExpanded(open ? null : d.name)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="flex items-baseline gap-2">
                      <span className="mono text-sm font-semibold">{d.name}</span>
                      <span className="mono text-sm text-[var(--accent)]">
                        {fmtBytes(d.bytes)}
                      </span>
                      <span className="text-xs text-[var(--dim)]">
                        {d.fileCount.toLocaleString("zh-CN")} 个文件
                      </span>
                      <ChevronDown
                        size={15}
                        className={`ml-auto shrink-0 text-[var(--dim)] ${open ? "rotate-180" : ""}`}
                      />
                    </span>
                    {d.description && (
                      <span className="mt-0.5 block text-xs text-[var(--dim)]">
                        {d.description}
                      </span>
                    )}
                    <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                      <span
                        className="block h-full rounded-full bg-[var(--accent)]"
                        style={{ width: `${Math.max(1, (d.bytes / max) * 100)}%` }}
                      />
                    </span>
                  </button>
                  <PinButton {...pinProps("dir", d.name, d.name)} />
                </div>
                {open && (
                  <ul className="mt-2 space-y-1 pl-1">
                    {d.largestFiles.length === 0 && (
                      <li className="text-xs text-[var(--dim)]">这个目录里没什么文件</li>
                    )}
                    {d.largestFiles.map((f) => (
                      <li
                        key={f.name}
                        className="flex items-baseline justify-between gap-3 text-xs"
                      >
                        <span className="mono min-w-0 break-all text-[var(--dim)]">{f.name}</span>
                        <span className="mono shrink-0">{fmtBytes(f.bytes)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
        {snapshot.dirs.length === 0 && (
          <p className="text-sm text-[var(--dim)]">暂无目录数据</p>
        )}
      </div>
    </Section>
  );
}

function ServicesSection({
  snapshot,
  pinProps,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
}) {
  return (
    <Section id="sec-services" icon={<Plug size={18} />} title="已连接服务" hint="绿点是连着能用，灰点是没连，黄点是这次没查清。">
      <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <ul className="divide-y divide-[var(--border)]">
          {snapshot.services.map((s) => (
            <li
              key={s.name}
              id={`item-service-${s.name}`}
              className="flex scroll-mt-16 items-start gap-2 py-2.5"
            >
              <span
                aria-hidden
                className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    s.status === "connected"
                      ? "var(--good)"
                      : s.status === "unknown"
                        ? "var(--warn)"
                        : "var(--dim)",
                  opacity: s.status === "not_connected" ? 0.45 : 1,
                }}
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {s.name}
                  <span className="ml-2 text-xs text-[var(--dim)]">
                    {s.status === "connected"
                      ? "已连接"
                      : s.status === "unknown"
                        ? "状态未知"
                        : "未连接"}
                  </span>
                </p>
                {s.note && <p className="mt-0.5 text-xs text-[var(--dim)]">{s.note}</p>}
              </div>
              <PinButton {...pinProps("service", s.name, s.name)} />
            </li>
          ))}
        </ul>
        {snapshot.services.length === 0 && (
          <p className="text-sm text-[var(--dim)]">暂无服务数据</p>
        )}
      </div>
    </Section>
  );
}

function MemorySection({ snapshot }: { snapshot: Snapshot }) {
  const m = snapshot.memory;
  const stats: Array<[string, string]> = [
    [String(m.longTermEntries), "长期记忆条目"],
    [String(m.dailyNoteCount), "每日记录篇数"],
    [m.latestDailyDate ?? "—", "最近一篇记录"],
    [`${m.peopleCount} 人 · ${m.groupsCount} 组`, "人物与群组档案"],
  ];
  return (
    <Section
      id="sec-memory"
      icon={<Brain size={18} />}
      title="记忆概览"
      hint="小弟记住了多少事，只看数量，不在这里铺正文。"
      
      aside={m.lastUpdated ? `长期记忆更新于 ${fmtDateTime(m.lastUpdated)}` : undefined}
    >
      <div className="grid grid-cols-2 gap-2.5">
        {stats.map(([value, label]) => (
          <div key={label} className="flex h-[92px] flex-col rounded-[var(--radius)] bg-[var(--surface)] p-4">
            <p className="mono truncate text-2xl font-semibold text-[var(--accent)]">{value}</p>
            <p className="mt-1 text-sm text-[var(--dim)]">{label}</p>
          </div>
        ))}
      </div>
    </Section>
  );
}
