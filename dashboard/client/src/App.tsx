import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Blocks, FolderOpen, Gauge, Monitor, Moon, RefreshCw, Sun, Target } from "lucide-react";
import { api } from "./api";
import { SCROLL_KEY, TAB_KEY, THEME_KEY, fmtDateTime, initialTab, initialTheme, refreshErrorText, sessionGet, sessionSet, storageSet, tabForTarget, type AgentSection, type PinKind, type SectionRefreshProp, type TabKey, type ThemePref } from "./shared";
import { QuotaSection } from "./QuotaSection";
import { AlertsCard, SummaryStrip, buildHealthAlerts } from "./HealthAlerts";
import { PinnedSection, ProjectsSection, SpacesSection, TasksSection } from "./OverviewSections";
import { buildCapabilities } from "./capabilityModel";
import { CapabilitySection } from "./CapabilitySection";
import { DirsSection, MemorySection } from "./FilesSections";

import { RefreshStatusLine, SafeAreaTopScrim } from "@hatch/space-sdk/client";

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
