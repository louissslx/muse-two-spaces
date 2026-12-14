import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type State = ApiResponse<typeof api, "getState">;
type Item = NonNullable<State["scan"]>["items"][number];
type TrashItem = State["trash"][number];
type Preview = NonNullable<ApiResponse<typeof api, "previewItem">["preview"]>;
type Tier = Item["tier"];

const TIER_META: Record<
  Tier,
  { label: string; desc: string; color: string }
> = {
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

function fmtSize(bytes: number): string {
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

function fmtDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function fmtDateTime(ms: number): string {
  const d = new Date(ms);
  return `${fmtDate(ms)} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

function fmtAgo(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60 * 60 * 1000) return "刚刚";
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  const days = Math.floor(diff / (24 * 60 * 60 * 1000));
  return days <= 30 ? `${days} 天前` : fmtDate(ms);
}

function parentDir(displayPath: string): string {
  const idx = displayPath.lastIndexOf("/");
  return idx > 0 ? displayPath.slice(0, idx) : displayPath;
}

type Tab = "clean" | "trash" | "log";
type LedgerFilter = "all" | "purged" | "in_trash" | "restored";
type ConfirmKind = "trash" | "restore" | "purge" | null;

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ["state"],
    queryFn: () => api.getState({}),
    refetchInterval: (query) =>
      query.state.data?.ops.some((op) => op.status === "pending") ? 3000 : false,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  const [tab, setTab] = useState<Tab>("clean");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [trashSelected, setTrashSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [sortAsc, setSortAsc] = useState(false);
  const [bigOnly, setBigOnly] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set(["green"]));
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<ConfirmKind>(null);
  const [purgeAck, setPurgeAck] = useState(false);
  const [lineInputs, setLineInputs] = useState<{
    clean: string | null;
    growth: string | null;
    dir: string | null;
  }>({ clean: null, growth: null, dir: null });
  const [thresholdError, setThresholdError] = useState("");
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>("all");
  const [bigShowAll, setBigShowAll] = useState(false);
  const [preview, setPreview] = useState<{
    title: string;
    subtitle: string;
    reason: string;
    data: Preview | null;
    itemId: number | null;
    tier: Tier | null;
    opId: number | null;
  } | null>(null);
  const autoScanned = useRef(false);

  const scan = useMutation({
    mutationFn: () => api.scan({}),
    onSuccess: (result) => {
      setSelected(new Set());
      setNotice(
        result.ops.some((op) => op.kind === "scan" && op.status === "pending")
          ? "正在后台帮你扫描，扫完页面会自动更新。扫描只看不动，不会删任何东西。"
          : "扫描完成。只看不动，没有删除任何东西。",
      );
    },
    onError: (e) => setNotice(`扫描失败：${e instanceof Error ? e.message : "未知错误"}`),
    onSettled: invalidate,
  });

  useEffect(() => {
    if (state.data && !state.data.scan && !autoScanned.current && !scan.isPending) {
      autoScanned.current = true;
      scan.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.data]);

  const seenOps = useRef<Set<number> | null>(null);
  useEffect(() => {
    if (!state.data) return;
    if (seenOps.current === null) {
      seenOps.current = new Set(
        state.data.ops.filter((op) => op.status !== "pending").map((op) => op.id),
      );
      return;
    }
    for (const op of state.data.ops) {
      if (op.status === "pending" || seenOps.current.has(op.id)) continue;
      seenOps.current.add(op.id);
      const result = op.result ? (JSON.parse(op.result) as Record<string, unknown>) : {};
      if (op.status === "failed") {
        setNotice(
          typeof result.error === "string" ? result.error : "后台处理失败，请重试",
        );
        continue;
      }
      if (op.kind === "scan") {
        setNotice("后台扫描完成。只看不动，没有删除任何东西。");
      } else if (op.kind === "preview") {
        const previewData = result.preview as Preview | undefined;
        if (previewData)
          setPreview((p) => (p && p.opId === op.id ? { ...p, data: previewData } : p));
      } else {
        const verb =
          op.kind === "trash" ? "已移入回收站" : op.kind === "restore" ? "已恢复" : "已彻底删除，释放";
        const okCount = typeof result.okCount === "number" ? result.okCount : 0;
        const totalBytes = typeof result.totalBytes === "number" ? result.totalBytes : 0;
        const errors = Array.isArray(result.errors) ? (result.errors as string[]) : [];
        setNotice(
          `${verb} ${okCount} 项，共 ${fmtSize(totalBytes)}` +
            (errors.length ? `。${errors.length} 项失败：${errors.join("；")}` : ""),
        );
        setSelected(new Set());
        setTrashSelected(new Set());
      }
    }
  }, [state.data]);

  const setThreshold = useMutation({
    mutationFn: (args: { thresholdMB: number; growthMB: number; dirMB: number }) =>
      api.setThreshold(args),
    onSuccess: () => {
      setLineInputs({ clean: null, growth: null, dir: null });
      setThresholdError("");
      setNotice("提醒线已保存。超过线会在这里提醒你，每周自动扫描后也会提醒；只提醒，绝不自动删除。");
    },
    onError: (e) =>
      setThresholdError(`保存失败：${e instanceof Error ? e.message : "未知错误"}`),
    onSettled: invalidate,
  });

  const previewItem = useMutation({
    mutationFn: (item: Item) => api.previewItem({ itemId: item.id }),
    onSuccess: (result) =>
      setPreview((p) =>
        p ? { ...p, data: result.preview, opId: result.opId } : p,
      ),
    onError: (e) =>
      setNotice(`没打开成功：${e instanceof Error ? e.message : "未知错误"}`),
    onSettled: invalidate,
  });
  const previewTrash = useMutation({
    mutationFn: (item: TrashItem) => api.previewTrashItem({ trashId: item.id }),
    onSuccess: (result) =>
      setPreview((p) =>
        p ? { ...p, data: result.preview, opId: result.opId } : p,
      ),
    onError: (e) =>
      setNotice(`没打开成功：${e instanceof Error ? e.message : "未知错误"}`),
  });

  const afterOp = (verb: string) => (r: ApiResponse<typeof api, "moveToTrash">) => {
    if (r.pending) {
      setNotice("正在后台处理，完成后页面会自动更新。");
      setConfirm(null);
      setPurgeAck(false);
      return;
    }
    const parts = [`${verb} ${r.okCount} 项，共 ${fmtSize(r.totalBytes)}`];
    if (r.failCount > 0) parts.push(`${r.failCount} 项失败：${r.errors.join("；")}`);
    setNotice(parts.join("。"));
    setConfirm(null);
    setPurgeAck(false);
  };
  const opError = (e: unknown) =>
    setNotice(`操作失败：${e instanceof Error ? e.message : "未知错误"}`);

  const moveToTrash = useMutation({
    mutationFn: (ids: number[]) => api.moveToTrash({ itemIds: ids }),
    onSuccess: (r) => {
      afterOp("已移入回收站")(r);
      setSelected(new Set());
    },
    onError: opError,
    onSettled: invalidate,
  });
  const restore = useMutation({
    mutationFn: (ids: number[]) => api.restoreTrash({ trashIds: ids }),
    onSuccess: (r) => {
      afterOp("已恢复")(r);
      setTrashSelected(new Set());
    },
    onError: opError,
    onSettled: invalidate,
  });
  const purge = useMutation({
    mutationFn: (ids: number[]) => api.purgeTrash({ trashIds: ids }),
    onSuccess: (r) => {
      afterOp("已彻底删除，释放")(r);
      setTrashSelected(new Set());
    },
    onError: opError,
    onSettled: invalidate,
  });

  const data = state.data;
  const items = useMemo(() => data?.scan?.items ?? [], [data]);
  const selectedItems = useMemo(() => {
    const byPath = new Map<string, Item>();
    for (const item of items) {
      if (!selected.has(item.id)) continue;
      const existing = byPath.get(item.path);
      if (!existing || (existing.tier === "red" && item.tier !== "red"))
        byPath.set(item.path, item);
    }
    return [...byPath.values()].sort((a, b) => b.size - a.size);
  }, [items, selected]);
  const selectedBytes = selectedItems.reduce((s, i) => s + i.size, 0);
  const trashSelectedItems = (data?.trash ?? []).filter((t) => trashSelected.has(t.id));
  const trashSelectedBytes = trashSelectedItems.reduce((s, t) => s + t.size, 0);

  const toggleSelect = (item: Item) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };
  const toggleTrashSelect = (id: number) => {
    setTrashSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleExpanded = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openPreview = (item: Item) => {
    setPreview({
      title: item.name,
      subtitle: item.displayPath,
      reason: item.reason,
      data: null,
      itemId: item.id,
      tier: item.tier,
      opId: null,
    });
    previewItem.mutate(item);
  };
  const openTrashPreview = (item: TrashItem) => {
    setPreview({
      title: item.name,
      subtitle: `原位置：${item.displayPath}`,
      reason: item.category,
      data: null,
      itemId: null,
      tier: null,
      opId: null,
    });
    previewTrash.mutate(item);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (bigOnly && item.size <= 10 * 1024 * 1024) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.displayPath.toLowerCase().includes(q))
        return false;
      return true;
    });
  }, [items, search, bigOnly]);

  if (state.isPending) {
    // Skeleton with the same heights as the real header/hero/cards, so the
    // page does not jump when data arrives.
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]" aria-busy="true">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto w-full max-w-3xl px-4 pb-32">
          <div className="flex items-center gap-2 pt-3">
            <div className="h-10 flex-1 animate-pulse rounded-full bg-[var(--surface-alt)]" />
            <div className="h-10 w-24 shrink-0 animate-pulse rounded-full bg-[var(--surface-alt)]" />
          </div>
          <div className="pt-4">
            <div className="h-5 w-32 animate-pulse rounded bg-[var(--surface-alt)]" />
            <div className="mt-2 h-14 w-56 animate-pulse rounded bg-[var(--surface-alt)]" />
            <div className="mt-2 h-4 w-64 animate-pulse rounded bg-[var(--surface-alt)]" />
            <div className="mt-4 h-3 animate-pulse rounded-full bg-[var(--surface-alt)]" />
            <div className="mt-3 grid grid-cols-3 gap-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-[104px] animate-pulse rounded-[var(--radius)] bg-[var(--surface)]" />
              ))}
            </div>
          </div>
          <p className="mt-6 text-center text-sm text-[var(--dim)]">正在读上次扫描的结果…</p>
        </main>
      </div>
    );
  }
  if (state.error || !data) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <div className="px-4 py-16 text-center">
          <p className="text-[var(--red)]">加载失败</p>
          <button
            type="button"
            onClick={() => state.refetch()}
            className="mt-4 rounded-full bg-[var(--accent)] px-5 py-2 font-medium text-[var(--on-accent)]"
          >
            重试
          </button>
        </div>
      </div>
    );
  }

  const scanData = data.scan;
  // Hero totals track remaining items (trashed items drop out); when the
  // scan list was truncated, fall back to the scan-time totals.
  const tierTotals = (tier: Tier) => {
    const list = items.filter((i) => i.tier === tier && i.category !== "重复副本");
    if (scanData?.truncatedNote) {
      return {
        bytes:
          tier === "green"
            ? scanData.greenBytes
            : tier === "yellow"
              ? scanData.yellowBytes
              : list.reduce((sum, i) => sum + i.size, 0),
        count:
          tier === "green"
            ? scanData.greenCount
            : tier === "yellow"
              ? scanData.yellowCount
              : scanData.redCount,
      };
    }
    return { bytes: list.reduce((sum, i) => sum + i.size, 0), count: list.length };
  };
  const scanPending =
    scan.isPending || data.ops.some((op) => op.kind === "scan" && op.status === "pending");
  const cleanable = scanData
    ? tierTotals("green").bytes + tierTotals("yellow").bytes
    : 0;
  const busy = moveToTrash.isPending || restore.isPending || purge.isPending;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-32">
        {/* Tabs + scan */}
        <div className="sticky top-0 z-20 -mx-4 bg-[var(--bg)] px-4 pb-2 pt-3">
          <div className="flex items-center gap-2">
            <div
              role="tablist"
              aria-label="空间清理页面"
              className="flex flex-1 rounded-full bg-[var(--surface-alt)] p-1"
            >
              {(
                [
                  ["clean", "清理"],
                  ["trash", `回收站${data.trash.length ? ` (${data.trash.length})` : ""}`],
                  ["log", "清理账本"],
                ] as [Tab, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={`flex-1 rounded-full px-2 py-1.5 text-sm font-medium ${
                    tab === key
                      ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => scan.mutate()}
              disabled={scanPending}
              className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
            >
              {scanPending ? "扫描中…" : scanData ? "重新扫描" : "开始扫描"}
            </button>
          </div>
        </div>

        {notice && (
          <div
            role="status"
            className="fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-3xl items-start gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2.5 text-sm shadow-[0_8px_32px_rgba(0,0,0,0.28)]"
          >
            <span className="flex-1">{notice}</span>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setNotice("")}
              className="shrink-0 px-1 text-[var(--dim)]"
            >
              ✕
            </button>
          </div>
        )}

        {tab === "clean" && (
          <>
            {!scanData ? (
              <section className="py-16 text-center">
                <p className="text-lg font-medium">
                  {scanPending ? "正在帮你扫描…" : "还没扫描过"}
                </p>
                <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--dim)]">
                  扫描只看不动：统计哪些能清、分成三类给你看，不会自动删除任何东西。
                </p>
                {!scanPending && (
                  <button
                    type="button"
                    onClick={() => scan.mutate()}
                    className="mt-6 rounded-full bg-[var(--accent)] px-6 py-2.5 font-semibold text-[var(--on-accent)]"
                  >
                    开始扫描
                  </button>
                )}
              </section>
            ) : (
              <>
                {/* Hero: one plain conclusion first */}
                <section className="min-h-[232px] pt-4">
                  <p className="text-sm text-[var(--dim)]">现在能清出这么多</p>
                  <p className="mt-1 font-mono text-5xl font-bold tracking-tight tabular-nums">
                    {fmtSize(cleanable)}
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
                    <span>
                      {fmtDateTime(scanData.scannedAtMs)} 扫描的（{fmtAgo(scanData.scannedAtMs)}）
                      {scanData.totalBytes > 0
                        ? ` · 一共占了 ${fmtSize(scanData.totalBytes)}`
                        : ""}
                    </span>
                    {Date.now() - scanData.scannedAtMs > 7 * 24 * 60 * 60 * 1000 ? (
                      <span className="rounded-full bg-[var(--amber)] px-2 py-0.5 font-medium text-white">
                        数据有点旧，重新扫描看最新
                      </span>
                    ) : (
                      <span className="rounded-full bg-[var(--green)] px-2 py-0.5 font-medium text-white">
                        数据还新
                      </span>
                    )}
                    {scanData.truncatedNote ? <span>{scanData.truncatedNote}</span> : null}
                  </p>
                  <div
                    className="mt-4 flex h-3 overflow-hidden rounded-full bg-[var(--surface-alt)]"
                    aria-hidden="true"
                  >
                    <div
                      style={{
                        width: cleanable ? `${(tierTotals("green").bytes / cleanable) * 100}%` : "0%",
                        background: "var(--green)",
                      }}
                    />
                    <div
                      style={{
                        width: cleanable ? `${(tierTotals("yellow").bytes / cleanable) * 100}%` : "0%",
                        background: "var(--amber)",
                      }}
                    />
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                    {(["green", "yellow", "red"] as Tier[]).map((tier) => {
                      const { bytes, count } = tierTotals(tier);
                      return (
                        <button
                          key={tier}
                          type="button"
                          onClick={() => {
                            setExpanded((prev) => new Set(prev).add(tier));
                            document
                              .getElementById(`tier-${tier}`)
                              ?.scrollIntoView({ behavior: "smooth" });
                          }}
                          className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-3"
                        >
                          <span
                            className="mx-auto block h-2.5 w-2.5 rounded-full"
                            style={{ background: TIER_META[tier].color }}
                          />
                          <span className="mt-1.5 block text-xs text-[var(--dim)]">
                            {TIER_META[tier].label}
                          </span>
                          <span className="block font-mono text-base font-semibold">
                            {fmtSize(bytes)}
                          </span>
                          <span className="block text-xs text-[var(--dim)]">{count} 项</span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                    点上面任意一格，直接跳到那一类。「最大的文件」和前两类有重叠，
                    上面的总数只算一次，不会重复。清理都是先移进回收站，
                    能反悔；去回收站彻底删除，空间才真省下来。
                  </p>
                </section>

                {/* Alerts: over a line / surge / stale — prominent, plain words */}
                <section aria-label="占用提醒" className="mt-3 min-h-[64px]">
                  {data.alerts.length === 0 ? (
                    <div className="flex min-h-[64px] items-center gap-2.5 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3 text-sm">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--green)]" />
                      <p>
                        <span className="font-medium">一切正常。</span>
                        <span className="text-[var(--dim)]">
                          能清的没超过提醒线，占用没暴涨，也没有单个文件夹大得离谱。
                        </span>
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {data.alerts.map((alert, idx) => (
                        <div
                          key={idx}
                          role="alert"
                          className="rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3"
                          style={{
                            borderLeft: `4px solid ${alert.level === "warn" ? "var(--amber)" : "var(--accent)"}`,
                          }}
                        >
                          <p className="font-semibold">
                            {alert.level === "warn" ? "⚠️ " : "ℹ️ "}
                            {alert.title}
                          </p>
                          <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">
                            {alert.detail}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <BigFilesSection
                  items={items
                    .filter((i) => i.tier === "red" && i.category !== "重复副本")
                    .sort((a, b) => b.size - a.size)}
                  totalBytes={scanData.totalBytes}
                  selected={selected}
                  showAll={bigShowAll}
                  onToggleShowAll={() => setBigShowAll((v) => !v)}
                  onToggleSelect={toggleSelect}
                  onPreview={openPreview}
                />

                <DupSection
                  items={items.filter((i) => i.category === "重复副本")}
                  scannedWithDupCheck={scanData.totalBytes > 0}
                  selected={selected}
                  onToggleSelect={toggleSelect}
                  onPreview={openPreview}
                  onSelectExtras={(ids) =>
                    setSelected((prev) => new Set([...prev, ...ids]))
                  }
                />

                {/* Filters */}
                <section className="mt-4 flex flex-wrap items-center gap-2">
                  <input
                    aria-label="搜索文件名或路径"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜文件名，或者它在哪个文件夹"
                    className="min-w-0 flex-1 rounded-full bg-[var(--surface)] px-4 py-2 text-sm outline-none placeholder:text-[var(--dim)]"
                  />
                  <button
                    type="button"
                    aria-pressed={bigOnly}
                    onClick={() => setBigOnly((v) => !v)}
                    className={`rounded-full px-3.5 py-2 text-sm font-medium ${
                      bigOnly
                        ? "bg-[var(--accent)] text-[var(--on-accent)]"
                        : "bg-[var(--surface)] text-[var(--dim)]"
                    }`}
                  >
                    只看大个的（&gt;10MB）
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortAsc((v) => !v)}
                    className="rounded-full bg-[var(--surface)] px-3.5 py-2 text-sm font-medium text-[var(--dim)]"
                  >
                    {sortAsc ? "小的在前 ↑" : "大的在前 ↓"}
                  </button>
                </section>

                {(["green", "yellow"] as Tier[]).map((tier) => (
                  <TierSection
                    key={tier}
                    tier={tier}
                    items={filtered.filter(
                      (i) => i.tier === tier && i.category !== "重复副本",
                    )}
                    selected={selected}
                    expanded={expanded}
                    sortAsc={sortAsc}
                    onToggleExpanded={toggleExpanded}
                    onToggleSelect={toggleSelect}
                    onPreview={openPreview}
                    onSelectAllGreen={() =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        for (const i of filtered)
                          if (i.tier === "green") next.add(i.id);
                        return next;
                      })
                    }
                  />
                ))}
                {filtered.filter((i) => i.tier !== "red").length === 0 && (
                  <p className="py-12 text-center text-sm text-[var(--dim)]">
                    没找到符合的，换个词试试，或者把「只看大个的」关掉。
                  </p>
                )}

                <TrendSection trend={data.trend} scanData={scanData} />
                <AlertSettings
                  cleanableBytes={data.cleanableBytes}
                  thresholdBytes={data.thresholdBytes}
                  growthThresholdBytes={data.growthThresholdBytes}
                  dirThresholdBytes={data.dirThresholdBytes}
                  inputs={lineInputs}
                  error={thresholdError}
                  saving={setThreshold.isPending}
                  onInputChange={(key, v) => {
                    setLineInputs((prev) => ({ ...prev, [key]: v }));
                    setThresholdError("");
                  }}
                  onSave={() => {
                    const toMB = (v: string | null, bytes: number) =>
                      Number(v ?? String(Math.round(bytes / 1024 / 1024)));
                    const clean = toMB(lineInputs.clean, data.thresholdBytes);
                    const growth = toMB(lineInputs.growth, data.growthThresholdBytes);
                    const dir = toMB(lineInputs.dir, data.dirThresholdBytes);
                    if (
                      !Number.isInteger(clean) || clean < 50 || clean > 102400 ||
                      !Number.isInteger(growth) || growth < 10 || growth > 102400 ||
                      !Number.isInteger(dir) || dir < 100 || dir > 102400
                    ) {
                      setThresholdError(
                        "填整数就行：能清的线 50–102400 MB，暴涨线 10–102400 MB，单文件夹线 100–102400 MB。",
                      );
                      return;
                    }
                    setThreshold.mutate({ thresholdMB: clean, growthMB: growth, dirMB: dir });
                  }}
                />

                {/* Protection, plain and at the bottom */}
                <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3 text-sm leading-relaxed">
                  <p className="font-medium">重要的东西不会出现在这里，放心</p>
                  <p className="mt-1 text-[var(--dim)]">
                    你的记忆、项目档案、目标文件、头像原图、密码密钥和登录信息，
                    永远不会进可清列表，也删不掉。资料里提到过的文件也会被保护起来。
                  </p>
                </section>
              </>
            )}
          </>
        )}

        {tab === "trash" && (
          <section className="pt-4">
            <p className="text-sm text-[var(--dim)]">回收站里一共占了</p>
            <p className="mt-1 font-mono text-4xl font-bold">{fmtSize(data.trashBytes)}</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              放进回收站还不算省下空间；恢复会回到原来的地方，彻底删除才真省下来。
            </p>
            {data.trash.some(
              (t) => Date.now() - t.trashedAtMs > 30 * 24 * 60 * 60 * 1000,
            ) && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3 text-sm">
                <span className="flex-1">
                  有{" "}
                  {
                    data.trash.filter(
                      (t) => Date.now() - t.trashedAtMs > 30 * 24 * 60 * 60 * 1000,
                    ).length
                  }{" "}
                  项放超过 30 天了。确定不要，可以彻底删除把空间省下来（还是要你点头确认）。
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setTrashSelected(
                      new Set(
                        data.trash
                          .filter(
                            (t) => Date.now() - t.trashedAtMs > 30 * 24 * 60 * 60 * 1000,
                          )
                          .map((t) => t.id),
                      ),
                    )
                  }
                  className="shrink-0 rounded-full bg-[var(--amber)] px-3.5 py-1.5 font-medium text-white"
                >
                  勾选放太久的
                </button>
              </div>
            )}
            {data.trash.length === 0 ? (
              <p className="py-16 text-center text-sm text-[var(--dim)]">
                回收站是空的。在「清理」里勾好、移进来之后，这里就能恢复或彻底删除。
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface)]">
                {data.trash.map((item) => (
                  <li key={item.id} className="flex items-start gap-2 px-3 py-3">
                    <label className="flex min-h-9 items-center pr-1">
                      <input
                        type="checkbox"
                        aria-label={`勾选回收站项 ${item.name}`}
                        checked={trashSelected.has(item.id)}
                        onChange={() => toggleTrashSelect(item.id)}
                        className="h-5 w-5 accent-[var(--accent)]"
                      />
                    </label>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{item.name}</p>
                      <p className="truncate font-mono text-xs text-[var(--dim)]">
                        原来在 {item.displayPath}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--dim)]">
                        {item.category} · {fmtDateTime(item.trashedAtMs)} 移入 · 已存放{" "}
                        {Math.max(
                          0,
                          Math.floor((Date.now() - item.trashedAtMs) / (24 * 60 * 60 * 1000)),
                        )}{" "}
                        天
                        {Date.now() - item.trashedAtMs > 30 * 24 * 60 * 60 * 1000 && (
                          <span className="ml-1.5 rounded-full bg-[var(--amber)] px-2 py-0.5 font-medium text-white">
                            放超过 30 天了
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono font-semibold">{fmtSize(item.size)}</p>
                      <button
                        type="button"
                        onClick={() => openTrashPreview(item)}
                        className="mt-0.5 px-1 text-sm font-medium text-[var(--accent)]"
                      >
                        看一眼
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {tab === "log" && (
          <section className="min-h-[480px] pt-4">
            <h2 className="text-lg font-semibold">清理账本</h2>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              以前清过什么、到底省下多少、还能不能反悔，都记在这里。
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="min-h-[92px] rounded-[var(--radius)] bg-[var(--surface)] px-2 py-3">
                <p className="text-xs text-[var(--dim)]">真省下来的</p>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--green)]">
                  {fmtSize(data.ledgerSummary.purgedBytes)}
                </p>
                <p className="text-xs text-[var(--dim)]">
                  已彻底删除 {data.ledgerSummary.purgedCount} 项
                </p>
              </div>
              <div className="min-h-[92px] rounded-[var(--radius)] bg-[var(--surface)] px-2 py-3">
                <p className="text-xs text-[var(--dim)]">还在回收站</p>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                  {fmtSize(data.ledgerSummary.inTrashBytes)}
                </p>
                <p className="text-xs text-[var(--dim)]">
                  {data.ledgerSummary.inTrashCount} 项，还能恢复
                </p>
              </div>
              <div className="min-h-[92px] rounded-[var(--radius)] bg-[var(--surface)] px-2 py-3">
                <p className="text-xs text-[var(--dim)]">恢复回去的</p>
                <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                  {fmtSize(data.ledgerSummary.restoredBytes)}
                </p>
                <p className="text-xs text-[var(--dim)]">
                  {data.ledgerSummary.restoredCount} 项，没省下
                </p>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="账本筛选">
              {(
                [
                  ["all", "全部"],
                  ["purged", "已真删"],
                  ["in_trash", "回收站里"],
                  ["restored", "已恢复"],
                ] as [LedgerFilter, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={ledgerFilter === key}
                  onClick={() => setLedgerFilter(key)}
                  className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
                    ledgerFilter === key
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "bg-[var(--surface)] text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {data.ledger.length === 0 ? (
              <p className="py-16 text-center text-sm leading-relaxed text-[var(--dim)]">
                账本还是空的，还没清过东西。
                <br />
                在「清理」里勾选、移进回收站之后，这里就会开始记账。
              </p>
            ) : data.ledger.filter(
                (e) => ledgerFilter === "all" || e.status === ledgerFilter,
              ).length === 0 ? (
              <p className="py-16 text-center text-sm text-[var(--dim)]">
                这一类还没有记录。
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface)]">
                {data.ledger
                  .filter((e) => ledgerFilter === "all" || e.status === ledgerFilter)
                  .map((entry) => (
                    <li key={entry.id} className="px-3.5 py-3">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 truncate font-medium">
                          {entry.kind === "dir" ? "📁 " : ""}
                          {entry.name}
                        </p>
                        <p className="shrink-0 font-mono font-semibold tabular-nums">
                          {fmtSize(entry.size)}
                        </p>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-xs text-[var(--dim)]">
                        原来在 {entry.displayPath}
                      </p>
                      <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                        {entry.status === "purged" ? (
                          <span className="rounded-full bg-[var(--red)] px-2 py-0.5 font-medium text-white">
                            已彻底删除 · 省下了 · 不能恢复
                          </span>
                        ) : entry.status === "in_trash" ? (
                          <span className="rounded-full bg-[var(--amber)] px-2 py-0.5 font-medium text-white">
                            在回收站 · 还没省下 · 能恢复
                          </span>
                        ) : (
                          <span className="rounded-full bg-[var(--green)] px-2 py-0.5 font-medium text-white">
                            已恢复回原处 · 没省下
                          </span>
                        )}
                        <span className="text-[var(--dim)]">
                          {fmtDateTime(entry.trashedAtMs)} 移进回收站
                          {entry.resolvedAtMs
                            ? ` · ${fmtDateTime(entry.resolvedAtMs)} ${entry.status === "purged" ? "彻底删除" : "恢复"}`
                            : ` · 已放 ${Math.max(0, Math.floor((Date.now() - entry.trashedAtMs) / 86400000))} 天`}
                          {entry.category ? ` · ${entry.category}` : ""}
                        </span>
                      </p>
                    </li>
                  ))}
              </ul>
            )}
            {data.ledger.length >= 200 && (
              <p className="mt-2 text-xs text-[var(--dim)]">
                只显示最近 200 项；上面的汇总数字是全部历史的。
              </p>
            )}
          </section>
        )}
      </main>

      {/* Bottom selection bars */}
      {tab === "clean" && selectedItems.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 bg-[var(--surface)] pb-safe shadow-[0_-4px_24px_rgba(0,0,0,0.18)]">
          <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                已选 {selectedItems.length} 项 ·{" "}
                <span className="font-mono">{fmtSize(selectedBytes)}</span>
              </p>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="text-sm text-[var(--dim)]"
              >
                清空勾选
              </button>
            </div>
            <button
              type="button"
              onClick={() => setConfirm("trash")}
              disabled={busy}
              className="shrink-0 rounded-full bg-[var(--amber)] px-5 py-2.5 font-semibold text-white disabled:opacity-50"
            >
              移入回收站
            </button>
          </div>
        </div>
      )}
      {tab === "trash" && trashSelectedItems.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 bg-[var(--surface)] pb-safe shadow-[0_-4px_24px_rgba(0,0,0,0.18)]">
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 py-3">
            <p className="min-w-0 flex-1 font-medium">
              已选 {trashSelectedItems.length} 项 ·{" "}
              <span className="font-mono">{fmtSize(trashSelectedBytes)}</span>
            </p>
            <button
              type="button"
              onClick={() => setConfirm("restore")}
              disabled={busy}
              className="shrink-0 rounded-full bg-[var(--accent)] px-4 py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50"
            >
              恢复
            </button>
            <button
              type="button"
              onClick={() => {
                setPurgeAck(false);
                setConfirm("purge");
              }}
              disabled={busy}
              className="shrink-0 rounded-full bg-[var(--red)] px-4 py-2.5 font-semibold text-white disabled:opacity-50"
            >
              彻底删除
            </button>
          </div>
        </div>
      )}

      {/* Preview modal */}
      {preview && (
        <div
          className="fixed inset-0 z-30 flex items-end justify-center bg-black/55 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={`看一眼 ${preview.title}`}
          onClick={() => setPreview(null)}
        >
          <div
            className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-4 pb-safe sm:rounded-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="break-all font-semibold">{preview.title}</p>
                <p className="mt-0.5 break-all font-mono text-xs text-[var(--dim)]">
                  {preview.subtitle}
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setPreview(null)}
                className="shrink-0 rounded-full bg-[var(--surface-alt)] px-3 py-1.5 text-sm"
              >
                关闭
              </button>
            </div>
            <p className="mt-2 text-sm text-[var(--dim)]">{preview.reason}</p>
            {!preview.data ? (
              <div className="flex min-h-[240px] items-center justify-center">
                <p className="text-center text-sm text-[var(--dim)]">
                  {preview.opId !== null
                    ? "正在后台打开，稍等一下会自动显示…"
                    : "正在打开…"}
                </p>
              </div>
            ) : (
              <div className="mt-3">
                <p className="font-mono text-sm">
                  {fmtSize(preview.data.size)}
                  {preview.data.mtimeMs ? ` · 修改于 ${fmtDate(preview.data.mtimeMs)}` : ""}
                </p>
                {preview.data.kind === "image" && preview.data.mediaUrl && (
                  <img
                    src={preview.data.mediaUrl}
                    alt={preview.title}
                    className="mt-3 max-h-[50vh] w-full rounded-[var(--radius)] object-contain"
                  />
                )}
                {preview.data.kind === "video" && preview.data.mediaUrl && (
                  <video
                    src={preview.data.mediaUrl}
                    controls
                    playsInline
                    className="mt-3 max-h-[50vh] w-full rounded-[var(--radius)]"
                  />
                )}
                {preview.data.kind === "audio" && preview.data.mediaUrl && (
                  <audio src={preview.data.mediaUrl} controls className="mt-3 w-full" />
                )}
                {preview.data.kind === "text" && preview.data.text !== null && (
                  <pre className="mt-3 max-h-[45vh] overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius)] bg-[var(--surface-alt)] p-3 font-mono text-xs leading-relaxed">
                    {preview.data.text}
                  </pre>
                )}
                {preview.data.kind === "dir" && (
                  <ul className="mt-3 divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface-alt)] px-3">
                    {preview.data.entries.map((entry) => (
                      <li
                        key={entry.name}
                        className="flex items-baseline justify-between gap-2 py-2 text-sm"
                      >
                        <span className="min-w-0 truncate font-mono">
                          {entry.kind === "dir" ? "📁 " : ""}
                          {entry.name}
                        </span>
                        {entry.kind === "file" && (
                          <span className="shrink-0 font-mono text-xs text-[var(--dim)]">
                            {fmtSize(entry.size)}
                          </span>
                        )}
                      </li>
                    ))}
                    {preview.data.entries.length === 0 && (
                      <li className="py-3 text-sm text-[var(--dim)]">空文件夹</li>
                    )}
                  </ul>
                )}
                {preview.data.note && (
                  <p className="mt-2 text-sm text-[var(--dim)]">{preview.data.note}</p>
                )}
                {preview.itemId !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      const item = items.find((i) => i.id === preview.itemId);
                      if (item && !selected.has(item.id)) toggleSelect(item);
                      setPreview(null);
                    }}
                    className="mt-4 w-full rounded-full bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)]"
                  >
                    {preview.itemId !== null && selected.has(preview.itemId)
                      ? "已勾选，关掉"
                      : "看过了，勾选这一项"}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Confirm modals */}
      {confirm === "trash" && (
        <ConfirmModal
          title="移入回收站？"
          onCancel={() => setConfirm(null)}
          confirmLabel={`移入回收站（${fmtSize(selectedBytes)}）`}
          confirmColor="var(--amber)"
          busy={moveToTrash.isPending}
          onConfirm={() => moveToTrash.mutate(selectedItems.map((i) => i.id))}
        >
          <p className="text-sm text-[var(--dim)]">
            下面 {selectedItems.length} 项会从原来的地方移进回收站，之后还能恢复；去回收站彻底删除时才真省下{" "}
            {fmtSize(selectedBytes)}。
          </p>
          <ConfirmList
            rows={selectedItems.map((i) => ({
              name: i.name,
              path: i.displayPath,
              size: i.size,
            }))}
          />
        </ConfirmModal>
      )}
      {confirm === "restore" && (
        <ConfirmModal
          title="恢复到原位置？"
          onCancel={() => setConfirm(null)}
          confirmLabel={`恢复 ${trashSelectedItems.length} 项`}
          confirmColor="var(--accent)"
          busy={restore.isPending}
          onConfirm={() => restore.mutate(trashSelectedItems.map((t) => t.id))}
        >
          <p className="text-sm text-[var(--dim)]">
            下面 {trashSelectedItems.length} 项会回到原来的地方。如果那里已经有同名的，不会覆盖，会留在回收站并告诉你。
          </p>
          <ConfirmList
            rows={trashSelectedItems.map((t) => ({
              name: t.name,
              path: t.displayPath,
              size: t.size,
            }))}
          />
        </ConfirmModal>
      )}
      {confirm === "purge" && (
        <ConfirmModal
          title="彻底删除？"
          onCancel={() => setConfirm(null)}
          confirmLabel={`彻底删除，释放 ${fmtSize(trashSelectedBytes)}`}
          confirmColor="var(--red)"
          busy={purge.isPending}
          confirmDisabled={!purgeAck}
          onConfirm={() => purge.mutate(trashSelectedItems.map((t) => t.id))}
        >
          <p className="text-sm text-[var(--dim)]">
            下面 {trashSelectedItems.length} 项会被真正删掉，省下 {fmtSize(trashSelectedBytes)}
            ，<span className="font-medium text-[var(--red)]">无法恢复</span>。
          </p>
          <ConfirmList
            rows={trashSelectedItems.map((t) => ({
              name: t.name,
              path: t.displayPath,
              size: t.size,
            }))}
          />
          <label className="mt-3 flex min-h-11 items-center gap-2.5 text-sm font-medium">
            <input
              type="checkbox"
              checked={purgeAck}
              onChange={(e) => setPurgeAck(e.target.checked)}
              className="h-5 w-5 shrink-0 accent-[var(--red)]"
            />
            我确认彻底删除这些项，知道删了就找不回来了
          </label>
        </ConfirmModal>
      )}
    </div>
  );
}

function ConfirmList({ rows }: { rows: { name: string; path: string; size: number }[] }) {
  return (
    <ul className="mt-3 max-h-56 divide-y divide-[var(--border)] overflow-y-auto rounded-[var(--radius)] bg-[var(--surface-alt)] px-3">
      {rows.slice(0, 50).map((row, idx) => (
        <li key={`${row.path}-${idx}`} className="py-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{row.name}</span>
            <span className="shrink-0 font-mono text-sm">{fmtSize(row.size)}</span>
          </div>
          <p className="truncate font-mono text-xs text-[var(--dim)]">{row.path}</p>
        </li>
      ))}
      {rows.length > 50 && (
        <li className="py-2 text-sm text-[var(--dim)]">…还有 {rows.length - 50} 项</li>
      )}
    </ul>
  );
}

function ConfirmModal({
  title,
  children,
  onCancel,
  onConfirm,
  confirmLabel,
  confirmColor,
  busy,
  confirmDisabled,
}: {
  title: string;
  children: React.ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  confirmColor: string;
  busy: boolean;
  confirmDisabled?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/55 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onCancel}
    >
      <div
        className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-4 pb-safe sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="mt-2">{children}</div>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 rounded-full bg-[var(--surface-alt)] py-2.5 font-medium disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
            className="flex-[2] rounded-full py-2.5 font-semibold text-white disabled:opacity-40"
            style={{ background: confirmColor }}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function TierSection({
  tier,
  items,
  selected,
  expanded,
  sortAsc,
  onToggleExpanded,
  onToggleSelect,
  onPreview,
  onSelectAllGreen,
}: {
  tier: Tier;
  items: Item[];
  selected: Set<number>;
  expanded: Set<string>;
  sortAsc: boolean;
  onToggleExpanded: (key: string) => void;
  onToggleSelect: (item: Item) => void;
  onPreview: (item: Item) => void;
  onSelectAllGreen: () => void;
}) {
  const meta = TIER_META[tier];
  const tierExpanded = expanded.has(tier);
  const categories = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const item of items) {
      const list = map.get(item.category) ?? [];
      list.push(item);
      map.set(item.category, list);
    }
    return [...map.entries()]
      .map(([category, list]) => ({
        category,
        list: [...list].sort((a, b) => (sortAsc ? a.size - b.size : b.size - a.size)),
        bytes: list.reduce((s, i) => s + i.size, 0),
      }))
      .sort((a, b) => b.bytes - a.bytes);
  }, [items, sortAsc]);
  const tierBytes = items.reduce((s, i) => s + i.size, 0);

  return (
    <section id={`tier-${tier}`} className="mt-6 scroll-mt-20">
      <button
        type="button"
        aria-expanded={tierExpanded}
        onClick={() => onToggleExpanded(tier)}
        className="flex w-full items-center gap-2.5 text-left"
      >
        <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: meta.color }} />
        <span className="flex-1">
          <span className="block text-lg font-semibold">{meta.label}</span>
          <span className="block text-xs text-[var(--dim)]">{meta.desc}</span>
        </span>
        <span className="text-right">
          <span className="block font-mono font-semibold">{fmtSize(tierBytes)}</span>
          <span className="block text-xs text-[var(--dim)]">
            {items.length} 项 {tierExpanded ? "▾" : "▸"}
          </span>
        </span>
      </button>
      {tierExpanded && (
        <div className="mt-2">
          {tier === "green" && items.length > 0 && (
            <button
              type="button"
              onClick={onSelectAllGreen}
              className="mb-2 rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-medium text-[var(--green)]"
            >
              这一类全选（{fmtSize(tierBytes)}）
            </button>
          )}
          {items.length === 0 && (
            <p className="rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-4 text-sm text-[var(--dim)]">
              这一类没有符合的。
            </p>
          )}
          {categories.map(({ category, list, bytes }) => {
            const key = `${tier}:${category}`;
            const catExpanded = expanded.has(key) || tier === "green";
            return (
              <div key={key} className="mb-2 rounded-[var(--radius)] bg-[var(--surface)]">
                <button
                  type="button"
                  aria-expanded={catExpanded}
                  onClick={() => onToggleExpanded(key)}
                  className="flex w-full items-center gap-2 px-3.5 py-3 text-left"
                >
                  <span className="flex-1 font-medium">{category}</span>
                  <span className="font-mono text-sm">{fmtSize(bytes)}</span>
                  <span className="text-xs text-[var(--dim)]">
                    {list.length} 项 {catExpanded ? "▾" : "▸"}
                  </span>
                </button>
                {catExpanded && (
                  <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
                    {list.map((item) => {
                      const needsPreview = item.tier !== "green" && !item.previewed;
                      return (
                        <li key={item.id} className="flex items-start gap-2 px-3 py-3">
                          <label className="flex min-h-9 items-center pr-1">
                            <input
                              type="checkbox"
                              aria-label={`勾选 ${item.name}`}
                              checked={selected.has(item.id)}
                              disabled={needsPreview}
                              onChange={() => onToggleSelect(item)}
                              className="h-5 w-5 accent-[var(--accent)] disabled:opacity-30"
                            />
                          </label>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium">
                              {item.kind === "dir" ? "📁 " : ""}
                              {item.name}
                              {item.kind === "dir" && (
                                <span className="ml-1.5 text-xs font-normal text-[var(--dim)]">
                                  {item.fileCount} 个文件
                                </span>
                              )}
                            </p>
                            <p className="truncate font-mono text-xs text-[var(--dim)]">
                              {item.displayPath}
                            </p>
                            <p className="mt-0.5 text-xs text-[var(--dim)]">
                              {fmtDate(item.mtimeMs)}
                              {needsPreview ? " · 先看一眼才能勾" : ""}
                              {item.tier !== "green" && item.previewed ? " · 已看过" : ""}
                            </p>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="font-mono font-semibold">{fmtSize(item.size)}</p>
                            <button
                              type="button"
                              aria-label={`看一眼 ${item.name}`}
                              onClick={() => onPreview(item)}
                              className="mt-0.5 px-1 text-sm font-medium text-[var(--accent)]"
                            >
                              看一眼
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function fmtDelta(bytes: number): string {
  if (bytes === 0) return "无变化";
  return `${bytes > 0 ? "+" : "−"}${fmtSize(Math.abs(bytes))}`;
}

function TrendSection({
  trend,
  scanData,
}: {
  trend: State["trend"];
  scanData: NonNullable<State["scan"]>;
}) {
  const snapshots = trend.slice(-12);
  const latest = snapshots[snapshots.length - 1];
  const previous = snapshots[snapshots.length - 2];
  const maxTotal = Math.max(1, ...snapshots.map((t) => t.totalBytes));
  const growers = useMemo(() => {
    if (!latest || !previous) return [];
    const before = new Map(previous.topDirs.map((d) => [d.displayPath, d.size]));
    return latest.topDirs
      .map((d) => ({ ...d, delta: d.size - (before.get(d.displayPath) ?? 0) }))
      .filter((d) => d.delta > 1024 * 1024)
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 3);
  }, [latest, previous]);
  const topDirs = latest?.topDirs ?? scanData.topDirs;

  return (
    <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-semibold">占用在怎么变</h2>
        {latest && (
          <p className="text-xs text-[var(--dim)]">
            总占用 <span className="font-mono">{fmtSize(latest.totalBytes)}</span>
            {previous && (
              <>
                {" · 较上次 "}
                <span
                  className="font-mono font-medium"
                  style={{
                    color:
                      latest.totalBytes > previous.totalBytes
                        ? "var(--amber)"
                        : "var(--green)",
                  }}
                >
                  {fmtDelta(latest.totalBytes - previous.totalBytes)}
                </span>
              </>
            )}
          </p>
        )}
      </div>
      {snapshots.length < 2 ? (
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
          还在攒数据：每次扫描都会记一笔当时占了多少。扫满两次后，这里就能看出涨了还是降了、哪个文件夹涨得最快。
          {snapshots.length === 1 && latest
            ? `现在记了 1 笔（${fmtDate(latest.scannedAtMs)}，一共占 ${fmtSize(latest.totalBytes)}）。`
            : "重新扫描一次，就记下第一笔。"}
        </p>
      ) : (
        <>
          <div
            className="mt-3 flex h-24 items-end gap-1.5"
            role="img"
            aria-label={`最近 ${snapshots.length} 次扫描的总占用趋势，最新 ${fmtSize(latest?.totalBytes ?? 0)}`}
          >
            {snapshots.map((t, idx) => (
              <div key={`${t.scannedAtMs}-${idx}`} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <div
                  className="w-full rounded-t-md"
                  style={{
                    height: `${Math.max(6, (t.totalBytes / maxTotal) * 72)}px`,
                    background:
                      idx === snapshots.length - 1 ? "var(--accent)" : "var(--surface-alt)",
                  }}
                  title={`${fmtDateTime(t.scannedAtMs)} 总占用 ${fmtSize(t.totalBytes)}，可清理 ${fmtSize(t.cleanableBytes)}`}
                />
                <span className="text-[10px] leading-none text-[var(--dim)]">
                  {fmtDate(t.scannedAtMs).slice(5)}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-[var(--dim)]">
            能清的和上次比{" "}
            <span className="font-mono">
              {previous && latest ? fmtDelta(latest.cleanableBytes - previous.cleanableBytes) : ""}
            </span>
            （现在 {fmtSize(latest?.cleanableBytes ?? 0)}）
          </p>
          {growers.length > 0 ? (
            <div className="mt-2 text-sm">
              <p className="text-[var(--dim)]">涨得最快的文件夹（和上次扫描比）：</p>
              <ul className="mt-1 space-y-0.5">
                {growers.map((d) => (
                  <li key={d.displayPath} className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-mono text-xs">{d.displayPath}</span>
                    <span className="shrink-0 font-mono text-xs font-medium text-[var(--amber)]">
                      {fmtDelta(d.delta)} · 现 {fmtSize(d.size)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--dim)]">没有哪个文件夹明显变大（涨超过 1MB 的都没有）。</p>
          )}
        </>
      )}
      {topDirs.length > 0 && (
        <div className="mt-3 border-t border-[var(--border)] pt-2.5">
          <p className="text-xs text-[var(--dim)]">最占地方的文件夹</p>
          <ul className="mt-1.5 space-y-1.5">
            {topDirs.slice(0, 5).map((d) => (
              <li key={d.displayPath}>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate font-mono text-xs">{d.displayPath}</span>
                  <span className="shrink-0 font-mono text-xs">{fmtSize(d.size)}</span>
                </div>
                <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)]"
                    style={{
                      width: `${Math.max(2, (d.size / Math.max(1, topDirs[0]?.size ?? 1)) * 100)}%`,
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function BigFilesSection({
  items,
  totalBytes,
  selected,
  showAll,
  onToggleShowAll,
  onToggleSelect,
  onPreview,
}: {
  items: Item[];
  totalBytes: number;
  selected: Set<number>;
  showAll: boolean;
  onToggleShowAll: () => void;
  onToggleSelect: (item: Item) => void;
  onPreview: (item: Item) => void;
}) {
  const shown = showAll ? items : items.slice(0, 10);
  const chartBytes = items.reduce((sum, i) => sum + i.size, 0);
  return (
    <section id="tier-red" className="mt-4 scroll-mt-20 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h2 className="text-lg font-semibold">最大的文件榜</h2>
        {items.length > 0 && (
          <p className="text-sm text-[var(--dim)]">
            前 {items.length} 个一共{" "}
            <span className="font-mono font-semibold tabular-nums text-[var(--text)]">
              {fmtSize(chartBytes)}
            </span>
          </p>
        )}
      </div>
      <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">
        谁最占地方，一眼看清。想清哪个，先点「看一眼」确认是它，
        看过之后才能勾选；勾好后走下面的「移入回收站」，还能反悔。
      </p>
      {items.length === 0 ? (
        <p className="py-6 text-center text-sm text-[var(--dim)]">
          这次扫描没找到特别大的文件。
        </p>
      ) : (
        <>
          <ol className="mt-2 divide-y divide-[var(--border)]">
            {shown.map((item, idx) => {
              const needsPreview = !item.previewed;
              const share =
                totalBytes > 0 ? Math.round((item.size / totalBytes) * 1000) / 10 : null;
              return (
                <li key={item.id} className="flex items-start gap-2 py-2.5">
                  <span
                    className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold tabular-nums ${
                      idx < 3
                        ? "bg-[var(--red)] text-white"
                        : "bg-[var(--surface-alt)] text-[var(--dim)]"
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <label className="flex min-h-9 items-center">
                    <input
                      type="checkbox"
                      aria-label={`勾选大文件 ${item.name}`}
                      checked={selected.has(item.id)}
                      disabled={needsPreview}
                      onChange={() => onToggleSelect(item)}
                      className="h-5 w-5 accent-[var(--accent)] disabled:opacity-30"
                    />
                  </label>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{item.name}</p>
                    <p className="truncate font-mono text-xs text-[var(--dim)]">
                      在 {parentDir(item.displayPath)} 里
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--dim)]">
                      {item.category} · {fmtDate(item.mtimeMs)} 改过
                      {share !== null && share >= 0.1 ? ` · 占总占用 ${share}%` : ""}
                      {needsPreview ? " · 先看一眼才能勾" : " · 已看过"}
                    </p>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                      <div
                        className="h-full rounded-full bg-[var(--red)]"
                        style={{
                          width: `${Math.max(2, (item.size / Math.max(1, items[0]?.size ?? 1)) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-mono font-semibold tabular-nums">{fmtSize(item.size)}</p>
                    <button
                      type="button"
                      aria-label={`看一眼 ${item.name}`}
                      onClick={() => onPreview(item)}
                      className="mt-0.5 px-1 text-sm font-medium text-[var(--accent)]"
                    >
                      看一眼
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
          {items.length > 10 && (
            <button
              type="button"
              onClick={onToggleShowAll}
              className="mt-1 w-full rounded-full bg-[var(--surface-alt)] py-2 text-sm font-medium"
            >
              {showAll ? "收起，只看前 10 个" : `看全部 ${items.length} 个`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function AlertSettings({
  cleanableBytes,
  thresholdBytes,
  growthThresholdBytes,
  dirThresholdBytes,
  inputs,
  error,
  saving,
  onInputChange,
  onSave,
}: {
  cleanableBytes: number;
  thresholdBytes: number;
  growthThresholdBytes: number;
  dirThresholdBytes: number;
  inputs: { clean: string | null; growth: string | null; dir: string | null };
  error: string;
  saving: boolean;
  onInputChange: (key: "clean" | "growth" | "dir", v: string) => void;
  onSave: () => void;
}) {
  const rows: {
    key: "clean" | "growth" | "dir";
    label: string;
    hint: string;
    bytes: number;
  }[] = [
    {
      key: "clean",
      label: "能清的东西超过多少，提醒我",
      hint: `现在能清 ${fmtSize(cleanableBytes)}`,
      bytes: thresholdBytes,
    },
    {
      key: "growth",
      label: "比上次扫描涨了多少，算暴涨提醒我",
      hint: "需要扫过两次才能比",
      bytes: growthThresholdBytes,
    },
    {
      key: "dir",
      label: "单个文件夹超过多少，提醒我",
      hint: "哪个文件夹大得离谱，一眼指出",
      bytes: dirThresholdBytes,
    },
  ];
  return (
    <section className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <h2 className="font-semibold">提醒线（自己定）</h2>
      <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">
        超过线，就在页面最上面提醒你；每周一上午还会自动扫一次，
        超线了发消息提醒。只提醒，绝不自动删除。
      </p>
      <div className="mt-2.5 space-y-2.5">
        {rows.map((row) => (
          <div key={row.key} className="flex items-center gap-2">
            <label className="min-w-0 flex-1 text-sm">
              <span className="block">{row.label}</span>
              <span className="block text-xs text-[var(--dim)]">{row.hint}</span>
            </label>
            <input
              aria-label={row.label}
              inputMode="numeric"
              value={inputs[row.key] ?? String(Math.round(row.bytes / 1024 / 1024))}
              onChange={(e) => onInputChange(row.key, e.target.value)}
              className="w-20 shrink-0 rounded-full bg-[var(--surface-alt)] px-2 py-1.5 text-center font-mono text-sm tabular-nums outline-none"
            />
            <span className="shrink-0 text-sm text-[var(--dim)]">MB</span>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={onSave}
        disabled={saving}
        className="mt-3 w-full rounded-full bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50"
      >
        {saving ? "保存中…" : "保存提醒线"}
      </button>
      <p className="mt-1.5 min-h-5 text-sm text-[var(--red)]">{error}</p>
    </section>
  );
}

function keeperScore(item: Item): number {
  // Prefer keeping a human-named copy in a shallow path over a hash-named
  // download-cache copy; earliest mtime breaks ties.
  let score = item.displayPath.split("/").length;
  if (/^\d{6,}_[0-9a-f]+\./i.test(item.name)) score += 10;
  if (/data\/media\//.test(item.displayPath)) score += 5;
  return score;
}

function DupSection({
  items,
  scannedWithDupCheck,
  selected,
  onToggleSelect,
  onPreview,
  onSelectExtras,
}: {
  items: Item[];
  scannedWithDupCheck: boolean;
  selected: Set<number>;
  onToggleSelect: (item: Item) => void;
  onPreview: (item: Item) => void;
  onSelectExtras: (ids: number[]) => void;
}) {
  const groups = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const item of items) {
      const key = item.groupKey ?? item.path;
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()]
      .map(([key, list]) => {
        const sorted = [...list].sort(
          (a, b) => keeperScore(a) - keeperScore(b) || a.mtimeMs - b.mtimeMs,
        );
        return {
          key,
          copies: sorted,
          sizeEach: sorted[0]?.size ?? 0,
          wasted: Math.max(0, sorted.length - 1) * (sorted[0]?.size ?? 0),
        };
      })
      .filter((g) => g.copies.length >= 2)
      .sort((a, b) => b.wasted - a.wasted);
  }, [items]);
  const totalWasted = groups.reduce((sum, g) => sum + g.wasted, 0);
  const extraIds = groups.flatMap((g) => g.copies.slice(1).map((c) => c.id));

  return (
    <section className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="font-semibold">一模一样的重复文件</h2>
        {groups.length > 0 && (
          <p className="text-sm text-[var(--dim)]">
            {groups.length} 组 · 删掉多余的能省{" "}
            <span className="font-mono font-semibold text-[var(--text)]">
              {fmtSize(totalWasted)}
            </span>
          </p>
        )}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        这里找的是内容一模一样、存了好几份的文件（只查 1MB–100MB 的普通文件，
        受保护的和软件包内部的不查）。每组留一份就够了——标「建议保留」的那份勾不了，
        其余勾好后一样先移进回收站，能反悔。
      </p>
      {!scannedWithDupCheck ? (
        <p className="mt-2 text-sm text-[var(--dim)]">重新扫描一次后，这里会列出存了好几份的相同文件。</p>
      ) : groups.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">这次没发现重复文件，挺干净。</p>
      ) : (
        <>
          <button
            type="button"
            onClick={() => onSelectExtras(extraIds)}
            className="mt-2.5 rounded-full bg-[var(--surface-alt)] px-4 py-2 text-sm font-medium"
          >
            一键勾选所有多余的（{extraIds.length} 份 · {fmtSize(totalWasted)}）
          </button>
          <div className="mt-3 space-y-3">
            {groups.slice(0, 20).map((group) => (
              <div key={group.key} className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5">
                <p className="text-sm font-medium">
                  同一份东西存了 {group.copies.length} 份 · 每份{" "}
                  <span className="font-mono">{fmtSize(group.sizeEach)}</span> · 可省{" "}
                  <span className="font-mono">{fmtSize(group.wasted)}</span>
                </p>
                <ul className="mt-1.5 divide-y divide-[var(--border)]">
                  {group.copies.map((copy, idx) => {
                    const isKeeper = idx === 0;
                    return (
                      <li key={copy.id} className="flex items-start gap-2 py-2">
                        <label className="flex min-h-9 items-center pr-1">
                          <input
                            type="checkbox"
                            aria-label={
                              isKeeper
                                ? `建议保留 ${copy.name}`
                                : `勾选重复副本 ${copy.name}`
                            }
                            checked={!isKeeper && selected.has(copy.id)}
                            disabled={isKeeper}
                            onChange={() => onToggleSelect(copy)}
                            className="h-5 w-5 accent-[var(--accent)] disabled:opacity-30"
                          />
                        </label>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {copy.name}
                            {isKeeper && (
                              <span className="ml-1.5 rounded-full bg-[var(--green)] px-2 py-0.5 text-xs font-medium text-white">
                                建议保留
                              </span>
                            )}
                          </p>
                          <p className="truncate font-mono text-xs text-[var(--dim)]">
                            {copy.displayPath}
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--dim)]">
                            {fmtSize(copy.size)} · 修改于 {fmtDate(copy.mtimeMs)}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={`看一眼 ${copy.name}`}
                          onClick={() => onPreview(copy)}
                          className="shrink-0 px-1 py-1 text-sm font-medium text-[var(--accent)]"
                        >
                          看一眼
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {groups.length > 20 && (
              <p className="text-xs text-[var(--dim)]">
                只显示最占地方的 20 组，一共 {groups.length} 组。
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
