import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshStatusLine, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
  AlarmClock,
  Blocks,
  Brain,
  ChevronDown,
  CircleCheck,
  Download,
  ExternalLink,
  FolderOpen,
  Gauge,
  LayoutGrid,
  Monitor,
  Moon,
  Pencil,
  Pin,
  PinOff,
  SlidersHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sun,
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
type CapabilityUpdateRequest = Dashboard["capabilityUpdateRequests"][number];

// Only http(s) links ever render as anchors, whatever ended up stored.
function safeHref(url: string | null): string | null {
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

function fmtBytes(bytes: number): string {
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

// 页签/主题记忆：存本机 localStorage，存储不可用时只在本次会话生效，
// 绝不因为存不进去就报错或白屏。
const TAB_KEY = "muse-yi-biao-pan-tab";
const THEME_KEY = "muse-yi-biao-pan-theme";
const DUP_IGNORE_KEY = "muse-yi-biao-pan-dup-ignore";

function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string) {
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
const CAP_OPEN_CATS_KEY = "muse-yi-biao-pan-cap-open-cats";
const CAP_OPEN_ITEM_KEY = "muse-yi-biao-pan-cap-open-item";
const SCROLL_KEY = "muse-yi-biao-pan-scroll";
function sessionGet(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function sessionSet(key: string, value: string) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // 存储不可用时仅本次会话生效
  }
}

type ThemePref = "system" | "light" | "dark";

function initialTheme(): ThemePref {
  const saved = storageGet(THEME_KEY);
  return saved === "light" || saved === "dark" ? saved : "system";
}

function initialTab(): TabKey {
  const saved = storageGet(TAB_KEY);
  return saved === "projects" || saved === "capability" || saved === "files"
    ? saved
    : "now";
}

export function App() {
  // Minute tick so quota countdowns and data-age alerts stay truthful
  // while the page sits open (nothing else re-renders it when idle).
  const [, setMinuteTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setMinuteTick((v) => v + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const queryClient = useQueryClient();
  const dashboard = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
    refetchInterval: (query) =>
      query.state.data?.status.running ||
      Object.values(query.state.data?.sectionStatuses ?? {}).some((st) => st.running)
        ? 5000
        : false,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["dashboard"] });

  // 启动失败必须看得见：以前 onError 是空的，点了全部刷新没启动
  // 起来也毫无提示，看起来像点了没用。
  const [actionError, setActionError] = useState("");
  const refresh = useMutation({
    mutationFn: () => api.refreshDashboard({}),
    onSuccess: () => setActionError(""),
    onError: (error) =>
      setActionError(`全部刷新没启动起来：${error.message}，先看原来的数据`),
    onSettled: invalidate,
  });
  const data = dashboard.data;
  const snapshot = data?.snapshot ?? null;
  const [sectionError, setSectionError] = useState<{
    section: AgentSection;
    message: string;
  } | null>(null);
  const refreshSection = useMutation({
    mutationFn: (section: AgentSection) => api.refreshSection({ section }),
    onMutate: (section) => {
      if (sectionError?.section === section) setSectionError(null);
    },
    onError: (error, section) =>
      setSectionError({
        section,
        message: `刷新没启动起来：${error.message}，先看原来的数据`,
      }),
    onSettled: invalidate,
  });
  // Real re-read of stored rows (置顶 / 能力库使用记录）: hits the server
  // again instead of trusting what's already on screen.
  const refetchDashboard = async () => {
    const result = await dashboard.refetch();
    if (result.error) throw new Error("重新读取失败，检查网络后再点一次");
  };
  const makeSectionRefresh = (section: AgentSection, label: string, hideUpdated = false): SectionRefreshProp => {
    const status = data?.sectionStatuses[section];
    const running =
      Boolean(status?.running) ||
      (refreshSection.isPending && refreshSection.variables === section);
    const localError =
      sectionError?.section === section && !running ? sectionError.message : "";
    return {
      ariaLabel: `刷新${label}`,
      running,
      disabled: running,
      statusText: running
        ? `正在重新查${label}…`
        : localError ||
          (status?.error
            ? refreshErrorText(status.error, label)
            : status?.asOf && !hideUpdated
              ? `已更新 ${fmtDateTime(status.asOf)}`
              : ""),
      statusTone: localError || status?.error ? "error" : "dim",
      onClick: () => refreshSection.mutate(section),
    };
  };
  const togglePin = useMutation({
    mutationFn: (args: { kind: PinKind; refKey: string; label: string }) =>
      api.togglePin(args),
    onSuccess: () => setActionError(""),
    onError: (error) => setActionError(`置顶没保存成功：${error.message}`),
    onSettled: invalidate,
  });

  const pinSet = useMemo(
    () => new Set((data?.pins ?? []).map((p) => `${p.kind}:${p.refKey}`)),
    [data?.pins],
  );
  const pinProps = (kind: PinKind, refKey: string, label: string) => ({
    pinned: pinSet.has(`${kind}:${refKey}`),
    label,
    onToggle: () => togglePin.mutate({ kind, refKey, label }),
  });
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [theme, setTheme] = useState<ThemePref>(initialTheme);
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);
  const [capFocus, setCapFocus] = useState<{ id: string; nonce: number } | null>(null);
  // 面板保活后每个页签记住自己的滚动位置，切回来回到原处；
  // 带目标跳转（告警/置顶）时以目标为准，不恢复旧位置。
  const scrollByTab = useRef<Partial<Record<TabKey, number>>>({});
  const switchTab = (next: TabKey) => {
    if (next === tab) return;
    scrollByTab.current[tab] = window.scrollY;
    setTab(next);
    window.setTimeout(() => {
      window.scrollTo({ top: scrollByTab.current[next] ?? 0 });
    }, 0);
  };
  const navigate = (target: string) => {
    const dest = tabForTarget(target);
    if (dest !== tab) scrollByTab.current[tab] = window.scrollY;
    setTab(dest);
    if (dest === "capability" && target.startsWith("item-")) {
      setCapFocus({ id: target, nonce: Date.now() });
    }
    setPendingTarget(target);
  };
  useEffect(() => {
    storageSet(TAB_KEY, tab);
  }, [tab]);
  // 滚动位置兜底：持续记下当前页签的滚动位置，页面被重载后
  // 数据一到就恢复到原处，不闪回开头。只在首次加载恢复一次，
  // 之后切页签走 scrollByTab，不跟用户抢滚动。
  const scrollRestored = useRef(false);
  useEffect(() => {
    let ticking = false;
    const onScroll = (event: Event) => {
      if (ticking) return;
      ticking = true;
      const target = event.target;
      window.requestAnimationFrame(() => {
        ticking = false;
        // 外壳里真正滚动的可能是内层容器，不是 window。
        const top =
          target instanceof HTMLElement
            ? target.scrollTop
            : window.scrollY;
        if (top > 0)
          sessionSet(`${SCROLL_KEY}:${tab}`, String(Math.round(top)));
      });
    };
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    return () =>
      window.removeEventListener("scroll", onScroll, { capture: true });
  }, [tab]);
  useEffect(() => {
    if (scrollRestored.current || !data || !snapshot) return;
    scrollRestored.current = true;
    const saved = Number(sessionGet(`${SCROLL_KEY}:${tab}`) ?? 0);
    if (saved > 0) {
      // 等展开状态恢复、列表高度撑起来再滚，滚两次防高度未稳。
      window.setTimeout(() => window.scrollTo({ top: saved }), 60);
      window.setTimeout(() => window.scrollTo({ top: saved }), 350);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, snapshot]);
  useEffect(() => {
    // data-theme 决定配色（theme.css 的变量和 dark: 变体都看它）；
    // 跟随系统档把系统当前深浅写成有效值并监听系统切换，存储里
    // 仍记 "system"。首帧由 index.html 脚本提前设好防闪烁。
    const root = document.documentElement;
    storageSet(THEME_KEY, theme);
    if (theme !== "system") {
      root.dataset.theme = theme;
      root.style.colorScheme = theme;
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.dataset.theme = media.matches ? "dark" : "light";
      root.style.colorScheme = media.matches ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  const ackServiceEvent = useMutation({
    mutationFn: (id: number) => api.ackServiceEvent({ id }),
    onSuccess: () => setActionError(""),
    onError: (error) => setActionError(`没标记成功：${error.message}`),
    onSettled: invalidate,
  });
  useEffect(() => {
    if (!pendingTarget) return;
    // 目标可能要等折叠展开、或「显示系统自带」开关回写后才进 DOM，
    // 一次 80ms 找不到就放弃会让跳转静默失效；重试约 2 秒。
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      const el = document.getElementById(pendingTarget);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        setPendingTarget(null);
      } else if (tries >= 20) {
        setPendingTarget(null);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [pendingTarget, tab]);

  const capabilities = useMemo(
    () =>
      snapshot
        ? buildCapabilities(
            snapshot,
            data?.capabilityEntries ?? [],
            data?.capabilityCategoryStates ?? [],
            data?.capabilityUpdateRequests ?? [],
          )
        : [],
    [
      snapshot,
      data?.capabilityEntries,
      data?.capabilityCategoryStates,
      data?.capabilityUpdateRequests,
    ],
  );

  const alerts =
    data && snapshot
      ? buildHealthAlerts(
          snapshot,
          capabilities,
          data.status,
          Date.now(),
          data.quota,
          data.serviceEvents,
        )
      : [];
  // 页签上的能力库计数与能力库内部同一口径：跟随「显示系统自带」。
  const capabilityVisibleCount = data?.showSystemCapabilities
    ? capabilities.length
    : capabilities.filter((c) => c.origin !== "系统自带").length;
  const alertBadgeCount = alerts.filter((a) => a.level !== "green").length;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        <div className="flex items-center gap-2 pt-3">
          <p className="min-w-0 flex-1 truncate text-sm text-[var(--dim)]">
            {snapshot ? (
              <>
                数据更新于{" "}
                <span className="mono text-[var(--text)]">
                  {fmtDateTime(snapshot.collectedAt)}
                </span>
              </>
            ) : (
              "还没有采集到数据"
            )}
          </p>
          <button
            type="button"
            aria-label={
              theme === "system"
                ? "主题：跟随系统，点一下切到浅色"
                : theme === "light"
                  ? "主题：浅色，点一下切到深色"
                  : "主题：深色，点一下回到跟随系统"
            }
            title={
              theme === "system"
                ? "跟随系统"
                : theme === "light"
                  ? "浅色"
                  : "深色"
            }
            onClick={() =>
              setTheme(theme === "system" ? "light" : theme === "light" ? "dark" : "system")
            }
            className="inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--dim)]"
          >
            {theme === "system" ? (
              <Monitor size={15} />
            ) : theme === "light" ? (
              <Sun size={15} />
            ) : (
              <Moon size={15} />
            )}
          </button>
          <button
            type="button"
            onClick={() => refresh.mutate()}
            disabled={refresh.isPending || data?.status.running}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            <RefreshCw size={15} className={data?.status.running ? "animate-spin" : ""} />
            {data?.status.running ? "刷新中…" : "全部刷新"}
          </button>
        </div>
        {(data?.status.running || data?.status.error) && (
          <RefreshStatusLine
            status={data?.status}
            mutation={refresh}
            locale="zh-CN"
            text={{
              refreshing: "正在重新采集全部数据…",
              updated: "已更新 {time}",
              lastUpdated: "上次更新 {time}",
              failed: "这次刷新没成功，先看上次的数据",
              slow: "刷新比平时慢，可能还在跑",
            }}
            className="mt-1 text-xs text-[var(--dim)]"
          />
        )}

        {actionError && (
          <p
            role="alert"
            className="mt-2 rounded-[var(--radius)] bg-[var(--warn-bg)] px-4 py-2.5 text-sm font-medium text-[var(--warn)]"
          >
            {actionError}
          </p>
        )}
        {dashboard.isPending && <DashboardSkeleton />}
        {dashboard.error && !data && (
          <p className="py-16 text-center text-[var(--dim)]">
            没加载出来，检查网络后下拉重试
          </p>
        )}
        {dashboard.error && data && (
          <p role="alert" className="mt-2 text-center text-xs text-[var(--warn)]">
            重新读取失败，先看上次的数据
          </p>
        )}

        {data && !snapshot && (
          <>
            <QuotaSection quota={data.quota} refresh={makeSectionRefresh("quota", "额度", true)} />
            <div className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center">
              <p className="text-base font-medium">仪表盘还没数据</p>
              <p className="mt-2 text-sm text-[var(--dim)]">
                点上面的「全部刷新」，Muse会把项目、任务、技能、文件这些现况采集进来。
              </p>
            </div>
          </>
        )}

        {data && snapshot && (
          <>
            <TabBar
              tab={tab}
              onChange={switchTab}
              alertCount={alertBadgeCount}
              capabilityCount={capabilityVisibleCount}
            />
            {/* 面板保活：四个页签都挂载、只用 hidden 藏起非当前页，
                切页签不丢搜索词/筛选/展开状态/表单草稿。 */}
            <div
              id="panel-now"
              role="tabpanel"
              aria-labelledby="tab-now"
              hidden={tab !== "now"}
            >
                <AlertsCard
                  alerts={alerts}
                  collectedAt={snapshot.collectedAt}
                  onNavigate={navigate}
                  onAckEvent={(id) => ackServiceEvent.mutate(id)}
                />
                <QuotaSection
                  quota={data.quota}
                  refresh={makeSectionRefresh("quota", "额度", true)}
                />
                <SummaryStrip snapshot={snapshot} onNavigate={navigate} />
                <PinnedSection
                  data={data}
                  onChanged={invalidate}
                  onRefetch={refetchDashboard}
                  onNavigate={navigate}
                />
            </div>
            <div
              id="panel-projects"
              role="tabpanel"
              aria-labelledby="tab-projects"
              hidden={tab !== "projects"}
            >
                <ProjectsSection
                  snapshot={snapshot}
                  pinProps={pinProps}
                  refresh={makeSectionRefresh("projects", "项目与目标")}
                  focusId={pendingTarget}
                />
                <TasksSection
                  snapshot={snapshot}
                  pinProps={pinProps}
                  refresh={makeSectionRefresh("tasks", "定时任务")}
                />
                <SpacesSection
                  snapshot={snapshot}
                  pinProps={pinProps}
                  refresh={makeSectionRefresh("spaces", "我的空间")}
                />
            </div>
            <div
              id="panel-capability"
              role="tabpanel"
              aria-labelledby="tab-capability"
              hidden={tab !== "capability"}
            >
              <CapabilitySection
                capabilities={capabilities}
                initialUpdateRequests={data.capabilityUpdateRequests}
                showSystem={data.showSystemCapabilities}
                pinProps={pinProps}
                onChanged={invalidate}
                onRefetch={refetchDashboard}
                servicesRefresh={makeSectionRefresh("services", "已连接服务")}
                focus={capFocus}
              />
            </div>
            <div
              id="panel-files"
              role="tabpanel"
              aria-labelledby="tab-files"
              hidden={tab !== "files"}
            >
                <DirsSection
                  snapshot={snapshot}
                  pinProps={pinProps}
                  refresh={makeSectionRefresh("dirs", "工作区文件")}
                  focusId={pendingTarget}
                />
                <MemorySection
                  snapshot={snapshot}
                  refresh={makeSectionRefresh("memory", "记忆概览")}
                />
            </div>
          </>
        )}
      </main>
    </div>
  );
}

type TabKey = "now" | "projects" | "capability" | "files";

function tabForTarget(target: string): TabKey {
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

function TabBar({
  tab,
  onChange,
  alertCount,
  capabilityCount,
}: {
  tab: TabKey;
  onChange: (t: TabKey) => void;
  alertCount: number;
  capabilityCount: number;
}) {
  const tabs: Array<{ key: TabKey; label: string; icon: ReactNode }> = [
    { key: "now", label: "现在", icon: <Gauge size={16} /> },
    { key: "projects", label: "项目", icon: <Target size={16} /> },
    { key: "capability", label: "能力库", icon: <Blocks size={16} /> },
    { key: "files", label: "文件", icon: <FolderOpen size={16} /> },
  ];
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.findIndex((t) => t.key === tab);
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (idx + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    const target = tabs[next];
    if (!target) return;
    onChange(target.key);
    document.getElementById(`tab-${target.key}`)?.focus({ preventScroll: true });
  };
  return (
    <nav
      aria-label="页签"
      className="sticky top-0 z-10 -mx-4 mt-3 bg-[var(--bg)]/95 px-4 py-2 backdrop-blur"
    >
      <div
        role="tablist"
        aria-label="仪表盘页签"
        onKeyDown={onKeyDown}
        className="grid grid-cols-4 gap-1 rounded-full bg-[var(--surface)] p-1"
      >
        {tabs.map((t) => (
          <button
            key={t.key}
            id={`tab-${t.key}`}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            aria-controls={`panel-${t.key}`}
            aria-label={
              t.key === "now" && alertCount > 0
                ? `${t.label}，${alertCount} 件事要注意`
                : t.key === "capability"
                  ? `${t.label}，${capabilityCount} 项`
                  : t.label
            }
            tabIndex={tab === t.key ? 0 : -1}
            onClick={() => onChange(t.key)}
            className={`relative inline-flex items-center justify-center gap-0.5 whitespace-nowrap rounded-full px-1 text-[13px] font-medium sm:gap-1 sm:px-2 sm:text-sm ${
              tab === t.key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "text-[var(--dim)]"
            }`}
          >
            {t.icon}
            {t.label}
            {t.key === "capability" && (
              <span aria-hidden className="mono text-xs opacity-80">
                {capabilityCount}
              </span>
            )}
            {t.key === "now" && alertCount > 0 && (
              <span
                aria-hidden
                className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] font-semibold text-white"
              >
                {alertCount}
              </span>
            )}
          </button>
        ))}
      </div>
    </nav>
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
    <div aria-label="正在加载" className="mt-3 space-y-2.5">
      <div className="h-[52px] rounded-full bg-[var(--surface)]" />
      <div className="h-11 rounded-[var(--radius)] bg-[var(--surface)]" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-[92px] rounded-[var(--radius)] bg-[var(--surface)]" />
      ))}
      <p className="pt-2 text-center text-sm text-[var(--dim)]">正在加载，马上好…</p>
    </div>
  );
}

type AgentSection =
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
interface SectionRefreshProp {
  ariaLabel: string;
  running: boolean;
  disabled: boolean;
  statusText: string;
  statusTone: "dim" | "error";
  onClick: () => void;
}

// Turn the refresh machinery's English failure into plain Chinese.
function refreshErrorText(error: string, label: string): string {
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

function Section({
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

// Invite-reward pool left, in tokens. The source reports it rounded
// (29B), so callers prefix 约. Keep one decimal at most: 29B, 1.5M.
function fmtTokens(tokens: number): string {
  const trim = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}`;
  if (tokens >= 1_000_000_000) return `${trim(tokens / 1_000_000_000)}B`;
  if (tokens >= 1_000_000) return `${trim(tokens / 1_000_000)}M`;
  if (tokens >= 1_000) return `${trim(tokens / 1_000)}K`;
  return `${Math.round(tokens)}`;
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

function QuotaRow({
  title,
  badge,
  right,
  bar,
  primary,
  more,
  dashed,
  dimmed,
}: {
  title: string;
  badge?: string;
  right: ReactNode;
  bar: ReactNode;
  primary: string;
  more?: string;
  dashed?: boolean;
  dimmed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={`rounded-[var(--radius)] px-4 py-3 ${
        dashed ? "border border-dashed border-[var(--border)]" : "bg-[var(--surface)]"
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
      <div className="mt-2">{bar}</div>
      <div className="mt-1.5 flex items-start gap-2">
        <p className="min-w-0 flex-1 text-xs leading-5 text-[var(--dim)]">{primary}</p>
        {more && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "收起" : "展开"}${title}额度详情`}
            onClick={() => setOpen((v) => !v)}
            className="shrink-0 text-xs font-medium text-[var(--accent)]"
            style={{ minHeight: "1.25rem" }}
          >
            {open ? "收起" : "详情"}
          </button>
        )}
      </div>
      {open && more && (
        <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{more}</p>
      )}
    </div>
  );
}

// GitHub Actions quota resets on the 1st of each month at 00:00 UTC,
// which is 08:00 Beijing time the same day.
function nextGithubReset(now: number): Date {
  const d = new Date(now);
  let candidate = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  if (candidate <= now) {
    candidate = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return new Date(candidate);
}

function fmtResetDayTime(date: Date, now: number): string {
  const year =
    date.getUTCFullYear() !== new Date(now).getFullYear()
      ? `${date.getUTCFullYear()}年`
      : "";
  return `${year}${date.getUTCMonth() + 1}月1日 08:00（北京时间）`;
}

function fmtMonthDayTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

function countdownText(targetMs: number, now: number): string {
  const diff = targetMs - now;
  if (diff <= 0) return "已到重置时间，点刷新看新额度";
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  const minutes = Math.floor((diff % 3_600_000) / 60_000);
  if (days >= 1) return `还剩 ${days} 天${hours > 0 ? ` ${hours} 小时` : ""}`;
  if (hours >= 1) return `还剩 ${hours} 小时${minutes > 0 ? ` ${minutes} 分` : ""}`;
  return `还剩 ${Math.max(1, minutes)} 分钟`;
}

function githubResetText(now: number): string {
  const reset = nextGithubReset(now);
  return `${fmtResetDayTime(reset, now)}重置（每月1号，${countdownText(reset.getTime(), now)}）`;
}

// Remaining money/minutes + roughly how many more compile rounds it buys
// at this month's average cost per round. Estimate stays labelled.
function githubRemainingText(a: GithubQuotaAccount): string {
  const parts: string[] = [];
  if (a.gross_usd != null && a.included_usd_ref != null) {
    const remaining = a.included_usd_ref - a.gross_usd;
    if (remaining > 0) {
      parts.push(`还剩约 $${remaining.toFixed(2)}`);
      if (a.runs != null && a.runs > 0 && a.gross_usd > 0) {
        const rounds = Math.floor(remaining / (a.gross_usd / a.runs));
        parts.push(`按本月平均还够约 ${rounds} 轮`);
      }
    } else if (a.net_usd != null && a.net_usd > 0) {
      parts.push(`免费额度已用完，已超出 $${a.net_usd.toFixed(2)}`);
    } else {
      parts.push("免费额度已用完");
    }
  } else if (a.minutes_used != null && a.included_minutes != null) {
    const remaining = Math.max(0, a.included_minutes - a.minutes_used);
    parts.push(`还剩 ${Math.round(remaining)} 分钟`);
  }
  return parts.join("，");
}

function githubPrimaryText(a: GithubQuotaAccount, now: number): string {
  const reset = githubResetText(now);
  if (a.manual_status === "locked") return `不再编译 · 下次${reset}`;
  if (a.status === "not_connected")
    return `${a.message || "待填令牌，填完自动出数"} · 下次${reset}`;
  if (a.status === "error")
    return `${a.message || "查询出错，点刷新再查"} · 下次${reset}`;
  const remaining = githubRemainingText(a);
  return [remaining, reset].filter(Boolean).join(" · ") || reset;
}

function githubMoreText(a: GithubQuotaAccount): string {
  const parts: string[] = [];
  if (a.manual_status === "locked") {
    parts.push(
      a.status === "not_connected"
        ? "令牌待填，填后可核实数"
        : a.message || "待核官方数",
    );
  }
  if (a.runs != null) {
    const failShare =
      a.runs > 0 && a.runs_failure != null
        ? Math.round((a.runs_failure / a.runs) * 100)
        : null;
    parts.push(
      `本月 ${a.runs} 轮（成功 ${a.runs_success ?? 0} · 失败 ${a.runs_failure ?? 0}${
        failShare !== null && failShare >= 50
          ? `，失败占 ${failShare}%，攒批能省额度`
          : ""
      }）`,
    );
  }
  if (a.gross_usd != null) {
    parts.push(
      `${a.estimate ? "估算已用" : "已用"} $${a.gross_usd.toFixed(2)}${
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
  if (a.estimate) parts.push("按编译记录估的，非官方账单数");
  else if (a.alert_message) parts.push(a.alert_message);
  if (a.checked_at) parts.push(`${fmtDateTime(a.checked_at)} 查`);
  return parts.join(" · ");
}

function QuotaSection({
  quota,
  refresh,
}: {
  quota: Dashboard["quota"];
  refresh: SectionRefreshProp;
}) {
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
      icon={<Gauge size={18} />}
      title="额度"
      aside={
        quota
          ? `百分比是已用的 · 查于 ${fmtDateTime(quota.checked_at)}${stale ? " · 已旧" : ""}`
          : "还没查过"
      }
      refresh={refresh}
    >
      {!quota ? (
        <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-4 text-center">
          <p className="text-sm font-medium">额度还没采集</p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            点上面的「全部刷新」，或在聊天里让Muse查一次。
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {muse ? (
            <>
              <QuotaRow
                title="Muse"
                badge={muse.plan_label}
                right={
                  <span className={quotaTextColor(muse.used_pct)}>
                    {fmtPct(muse.used_pct)}
                  </span>
                }
                bar={<QuotaBar pct={muse.used_pct} colorClass={quotaBarColor(muse.used_pct)} />}
                primary={[
                  `还剩 ${fmtPct(Math.max(0, 100 - muse.used_pct))}`,
                  muse.reset_at
                    ? `${fmtMonthDayTime(muse.reset_at)}重置（${countdownText(new Date(muse.reset_at).getTime(), now)}）`
                    : "重置时间还没查到",
                ].join(" · ")}
                more={[
                  `${fmtDateTime(muse.checked_at)} 实查${isStaleQuota(muse.checked_at, now) ? " · 已旧，点刷新重查" : ""}`,
                  muse.note,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
              {/* 邀请奖励额度：不会过期、用一点少一点的完整池子，
                  与周额度并排可视化。数字只来自 subscription-status
                  实查（刷新真查），查不到就如实标未查，不写死。 */}
              {muse.invite_reward_used_pct !== null ? (
                <QuotaRow
                  title="Muse · 邀请奖励"
                  badge="不会过期"
                  right={
                    <span className={quotaTextColor(muse.invite_reward_used_pct)}>
                      {fmtPct(muse.invite_reward_used_pct)}
                    </span>
                  }
                  bar={
                    <QuotaBar
                      pct={muse.invite_reward_used_pct}
                      colorClass={quotaBarColor(muse.invite_reward_used_pct)}
                    />
                  }
                  primary={[
                    `还剩 ${fmtPct(Math.max(0, 100 - muse.invite_reward_used_pct))}`,
                    muse.invite_reward_remaining_tokens != null
                      ? `约 ${fmtTokens(muse.invite_reward_remaining_tokens)} tokens`
                      : "剩余量点刷新查",
                    "不过期，用一点少一点",
                  ].join(" · ")}
                  more={[
                    "周额度用完后从这里扣",
                    `${fmtDateTime(muse.checked_at)} 实查${isStaleQuota(muse.checked_at, now) ? " · 已旧，点刷新重查" : ""}`,
                  ].join(" · ")}
                />
              ) : (
                <QuotaRow
                  title="Muse · 邀请奖励"
                  badge="不会过期"
                  right={<span className="text-[var(--dim)]">未查</span>}
                  bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
                  primary="还没查到邀请奖励额度，点刷新真查一次"
                  dashed
                />
              )}
            </>
          ) : (
            <QuotaRow
              title="Muse"
              right={<span className="text-[var(--dim)]">未查</span>}
              bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
              primary="还没查到 Muse 额度，在聊天里让Muse查一次"
              dashed
            />
          )}

          {accounts.map((a) => {
            const locked = a.manual_status === "locked";
            const pct = a.used_pct ?? null;
            const more = githubMoreText(a);
            if (locked) {
              return (
                <QuotaRow
                  key={a.login}
                  title={`GitHub · ${a.login}`}
                  badge={a.role || undefined}
                  right={<span className="text-[var(--dim)]">已锁定</span>}
                  bar={<QuotaBar pct={100} colorClass="bg-zinc-400 dark:bg-zinc-600" />}
                  primary={githubPrimaryText(a, now)}
                  more={more || undefined}
                  dimmed
                />
              );
            }
            if (a.status !== "ok" || pct === null) {
              return (
                <QuotaRow
                  key={a.login}
                  title={`GitHub · ${a.login}`}
                  badge={a.role || undefined}
                  right={
                    <span className="text-sm text-[var(--dim)]">
                      {a.status === "not_connected" ? "待填令牌" : "查不到"}
                    </span>
                  }
                  bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
                  primary={githubPrimaryText(a, now)}
                  more={more || undefined}
                  dashed={a.status === "not_connected"}
                />
              );
            }
            return (
              <QuotaRow
                key={a.login}
                title={`GitHub · ${a.login}`}
                badge={a.role || undefined}
                right={
                  <span className={quotaTextColor(pct)}>
                    {fmtPct(pct)}
                    {a.estimate && (
                      <span className="ml-1 rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--warn)]">
                        估算
                      </span>
                    )}
                  </span>
                }
                bar={<QuotaBar pct={pct} colorClass={quotaBarColor(pct)} />}
                primary={`${githubPrimaryText(a, now)}${isStaleQuota(a.checked_at, now) ? " · 数据已旧" : ""}`}
                more={more || undefined}
              />
            );
          })}

          <button
            type="button"
            onClick={() => setShowAddHelp((v) => !v)}
            aria-expanded={showAddHelp}
            className="inline-flex items-center gap-1 text-sm text-[var(--dim)]"
          >
            <Plus size={14} /> 加 GitHub 账号
          </button>
          {showAddHelp && (
            <p className="rounded-[var(--radius)] bg-[var(--surface)] p-3 text-sm leading-6 text-[var(--dim)]">
              在聊天里跟Muse说一声，他会发填写链接，你登录 GitHub 生成一串钥匙粘进去，这里自动多一行。两个账号都快用完时Muse也会提醒你加。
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
  // green = 好消息（服务恢复连接），不进页签角标计数。
  level: "red" | "yellow" | "green";
  title: string;
  detail: string;
  target: string;
  // 服务状态变化事件 id：有它就能点「知道了」确认，不再重复报。
  eventId?: number;
}

type ServiceEvent = Dashboard["serviceEvents"][number];

const SERVICE_STATUS_LABEL: Record<ServiceEvent["toStatus"], string> = {
  connected: "已连接",
  not_connected: "已断开",
  unknown: "状态未知",
  missing: "这次采集里没了",
};

const EXPECTED_CONNECTED = ["消息桥", "示例设计服务", "Facebook", "Instagram", "Threads", "GitHub"];

function buildHealthAlerts(
  snapshot: Snapshot,
  capabilities: CapabilityItem[],
  status: Dashboard["status"],
  now: number,
  quota: Dashboard["quota"],
  serviceEvents: ServiceEvent[],
): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  // Quota thresholds 70/85/95: >=95 red, 85-95 yellow here (the card
  // itself shows the full green/yellow/orange/red scale). A locked old
  // account alone is known state, not an alert; all accounts locked or
  // >=95 means it is time to add another account.
  if (quota?.muse) {
    const pct = quota.muse.used_pct;
    const invitePct = quota.muse.invite_reward_used_pct;
    const inviteLeft =
      quota.muse.invite_reward_remaining_tokens != null
        ? `约 ${fmtTokens(quota.muse.invite_reward_remaining_tokens)} tokens`
        : invitePct !== null
          ? `还剩 ${fmtPct(Math.max(0, 100 - invitePct))}`
          : null;
    if (pct >= 85) {
      alerts.push({
        level: pct >= 95 ? "red" : "yellow",
        title: `Muse ${quota.muse.plan_label}已用 ${fmtPct(pct)}`,
        detail:
          pct >= 95
            ? inviteLeft
              ? `接下来扣邀请奖励额度（${inviteLeft}，不会过期），大工程先攒批，点开看额度卡`
              : "省着用，大工程先攒批，点开看额度卡"
            : "注意节奏，点开看额度卡",
        target: "sec-quota",
      });
    }
    // The invite pool never expires but only shrinks; warn on its own
    // thresholds so it cannot silently run dry behind the weekly row.
    if (invitePct !== null && invitePct >= 85) {
      alerts.push({
        level: invitePct >= 95 ? "red" : "yellow",
        title: `Muse 邀请奖励额度已用 ${fmtPct(invitePct)}`,
        detail: `这部分不会过期但用完就没了${inviteLeft ? `，还剩 ${inviteLeft}` : ""}，点开看额度卡`,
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
          detail: pct >= 95 ? "立即停编译或切账号，点开看额度卡" : "额度紧张，攒批编译，点开看额度卡",
          target: "sec-quota",
        });
      } else if (a.status === "error") {
        alerts.push({
          level: "yellow",
          title: `GitHub ${a.login} 额度查不到`,
          detail: `${a.message || "查询出错，点额度区刷新再查"}；下次${githubResetText(now)}`,
          target: "sec-quota",
        });
      }
    }
    // Only known-exhausted accounts count toward "all unusable": an
    // error/not_connected account might be a token problem, not a
    // reason to demand a third account.
    const exhausted = accounts.filter(
      (a) =>
        a.manual_status === "locked" ||
        (a.status === "ok" && (a.used_pct ?? 0) >= 95),
    );
    if (accounts.length > 0 && exhausted.length === accounts.length) {
      alerts.push({
        level: "red",
        title: "GitHub 编译账号全都用不了了",
        detail: "该加第三个账号了，在聊天里让Muse发令牌链接",
        target: "sec-quota",
      });
    }
  }
  // 服务掉线前后对比：有未确认的状态变化事件时，报「刚掉线/已恢复」
  // 并带上前后状态与时间；没有新变化的长期断开只报现状，不冒充新掉线。
  const latestEventByName = new Map<string, ServiceEvent>();
  for (const event of serviceEvents) {
    if (!latestEventByName.has(event.name)) latestEventByName.set(event.name, event);
  }
  const serviceNames = new Set<string>([
    ...EXPECTED_CONNECTED,
    ...snapshot.services.map((svc) => svc.name),
    ...latestEventByName.keys(),
  ]);
  for (const name of serviceNames) {
    const svc = snapshot.services.find((item) => item.name === name);
    const current: ServiceEvent["toStatus"] = svc?.status ?? "missing";
    const event = latestEventByName.get(name);
    const expected = EXPECTED_CONNECTED.includes(name);
    if (event && !event.acknowledgedAt) {
      const when = fmtDateTime(event.changedAt);
      if (event.fromStatus === "connected" && event.toStatus !== "connected" && current !== "connected") {
        alerts.push({
          level: event.toStatus === "not_connected" ? "red" : "yellow",
          title:
            event.toStatus === "not_connected"
              ? `${name} 刚掉线了`
              : `${name} 连接状态变未知了`,
          detail: `上次采集还连着，${when} 变为${SERVICE_STATUS_LABEL[event.toStatus]}${svc?.note ? `（${svc.note}）` : ""}，在聊天里让Muse排查或去设置重连`,
          target: "sec-capabilities",
          eventId: event.id,
        });
        continue;
      }
      if (event.toStatus === "connected" && current === "connected") {
        const ageMs = now - new Date(event.changedAt).getTime();
        if (ageMs >= 0 && ageMs <= 3 * 86_400_000) {
          alerts.push({
            level: "green",
            title: `${name} 已恢复连接`,
            detail: `之前${SERVICE_STATUS_LABEL[event.fromStatus]}，${when} 重新连上了`,
            target: "sec-capabilities",
            eventId: event.id,
          });
        }
        continue;
      }
      if (current !== "connected") {
        alerts.push({
          level: current === "not_connected" ? "red" : "yellow",
          title: `${name} 变为${SERVICE_STATUS_LABEL[current]}`,
          detail: `${when} 从${SERVICE_STATUS_LABEL[event.fromStatus]}变为${SERVICE_STATUS_LABEL[event.toStatus]}${svc?.note ? `（${svc.note}）` : ""}，刷新后确认`,
          target: "sec-capabilities",
          eventId: event.id,
        });
        continue;
      }
    }
    if (!expected) continue;
    if (!svc) {
      alerts.push({
        level: "yellow",
        title: `${name} 状态未知`,
        detail: "这次采集里没有这项，刷新后确认是否还连着",
        target: "sec-capabilities",
      });
    } else if (svc.status === "not_connected") {
      alerts.push({
        level: "red",
        title: `${name} 已断开`,
        detail: `${
          event?.toStatus === "not_connected"
            ? `自 ${fmtDateTime(event.changedAt)} 起断开，不是这次新掉的`
            : "相关功能暂时用不了"
        }${svc.note ? `（${svc.note}）` : ""}，在聊天里让Muse排查或去设置重连`,
        target: "sec-capabilities",
      });
    } else if (svc.status === "unknown") {
      alerts.push({
        level: "yellow",
        title: `${name} 状态未知`,
        detail: svc.note || "这次采集无法确认连接状态，刷新后再看",
        target: "sec-capabilities",
      });
    }
  }
  for (const t of snapshot.tasks) {
    if (t.lastRunStatus === "failed") {
      alerts.push({
        level: "red",
        title: `定时任务「${t.title}」最近一次运行失败`,
        detail: `${t.lastRunAt ? `${fmtDateTime(t.lastRunAt)} · ` : ""}${t.lastRunDetail || "原因未记录"}，在聊天里让Muse查运行记录`,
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
      detail: `${refreshErrorText(status.error, "仪表盘数据")}，页面先显示上次采集的数据`,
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
        detail: `${h.detail}，在聊天里让Muse查一下`,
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
    if (
      p.attention.trim() &&
      (p.status === "进行中" || p.status === "等待中")
    ) {
      alerts.push({
        level: "yellow",
        title: p.title,
        detail: p.attention,
        target: `item-project-${p.slug}`,
      });
    }
  }
  for (const c of capabilities) {
    const req = c.updateRequest;
    if (
      req &&
      isApprovedRepeatBlock(req) &&
      c.updateStatus === "update_available"
    ) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 更新停下了，不用再点`,
        detail:
          "你已拍板处理过，还是被同一个问题拦住，所以不再反复请你点继续。旧版没动、还能照常用，先放着",
        target: capabilityDomId(c),
      });
    } else if (req?.status === "needs_decision") {
      alerts.push({
        level: "yellow",
        title: req.decisionApprovedAt
          ? `${c.name} 更新出现新问题，等你看一眼`
          : `${c.name} 更新停下了，等你拍板`,
        detail: req.decisionApprovedAt
          ? "上次已拍板的那个问题没再让你重点；这次是不同问题。旧版没动、还能照常用，去能力库看原因再决定"
          : "旧版没动、还能照常用。去能力库看拦了什么、点继续会做什么，再决定要不要继续",
        target: capabilityDomId(c),
      });
    } else if (req?.status === "failed" && c.updateStatus === "update_available") {
      alerts.push({
        level: "yellow",
        title: `${c.name} 更新失败`,
        detail: `${req.resultSummary ?? "没更新成，旧版还在"}；去能力库点「重试」`,
        target: capabilityDomId(c),
      });
    } else if (
      c.updateStatus === "update_available" &&
      req?.status !== "queued" &&
      req?.status !== "processing"
    ) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 有新版本`,
        detail: `仓库最新提交 ${fmtDay(c.latestUpstreamAt)}，晚于安装日期 ${fmtDay(c.installedAt)}；去能力库点「更新到新版」，Muse会自动审装，审出可疑才找你拍板`,
        target: capabilityDomId(c),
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
        detail: "开关已关，在聊天里让Muse执行真停用并回写",
        target: capabilityDomId(c),
      });
    }
    if (c.staleDays !== null && !c.disabled) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 已 ${c.staleDays} 天没用过`,
        detail: "超过 90 天未用，可以考虑停用或卸载，能力库别越堆越臃肿",
        target: capabilityDomId(c),
      });
    }
  }
  const levelOrder = { red: 0, yellow: 1, green: 2 } as const;
  return alerts.sort((a, b) => levelOrder[a.level] - levelOrder[b.level]);
}

// Only what needs attention, at the top. Reds first; anything past the
// first three folds away. No alerts = one slim green line, not a card.
function AlertsCard({
  alerts,
  collectedAt,
  onNavigate,
  onAckEvent,
}: {
  alerts: HealthAlert[];
  collectedAt: string;
  onNavigate: (target: string) => void;
  onAckEvent: (id: number) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (alerts.length === 0) {
    return (
      <p className="mt-4 flex items-center gap-1.5 rounded-[var(--radius)] bg-[var(--good-bg)] px-4 py-2.5 text-sm font-medium text-[var(--good)]">
        <CircleCheck size={16} className="shrink-0" />
        一切正常
        <span className="truncate text-xs font-normal text-[var(--dim)]">
          服务、任务、空间都查过 · {fmtDateTime(collectedAt)}
        </span>
      </p>
    );
  }
  const warnCount = alerts.filter((a) => a.level !== "green").length;
  const hasRed = alerts.some((a) => a.level === "red");
  const visible = showAll ? alerts : alerts.slice(0, 3);
  return (
    <div
      className={`mt-4 rounded-[var(--radius)] px-4 py-3 ${
        hasRed
          ? "bg-red-100 dark:bg-red-950/60"
          : warnCount > 0
            ? "bg-[var(--warn-bg)]"
            : "bg-[var(--good-bg)]"
      }`}
    >
      <p
        className={`flex items-center gap-1.5 text-sm font-semibold ${
          hasRed
            ? "text-red-700 dark:text-red-300"
            : warnCount > 0
              ? "text-[var(--warn)]"
              : "text-[var(--good)]"
        }`}
      >
        {warnCount > 0 ? (
          <TriangleAlert size={16} className="shrink-0" />
        ) : (
          <CircleCheck size={16} className="shrink-0" />
        )}
        {warnCount > 0 ? `有 ${warnCount} 件事要注意` : "服务恢复了"}
      </p>
      <ul className="mt-1.5 space-y-1">
        {visible.map((a, index) => (
          <li
            key={`${a.title}-${a.target}-${index}`}
            className="flex items-start gap-2"
          >
            <button
              type="button"
              onClick={() => onNavigate(a.target)}
              className="min-w-0 flex-1 text-left text-sm leading-5"
              style={{ minHeight: "1.25rem" }}
            >
              <span
                aria-hidden
                className={`mr-1.5 inline-block h-2 w-2 rounded-full align-middle ${
                  a.level === "red"
                    ? "bg-red-500"
                    : a.level === "green"
                      ? "bg-emerald-500"
                      : "bg-amber-500"
                }`}
              />
              <span className="font-medium">{a.title}</span>
              <span className="text-[var(--dim)]"> — {a.detail}</span>
            </button>
            {a.eventId !== undefined && (
              <button
                type="button"
                aria-label={`知道了：${a.title}`}
                onClick={() => onAckEvent(a.eventId as number)}
                className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--accent)]"
                style={{ minHeight: "1.5rem" }}
              >
                知道了
              </button>
            )}
          </li>
        ))}
      </ul>
      {alerts.length > 3 && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
          className="mt-1 inline-flex items-center gap-0.5 text-sm font-medium text-[var(--accent)]"
          style={{ minHeight: "1.5rem" }}
        >
          {showAll ? "收起" : `还有 ${alerts.length - 3} 件，展开看`}
          <ChevronDown size={15} className={showAll ? "rotate-180" : ""} />
        </button>
      )}
    </div>
  );
}

// One slim row of counts that jump to their tab — replaces the old grid
// of big stat cards that repeated every section below.
function SummaryStrip({
  snapshot,
  onNavigate,
}: {
  snapshot: Snapshot;
  onNavigate: (target: string) => void;
}) {
  const active = snapshot.projects.filter((p) => p.status === "进行中").length;
  const waiting = snapshot.projects.filter((p) => p.status === "等待中").length;
  const enabledTasks = snapshot.tasks.filter((t) => t.enabled).length;
  const now = Date.now();
  const spacesOk = snapshot.spaces.filter(
    (sp) => spaceHealth(sp, now).level === "green",
  ).length;
  const items: Array<{ value: string; label: string; target: string }> = [
    {
      value: waiting ? `${active}/${waiting}` : `${active}`,
      label: waiting ? "进行中/等待" : "进行中项目",
      target: "sec-projects",
    },
    { value: `${enabledTasks}`, label: "定时任务", target: "sec-tasks" },
    {
      value: `${spacesOk}/${snapshot.spaces.length}`,
      label: "空间正常",
      target: "sec-spaces",
    },
    {
      value: fmtBytes(snapshot.workspaceTotalBytes),
      label: "工作区文件",
      target: "sec-dirs",
    },
  ];
  return (
    <div id="sec-overview" className="mt-4 grid scroll-mt-20 grid-cols-4 gap-2">
      {items.map((item) => (
        <button
          key={item.target}
          type="button"
          onClick={() => onNavigate(item.target)}
          aria-label={`查看${item.label}`}
          className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2.5 text-center"
        >
          <span className="mono block truncate text-lg font-semibold text-[var(--accent)]">
            {item.value}
          </span>
          <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">
            {item.label}
          </span>
        </button>
      ))}
    </div>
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
  onRefetch,
  onNavigate,
}: {
  data: Dashboard;
  onChanged: () => void;
  onRefetch: () => Promise<void>;
  onNavigate: (target: string) => void;
}) {
  const [pinnedRefresh, setPinnedRefresh] = useState<{
    state: "idle" | "running" | "done" | "error";
    at: string;
    message: string;
  }>({ state: "idle", at: "", message: "" });
  const refreshPinned = async () => {
    setPinnedRefresh({ state: "running", at: "", message: "" });
    try {
      await onRefetch();
      setPinnedRefresh({
        state: "done",
        at: new Date().toISOString(),
        message: "",
      });
    } catch (error) {
      setPinnedRefresh({
        state: "error",
        at: "",
        message: error instanceof Error ? error.message : "重新读取失败，再点一次",
      });
    }
  };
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
    mutationFn: async (id: number) => {
      const result = await api.deleteCustomEntry({ id });
      if (!result.ok) throw new Error("这条已经不在了，刷新看看");
      return result;
    },
    onSuccess: () => {
      setConfirmDeleteId(null);
      setFormError("");
      onChanged();
    },
    onError: (error) => setFormError(error.message),
  });
  const unpin = useMutation({
    mutationFn: (args: { kind: PinKind; refKey: string; label: string }) =>
      api.togglePin(args),
    onSuccess: () => setFormError(""),
    onError: (error) => setFormError(`取消置顶没成功：${error.message}`),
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
    <Section
      id="sec-pinned"
      icon={<Pin size={18} />}
      title="我的置顶"
      aside={empty ? undefined : `${data.pins.length + data.customEntries.length} 条`}
      refresh={{
        ariaLabel: "刷新我的置顶（重新读取）",
        running: pinnedRefresh.state === "running",
        disabled: pinnedRefresh.state === "running",
        statusText:
          pinnedRefresh.state === "running"
            ? "正在重新读取置顶…"
            : pinnedRefresh.state === "done"
              ? `已重新读取 ${fmtDateTime(pinnedRefresh.at)}`
              : pinnedRefresh.state === "error"
                ? pinnedRefresh.message
                : "",
        statusTone: pinnedRefresh.state === "error" ? "error" : "dim",
        onClick: () => void refreshPinned(),
      }}
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4">
        {empty && (
          <p className="text-sm text-[var(--dim)]">
            还没置顶。常用的项目、能力、目录点图钉就能钉到这里。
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
                  onClick={() => onNavigate(`item-${pin.kind}-${pin.refKey}`)}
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
                  {safeHref(entry.url) ? (
                    <a
                      href={safeHref(entry.url) ?? undefined}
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
  refresh,
  focusId,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
  refresh: SectionRefreshProp;
  focusId: string | null;
}) {
  const order = { 进行中: 0, 等待中: 1, 已暂停: 2, 已完成: 3 } as const;
  const projects = [...snapshot.projects].sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      Number(b.attention.trim() !== "") - Number(a.attention.trim() !== ""),
  );
  const active = projects.filter((p) => p.status === "进行中" || p.status === "等待中");
  const rest = projects.filter((p) => p.status === "已暂停" || p.status === "已完成");
  const [showRest, setShowRest] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  // Arriving from an alert/pin for a paused/done project opens the fold.
  useEffect(() => {
    if (focusId?.startsWith("item-project-")) {
      const slug = focusId.slice("item-project-".length);
      if (rest.some((p) => p.slug === slug)) setShowRest(true);
      setExpanded(slug);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  const row = (p: Snapshot["projects"][number]) => {
    const open = expanded === p.slug;
    return (
      <li key={p.slug} id={`item-project-${p.slug}`} className="scroll-mt-24 py-2.5">
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm font-semibold">{p.title}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLE[p.status]}`}
              >
                {p.status}
              </span>
            </p>
            {p.attention.trim() && (
              <p className="mt-0.5 flex items-start gap-1 text-sm leading-5 text-[var(--warn)]">
                <TriangleAlert size={14} className="mt-1 shrink-0" />
                <span>{p.attention}</span>
              </p>
            )}
            {((p.progress !== null && p.progress !== undefined) ||
              p.deadline ||
              p.owner) ? (
              <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--dim)]">
                {p.progress !== null && p.progress !== undefined && (
                  <>
                    <span
                      role="progressbar"
                      aria-label={`${p.title}进度`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={p.progress}
                      className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--surface-alt)]"
                    >
                      <span
                        className="block h-full rounded-full bg-[var(--accent)]"
                        style={{ width: `${p.progress}%` }}
                      />
                    </span>
                    <span className="mono">{p.progress}%</span>
                  </>
                )}
                {p.deadline && <span>截止 {fmtDay(p.deadline)}</span>}
                {p.owner && <span>负责人 {p.owner}</span>}
              </p>
            ) : null}
            {open && p.detail && (
              <p className="mt-1 text-sm leading-5 text-[var(--dim)]">{p.detail}</p>
            )}
          </div>
          {p.detail && (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "收起" : "展开"}${p.title}详情`}
              onClick={() => setExpanded(open ? null : p.slug)}
              className="shrink-0 rounded-full p-1.5 text-[var(--dim)]"
            >
              <ChevronDown size={17} className={open ? "rotate-180" : ""} />
            </button>
          )}
          <PinButton {...pinProps("project", p.slug, p.title)} />
        </div>
      </li>
    );
  };

  return (
    <Section
      id="sec-projects"
      icon={<Target size={18} />}
      title="项目与目标"
      aside={`${active.length} 个在推进${rest.length ? ` · ${rest.length} 个暂停/完成` : ""}`}
      refresh={refresh}
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-1">
        {projects.length === 0 ? (
          <p className="py-3 text-sm text-[var(--dim)]">暂无目标</p>
        ) : (
          <>
            <ul className="divide-y divide-[var(--border)]">{active.map(row)}</ul>
            {rest.length > 0 && (
              <>
                <button
                  type="button"
                  aria-expanded={showRest}
                  onClick={() => setShowRest((v) => !v)}
                  className="flex w-full items-center gap-1 py-2 text-sm text-[var(--dim)]"
                >
                  已暂停 / 已完成 {rest.length} 个
                  <ChevronDown
                    size={15}
                    className={`ml-auto ${showRest ? "rotate-180" : ""}`}
                  />
                </button>
                {showRest && (
                  <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)] opacity-80">
                    {rest.map(row)}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Section>
  );
}

function TasksSection({
  snapshot,
  pinProps,
  refresh,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
  refresh: SectionRefreshProp;
}) {
  const enabled = snapshot.tasks.filter((t) => t.enabled).length;
  return (
    <Section
      id="sec-tasks"
      icon={<AlarmClock size={18} />}
      title="定时任务"
      aside={`${enabled} 个开着 · 另有 ${snapshot.systemTaskCount} 个系统任务没列`}
      refresh={refresh}
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-1">
        {snapshot.tasks.length === 0 ? (
          <p className="py-3 text-sm text-[var(--dim)]">暂无你自己的提醒或定时任务</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {snapshot.tasks.map((t) => {
              const failed = t.lastRunStatus === "failed";
              const unknown =
                t.enabled &&
                !failed &&
                t.lastRunStatus !== "success" &&
                t.lastRunStatus !== "never" &&
                !(
                  t.scheduleLabel.includes("一次性") &&
                  t.nextRun &&
                  new Date(t.nextRun).getTime() > Date.now()
                );
              return (
                <li
                  key={t.id}
                  id={`item-task-${t.id}`}
                  className="flex scroll-mt-24 items-start gap-1.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {t.title}
                      {!t.enabled && (
                        <span className="ml-2 text-xs text-[var(--dim)]">已停用</span>
                      )}
                      {failed && (
                        <span className="ml-2 rounded-full bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
                          上次失败
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
                      {t.scheduleLabel}
                      {t.nextRun && (
                        <>
                          {" · 下次 "}
                          <span className="mono">{fmtDateTime(t.nextRun)}</span>
                        </>
                      )}
                      {t.lastRunStatus === "success" && t.lastRunAt
                        ? ` · 上次成功 ${fmtDateTime(t.lastRunAt)}`
                        : ""}
                    </p>
                    {failed && (
                      <p className="mt-0.5 text-xs leading-5 text-red-600 dark:text-red-400">
                        {t.lastRunAt ? `${fmtDateTime(t.lastRunAt)} 跑失败` : "上次跑失败"}
                        {t.lastRunDetail ? ` — ${t.lastRunDetail}` : ""}
                      </p>
                    )}
                    {unknown && (
                      <p className="mt-0.5 text-xs text-[var(--warn)]">
                        上次跑没跑查不到，点刷新再看
                      </p>
                    )}
                  </div>
                  <PinButton {...pinProps("task", t.id, t.title)} />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}

function SpacesSection({
  snapshot,
  pinProps,
  refresh,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
  refresh: SectionRefreshProp;
}) {
  const now = Date.now();
  const healths = snapshot.spaces.map((sp) => spaceHealth(sp, now));
  const okCount = healths.filter((h) => h.level === "green").length;
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <Section
      id="sec-spaces"
      icon={<LayoutGrid size={18} />}
      title="我的空间"
      aside={
        snapshot.spaces.length
          ? `${okCount}/${snapshot.spaces.length} 正常`
          : undefined
      }
      refresh={refresh}
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-1">
        {snapshot.spaces.length === 0 ? (
          <p className="py-3 text-sm text-[var(--dim)]">暂无空间</p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {snapshot.spaces.map((sp, i) => {
              const h = healths[i] ?? spaceHealth(sp, now);
              const open = expanded === sp.slug;
              // Healthy spaces need no detail on screen; anything else
              // shows its reason right away.
              const showDetail = h.level !== "green" || open;
              return (
                <li
                  key={sp.slug}
                  id={`item-space-${sp.slug}`}
                  className="flex scroll-mt-24 items-start gap-2 py-2.5"
                >
                  <span className="mt-1.5">
                    <HealthDot level={h.level} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-sm font-semibold">{sp.name}</span>
                      {h.level !== "green" && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-xs font-medium ${
                            h.level === "red"
                              ? "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"
                              : "bg-[var(--warn-bg)] text-[var(--warn)]"
                          }`}
                        >
                          {h.label}
                        </span>
                      )}
                    </p>
                    {showDetail && (
                      <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
                        {h.detail}
                      </p>
                    )}
                  </div>
                  {h.level === "green" && (
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-label={`${open ? "收起" : "展开"}${sp.name}详情`}
                      onClick={() => setExpanded(open ? null : sp.slug)}
                      className="shrink-0 rounded-full p-1.5 text-[var(--dim)]"
                    >
                      <ChevronDown size={17} className={open ? "rotate-180" : ""} />
                    </button>
                  )}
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
  "business-brief": ["生意简报", "项目与运营"],
  "business-finance": ["小生意财务", "财务"],
  "custom-connector-setup": ["自定义连接器", "系统与工具"],
  "customer-outreach": ["客户外联", "项目与运营"],
  "device-data": ["设备数据", "系统与工具"],
  documents: ["文档处理", "文档与办公"],
  "email-management": ["邮件管理", "文档与办公"],
  "event-tickets": ["活动票务", "生活服务"],
  "experience-booking": ["体验活动预订", "生活服务"],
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
  "example-video-skill": ["示例视频剪辑技能", "视频与媒体"],
  archive_export_reconciliation: ["导出档案对账", "文档与办公"],
  "completion-gate": ["完成门禁", "系统与工具"],
  "context-memory": ["上下文记忆", "系统与工具"],
  "openwrt-package-build": ["OpenWrt 包构建", "系统与工具"],
  paired_pc_second_agent: ["电脑第二 AI 协作", "系统与工具"],
  proxy_routing_rule_change: ["代理路由修复", "系统与工具"],
  safe_cleanup_deletion: ["安全清理", "系统与工具"],
  "shared-link-viewing": ["分享链接查看", "文档与办公"],
  verified_app_build_release: ["应用构建发布", "系统与工具"],
  video_generation_planning: ["视频生成规划", "视频与媒体"],
  "muse-video-prompt-skill": ["长视频技能", "视频与媒体"],
  "example-design-skill": ["UI/UX 审美库", "系统与工具"],
};

const SERVICE_CATEGORY: Record<string, CapabilityCategory> = {
  消息桥: "沟通与社交",
  "示例设计服务": "视频与媒体",
  Facebook: "沟通与社交",
  Instagram: "沟通与社交",
  Threads: "沟通与社交",
  GitHub: "系统与工具",
  "Gmail 邮件": "文档与办公",
  "Google 日历": "文档与办公",
};

const SPACE_CATEGORY: Record<string, CapabilityCategory> = {
  "example-project-space": "项目与运营",
};

// One registry row behind a card. A card normally has 0 or 1; more
// than 1 means duplicate registrations silently merged into the same
// card, which the dedupe preview offers to clean up for real.
interface CapabilityRegistryRow {
  refKey: string;
  name: string | null;
  useCount: number;
  disabled: boolean;
  disableExecutedAt: string | null;
  updatedAt: string;
  sourceUrl: string | null;
  origin: CapabilityOrigin | null;
  updateStatus: CapabilityEntry["updateStatus"];
}

interface CapabilityItem {
  refKey: string;
  registryRefKey: string | null;
  registryRows: CapabilityRegistryRow[];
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
  // Latest update/rollback queue request for this card (from
  // getDashboard; the capability section overlays fresher poll data).
  updateRequest: CapabilityUpdateRequest | null;
  // A done update left a backup and no rollback consumed it yet.
  rollbackAvailable: boolean;
  // Days since last use (or install, if never used) when >90 and not a
  // system built-in; null otherwise. Drives the 建议停用 health alert.
  staleDays: number | null;
  pin: { kind: PinKind; refKey: string; label: string } | null;
  // Snapshot-derived defaults for non-standalone items, so the edit
  // form can tell "user changed this" from "still the derived value"
  // and avoid freezing derived values into the registry on save.
  derived: {
    name: string;
    category: CapabilityCategory;
    origin: CapabilityOrigin;
    description: string;
  } | null;
}

const CAPABILITY_DEFAULTS = {
  statusEstimated: true,
  lastUsedAt: null,
  useCount: 0,
  latestUpstreamAt: null,
  updateCheckedAt: null,
  updateStatus: null,
  disableExecutedAt: null,
  updateRequest: null,
  rollbackAvailable: false,
  staleDays: null,
} as const;

// Latest request per refKey + whether a rollback backup is available,
// from a newest-first request list. Shared by buildCapabilities
// (dashboard data) and the capability section's lightweight poll.
function latestRequestByRefKey(
  requests: CapabilityUpdateRequest[],
): Map<string, CapabilityUpdateRequest> {
  const map = new Map<string, CapabilityUpdateRequest>();
  for (const req of requests) {
    if (!map.has(req.refKey)) map.set(req.refKey, req);
  }
  return map;
}
function rollbackAvailableFor(
  requests: CapabilityUpdateRequest[],
  refKeys: string[],
): boolean {
  const mine = requests.filter((r) => refKeys.includes(r.refKey));
  const lastDoneUpdate = mine.find(
    (r) => r.type === "update" && r.status === "done" && r.backupPath,
  );
  if (!lastDoneUpdate) return false;
  return !mine.some(
    (r) => r.type === "rollback" && r.status === "done" && r.id > lastDoneUpdate.id,
  );
}

// Duplicate detection compares names ignoring case/spaces/punctuation,
// and source links ignoring trailing slash/.git and host case.
function normalizeCapName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s·・\-_/\\()（）【】[\]{}'"“”‘’.,，。:：;；!！?？]+/g, "");
}
function normalizeSourceUrl(url: string | null): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .toLowerCase()}`;
  } catch {
    return url.trim().toLowerCase().replace(/\/+$/, "");
  }
}

function buildCapabilities(
  snapshot: Snapshot,
  entries: CapabilityEntry[],
  categoryStates: Dashboard["capabilityCategoryStates"],
  updateRequests: CapabilityUpdateRequest[],
): CapabilityItem[] {
  const disabledCategories = new Set(
    categoryStates.filter((s) => s.disabled).map((s) => s.category),
  );
  const items: CapabilityItem[] = [];
  // 快照里同一技能/服务/空间出现两次时只留一张卡，不重复计数。
  const seenDerived = new Set<string>();
  const pushDerived = (item: CapabilityItem) => {
    if (seenDerived.has(item.refKey)) return;
    seenDerived.add(item.refKey);
    items.push(item);
  };
  for (const s of snapshot.skills) {
    const meta = SKILL_META[s.name];
    pushDerived({
      refKey: `skill:${s.name}`,
      registryRefKey: null,
      registryRows: [],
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
      derived: null,
    });
  }
  for (const s of snapshot.services) {
    pushDerived({
      refKey: `service:${s.name}`,
      registryRefKey: null,
      registryRows: [],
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
      derived: null,
    });
  }
  for (const s of snapshot.spaces) {
    pushDerived({
      refKey: `space:${s.slug}`,
      registryRefKey: null,
      registryRows: [],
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
      derived: null,
    });
  }

  for (const item of items) {
    item.derived = {
      name: item.name,
      category: item.category,
      origin: item.origin,
      description: item.description,
    };
  }
  const byRefKey = new Map(items.map((i) => [i.refKey, i]));
  // Name lookup keeps every candidate: a registration whose name
  // matches two different derived items is ambiguous and must NOT be
  // silently merged into the first one （防误合并） — it stays a
  // standalone card and the dedupe preview lets the user choose.
  const byName = new Map<string, CapabilityItem[]>();
  const addNameCandidate = (name: string, item: CapabilityItem) => {
    const list = byName.get(name) ?? [];
    if (!list.includes(item)) list.push(item);
    byName.set(name, list);
  };
  for (const item of items) {
    addNameCandidate(item.name, item);
    if (item.subName) addNameCandidate(item.subName, item);
  }
  const uniqueNameTarget = (name: string): CapabilityItem | undefined => {
    const candidates = byName.get(name) ?? [];
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const slugTarget = (name: string): CapabilityItem | undefined => {
    // Registrations named like "muse-video-prompt-skill 长视频技能"
    // merge into the skill whose slug they contain as a whole token;
    // ambiguous or very short slugs never auto-merge.
    const candidates = items.filter((i) => {
      if (!i.subName || i.subName.length < 4) return false;
      const escaped = i.subName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(^|[^a-z0-9-])${escaped}([^a-z0-9-]|$)`, "i").test(name);
    });
    return candidates.length === 1 ? candidates[0] : undefined;
  };

  // Which display fields a registry row has already supplied, per
  // card: the first row carrying a field wins. (Keying this off
  // registryRows.length broke when the first row was a toggle-only
  // row with no name/category — later rows' fields were ignored.)
  const appliedFields = new Map<CapabilityItem, Set<string>>();
  const claimField = (item: CapabilityItem, field: string): boolean => {
    const applied = appliedFields.get(item) ?? new Set<string>();
    if (applied.has(field)) return false;
    applied.add(field);
    appliedFields.set(item, applied);
    return true;
  };
  for (const entry of entries) {
    const target =
      byRefKey.get(entry.refKey) ??
      (entry.name ? uniqueNameTarget(entry.name) : undefined) ??
      (entry.name ? slugTarget(entry.name) : undefined);
    if (target) {
      target.registryRows.push({
        refKey: entry.refKey,
        name: entry.name,
        useCount: entry.useCount,
        disabled: entry.disabled ?? false,
        disableExecutedAt: entry.disableExecutedAt,
        updatedAt: entry.updatedAt,
        sourceUrl: entry.sourceUrl,
        origin: entry.origin,
        updateStatus: entry.updateStatus,
      });
      // 多条登记并到同一张卡时字段合并而不是后写覆盖先写：使用
      // 次数相加、最近使用取最新、任一停用即停用且待执行不丢、
      // 备注拼接。真清理走去重合并预览。
      if (entry.name && claimField(target, "name")) target.name = entry.name;
      if (entry.category && claimField(target, "category")) {
        target.category = entry.category;
      }
      if (entry.origin && claimField(target, "origin")) {
        target.origin = entry.origin;
      }
      if (entry.description && claimField(target, "description")) {
        target.description = entry.description;
      }
      if (entry.sourceUrl && !target.sourceUrl) target.sourceUrl = entry.sourceUrl;
      if (
        entry.installedAt &&
        (!target.installedAt || entry.installedAt < target.installedAt)
      ) {
        target.installedAt = entry.installedAt;
      }
      if (entry.version && !target.version) target.version = entry.version;
      if (entry.status && claimField(target, "status")) {
        target.status = entry.status;
      }
      if (entry.note && !(target.note ?? "").includes(entry.note)) {
        target.note = target.note ? `${target.note}；${entry.note}` : entry.note;
      }
      if (entry.disabled) target.disabled = true;
      if (
        entry.lastUsedAt &&
        (!target.lastUsedAt || entry.lastUsedAt > target.lastUsedAt)
      ) {
        target.lastUsedAt = entry.lastUsedAt;
      }
      target.useCount += entry.useCount;
      if (
        entry.updateCheckedAt &&
        (!target.updateCheckedAt || entry.updateCheckedAt > target.updateCheckedAt)
      ) {
        target.latestUpstreamAt = entry.latestUpstreamAt;
        target.updateCheckedAt = entry.updateCheckedAt;
        target.updateStatus = entry.updateStatus;
      }
      // 待真停用不被已执行的另一条盖掉：全部关着的行都执行完才算完成。
      const disabledRows = target.registryRows.filter((r) => r.disabled);
      target.disableExecutedAt =
        target.disabled &&
        disabledRows.length > 0 &&
        disabledRows.every((r) => r.disableExecutedAt)
          ? disabledRows
              .map((r) => r.disableExecutedAt as string)
              .sort()
              .at(-1) ?? null
          : null;
    } else if (entry.name) {
      // A registration missing category/origin (e.g. a name-only row
      // from the old log-by-name fallback) still gets a card with
      // placeholder classification, so it can be seen, edited or
      // deleted instead of silently invisible. New registrations
      // always carry both (enforced server-side).
      const text = `${entry.description ?? ""} ${entry.note ?? ""}`;
      items.push({
        refKey: entry.refKey,
        registryRefKey: entry.refKey,
        registryRows: [
          {
            refKey: entry.refKey,
            name: entry.name,
            useCount: entry.useCount,
            disabled: entry.disabled ?? false,
            disableExecutedAt: entry.disableExecutedAt,
            updatedAt: entry.updatedAt,
            sourceUrl: entry.sourceUrl,
            origin: entry.origin,
            updateStatus: entry.updateStatus,
          },
        ],
        standalone: true,
        name: entry.name,
        subName: null,
        category: entry.category ?? "系统与工具",
        origin: entry.origin ?? "自定义技能",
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
        updateRequest: null,
        rollbackAvailable: false,
        staleDays: null,
        pin: null,
        derived: null,
      });
    }
  }
  const latestRequests = latestRequestByRefKey(updateRequests);
  for (const item of items) {
    // 开关/编辑写到与卡片同名的登记行（没有就第一条），稳定不漂移。
    item.registryRefKey =
      item.registryRows.find((r) => r.refKey === item.refKey)?.refKey ??
      item.registryRows[0]?.refKey ??
      null;
    const rowRefKeys = item.registryRows.map((r) => r.refKey);
    item.updateRequest =
      rowRefKeys
        .map((key) => latestRequests.get(key))
        .filter((r): r is CapabilityUpdateRequest => Boolean(r))
        .sort((a, b) => b.id - a.id)[0] ?? null;
    item.rollbackAvailable = rollbackAvailableFor(updateRequests, rowRefKeys);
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

function EnableSwitch({
  enabled,
  label,
  onToggle,
  disabled,
}: {
  enabled: boolean;
  label: string;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      onClick={onToggle}
      disabled={disabled}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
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
      return "软开关：Muse不再主动使用它，相关请求会先提醒你已停用；系统技能本身卸载不了。";
    case "自定义技能":
      return item.disableExecutedAt
        ? `已停用 · Muse已真正移走（${fmtDay(item.disableExecutedAt)}回写）`
        : "已停用，待Muse在聊天中真正移走（移出 custom-skills 后回写完成）";
    case "GitHub外装":
      return item.disableExecutedAt
        ? `已停用 · Muse已真正停服务（${fmtDay(item.disableExecutedAt)}回写）`
        : "已停用，待Muse在聊天中真正停服务（停掉后回写完成）";
    case "已连接服务":
      return "卡片开关只是标记；真正断开请到 Muse 设置的已连接服务里操作。";
    case "我们建的空间":
      return "已标记停用；空间本身还在，需要删除在聊天里跟Muse说。";
  }
}

// ---- 能力库去重合并（预览确认，防误合并） ----
// 只把证据硬的判为疑似重复：同名（忽略大小写/空格/标点）、名称含
// 对方技能名、来源链接相同、或同一张卡并了多条登记。名字相近但
// 不完全相同的不自动凑组，免得把两个不同能力误合并。合并前必须
// 预览：选保留项、勾要合并掉的、看合并后结果、勾确认，服务端再
// 核对预览指纹，数据变了就拒绝执行。
interface DuplicateGroup {
  key: string;
  items: CapabilityItem[];
  reasons: string[];
}

function findDuplicateGroups(items: CapabilityItem[]): DuplicateGroup[] {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] as number;
    return root;
  };
  const reasonsByRoot = new Map<number, Set<string>>();
  const union = (a: number, b: number, reason: string) => {
    const ra = find(a);
    const rb = find(b);
    const root = Math.min(ra, rb);
    parent[ra] = root;
    parent[rb] = root;
    const reasons = reasonsByRoot.get(root) ?? new Set<string>();
    for (const other of [ra, rb]) {
      for (const r of reasonsByRoot.get(other) ?? []) reasons.add(r);
    }
    reasons.add(reason);
    reasonsByRoot.set(root, reasons);
  };
  const nameKeys = items.map((i) => normalizeCapName(i.name));
  const subKeys = items.map((i) => (i.subName ? normalizeCapName(i.subName) : ""));
  const urlKeys = items.map((i) => normalizeSourceUrl(i.sourceUrl));
  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) {
      const itemA = items[a] as CapabilityItem;
      const itemB = items[b] as CapabilityItem;
      if (nameKeys[a] && nameKeys[a] === nameKeys[b]) {
        union(a, b, "名称相同");
      } else if (
        (subKeys[a] && subKeys[a] === nameKeys[b]) ||
        (subKeys[b] && subKeys[b] === nameKeys[a])
      ) {
        union(a, b, "名称与对方技能名相同");
      } else if (urlKeys[a] && urlKeys[a] === urlKeys[b]) {
        union(a, b, "来源链接相同");
      } else if (
        (itemA.subName &&
          itemA.subName.length >= 4 &&
          itemB.name.toLowerCase().includes(itemA.subName.toLowerCase())) ||
        (itemB.subName &&
          itemB.subName.length >= 4 &&
          itemA.name.toLowerCase().includes(itemB.subName.toLowerCase()))
      ) {
        union(a, b, "名称里含对方技能名");
      }
    }
  }
  const groups = new Map<number, CapabilityItem[]>();
  items.forEach((item, i) => {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(item);
    groups.set(root, list);
  });
  const result: DuplicateGroup[] = [];
  for (const [root, groupItems] of groups) {
    const multiRow = groupItems.filter((i) => i.registryRows.length > 1);
    if (groupItems.length < 2 && multiRow.length === 0) continue;
    const reasons = new Set(reasonsByRoot.get(root) ?? []);
    if (multiRow.length > 0) {
      reasons.add(
        `同一张卡并了 ${Math.max(...multiRow.map((i) => i.registryRows.length))} 条登记`,
      );
    }
    result.push({
      key: groupItems
        .map((i) => `${i.refKey}#${i.registryRows.map((r) => r.refKey).join(",")}`)
        .sort()
        .join("|"),
      items: groupItems,
      reasons: [...reasons],
    });
  }
  return result;
}

