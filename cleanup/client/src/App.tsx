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
    label: "无风险清理",
    desc: "纯缓存和可重建内容，勾上就能清",
    color: "var(--green)",
  },
  yellow: {
    label: "谨慎清理",
    desc: "逐个点开预览，确认不要了再勾选",
    color: "var(--amber)",
  },
  red: {
    label: "大文件 Top 40",
    desc: "只展示、不默认勾选，预览确认后才能选",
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

type Tab = "clean" | "trash" | "log";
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
  const [thresholdInput, setThresholdInput] = useState<string | null>(null);
  const [thresholdError, setThresholdError] = useState("");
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
          ? "已交给 Muse 在后台扫描工作区，完成后会自动刷新。扫描是只读的。"
          : "扫描完成。扫描是只读的，没有删除任何东西。",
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
        setNotice("后台扫描完成。扫描是只读的，没有删除任何东西。");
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
    mutationFn: (thresholdMB: number) => api.setThreshold({ thresholdMB }),
    onSuccess: () => {
      setThresholdInput(null);
      setThresholdError("");
      setNotice("提醒阈值已保存。每周自动扫描后，超过阈值才会提醒你；只提醒，绝不自动删除。");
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
      setNotice(`预览失败：${e instanceof Error ? e.message : "未知错误"}`),
    onSettled: invalidate,
  });
  const previewTrash = useMutation({
    mutationFn: (item: TrashItem) => api.previewTrashItem({ trashId: item.id }),
    onSuccess: (result) =>
      setPreview((p) =>
        p ? { ...p, data: result.preview, opId: result.opId } : p,
      ),
    onError: (e) =>
      setNotice(`预览失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  const afterOp = (verb: string) => (r: ApiResponse<typeof api, "moveToTrash">) => {
    if (r.pending) {
      setNotice("已交给 Muse 在后台处理，完成后会自动刷新。");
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
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <p className="px-4 py-16 text-center text-[var(--dim)]">加载中…</p>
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
                  ["log", "记录"],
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
            className="mt-2 flex items-start gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2.5 text-sm"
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
                  {scanPending ? "Muse 正在后台扫描工作区…" : "还没扫描过"}
                </p>
                <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--dim)]">
                  扫描是只读的，只统计哪些能清、按风险分三档，不会自动删除任何东西。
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
                {/* Hero */}
                <section className="pt-4">
                  <p className="text-sm text-[var(--dim)]">可清理总量</p>
                  <p className="mt-1 font-mono text-5xl font-bold tracking-tight">
                    {fmtSize(cleanable)}
                  </p>
                  <p className="mt-1 text-xs text-[var(--dim)]">
                    上次扫描 {fmtDateTime(scanData.scannedAtMs)}
                    {scanData.mode === "agent" ? " · 由 Muse 后台扫描" : ""}
                    {scanData.truncatedNote ? ` · ${scanData.truncatedNote}` : ""}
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
                  <p className="mt-2 text-xs text-[var(--dim)]">
                    大文件 Top 40 与前两档有重叠，不重复计入可清理总量。
                    {scanData.totalBytes > 0
                      ? ` 工作区总占用 ${fmtSize(scanData.totalBytes)}。`
                      : " 重新扫描一次即可启用增长趋势和重复文件检测。"}
                  </p>
                </section>

                {/* Protection notice */}
                <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3 text-sm leading-relaxed">
                  <p className="font-medium">受保护清单、记忆和资料里引用的文件不会出现在可删列表里</p>
                  <p className="mt-1 text-[var(--dim)]">
                    记忆（MEMORY.md 等）、项目档案、目标交付文件、头像原图、凭证/密钥/登录
                    session、.git 等永远受保护。删除先移入回收站，可恢复；彻底删除才真正释放空间。
                  </p>
                </section>

                <TrendSection trend={data.trend} scanData={scanData} />
                <ReminderSection
                  scannedAtMs={scanData.scannedAtMs}
                  cleanableBytes={data.cleanableBytes}
                  thresholdBytes={data.thresholdBytes}
                  overThreshold={data.overThreshold}
                  thresholdInput={thresholdInput}
                  thresholdError={thresholdError}
                  saving={setThreshold.isPending}
                  onInputChange={(v) => {
                    setThresholdInput(v);
                    setThresholdError("");
                  }}
                  onSave={() => {
                    const raw = thresholdInput ?? String(Math.round(data.thresholdBytes / 1024 / 1024));
                    const mb = Number(raw);
                    if (!Number.isInteger(mb) || mb < 50 || mb > 102400) {
                      setThresholdError("阈值填 50 到 102400 之间的整数（MB）");
                      return;
                    }
                    setThreshold.mutate(mb);
                  }}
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
                    placeholder="搜索文件名 / 路径"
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
                    只看 &gt;10MB
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortAsc((v) => !v)}
                    className="rounded-full bg-[var(--surface)] px-3.5 py-2 text-sm font-medium text-[var(--dim)]"
                  >
                    按大小{sortAsc ? "↑" : "↓"}
                  </button>
                </section>

                {(["green", "yellow", "red"] as Tier[]).map((tier) => (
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
                {filtered.length === 0 && (
                  <p className="py-12 text-center text-sm text-[var(--dim)]">
                    没有符合条件的项，换个搜索词试试。
                  </p>
                )}
              </>
            )}
          </>
        )}

        {tab === "trash" && (
          <section className="pt-4">
            <p className="text-sm text-[var(--dim)]">回收站占用</p>
            <p className="mt-1 font-mono text-4xl font-bold">{fmtSize(data.trashBytes)}</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              移入回收站还没释放空间；恢复会回到原位置，彻底删除才真正释放。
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
                  项存放超过 30 天，可以考虑彻底删除释放空间（仍需你确认）。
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
                  勾选超期项
                </button>
              </div>
            )}
            {data.trash.length === 0 ? (
              <p className="py-16 text-center text-sm text-[var(--dim)]">
                回收站是空的。在「清理」里勾选后移入，这里就能恢复或彻底删除。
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
                        原位置 {item.displayPath}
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
                            超过 30 天，可彻底删除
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
                        预览
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {tab === "log" && (
          <section className="pt-4">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
                <p className="text-xs text-[var(--dim)]">累计已释放</p>
                <p className="mt-1 font-mono text-2xl font-bold text-[var(--green)]">
                  {fmtSize(data.freedBytes)}
                </p>
              </div>
              <div className="rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
                <p className="text-xs text-[var(--dim)]">回收站待释放</p>
                <p className="mt-1 font-mono text-2xl font-bold">{fmtSize(data.trashBytes)}</p>
              </div>
            </div>
            {data.log.length === 0 ? (
              <p className="py-16 text-center text-sm text-[var(--dim)]">
                还没有清理记录。移入回收站、恢复、彻底删除都会记在这里。
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface)]">
                {data.log.map((entry) => (
                  <li key={entry.id} className="px-3.5 py-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="min-w-0 truncate font-medium">
                        <span
                          className="mr-1.5"
                          style={{
                            color:
                              entry.action === "purge"
                                ? "var(--red)"
                                : entry.action === "restore"
                                  ? "var(--green)"
                                  : "var(--amber)",
                          }}
                        >
                          {entry.action === "trash"
                            ? "移入回收站"
                            : entry.action === "restore"
                              ? "已恢复"
                              : entry.action === "purge"
                                ? "彻底删除"
                                : "扫描"}
                        </span>
                        {entry.name}
                      </p>
                      <p className="shrink-0 font-mono text-sm">{fmtSize(entry.size)}</p>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-xs text-[var(--dim)]">
                      {entry.displayPath}
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--dim)]">
                      {fmtDateTime(entry.createdAtMs)}
                      {entry.detail ? ` · ${entry.detail}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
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
          aria-label={`预览 ${preview.title}`}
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
                aria-label="关闭预览"
                onClick={() => setPreview(null)}
                className="shrink-0 rounded-full bg-[var(--surface-alt)] px-3 py-1.5 text-sm"
              >
                关闭
              </button>
            </div>
            <p className="mt-2 text-sm text-[var(--dim)]">{preview.reason}</p>
            {!preview.data ? (
              <p className="py-12 text-center text-sm text-[var(--dim)]">
                {preview.opId !== null
                  ? "Muse 正在后台读取预览，稍等一下会自动显示…"
                  : "预览加载中…"}
              </p>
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
                      ? "已勾选，关闭预览"
                      : "已看过，勾选这一项"}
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
            以下 {selectedItems.length} 项将从原位置移入回收站，之后可以恢复；彻底删除时才真正释放{" "}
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
            以下 {trashSelectedItems.length} 项将回到原位置。若原位置已有同名文件，不会覆盖，会报错保留在回收站。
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
            以下 {trashSelectedItems.length} 项将被真正删除，释放 {fmtSize(trashSelectedBytes)}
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
              全选无风险项（{fmtSize(tierBytes)}）
            </button>
          )}
          {items.length === 0 && (
            <p className="rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-4 text-sm text-[var(--dim)]">
              这一档没有符合条件的项。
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
                              {needsPreview ? " · 先预览才能勾选" : ""}
                              {item.tier !== "green" && item.previewed ? " · 已预览" : ""}
                            </p>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="font-mono font-semibold">{fmtSize(item.size)}</p>
                            <button
                              type="button"
                              aria-label={`预览 ${item.name}`}
                              onClick={() => onPreview(item)}
                              className="mt-0.5 px-1 text-sm font-medium text-[var(--accent)]"
                            >
                              预览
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
        <h2 className="font-semibold">增长趋势</h2>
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
          数据积累中：每次扫描都会存一份占用快照，扫满两次后这里显示占用曲线和涨得最快的目录。
          {snapshots.length === 1 && latest
            ? `目前已存 1 份（${fmtDate(latest.scannedAtMs)}，总占用 ${fmtSize(latest.totalBytes)}）。`
            : "重新扫描一次即可存下第一份快照。"}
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
            可清理量较上次{" "}
            <span className="font-mono">
              {previous && latest ? fmtDelta(latest.cleanableBytes - previous.cleanableBytes) : ""}
            </span>
            （现在 {fmtSize(latest?.cleanableBytes ?? 0)}）
          </p>
          {growers.length > 0 ? (
            <div className="mt-2 text-sm">
              <p className="text-[var(--dim)]">涨得最快的目录（较上次扫描）：</p>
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
            <p className="mt-2 text-sm text-[var(--dim)]">没有目录明显增长（涨幅超过 1MB 的都没有）。</p>
          )}
        </>
      )}
      {topDirs.length > 0 && (
        <div className="mt-3 border-t border-[var(--border)] pt-2.5">
          <p className="text-xs text-[var(--dim)]">占用最大的目录</p>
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

function ReminderSection({
  scannedAtMs,
  cleanableBytes,
  thresholdBytes,
  overThreshold,
  thresholdInput,
  thresholdError,
  saving,
  onInputChange,
  onSave,
}: {
  scannedAtMs: number;
  cleanableBytes: number;
  thresholdBytes: number;
  overThreshold: boolean;
  thresholdInput: string | null;
  thresholdError: string;
  saving: boolean;
  onInputChange: (v: string) => void;
  onSave: () => void;
}) {
  return (
    <section className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">定时扫描与提醒</h2>
        <span
          className="rounded-full px-2.5 py-0.5 text-xs font-medium text-white"
          style={{ background: overThreshold ? "var(--amber)" : "var(--green)" }}
        >
          {overThreshold ? "可清理量已超阈值" : "未超阈值"}
        </span>
      </div>
      <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
        上次扫描 {fmtDateTime(scannedAtMs)}，可清理量{" "}
        <span className="font-mono text-[var(--text)]">{fmtSize(cleanableBytes)}</span>
        ，提醒阈值 <span className="font-mono text-[var(--text)]">{fmtSize(thresholdBytes)}</span>。
        每周一上午自动扫描一次，超过阈值才提醒你；只提醒，绝不自动删除。
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-sm">
          阈值
          <input
            aria-label="提醒阈值（MB）"
            inputMode="numeric"
            value={thresholdInput ?? String(Math.round(thresholdBytes / 1024 / 1024))}
            onChange={(e) => onInputChange(e.target.value)}
            className="w-24 rounded-full bg-[var(--surface-alt)] px-3 py-1.5 text-center font-mono text-sm outline-none"
          />
          MB
        </label>
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
        >
          {saving ? "保存中…" : "保存阈值"}
        </button>
      </div>
      {thresholdError && <p className="mt-1.5 text-sm text-[var(--red)]">{thresholdError}</p>}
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
        <h2 className="font-semibold">重复文件</h2>
        {groups.length > 0 && (
          <p className="text-sm text-[var(--dim)]">
            {groups.length} 组 · 删掉多余副本可省{" "}
            <span className="font-mono font-semibold text-[var(--text)]">
              {fmtSize(totalWasted)}
            </span>
          </p>
        )}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        检测范围：1MB–100MB 的普通文件，先按大小分组、再比对 SHA-256 内容哈希；受保护文件不参与，
        依赖包等聚合目录内部不检测。每组建议保留一份（标了「建议保留」的那份不可勾选），其余勾选后仍走回收站确认流程。
      </p>
      {!scannedWithDupCheck ? (
        <p className="mt-2 text-sm text-[var(--dim)]">重新扫描一次后，这里会列出内容完全相同的重复文件。</p>
      ) : groups.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">这次扫描没发现重复文件，挺干净。</p>
      ) : (
        <>
          <button
            type="button"
            onClick={() => onSelectExtras(extraIds)}
            className="mt-2.5 rounded-full bg-[var(--surface-alt)] px-4 py-2 text-sm font-medium"
          >
            一键勾选所有多余副本（{extraIds.length} 份 · {fmtSize(totalWasted)}）
          </button>
          <div className="mt-3 space-y-3">
            {groups.slice(0, 20).map((group) => (
              <div key={group.key} className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5">
                <p className="text-sm font-medium">
                  {group.copies.length} 份相同内容 · 每份{" "}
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
                          aria-label={`预览重复副本 ${copy.name}`}
                          onClick={() => onPreview(copy)}
                          className="shrink-0 px-1 py-1 text-sm font-medium text-[var(--accent)]"
                        >
                          预览
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {groups.length > 20 && (
              <p className="text-xs text-[var(--dim)]">
                只显示可省空间最大的 20 组，共 {groups.length} 组。
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