function DuplicateGroupCard({
  group,
  onChanged,
  onIgnore,
  onMerged,
}: {
  group: DuplicateGroup;
  onChanged: () => void;
  onIgnore: (key: string) => void;
  onMerged: (message: string) => void;
}) {
  const eligibleKeeps = group.items.some((i) => !i.standalone)
    ? group.items.filter((i) => !i.standalone)
    : group.items;
  const [keepRefKey, setKeepRefKey] = useState<string>(
    () =>
      [...eligibleKeeps].sort((a, b) => b.useCount - a.useCount)[0]?.refKey ?? "",
  );
  const keep = group.items.find((i) => i.refKey === keepRefKey) ?? eligibleKeeps[0];
  const dropCandidates = group.items.filter(
    (i) => i !== keep && i.standalone && i.registryRows.length > 0,
  );
  const undroppable = group.items.filter((i) => i !== keep && !i.standalone);
  const [selectedDrops, setSelectedDrops] = useState<Set<string>>(
    () => new Set(dropCandidates.map((i) => i.refKey)),
  );
  const [mergeExtraRows, setMergeExtraRows] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const merge = useMutation({
    mutationFn: (args: {
      keepRefKey: string;
      dropRefKeys: string[];
      preview: Array<{ refKey: string; updatedAt: string | null }>;
    }) => api.mergeCapabilities(args),
    onSuccess: (result) => {
      setError("");
      // Success text lives in the panel, not this card: the group
      // disappears as soon as fresh data lands, and a message inside
      // the card would vanish with it before being read.
      onMerged(
        `已合并 ${result.mergedCount} 条登记，使用记录共 ${result.useCount} 次${
          result.pendingDisable ? "，停用待真正执行的状态保留着" : ""
        }。`,
      );
      onChanged();
    },
    onError: (err) => setError(err.message),
  });
  if (!keep) return null;
  const keepRegistryRefKey = keep.registryRefKey ?? keep.refKey;
  const extraRows = keep.registryRows.filter((r) => r.refKey !== keepRegistryRefKey);
  const selectedItems = dropCandidates.filter((i) => selectedDrops.has(i.refKey));
  const dropRows = [
    ...(mergeExtraRows ? extraRows : []),
    ...selectedItems.flatMap((i) => i.registryRows),
  ];
  const dropRefKeys = dropRows.map((r) => r.refKey);
  const keepRow = keep.registryRows.find((r) => r.refKey === keepRegistryRefKey);
  const resultName = keep.standalone
    ? (keepRow?.name ?? dropRows.find((r) => r.name)?.name ?? keep.name)
    : keep.name;
  const resultUseCount =
    keep.useCount + selectedItems.reduce((sum, i) => sum + i.useCount, 0);
  const allRows = [...keep.registryRows, ...selectedItems.flatMap((i) => i.registryRows)];
  const resultDisabled = allRows.some((r) => r.disabled) || keep.disabled;
  const resultPending =
    resultDisabled &&
    allRows.some((r) => r.disabled && !r.disableExecutedAt);
  const canMerge = dropRefKeys.length > 0 && confirmed && !merge.isPending;
  const submit = () => {
    if (!canMerge) return;
    merge.mutate({
      keepRefKey: keepRegistryRefKey,
      dropRefKeys,
      preview: [
        { refKey: keepRegistryRefKey, updatedAt: keepRow?.updatedAt ?? null },
        ...dropRows.map((r) => ({ refKey: r.refKey, updatedAt: r.updatedAt })),
      ],
    });
  };
  const itemLine = (item: CapabilityItem) =>
    `${item.name} · ${item.origin} · ${item.category} · 用过 ${item.useCount} 次${
      item.disabled ? " · 已停用" : ""
    }${item.registryRows.length > 1 ? ` · 并了 ${item.registryRows.length} 条登记` : ""}`;
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] p-3">
      <p className="text-sm font-medium">
        疑似重复：{group.items.map((i) => i.name).join(" / ")}
      </p>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        判断依据：{group.reasons.join("、")}。先预览，确认是同一个能力再合并。
      </p>
      <fieldset className="mt-2">
        <legend className="text-xs font-medium text-[var(--dim)]">保留哪一张卡</legend>
        <div className="mt-1 space-y-1">
          {eligibleKeeps.map((item) => (
            <label key={item.refKey} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                aria-label={`保留${item.name}`}
                name={`keep-${group.key}`}
                checked={keep.refKey === item.refKey}
                onChange={() => {
                  setKeepRefKey(item.refKey);
                  setConfirmed(false);
                }}
                className="mt-1"
              />
              <span>{itemLine(item)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {(dropCandidates.length > 0 || extraRows.length > 0) && (
        <fieldset className="mt-2">
          <legend className="text-xs font-medium text-[var(--dim)]">
            合并掉哪些登记（使用记录和备注并入保留项，登记本身删除）
          </legend>
          <div className="mt-1 space-y-1">
            {extraRows.length > 0 && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label="合并保留卡上多余的登记"
                  checked={mergeExtraRows}
                  onChange={(e) => {
                    setMergeExtraRows(e.target.checked);
                    setConfirmed(false);
                  }}
                  className="mt-1"
                />
                <span>
                  保留卡上多余的 {extraRows.length} 条登记（
                  {extraRows.map((r) => r.name ?? r.refKey).join("、")}）
                </span>
              </label>
            )}
            {dropCandidates.map((item) => (
              <label key={item.refKey} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={`合并掉${item.name}的登记`}
                  checked={selectedDrops.has(item.refKey)}
                  onChange={(e) => {
                    setSelectedDrops((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(item.refKey);
                      else next.delete(item.refKey);
                      return next;
                    });
                    setConfirmed(false);
                  }}
                  className="mt-1"
                />
                <span>{itemLine(item)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {undroppable.length > 0 && (
        <p className="mt-2 text-xs text-[var(--warn)]">
          {undroppable.map((i) => i.name).join("、")}
          是快照派生的卡，合并删不掉它（刷新还会回来），只能合并上面勾选的登记。
        </p>
      )}
      <p className="mt-2 rounded-lg bg-[var(--surface)] px-3 py-2 text-xs leading-5 text-[var(--dim)]">
        合并后预览：保留「{resultName}」，使用记录共 {resultUseCount} 次
        {resultDisabled
          ? resultPending
            ? "，保持已停用且待真正执行（不会因合并丢失待办）"
            : "，保持已停用"
          : "，保持启用"}
        ；备注拼接保留，分类/来历以保留项为准、缺的从被合并项补。
      </p>
      <label className="mt-2 flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          aria-label="我确认这些是同一个能力"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-1"
        />
        <span>我确认这些是同一个能力，不是两个不同的东西</span>
      </label>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-500">
          没合并成：{error}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!canMerge}
          onClick={submit}
          className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
        >
          {merge.isPending ? "合并中…" : "确认合并"}
        </button>
        <button
          type="button"
          onClick={() => onIgnore(group.key)}
          className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm text-[var(--dim)]"
        >
          不是重复，忽略这组
        </button>
      </div>
    </div>
  );
}

function DuplicateMergePanel({
  groups,
  onChanged,
}: {
  groups: DuplicateGroup[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [ignored, setIgnored] = useState<Set<string>>(() => {
    try {
      const parsed: unknown = JSON.parse(storageGet(DUP_IGNORE_KEY) ?? "[]");
      return new Set(
        Array.isArray(parsed)
          ? parsed.filter((v): v is string => typeof v === "string")
          : [],
      );
    } catch {
      return new Set();
    }
  });
  const [mergedMessage, setMergedMessage] = useState("");
  const visibleGroups = groups.filter((g) => !ignored.has(g.key));
  if (visibleGroups.length === 0) {
    return mergedMessage ? (
      <p
        role="status"
        className="mb-3 rounded-[var(--radius)] bg-[var(--good-bg)] px-4 py-2.5 text-sm font-medium text-[var(--good)]"
      >
        {mergedMessage}
      </p>
    ) : null;
  }
  const ignore = (key: string) => {
    setIgnored((prev) => {
      const next = new Set(prev).add(key);
      storageSet(DUP_IGNORE_KEY, JSON.stringify([...next].slice(-100)));
      return next;
    });
  };
  return (
    <div className="mb-3 rounded-[var(--radius)] bg-[var(--warn-bg)] px-4 py-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 text-left text-sm font-medium text-[var(--warn)]"
        style={{ minHeight: "1.5rem" }}
      >
        <TriangleAlert size={15} className="shrink-0" />
        发现 {visibleGroups.length} 组疑似重复登记，点开预览合并
        <ChevronDown size={15} className={`ml-auto shrink-0 ${open ? "rotate-180" : ""}`} />
      </button>
      {mergedMessage && (
        <p role="status" className="mt-1.5 text-sm font-medium text-[var(--good)]">
          {mergedMessage}
        </p>
      )}
      {open && (
        <div className="mt-2 space-y-2">
          {visibleGroups.map((group) => (
            <DuplicateGroupCard
              key={group.key}
              group={group}
              onChanged={onChanged}
              onIgnore={ignore}
              onMerged={setMergedMessage}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// 已拍板处理过、又被同一个问题拦住而停下的请求：不用再点
// 继续/重试，一键更新也不重排（防反复拍板，2026-12-25 实测：
// 点继续后处理中，关掉重开又变回待拍板）。
function isApprovedRepeatBlock(req: CapabilityUpdateRequest | null): boolean {
  return (
    req !== null &&
    // 只有停下的请求才算被拦住：已拍板后实际更新完成（done）的
    // 不能再显示「不用再点」的停下状态，要显示已更新完成。
    (req.status === "failed" || req.status === "needs_decision") &&
    req.decisionApprovedAt !== null &&
    req.decisionReason !== null &&
    req.decisionReason === req.approvedDecisionReason
  );
}

// 待拍板说明说人话：拦了什么、旧版什么状态、点继续会做什么、
// 风险在哪、不想更新怎么办。后台 summary 只给了笼统原因时
// （如「触发系统执行风险检查拦截」），如实说记录里没写明具体
// 文件/命令，不编、不替新版打包票；summary 写明了具体步骤时
// 原样给你看。已拍板过又停下的只会是新问题，明说不是上次
// 那个，不让你以为又要重点同一个。
function decisionExplanation(req: CapabilityUpdateRequest): string[] {
  const summary = req.resultSummary ?? "";
  const systemBlocked = /执行风险|系统.*拦截|安全检查.*拦|风险检查/.test(summary);
  const summaryIsSpecific = /拦在|这一步|git clone|tarball|具体/.test(summary);
  const lines: string[] = [];
  if (req.decisionApprovedAt) {
    lines.push(
      "这次是新问题：上次你已拍板的那个问题没有再拿回来让你重点；这次停下是因为出现了不同的问题，需要你再看一眼。",
    );
  }
  if (systemBlocked && !summaryIsSpecific) {
    lines.push(
      "拦了什么：新版已经拉到临时目录，但在复制/安装之前触发了系统执行风险检查，后台按安全规则停下了。后台记录里没写明具体是哪一个文件或哪一步触发的，所以现在不能断定新版有问题，也不能断定它安全。",
    );
  } else if (summary) {
    lines.push(`停下的原因：${summary}`);
  } else {
    lines.push("停下的原因：Muse审新版时停下了，后台没留下具体原因。");
  }
  lines.push(
    "现在的状态：新版没有运行、没有安装、没有复制进来；旧版原样没动，还能照常用。",
    "点「继续更新」会做什么：重新排队让Muse再处理一次，拍板会被记下来。你批准的是在安全边界内继续，不是绕过系统拦截——Muse会用 GitHub API tarball 只读获取新版（不用 git clone），先列清单、逐项审改动，只复制 SKILL.md、references、data 和审过的已有本地搜索脚本，先备份旧版再替换；不运行 setup/install 脚本、workflow、MCP 配置，不装二进制或新增可执行文件。更新做完会原地显示已更新完成，不用再点。",
    "风险在哪：如果新版的文字或脚本里藏了恶意指令，装进来可能影响Muse以后做事，所以必须审清才装。点继续后如果还是同一个问题拦住，不会再变回待拍板让你重点，会直接停下写清原因、旧版继续用；只有出现新的不同问题，才会再请你看。",
    "不想更新：什么都不用点，先放着就行，旧版继续用；顶部的一键更新也不会顺手把这项批准掉。",
  );
  return lines;
}

function CapabilitySection({
  capabilities,
  initialUpdateRequests,
  showSystem,
  pinProps,
  onChanged,
  onRefetch,
  servicesRefresh,
  focus,
}: {
  capabilities: CapabilityItem[];
  initialUpdateRequests: CapabilityUpdateRequest[];
  showSystem: boolean;
  pinProps: PinPropsFn;
  onChanged: () => void;
  onRefetch: () => Promise<void>;
  servicesRefresh: SectionRefreshProp;
  focus: { id: string; nonce: number } | null;
}) {
  const [capRefresh, setCapRefresh] = useState<{
    state: "idle" | "done" | "error";
    at: string;
    message: string;
  }>({ state: "idle", at: "", message: "" });
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CapabilityCategory | "全部">("全部");
  const [origin, setOrigin] = useState<CapabilityOrigin | "全部">("全部");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [toggleError, setToggleError] = useState("");
  const [checkMessage, setCheckMessage] = useState("");
  // 单项「检查更新」的反馈必须贴在被点的那一项下面：以前结果只写到
  // 能力库顶部，人在列表深处点完看不到，同一天重查日期又不变，
  // 看起来就像点了没用（2026-12-25 实测：其实查成功了）。
  const [checkFeedback, setCheckFeedback] = useState<{
    refKey: string;
    state: "checking" | "done" | "error";
    message: string;
    at: string;
  } | null>(null);
  const [staleOnly, setStaleOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  // 展开状态从 sessionStorage 恢复：页面被重载也不丢展开项
  // （更新闪回的兜底，见 SCROLL_KEY 注释）。
  const [openCats, setOpenCats] = useState<Set<string>>(() => {
    try {
      const saved: unknown = JSON.parse(sessionGet(CAP_OPEN_CATS_KEY) ?? "[]");
      return new Set(
        Array.isArray(saved)
          ? saved.filter((v): v is string => typeof v === "string")
          : [],
      );
    } catch {
      return new Set();
    }
  });
  const [closedCats, setClosedCats] = useState<Set<string>>(new Set());
  const [openItem, setOpenItem] = useState<string | null>(
    () => sessionGet(CAP_OPEN_ITEM_KEY) || null,
  );
  useEffect(() => {
    sessionSet(CAP_OPEN_CATS_KEY, JSON.stringify([...openCats]));
  }, [openCats]);
  useEffect(() => {
    sessionSet(CAP_OPEN_ITEM_KEY, openItem ?? "");
  }, [openItem]);
  // 重载恢复锚点：绝对滚动值在外壳里不一定可靠（重载瞬间可能
  // 被记成 0），展开项还在就直接滚回那一项。只在首次挂载、
  // 且上次确实滚下去过时做，不抢正常打开的滚动。
  const restoredOpenItem = useRef(openItem);
  useEffect(() => {
    const refKey = restoredOpenItem.current;
    if (!refKey) return;
    const item = capabilities.find((c) => c.refKey === refKey);
    if (!item) return;
    const scrollToItem = () => {
      const el = document.getElementById(capabilityDomId(item));
      // 能力库页签没激活时面板是 hidden，没有布局矩形，不滚。
      if (el && el.getClientRects().length > 0)
        el.scrollIntoView({ block: "start" });
    };
    const t1 = window.setTimeout(scrollToItem, 120);
    const t2 = window.setTimeout(scrollToItem, 450);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleItem = useMutation({
    // A card merged from several registrations is disabled if ANY row
    // is off, so the switch must write every row — writing only the
    // first left the card stuck disabled with no way to re-enable.
    mutationFn: async (args: { refKeys: string[]; disabled: boolean }) => {
      for (const refKey of args.refKeys) {
        await api.setCapabilityDisabled({ refKey, disabled: args.disabled });
      }
    },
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
    onMutate: (refKey) => {
      setCheckFeedback({
        refKey,
        state: "checking",
        message: "正在去 GitHub 查最新提交，稍等一下…",
        at: "",
      });
    },
    onSuccess: (result) => {
      setCheckFeedback({
        refKey: result.refKey,
        state: result.updateStatus === "check_failed" ? "error" : "done",
        message: result.message,
        at: result.updateCheckedAt,
      });
    },
    onError: (error, refKey) => {
      setCheckFeedback({
        refKey,
        state: "error",
        message: `没查成：${error.message}。再点一次「检查更新」重试。`,
        at: new Date().toISOString(),
      });
    },
    onSettled: onChanged,
  });
  const checkAll = useMutation({
    mutationFn: async () => {
      const result = await api.checkAllCapabilityUpdates({});
      // A failed re-read must not mask a successful update check;
      // onSettled invalidates anyway and fresh data follows.
      await onRefetch().catch(() => undefined);
      return result;
    },
    onSuccess: (result) => {
      setToggleError("");
      setCapRefresh({ state: "done", at: new Date().toISOString(), message: "" });
      setCheckMessage(
        `查了 ${result.checked} 个外装：${
          result.updateAvailable.length > 0
            ? `${result.updateAvailable.join("、")} 有新版本`
            : "都没有新版本"
        }${result.failed.length > 0 ? `；${result.failed.join("、")} 无法检查` : ""}。有新版的点「更新到新版」或顶部「一键全部更新」，Muse会自动审装。`,
      );
    },
    onError: (error) => {
      setToggleError(error.message);
      setCapRefresh({ state: "error", at: "", message: error.message });
    },
    onSettled: onChanged,
  });

  // 更新队列轻量轮询：只轮询队列状态小接口，进度原地更新。
  // 绝不在更新链路里 invalidate 整页数据：服务端
  // ctx.invalidateQueries / 客户端 invalidate dashboard 都会让
  // 外壳重载页面，滚动位置和展开的分类/单项全丢，就是你实测
  // 的「点完闪回页面开始」（2026-12-25）。状态变化只 patch 本地
  // 缓存（队列状态 + 完成后的安装日期/可更新标记），不重拉整页。
  const queryClient = useQueryClient();
  const updatePoll = useQuery({
    queryKey: ["capability-update-requests"],
    queryFn: () => api.getCapabilityUpdateStatus({}),
    refetchInterval: (query) => {
      const requests = query.state.data?.requests ?? initialUpdateRequests;
      return requests.some(
        (r) => r.status === "queued" || r.status === "processing",
      )
        ? 4000
        : false;
    },
  });
  const updateRequests = updatePoll.data?.requests ?? initialUpdateRequests;
  // 把队列状态同步进 dashboard 缓存（要注意列表/角标同源），
  // 并把刚完成的更新的安装日期/版本/可更新标记一并 patch，
  // 与服务端 markCapabilityUpdateStatus 的回写口径一致。
  const syncDashboardCache = (
    incoming: CapabilityUpdateRequest[],
    applyDone: CapabilityUpdateRequest[],
  ) => {
    queryClient.setQueryData<Dashboard>(["dashboard"], (old) => {
      if (!old) return old;
      const byId = new Map(old.capabilityUpdateRequests.map((r) => [r.id, r]));
      for (const req of incoming) byId.set(req.id, req);
      const doneByRefKey = new Map(applyDone.map((r) => [r.refKey, r]));
      return {
        ...old,
        capabilityUpdateRequests: [...byId.values()].sort((a, b) => b.id - a.id),
        capabilityEntries: old.capabilityEntries.map((entry) => {
          const done = doneByRefKey.get(entry.refKey);
          if (!done || done.status !== "done") return entry;
          const toVersion = done.toVersion;
          const toIsDate = Boolean(
            toVersion && /^\d{4}-\d{2}-\d{2}$/.test(toVersion),
          );
          const installedAt = toIsDate
            ? toVersion
            : (done.finishedAt?.slice(0, 10) ?? entry.installedAt);
          const latestDay = entry.latestUpstreamAt?.slice(0, 10) ?? null;
          return {
            ...entry,
            installedAt,
            version: toVersion && !toIsDate ? toVersion : entry.version,
            updateStatus:
              done.type === "rollback"
                ? latestDay && installedAt && latestDay > installedAt
                  ? ("update_available" as const)
                  : ("up_to_date" as const)
                : ("up_to_date" as const),
            updateCheckedAt: done.finishedAt ?? entry.updateCheckedAt,
          };
        }),
      };
    });
  };
  const prevRequestStatuses = useRef<Map<number, string> | null>(null);
  useEffect(() => {
    const prev = prevRequestStatuses.current;
    const next = new Map(updateRequests.map((r) => [r.id, r.status]));
    prevRequestStatuses.current = next;
    // 刚从排队/处理中变成 done 的才 patch 安装标记；页面打开时
    // 已有的历史 done 不重复套（免得盖掉后来查到的新版本标记）。
    const newlyDone = prev
      ? updateRequests.filter(
          (r) =>
            r.status === "done" &&
            prev.get(r.id) !== undefined &&
            prev.get(r.id) !== "done",
        )
      : [];
    syncDashboardCache(updateRequests, newlyDone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateRequests]);
  const mergePolledRequests = (incoming: CapabilityUpdateRequest[]) => {
    queryClient.setQueryData<{ requests: CapabilityUpdateRequest[] }>(
      ["capability-update-requests"],
      (old) => {
        const byId = new Map(
          (old?.requests ?? initialUpdateRequests).map((r) => [r.id, r]),
        );
        for (const req of incoming) byId.set(req.id, req);
        return {
          requests: [...byId.values()].sort((a, b) => b.id - a.id),
        };
      },
    );
    syncDashboardCache(
      incoming,
      incoming.filter((r) => r.status === "done"),
    );
  };
  const [updateError, setUpdateError] = useState("");
  const requestUpdate = useMutation({
    mutationFn: (refKey: string) => api.requestCapabilityUpdate({ refKey }),
    onSuccess: (result) => {
      setUpdateError("");
      mergePolledRequests([result.request]);
    },
    onError: (error) => setUpdateError(error.message),
  });
  const requestAllUpdates = useMutation({
    mutationFn: () => api.requestAllCapabilityUpdates({}),
    onSuccess: (result) => {
      setUpdateError("");
      mergePolledRequests(result.requests);
      const skipped =
        (result.skippedNeedsDecision.length > 0
          ? `；${result.skippedNeedsDecision.join("、")} 还在等你拍板，没被一键顺手批准，去该项下面看原因再决定`
          : "") +
        (result.skippedApprovedBlocked.length > 0
          ? `；${result.skippedApprovedBlocked.join("、")} 已拍板处理过、仍被同一个问题拦住，不用再点，没重复排队`
          : "");
      setCheckMessage(
        result.queued > 0
          ? `已排队 ${result.queued} 项更新，Muse在后台逐个审装，进度看每一项下面的状态条；审出可疑才会找你拍板${skipped}。`
          : `没有新排队的项：可更新的都已经在排队/处理中了，不用重复点${skipped}。`,
      );
    },
    onError: (error) => setUpdateError(error.message),
  });
  const requestRollback = useMutation({
    mutationFn: (refKey: string) => api.requestCapabilityRollback({ refKey }),
    onSuccess: (result) => {
      setUpdateError("");
      mergePolledRequests([result.request]);
    },
    onError: (error) => setUpdateError(error.message),
  });
  const cancelUpdate = useMutation({
    mutationFn: (id: number) => api.cancelCapabilityUpdate({ id }),
    onSuccess: (result) => {
      setUpdateError("");
      mergePolledRequests([result.request]);
    },
    onError: (error) => setUpdateError(error.message),
  });
  const latestRequests = useMemo(
    () => latestRequestByRefKey(updateRequests),
    [updateRequests],
  );
  const requestForItem = (item: CapabilityItem) =>
    item.registryRows
      .map((r) => latestRequests.get(r.refKey))
      .filter((r): r is CapabilityUpdateRequest => Boolean(r))
      .sort((a, b) => b.id - a.id)[0] ?? null;
  // The registry row the update button acts on: the GitHub外装 row
  // with a source link (merged cards can carry several rows).
  const updateRefKeyForItem = (item: CapabilityItem) =>
    item.registryRows.find(
      (r) => r.origin === "GitHub外装" && r.sourceUrl,
    )?.refKey ??
    item.registryRefKey ??
    item.refKey;

  // System-built-in items are hidden by default (persisted server-side).
  const systemCount = capabilities.filter((c) => c.origin === "系统自带").length;
  const visible = useMemo(
    () => (showSystem ? capabilities : capabilities.filter((c) => c.origin !== "系统自带")),
    [capabilities, showSystem],
  );

  // Arriving from a pin: clear filters, open that item's category.
  useEffect(() => {
    if (!focus) return;
    const item = capabilities.find((c) => capabilityDomId(c) === focus.id);
    if (!item) return;
    setQuery("");
    setCategory("全部");
    setOrigin("全部");
    setStaleOnly(false);
    if (item.origin === "系统自带" && !showSystem) toggleShowSystem.mutate(true);
    setOpenCats((prev) => new Set(prev).add(item.category));
    setOpenItem(item.refKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visible
      .filter((c) => !staleOnly || c.staleDays !== null || c.useCount === 0)
      .filter((c) => category === "全部" || c.category === category)
      .filter((c) => origin === "全部" || c.origin === origin)
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          (c.subName ?? "").toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          (c.note ?? "").toLowerCase().includes(q) ||
          (c.version ?? "").toLowerCase().includes(q) ||
          (c.sourceUrl ?? "").toLowerCase().includes(q) ||
          c.category.includes(q) ||
          c.origin.includes(q),
      )
      .sort(
        (a, b) =>
          // 已停用的沉底，常用的在上面。
          Number(a.disabled) - Number(b.disabled) ||
          ORIGIN_ORDER[a.origin] - ORIGIN_ORDER[b.origin] ||
          STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
          a.name.localeCompare(b.name, "zh-CN"),
      );
  }, [visible, query, category, origin, staleOnly]);

  const filtering =
    query.trim() !== "" || category !== "全部" || origin !== "全部" || staleOnly;
  // New filter input re-opens categories the user had folded, so
  // search results are never hidden behind a stale fold.
  useEffect(() => {
    setClosedCats(new Set());
  }, [query, category, origin, staleOnly]);
  const categoryCounts = new Map<string, number>();
  for (const c of visible) categoryCounts.set(c.category, (categoryCounts.get(c.category) ?? 0) + 1);
  // 计数统一口径：来历/分类/用过/久未用/无记录/可更新/已停用全按
  // 当前显示范围算，「显示系统自带」关时隐藏项不进任何计数，
  // 隐藏了多少单独标注，不混进总数。
  const originCounts = new Map<string, number>();
  for (const c of visible) originCounts.set(c.origin, (originCounts.get(c.origin) ?? 0) + 1);

  const usedCount = visible.filter((c) => c.useCount > 0).length;
  const staleCount = visible.filter((c) => c.staleDays !== null && !c.disabled).length;
  const noRecordCount = visible.filter((c) => c.useCount === 0).length;
  // 顶部更新状态与单项状态同一套口径，按最新请求分四堆：
  // 排队/处理中、等你拍板、失败可重试、还没开始可更新。
  // 以前只认排队/处理中，状态一转「需拍板」顶部就变回
  // 「一键全部更新」，看着像没在处理、点下去还等于替你
  // 批准了待拍板项（2026-12-25 实测）。现在待拍板单独露，
  // 一键按钮只数还没开始+失败重试的项。
  const updateItems = visible.filter(
    (c) =>
      c.updateStatus === "update_available" ||
      requestForItem(c)?.status === "needs_decision" ||
      requestForItem(c)?.status === "queued" ||
      requestForItem(c)?.status === "processing",
  );
  const activeUpdateItems = updateItems.filter((c) => {
    const s = requestForItem(c)?.status;
    return s === "queued" || s === "processing";
  });
  const decisionItems = updateItems.filter(
    (c) =>
      requestForItem(c)?.status === "needs_decision" &&
      !isApprovedRepeatBlock(requestForItem(c)),
  );
  // 已拍板处理过又被同一问题拦住的失败项不进一键重排，免得
  // 转一圈又停回来让你重点（防反复拍板）。
  const failedUpdateItems = updateItems.filter(
    (c) =>
      c.updateStatus === "update_available" &&
      requestForItem(c)?.status === "failed" &&
      !isApprovedRepeatBlock(requestForItem(c)),
  );
  const readyUpdateItems = updateItems.filter((c) => {
    if (c.updateStatus !== "update_available") return false;
    const s = requestForItem(c)?.status;
    return s !== "queued" && s !== "processing" && s !== "needs_decision" && s !== "failed";
  });
  const activeUpdateCount = activeUpdateItems.length;
  const decisionCount = decisionItems.length;
  // 一键按钮能真正排队的项数（待拍板和处理中都不算）。
  const bulkUpdateCount = readyUpdateItems.length + failedUpdateItems.length;
  const updateNames = (items: CapabilityItem[]) =>
    items.map((c) => c.name).join("、");
  const goToDecisionItem = () => {
    const item = decisionItems[0];
    if (!item) return;
    setQuery("");
    setCategory("全部");
    setOrigin("全部");
    setStaleOnly(false);
    setClosedCats((prev) => {
      const next = new Set(prev);
      next.delete(item.category);
      return next;
    });
    setOpenCats((prev) => new Set(prev).add(item.category));
    setOpenItem(item.refKey);
    window.setTimeout(() => {
      document
        .getElementById(capabilityDomId(item))
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  };
  // 外装超过 14 天没检查更新（或从没查过）：顶部提示一键检查，
  // 免得新版出了很久都不知道。
  const staleCheckCount = visible.filter(
    (c) =>
      c.origin === "GitHub外装" &&
      c.sourceUrl &&
      (daysSince(c.updateCheckedAt, Date.now()) ?? 999) > 14,
  ).length;
  const disabledCount = visible.filter((c) => c.disabled || c.categoryDisabled).length;
  const pendingDisableCount = visible.filter(
    (c) =>
      c.disabled &&
      !c.disableExecutedAt &&
      (c.origin === "自定义技能" || c.origin === "GitHub外装"),
  ).length;
  const duplicateGroups = useMemo(() => findDuplicateGroups(visible), [visible]);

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
      aside={
        showSystem
          ? `共 ${capabilities.length} 项`
          : `${visible.length} 项 · ${systemCount} 项系统自带已隐藏`
      }
      refresh={{
        ariaLabel: "刷新能力库（重读使用记录并检查外装更新）",
        running: checkAll.isPending,
        disabled: checkAll.isPending,
        statusText: checkAll.isPending
          ? "正在重读使用记录并检查外装更新…"
          : capRefresh.state === "done"
            ? `已更新 ${fmtDateTime(capRefresh.at)}`
            : capRefresh.state === "error"
              ? `刷新没成功：${capRefresh.message}，先看原来的记录`
              : "",
        statusTone: capRefresh.state === "error" ? "error" : "dim",
        onClick: () => checkAll.mutate(),
      }}
    >
      <p className="mb-2 text-xs leading-5 text-[var(--dim)]">
        用过 {usedCount} 项
        {staleCount > 0 && <span className="font-medium text-[var(--warn)]"> · {staleCount} 项超过 90 天没用</span>}
        {bulkUpdateCount > 0 && <span className="font-medium text-[var(--warn)]"> · {bulkUpdateCount} 项有新版本可更新</span>}
        {activeUpdateCount > 0 && <span className="font-medium text-[var(--accent)]"> · {activeUpdateCount} 项更新中</span>}
        {decisionCount > 0 && <span className="font-medium text-[var(--warn)]"> · {decisionCount} 项更新等你拍板</span>}
        {disabledCount > 0 && <span> · 已停用 {disabledCount} 项</span>}
        {pendingDisableCount > 0 && (
          <span className="font-medium text-[var(--warn)]">
            {" "}· {pendingDisableCount} 项待真正停用
          </span>
        )}
        {" · "}点分类展开看每一项，开关是停用。
      </p>

      {(bulkUpdateCount > 0 ||
        staleCheckCount > 0 ||
        activeUpdateCount > 0 ||
        decisionCount > 0) && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-2.5">
          {decisionCount > 0 && (
            <>
              <span
                role="alert"
                className="inline-flex min-w-0 items-start gap-1 text-xs font-medium leading-5 text-[var(--warn)]"
              >
                <TriangleAlert size={13} className="mt-0.5 shrink-0" />
                <span>
                  {decisionItems.every(
                    (c) => requestForItem(c)?.decisionApprovedAt,
                  )
                    ? `${decisionCount} 项更新出现新问题，等你看一眼：`
                    : `${decisionCount} 项更新停下了，等你拍板：`}
                  {updateNames(decisionItems)}。旧版没动、不会自己继续，
                  {bulkUpdateCount > 0
                    ? "下面的一键更新不含这几项。"
                    : "看完原因再决定要不要继续。"}
                </span>
              </span>
              <button
                type="button"
                aria-label="去看待拍板的更新原因"
                onClick={goToDecisionItem}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--warn-bg)] px-3 py-1.5 text-sm font-semibold text-[var(--warn)]"
              >
                去看原因
              </button>
            </>
          )}
          {bulkUpdateCount > 0 ? (
            <button
              type="button"
              aria-label={
                activeUpdateCount > 0 || decisionCount > 0
                  ? `更新其余${bulkUpdateCount}项（不含处理中和待拍板的）`
                  : `一键全部更新（${bulkUpdateCount}项）`
              }
              aria-disabled={requestAllUpdates.isPending}
              onClick={() => {
                if (!requestAllUpdates.isPending) requestAllUpdates.mutate();
              }}
              className={`inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-medium text-[var(--on-accent)] ${
                requestAllUpdates.isPending ? "opacity-50" : ""
              }`}
            >
              <Download size={14} />
              {requestAllUpdates.isPending
                ? "正在排队…"
                : activeUpdateCount > 0 || decisionCount > 0
                  ? `更新其余 ${bulkUpdateCount} 项`
                  : `一键全部更新（${bulkUpdateCount}项）`}
            </button>
          ) : (
            activeUpdateCount > 0 && (
              // 点完一键后按钮原地变状态、不消失：被点的元素被
              // 移除/disabled 会让 iOS 把页面滚回顶部（闪回）。
              <button
                type="button"
                aria-label="更新处理中"
                aria-disabled="true"
                onClick={() => undefined}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-sm font-medium text-[var(--on-accent)] opacity-50"
              >
                <RefreshCw size={14} className="animate-spin" />
                更新处理中…
              </button>
            )
          )}
          {activeUpdateCount > 0 && (
            <span role="status" className="inline-flex min-w-0 items-start gap-1 text-xs leading-5 text-[var(--dim)]">
              <RefreshCw size={12} className="mt-0.5 shrink-0 animate-spin" />
              <span>
                {activeUpdateCount} 项更新排队/处理中（
                {updateNames(activeUpdateItems)}
                ），进度看每一项下面的状态条
              </span>
            </span>
          )}
          {staleCheckCount > 0 && (
            <>
              <span className="text-xs text-[var(--dim)]">
                {staleCheckCount} 项外装超过 14 天没检查更新了
              </span>
              <button
                type="button"
                aria-label="检查全部外装更新"
                onClick={() => checkAll.mutate()}
                disabled={checkAll.isPending}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] disabled:opacity-50"
                style={{ minHeight: "2rem" }}
              >
                <RefreshCw size={12} className={checkAll.isPending ? "animate-spin" : ""} />
                {checkAll.isPending ? "检查中…" : "检查全部"}
              </button>
            </>
          )}
        </div>
      )}
      {updateError && (
        <p role="alert" className="mb-2 text-sm text-red-500">
          没排上队：{updateError}
        </p>
      )}

      <DuplicateMergePanel groups={duplicateGroups} onChanged={onChanged} />
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1">
          <Search size={16} className="shrink-0 text-[var(--dim)]" />
          <input
            aria-label="搜索能力库"
            placeholder="搜能力，比如：视频、消息、购物"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full bg-transparent text-sm outline-none"
          />
        </label>
        <button
          type="button"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((v) => !v)}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-3 text-sm ${
            filtering
              ? "border-transparent bg-[var(--accent)] font-medium text-[var(--on-accent)]"
              : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
          }`}
        >
          <SlidersHorizontal size={14} /> 筛选
        </button>
        <button
          type="button"
          aria-expanded={showAdd}
          onClick={() => {
            setShowAdd((v) => !v);
            setEditingKey(null);
          }}
          className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm text-[var(--accent)]"
        >
          <Plus size={14} /> 登记
        </button>
      </div>

      {showFilters && (
        <div className="mt-2 space-y-3 rounded-[var(--radius)] bg-[var(--surface)] p-3.5">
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
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="按来历筛选">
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
                {o}{" "}
                {o === "系统自带" && !showSystem
                  ? `${systemCount}（已隐藏）`
                  : (originCounts.get(o) ?? 0)}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-sm">
              显示系统自带
              <span className="block text-xs text-[var(--dim)]">
                {showSystem ? `含 ${systemCount} 项系统自带` : `已隐藏 ${systemCount} 项，只看自定义、外装、服务和空间`}
              </span>
            </p>
            <EnableSwitch
              enabled={showSystem}
              disabled={toggleShowSystem.isPending}
              label={showSystem ? "隐藏系统自带" : "显示系统自带"}
              onToggle={() => {
                if (showSystem && origin === "系统自带") setOrigin("全部");
                toggleShowSystem.mutate(!showSystem);
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-[var(--dim)]">
              还没有使用记录 {noRecordCount} 项（没记录不等于没用过）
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
          </div>
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-sm">
              已连接服务
              <span className="block text-xs text-[var(--dim)]">
                消息桥、示例设计服务、GitHub 这些就在下面列表里，绿点是连着
              </span>
            </p>
            <button
              type="button"
              aria-label={servicesRefresh.ariaLabel}
              onClick={servicesRefresh.onClick}
              disabled={servicesRefresh.disabled}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border)] px-2.5 text-xs text-[var(--accent)] disabled:opacity-50"
            >
              <RefreshCw size={13} className={servicesRefresh.running ? "animate-spin" : ""} />
              {servicesRefresh.running ? "刷新中" : "刷新连接"}
            </button>
          </div>
          {servicesRefresh.statusText && (
            <p
              role="status"
              className={`text-xs ${
                servicesRefresh.statusTone === "error"
                  ? "text-red-600 dark:text-red-400"
                  : "text-[var(--dim)]"
              }`}
            >
              {servicesRefresh.statusText}
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              开关和状态怎么算？
            </summary>
            <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
              每项和每整类都能用开关停用。系统自带是软开关：Muse不再主动用它，你开口要用到时会先提醒，本身卸载不了。自定义技能和外装关掉后标「待真正移走/停服务」，Muse在聊天里执行完回写。已连接服务真正断开要去设置里操作。状态有真实使用记录时按记录算，没记录标「估算」。外装有新版时点「更新到新版」，Muse在后台先审改动、防投毒，只装技能内容、不跑安装脚本，备份好旧版再装，审出可疑才找你拍板；更新完不满意可以点「回滚到上一版」。
            </p>
          </details>
        </div>
      )}

      {toggleError && (
        <p role="alert" className="mt-2 text-sm text-red-500">
          没保存成功：{toggleError}
        </p>
      )}
      {checkMessage && (
        <p role="status" className="mt-2 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-2.5 text-sm">
          {checkMessage}
        </p>
      )}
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
            {!showSystem && `（另有 ${systemCount} 项系统自带已隐藏）`}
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
          const catDisabled = group[0]?.categoryDisabled ?? false;
          const open = (filtering || openCats.has(c)) && !closedCats.has(c);
          const warnCount = group.filter(
            (i) =>
              i.updateStatus === "update_available" ||
              requestForItem(i)?.status === "needs_decision" ||
              requestForItem(i)?.status === "failed" ||
              (i.staleDays !== null && !i.disabled) ||
              (i.disabled &&
                !i.disableExecutedAt &&
                (i.origin === "自定义技能" || i.origin === "GitHub外装")),
          ).length;
          return (
            <div key={c} className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] px-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={`${open ? "收起" : "展开"}${c}`}
                  onClick={() => {
                    if (open) {
                      setClosedCats((prev) => new Set(prev).add(c));
                      setOpenCats((prev) => {
                        const next = new Set(prev);
                        next.delete(c);
                        return next;
                      });
                    } else {
                      setClosedCats((prev) => {
                        const next = new Set(prev);
                        next.delete(c);
                        return next;
                      });
                      setOpenCats((prev) => new Set(prev).add(c));
                    }
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <span className="text-sm font-semibold">{c}</span>
                  <span className="truncate text-xs text-[var(--dim)]">
                    {group.length} 项
                    {catDisabled ? " · 整类已停用" : ""}
                    {warnCount > 0 ? ` · ${warnCount} 项要注意` : ""}
                  </span>
                  <ChevronDown
                    size={16}
                    className={`ml-auto shrink-0 text-[var(--dim)] ${open ? "rotate-180" : ""}`}
                  />
                </button>
                <span className="shrink-0 text-xs text-[var(--dim)]">整类</span>
                <EnableSwitch
                  enabled={!catDisabled}
                  disabled={
                    toggleCategory.isPending &&
                    toggleCategory.variables?.category === c
                  }
                  label={catDisabled ? `启用整类${c}` : `停用整类${c}`}
                  onToggle={() =>
                    toggleCategory.mutate({ category: c, disabled: !catDisabled })
                  }
                />
              </div>
              {open && (
                <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
                  {group.map((item) => {
                    const itemOpen = openItem === item.refKey;
                    const itemRequest = requestForItem(item);
                    const itemUpdateRefKey = updateRefKeyForItem(item);
                    const itemRollbackAvailable = rollbackAvailableFor(
                      updateRequests,
                      item.registryRows.map((r) => r.refKey),
                    );
                    const itemUpdateActive =
                      itemRequest?.status === "queued" ||
                      itemRequest?.status === "processing";
                    const itemApprovedRepeatBlock =
                      isApprovedRepeatBlock(itemRequest);
                    const itemNeedsDecision =
                      itemRequest?.status === "needs_decision" &&
                      !itemApprovedRepeatBlock;
                    const itemUpdateFailed =
                      itemRequest?.status === "failed" &&
                      itemRequest.type === "update" &&
                      !itemApprovedRepeatBlock;
                    // 状态条动作按钮始终是同一个元素原地变形
                    // （继续更新→取消排队→重试）：被点的按钮被
                    // 移除会让 iOS 丢焦点把页面滚回顶部。
                    const statusAction =
                      itemRequest?.status === "queued"
                        ? {
                            label: "取消排队",
                            ariaLabel: `取消${item.name}的更新排队`,
                            pending: cancelUpdate.isPending,
                            run: () => cancelUpdate.mutate(itemRequest.id),
                          }
                        : itemNeedsDecision
                          ? {
                              label: requestUpdate.isPending
                                ? "排队中…"
                                : "继续更新",
                              ariaLabel: `确认继续更新${item.name}`,
                              pending: requestUpdate.isPending,
                              run: () => requestUpdate.mutate(itemUpdateRefKey),
                            }
                          : itemUpdateFailed
                            ? {
                                label: requestUpdate.isPending
                                  ? "排队中…"
                                  : "重试",
                                ariaLabel: `重试更新${item.name}`,
                                pending: requestUpdate.isPending,
                                run: () => requestUpdate.mutate(itemUpdateRefKey),
                              }
                            : itemRequest?.status === "failed" &&
                                itemRequest.type === "rollback" &&
                                itemRollbackAvailable
                              ? {
                                  label: requestRollback.isPending
                                    ? "排队中…"
                                    : "重试回滚",
                                  ariaLabel: `重试回滚${item.name}`,
                                  pending: requestRollback.isPending,
                                  run: () =>
                                    requestRollback.mutate(itemUpdateRefKey),
                                }
                              : null;
                    const usageBadge =
                      itemRequest?.status === "queued" ||
                      itemRequest?.status === "processing" ? (
                        <span className="rounded-full bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs font-semibold text-[var(--accent)]">
                          {itemRequest.type === "rollback"
                            ? "回滚中"
                            : itemRequest.status === "queued"
                              ? "更新排队中"
                              : "更新中"}
                        </span>
                      ) : itemApprovedRepeatBlock ? (
                        <span className="rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--warn)]">
                          不用再点
                        </span>
                      ) : itemRequest?.status === "needs_decision" ? (
                        <span className="rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--warn)]">
                          {itemRequest.decisionApprovedAt
                            ? "新问题待看"
                            : "待拍板"}
                        </span>
                      ) : itemRequest?.status === "failed" &&
                        item.updateStatus === "update_available" ? (
                        <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-950 dark:text-red-300">
                          更新失败
                        </span>
                      ) : item.updateStatus === "update_available" ? (
                        <span className="rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--warn)]">
                          可更新
                        </span>
                      ) : itemRequest?.status === "done" &&
                        (daysSince(itemRequest.finishedAt, Date.now()) ??
                          999) <= 7 ? (
                        <span className="rounded-full bg-[var(--good-bg)] px-1.5 py-0.5 text-xs font-semibold text-[var(--good)]">
                          {itemRequest.type === "rollback"
                            ? "已回滚"
                            : "已更新"}
                        </span>
                      ) : item.staleDays !== null && !item.disabled ? (
                        <span className="rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--warn)]">
                          {item.staleDays} 天没用了
                        </span>
                      ) : item.useCount > 0 ? (
                        <span className="rounded-full bg-[var(--good-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--good)]">
                          用过 {item.useCount} 次
                        </span>
                      ) : null;
                    return (
                      <li
                        key={item.refKey}
                        id={capabilityDomId(item)}
                        className="scroll-mt-24 py-2.5"
                      >
                        <div className="flex items-start gap-1.5">
                          <button
                            type="button"
                            aria-expanded={itemOpen}
                            aria-label={`${itemOpen ? "收起" : "展开"}${item.name}详情`}
                            onClick={() => setOpenItem(itemOpen ? null : item.refKey)}
                            className={`min-w-0 flex-1 text-left ${
                              item.disabled || item.categoryDisabled
                                ? "opacity-50"
                                : item.status === "没用过" && item.useCount === 0
                                  ? "opacity-70"
                                  : ""
                            }`}
                            style={{ minHeight: "1.5rem" }}
                          >
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              {item.connection && (
                                <span
                                  aria-hidden
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor:
                                      item.connection === "connected"
                                        ? "var(--good)"
                                        : item.connection === "unknown"
                                          ? "var(--warn)"
                                          : "var(--dim)",
                                    opacity: item.connection === "not_connected" ? 0.45 : 1,
                                  }}
                                />
                              )}
                              <span className="text-sm font-semibold">{item.name}</span>
                              <span className="rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs text-[var(--dim)]">
                                {item.origin}
                              </span>
                              {usageBadge}
                              {(item.disabled || item.categoryDisabled) && (
                                <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
                                  {!item.disabled
                                    ? "整类停用（仅标记）"
                                    : item.origin === "系统自带"
                                      ? "软停用"
                                      : item.origin === "自定义技能" || item.origin === "GitHub外装"
                                        ? item.disableExecutedAt
                                          ? "已真停用"
                                          : "待真停用"
                                        : "已标记停用"}
                                </span>
                              )}
                              <ChevronDown
                                size={15}
                                className={`ml-auto shrink-0 text-[var(--dim)] ${itemOpen ? "rotate-180" : ""}`}
                              />
                            </span>
                            {item.description && !itemOpen && (
                              <span className="mt-0.5 line-clamp-1 block text-xs leading-5 text-[var(--dim)]">
                                {item.description}
                              </span>
                            )}
                          </button>
                          <EnableSwitch
                            enabled={!item.disabled}
                            disabled={
                              toggleItem.isPending &&
                              (toggleItem.variables?.refKeys.includes(
                                item.registryRefKey ?? item.refKey,
                              ) ??
                                false)
                            }
                            label={item.disabled ? `启用${item.name}` : `停用${item.name}`}
                            onToggle={() =>
                              toggleItem.mutate({
                                refKeys:
                                  item.registryRows.length > 0
                                    ? item.registryRows.map((r) => r.refKey)
                                    : [item.refKey],
                                disabled: !item.disabled,
                              })
                            }
                          />
                        </div>
                        {itemOpen && (
                          <div className="mt-1.5 space-y-1 text-xs leading-5 text-[var(--dim)]">
                            {item.description && <p>{item.description}</p>}
                            <p>
                              状态 {item.status}
                              {item.statusEstimated ? "（估算，还没使用记录）" : ""}
                              {item.useCount > 0
                                ? ` · 最近一次用 ${fmtDay(item.lastUsedAt)}，共 ${item.useCount} 次`
                                : " · 还没有使用记录"}
                              {item.connection
                                ? ` · ${item.connection === "connected" ? "已连接" : item.connection === "unknown" ? "连接状态未知" : "未连接"}`
                                : ""}
                              {item.subName ? ` · ${item.subName}` : ""}
                            </p>
                            {(item.installedAt || item.version || item.sourceUrl) && (
                              <p className="flex flex-wrap items-center gap-x-2.5">
                                {item.installedAt && (
                                  <span>
                                    {item.origin === "已连接服务" ? "连接" : "安装"}{" "}
                                    <span className="mono">{item.installedAt}</span>
                                  </span>
                                )}
                                {item.version &&
                                  item.version !== item.installedAt && (
                                    <span className="mono">{item.version}</span>
                                  )}
                                {safeHref(item.sourceUrl) && (
                                  <a
                                    href={safeHref(item.sourceUrl) ?? undefined}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)]"
                                  >
                                    来源 <ExternalLink size={12} />
                                  </a>
                                )}
                              </p>
                            )}
                            {item.origin === "GitHub外装" && item.sourceUrl && (
                              <>
                                <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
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
                                      ? ` · ${fmtDateTime(item.updateCheckedAt)}查`
                                      : ""}
                                  </span>
                                  {/* 待拍板/失败/处理中时只留状态条里的
                                      继续/重试/取消，不再同时露检查更新和
                                      更新到新版两个重复入口。 */}
                                  {!itemUpdateActive &&
                                    !itemNeedsDecision &&
                                    !itemUpdateFailed && (
                                      <button
                                        type="button"
                                        aria-label={`检查${item.name}的更新`}
                                        aria-disabled={checkOne.isPending}
                                        onClick={() => {
                                          if (!checkOne.isPending)
                                            checkOne.mutate(
                                              item.registryRefKey ?? item.refKey,
                                            );
                                        }}
                                        className={`inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--accent)] ${
                                          checkOne.isPending ? "opacity-50" : ""
                                        }`}
                                        style={{ minHeight: "2rem" }}
                                      >
                                        <RefreshCw
                                          size={12}
                                          className={
                                            checkOne.isPending &&
                                            checkOne.variables ===
                                              (item.registryRefKey ?? item.refKey)
                                              ? "animate-spin"
                                              : ""
                                          }
                                        />
                                        {checkOne.isPending &&
                                        checkOne.variables ===
                                          (item.registryRefKey ?? item.refKey)
                                          ? "检查中…"
                                          : "检查更新"}
                                      </button>
                                    )}
                                  {((item.updateStatus === "update_available" &&
                                    !itemNeedsDecision &&
                                    !itemUpdateFailed &&
                                    !itemApprovedRepeatBlock) ||
                                    itemUpdateActive) && (
                                    <button
                                      type="button"
                                      aria-label={`更新${item.name}到新版`}
                                      aria-disabled={
                                        itemUpdateActive || requestUpdate.isPending
                                      }
                                      onClick={() => {
                                        // 不用 disabled：被点的按钮一旦
                                        // disabled，iOS 会丢焦点滚回顶部。
                                        if (
                                          !itemUpdateActive &&
                                          !requestUpdate.isPending
                                        )
                                          requestUpdate.mutate(itemUpdateRefKey);
                                      }}
                                      className={`inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-[var(--on-accent)] ${
                                        itemUpdateActive ||
                                        (requestUpdate.isPending &&
                                          requestUpdate.variables ===
                                            itemUpdateRefKey)
                                          ? "opacity-50"
                                          : ""
                                      }`}
                                      style={{ minHeight: "2rem" }}
                                    >
                                      <Download size={12} />
                                      {itemRequest?.status === "queued"
                                        ? "已排队"
                                        : itemRequest?.status === "processing"
                                          ? "更新中…"
                                          : requestUpdate.isPending &&
                                              requestUpdate.variables ===
                                                itemUpdateRefKey
                                            ? "排队中…"
                                            : "更新到新版"}
                                    </button>
                                  )}
                                  {itemRollbackAvailable &&
                                    !itemUpdateActive &&
                                    !itemNeedsDecision && (
                                      <button
                                        type="button"
                                        aria-label={`回滚${item.name}到上一版`}
                                        aria-disabled={requestRollback.isPending}
                                        onClick={() => {
                                          if (!requestRollback.isPending)
                                            requestRollback.mutate(itemUpdateRefKey);
                                        }}
                                        className={`inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-1 text-xs font-medium text-[var(--dim)] ${
                                          requestRollback.isPending &&
                                          requestRollback.variables ===
                                            itemUpdateRefKey
                                            ? "opacity-50"
                                            : ""
                                        }`}
                                        style={{ minHeight: "2rem" }}
                                      >
                                        <RotateCcw size={12} />
                                        {requestRollback.isPending &&
                                        requestRollback.variables ===
                                          itemUpdateRefKey
                                          ? "排队中…"
                                          : "回滚到上一版"}
                                      </button>
                                    )}
                                </p>
                                {itemRequest &&
                                  (itemRequest.status !== "done" &&
                                  itemRequest.status !== "cancelled"
                                    ? true
                                    : (daysSince(itemRequest.finishedAt, Date.now()) ??
                                        999) <= 7) && (
                                  <div
                                    role={
                                      itemRequest.status === "failed" ||
                                      itemRequest.status === "needs_decision"
                                        ? "alert"
                                        : "status"
                                    }
                                    aria-live="polite"
                                    className={`flex items-start gap-1.5 rounded-[var(--radius)] px-2.5 py-2 text-xs leading-5 ${
                                      itemRequest.status === "done"
                                        ? "bg-[var(--good-bg)] font-medium text-[var(--good)]"
                                        : itemRequest.status === "needs_decision" ||
                                            itemRequest.status === "failed"
                                          ? "bg-[var(--warn-bg)] font-medium text-[var(--warn)]"
                                          : "bg-[var(--surface-alt)] text-[var(--dim)]"
                                    }`}
                                  >
                                    {itemRequest.status === "processing" ? (
                                      <RefreshCw
                                        size={13}
                                        className="mt-0.5 shrink-0 animate-spin"
                                      />
                                    ) : itemRequest.status === "done" ? (
                                      <CircleCheck
                                        size={13}
                                        className="mt-0.5 shrink-0"
                                      />
                                    ) : itemRequest.status === "needs_decision" ||
                                      itemRequest.status === "failed" ? (
                                      <TriangleAlert
                                        size={13}
                                        className="mt-0.5 shrink-0"
                                      />
                                    ) : (
                                      <Download
                                        size={13}
                                        className="mt-0.5 shrink-0"
                                      />
                                    )}
                                    <span className="min-w-0 flex-1">
                                      {itemRequest.status === "queued" &&
                                        (itemRequest.decisionApprovedAt
                                          ? `你已拍板，更新已排队（${fmtDateTime(itemRequest.requestedAt)}），Muse马上在后台处理。关掉页面再回来还是这个状态，不用重复点。`
                                          : `${itemRequest.type === "rollback" ? "回滚" : "更新"}已排队（${fmtDateTime(itemRequest.requestedAt)}），Muse马上在后台处理，不用去聊天里说。`)}
                                      {itemRequest.status === "processing" &&
                                        (itemRequest.decisionApprovedAt
                                          ? `你已拍板，Muse处理中（${fmtDateTime(itemRequest.startedAt)}开始）：只读拉新版、审改动防投毒、备份旧版再装，只装技能内容不跑脚本。关掉页面再回来还是这个状态，不用重复点；如果还是同一个问题拦住，不会再变回待拍板，会停下写清原因。`
                                          : `Muse处理中（${fmtDateTime(itemRequest.startedAt)}开始）：只读拉新版、审改动防投毒、备份旧版再装，只装技能内容不跑脚本；审出可疑会停下来找你拍板。`)}
                                      {itemRequest.status === "done" &&
                                        `${itemRequest.type === "rollback" ? "已回滚到上一版，不用再点" : itemRequest.decisionApprovedAt ? "你已拍板的那次更新已完成，不用再点" : "已更新完成，不用再点"}（${fmtDateTime(itemRequest.finishedAt)}）${itemRequest.toVersion ? ` · 新版本 ${itemRequest.toVersion}` : ""}${itemRequest.resultSummary ? `：${itemRequest.resultSummary.replace(/。$/, "")}` : ""}${itemRequest.type === "update" && itemRollbackAvailable ? "。不满意可以点「回滚到上一版」。" : "。"}`}
                                      {itemRequest.status === "needs_decision" &&
                                        !itemApprovedRepeatBlock && (
                                        <span className="block space-y-1">
                                          <span className="block font-semibold">
                                            {itemRequest.decisionApprovedAt
                                              ? "更新停下了，这次是新问题，等你看一眼（"
                                              : "更新停下了，等你拍板（"}
                                            {fmtDateTime(itemRequest.finishedAt)}）
                                          </span>
                                          {decisionExplanation(itemRequest).map(
                                            (line) => (
                                              <span key={line} className="block">
                                                {line}
                                              </span>
                                            ),
                                          )}
                                        </span>
                                      )}
                                      {(itemRequest.status === "failed" ||
                                        (itemRequest.status ===
                                          "needs_decision" &&
                                          itemApprovedRepeatBlock)) &&
                                        (itemApprovedRepeatBlock
                                          ? `更新停下了（${fmtDateTime(itemRequest.finishedAt)}）：${itemRequest.resultSummary ?? "已拍板处理过，还是被同一个问题拦住，不再反复让你点。旧版原样还在。"}`
                                          : `${itemRequest.type === "rollback" ? "回滚" : "更新"}失败：${itemRequest.resultSummary ?? "没处理成"}。旧版原样还在，可以点「重试」再试一次。`)}
                                      {itemRequest.status === "cancelled" &&
                                        `已取消排队（${fmtDateTime(itemRequest.finishedAt)}），旧版没动。`}
                                    </span>
                                    {statusAction && (
                                      <button
                                        type="button"
                                        aria-label={statusAction.ariaLabel}
                                        aria-disabled={statusAction.pending}
                                        onClick={() => {
                                          if (!statusAction.pending)
                                            statusAction.run();
                                        }}
                                        className={`shrink-0 self-start rounded-full px-3 py-1 text-xs font-semibold ${
                                          itemRequest.status === "queued"
                                            ? "border border-[var(--border)] bg-[var(--surface)] font-medium text-[var(--dim)]"
                                            : "bg-[var(--accent)] text-[var(--on-accent)]"
                                        } ${statusAction.pending ? "opacity-50" : ""}`}
                                        style={{ minHeight: "2rem" }}
                                      >
                                        {statusAction.label}
                                      </button>
                                    )}
                                  </div>
                                )}
                                {checkFeedback &&
                                  checkFeedback.refKey ===
                                    (item.registryRefKey ?? item.refKey) && (
                                    <p
                                      role={
                                        checkFeedback.state === "error"
                                          ? "alert"
                                          : "status"
                                      }
                                      aria-live="polite"
                                      className={`flex items-start gap-1.5 rounded-[var(--radius)] px-2.5 py-2 text-xs leading-5 ${
                                        checkFeedback.state === "error"
                                          ? "bg-[var(--warn-bg)] font-medium text-[var(--warn)]"
                                          : checkFeedback.state === "done"
                                            ? "bg-[var(--good-bg)] font-medium text-[var(--good)]"
                                            : "bg-[var(--surface-alt)] text-[var(--dim)]"
                                      }`}
                                    >
                                      {checkFeedback.state === "checking" ? (
                                        <RefreshCw
                                          size={13}
                                          className="mt-0.5 shrink-0 animate-spin"
                                        />
                                      ) : checkFeedback.state === "error" ? (
                                        <TriangleAlert
                                          size={13}
                                          className="mt-0.5 shrink-0"
                                        />
                                      ) : (
                                        <CircleCheck
                                          size={13}
                                          className="mt-0.5 shrink-0"
                                        />
                                      )}
                                      <span>
                                        {checkFeedback.state === "done" &&
                                          `刚查完（${fmtDateTime(checkFeedback.at)}）：`}
                                        {checkFeedback.message}
                                      </span>
                                    </p>
                                  )}
                              </>
                            )}
                            {item.note && <p>{item.note}</p>}
                            {(item.disabled || item.categoryDisabled) && (
                              <p className="text-[var(--warn)]">
                                {item.disabled
                                  ? disabledHint(item)
                                  : "当前属于「整类停用」软标记，不会自动加入逐项移走/停服务队列；如需真正移走或停服务，请单独关闭该项开关。"}
                              </p>
                            )}
                            <p className="flex items-center gap-1 pt-0.5">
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
                                className="inline-flex items-center gap-1 rounded-full px-2 text-xs font-medium text-[var(--accent)]"
                              >
                                <Pencil size={13} /> 编辑
                              </button>
                            </p>
                          </div>
                        )}
                        {editingKey === item.refKey && (
                          <CapabilityForm
                            initial={item}
                            onDone={() => setEditingKey(null)}
                            onChanged={onChanged}
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })
      )}
    </Section>
  );
}

function capabilityDomId(item: CapabilityItem): string {
  return item.pin ? `item-${item.pin.kind}-${item.pin.refKey}` : `item-cap-${item.refKey}`;
}

// 胶囊单选组：代替原生下拉（手机上原生弹窗又丑又难选）。用真
// radio 保证键盘方向键、读屏和表单语义都正常，只把外观做成胶囊。
function ChipRadioGroup<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-xs text-[var(--dim)]">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => (
          <label key={option} className="relative cursor-pointer">
            <input
              type="radio"
              name={name}
              value={option}
              aria-label={`${label}：${option}`}
              checked={value === option}
              onChange={() => onChange(option)}
              className="peer absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent"
            />
            <span className="inline-flex min-h-10 items-center rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--dim)] peer-checked:border-transparent peer-checked:bg-[var(--accent)] peer-checked:font-medium peer-checked:text-[var(--on-accent)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent)] peer-focus-visible:ring-offset-1">
              {option}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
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
  const formId = useId().replace(/[^a-zA-Z0-9]/g, "");

  const save = useMutation({
    mutationFn: () => {
      // Editing a snapshot-derived item: fields still equal to the
      // derived default are omitted, so saving (say) a note does not
      // freeze the snapshot's name/category/description into the
      // registry where later snapshot updates could never reach them.
      // Status is omitted when it is the usage-derived value, so the
      // registered estimate underneath is not overwritten either.
      const derived = initial && !initial.standalone ? initial.derived : null;
      return api.upsertCapability({
        refKey: initial ? (initial.registryRefKey ?? initial.refKey) : "",
        fields: {
          ...(derived && name.trim() === derived.name
            ? {}
            : { name: name.trim() }),
          ...(derived && category === derived.category ? {} : { category }),
          ...(derived && origin === derived.origin ? {} : { origin }),
          ...(derived && description.trim() === derived.description
            ? {}
            : { description: description.trim() }),
          sourceUrl: sourceUrl.trim(),
          installedAt,
          version: version.trim(),
          ...(initial && initial.useCount > 0 && status === initial.status
            ? {}
            : { status }),
          note: note.trim(),
        },
      });
    },
    onSuccess: () => {
      onChanged();
      onDone();
    },
    onError: (error) => setFormError(error.message),
  });
  const remove = useMutation({
    // Delete every registry row behind the card: deleting only the
    // first left the other rows' overrides/usage in place, so
    // 恢复默认 did not actually restore defaults on merged cards.
    mutationFn: async () => {
      const refKeys = initial?.registryRows.map((r) => r.refKey) ?? [];
      for (const refKey of refKeys) {
        await api.deleteCapability({ refKey });
      }
    },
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
        <label htmlFor={`cap-${formId}-name`} className={labelClass}>
          名称
        </label>
        <input
          id={`cap-${formId}-name`}
          {...FIELDS.upsertCapability.fields.name}
          aria-label="能力名称"
          placeholder="比如：示例视频编辑器"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
      </div>
      <ChipRadioGroup
        label="用途分类"
        name={`cap-${formId}-category`}
        options={CAPABILITY_CATEGORIES}
        value={category}
        onChange={setCategory}
      />
      <ChipRadioGroup
        label="来历"
        name={`cap-${formId}-origin`}
        options={CAPABILITY_ORIGINS}
        value={origin}
        onChange={setOrigin}
      />
      <ChipRadioGroup
        label="状态"
        name={`cap-${formId}-status`}
        options={CAPABILITY_STATUSES}
        value={status}
        onChange={setStatus}
      />
      <div>
        <label htmlFor={`cap-${formId}-desc`} className={labelClass}>
          一句话用途
        </label>
        <input
          id={`cap-${formId}-desc`}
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
          <label htmlFor={`cap-${formId}-date`} className={labelClass}>
            安装/连接日期
          </label>
          <input
            id={`cap-${formId}-date`}
            {...FIELDS.upsertCapability.fields.installedAt}
            type="date"
            aria-label="安装或连接日期"
            value={installedAt}
            onChange={(e) => setInstalledAt(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor={`cap-${formId}-version`} className={labelClass}>
            版本
          </label>
          <input
            id={`cap-${formId}-version`}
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
        <label htmlFor={`cap-${formId}-source`} className={labelClass}>
          来源链接
        </label>
        <input
          id={`cap-${formId}-source`}
          {...FIELDS.upsertCapability.fields.sourceUrl}
          aria-label="来源链接"
          placeholder="https://github.com/…（可不填）"
          value={sourceUrl}
          onChange={(e) => setSourceUrl(e.target.value)}
          className={inputClass}
        />
      </div>
      <div>
        <label htmlFor={`cap-${formId}-note`} className={labelClass}>
          备注
        </label>
        <input
          id={`cap-${formId}-note`}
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
        {initial && initial.registryRows.length > 0 &&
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
  refresh,
  focusId,
}: {
  snapshot: Snapshot;
  pinProps: PinPropsFn;
  refresh: SectionRefreshProp;
  focusId: string | null;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const max = Math.max(1, ...snapshot.dirs.map((d) => d.bytes));
  const TOP = 5;
  // Sort here instead of trusting collector order: the fold promises
  // 只看最大的 5 个，and the bar widths assume the first row is biggest.
  const sortedDirs = [...snapshot.dirs].sort((a, b) => b.bytes - a.bytes);
  useEffect(() => {
    if (focusId?.startsWith("item-dir-")) {
      const name = focusId.slice("item-dir-".length);
      if (sortedDirs.findIndex((d) => d.name === name) >= TOP) setShowAll(true);
      setExpanded(name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);
  const visibleDirs = showAll ? sortedDirs : sortedDirs.slice(0, TOP);
  const hiddenCount = sortedDirs.length - visibleDirs.length;
  return (
    <Section
      id="sec-dirs"
      icon={<FolderOpen size={18} />}
      title="工作区文件"
      aside={`${fmtBytes(snapshot.workspaceTotalBytes)} · ${snapshot.workspaceFileCount.toLocaleString("zh-CN")} 个文件`}
      refresh={refresh}
    >
      <div className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-1">
        {snapshot.dirs.length === 0 ? (
          <p className="py-3 text-sm text-[var(--dim)]">暂无目录数据</p>
        ) : (
          <>
            <ul className="divide-y divide-[var(--border)]">
              {visibleDirs.map((d) => {
                const open = expanded === d.name;
                return (
                  <li key={d.name} id={`item-dir-${d.name}`} className="scroll-mt-24 py-2.5">
                    <div className="flex items-start gap-1.5">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={`${open ? "收起" : "展开"}目录 ${d.name} 的大文件`}
                        onClick={() => setExpanded(open ? null : d.name)}
                        className="min-w-0 flex-1 text-left"
                        style={{ minHeight: "1.5rem" }}
                      >
                        <span className="flex items-baseline gap-2">
                          <span className="mono min-w-0 break-all text-sm font-semibold">{d.name}</span>
                          <span className="mono shrink-0 text-sm text-[var(--accent)]">
                            {fmtBytes(d.bytes)}
                          </span>
                          <span className="shrink-0 text-xs text-[var(--dim)]">
                            {d.fileCount.toLocaleString("zh-CN")} 个文件
                          </span>
                          <ChevronDown
                            size={15}
                            className={`ml-auto shrink-0 text-[var(--dim)] ${open ? "rotate-180" : ""}`}
                          />
                        </span>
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
                      <div className="mt-2">
                        {d.description && (
                          <p className="mb-1.5 text-xs text-[var(--dim)]">{d.description}</p>
                        )}
                        <ul className="space-y-1">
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
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {(hiddenCount > 0 || showAll) && sortedDirs.length > TOP && (
              <button
                type="button"
                aria-expanded={showAll}
                onClick={() => setShowAll((v) => !v)}
                className="flex w-full items-center gap-1 border-t border-[var(--border)] py-2 text-sm text-[var(--dim)]"
              >
                {showAll ? "只看最大的 5 个" : `其余 ${hiddenCount} 个目录`}
                <ChevronDown
                  size={15}
                  className={`ml-auto ${showAll ? "rotate-180" : ""}`}
                />
              </button>
            )}
            <p className="border-t border-[var(--border)] py-2 text-xs text-[var(--dim)]">
              文件数不含 node_modules 等缓存；点目录看里面最大的文件。
            </p>
          </>
        )}
      </div>
    </Section>
  );
}

function MemorySection({
  snapshot,
  refresh,
}: {
  snapshot: Snapshot;
  refresh: SectionRefreshProp;
}) {
  const m = snapshot.memory;
  const stats: Array<[string, string]> = [
    [String(m.longTermEntries), "长期记忆"],
    [String(m.dailyNoteCount), "每日记录"],
    [(m.latestDailyDate ?? "—").replace(/^\d{4}-/, ""), "最近一篇"],
    [`${m.peopleCount}人·${m.groupsCount}组`, "人物/群组"],
  ];
  return (
    <Section
      id="sec-memory"
      icon={<Brain size={18} />}
      title="记忆概览"
      aside={m.lastUpdated ? `更新于 ${fmtDateTime(m.lastUpdated)}` : undefined}
      refresh={refresh}
      collapsible
      defaultOpen={false}
    >
      <div className="grid grid-cols-4 gap-2">
        {stats.map(([value, label]) => (
          <div
            key={label}
            className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2.5 text-center"
          >
            <p className="mono truncate text-base font-semibold text-[var(--accent)]">
              {value}
            </p>
            <p className="mt-0.5 truncate text-xs text-[var(--dim)]">{label}</p>
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-[var(--dim)]">只看数量，正文不在这里铺。</p>
    </Section>
  );
}
