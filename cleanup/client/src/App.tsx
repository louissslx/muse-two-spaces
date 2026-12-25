import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import {
  fmtAgo,
  fmtDate,
  fmtDateTime,
  fmtSize,
  keeperScore,
  withTimeout,
  INUSE_CATEGORY,
  TIER_META,
  type Item,
  type Preview,
  type Tab,
  type Tier,
  type TrashItem,
} from "./lib";
import {
  AlertIcon,
  AlertSettings,
  BigFilesSection,
  Capsule,
  ConfirmList,
  ConfirmModal,
  DupSection,
  FolderIcon,
  LedgerSection,
  Modal,
  PreviewWaiting,
  ThemeIcon,
  TierSection,
  TrashSection,
  TrendSection,
} from "./components";

type ConfirmKind = "trash" | "restore" | "purge" | null;
type RiskFilter = "all" | "green" | "yellow" | "red" | "dup";
type ThemeChoice = "system" | "light" | "dark";

interface Notice {
  text: string;
  undoTrashIds?: number[];
}

interface PreviewState {
  title: string;
  subtitle: string;
  reason: string;
  data: Preview | null;
  itemId: number | null;
  trashId: number | null;
  opId: number | null;
  openedAt: number;
  scrollY: number;
}

// UI snapshot persisted across a webview reload. On iPhone the shell can
// reload this page when a background preview finishes (observed
// 2026-12-25: skeleton screen ~11s after tapping 看一眼, modal gone,
// scroll back to top). Persisting tab/selection/expansion/scroll and the
// open preview lets a reload land exactly where the user was, with the
// preview modal reopened and its result filled in from the finished op.
interface UiSnapshot {
  savedAt: number;
  scrollY: number;
  tab: Tab;
  selected: number[];
  trashSelected: number[];
  search: string;
  sortAsc: boolean;
  bigOnly: boolean;
  riskFilter: RiskFilter;
  expandedTiers: string[];
  collapsedCats: string[];
  expandedCats: string[];
  bigShowAll: boolean;
  preview: PreviewState | null;
}

const SNAPSHOT_KEY = "kong-jian-qing-li-ui-v1";
const SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000;

function loadSnapshot(): UiSnapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UiSnapshot> | null;
    if (!parsed || typeof parsed.savedAt !== "number") return null;
    if (Date.now() - parsed.savedAt > SNAPSHOT_MAX_AGE_MS) return null;
    // Validate every field: a corrupted/older snapshot must degrade to
    // defaults, never to a blank page or a Set built from a string.
    const numArr = (v: unknown): number[] =>
      Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
    const strArr = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    const numOrNull = (v: unknown): number | null =>
      typeof v === "number" ? v : null;
    let preview: PreviewState | null = null;
    const p = parsed.preview;
    if (
      p &&
      typeof p.title === "string" &&
      typeof p.subtitle === "string" &&
      typeof p.reason === "string"
    ) {
      preview = {
        title: p.title,
        subtitle: p.subtitle,
        reason: p.reason,
        data: p.data && typeof p.data === "object" ? p.data : null,
        itemId: numOrNull(p.itemId),
        trashId: numOrNull(p.trashId),
        opId: numOrNull(p.opId),
        openedAt: typeof p.openedAt === "number" ? p.openedAt : Date.now(),
        scrollY: typeof p.scrollY === "number" ? p.scrollY : 0,
      };
    }
    return {
      savedAt: parsed.savedAt,
      scrollY: typeof parsed.scrollY === "number" ? parsed.scrollY : 0,
      tab:
        parsed.tab === "trash" || parsed.tab === "log" ? parsed.tab : "clean",
      selected: numArr(parsed.selected),
      trashSelected: numArr(parsed.trashSelected),
      search: typeof parsed.search === "string" ? parsed.search : "",
      sortAsc: parsed.sortAsc === true,
      bigOnly: parsed.bigOnly === true,
      riskFilter:
        parsed.riskFilter === "green" ||
        parsed.riskFilter === "yellow" ||
        parsed.riskFilter === "red" ||
        parsed.riskFilter === "dup"
          ? parsed.riskFilter
          : "all",
      expandedTiers: strArr(parsed.expandedTiers),
      collapsedCats: strArr(parsed.collapsedCats),
      expandedCats: strArr(parsed.expandedCats),
      bigShowAll: parsed.bigShowAll === true,
      preview,
    };
  } catch {
    return null;
  }
}

const restoredSnapshot = loadSnapshot();

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({
    queryKey: ["state"],
    queryFn: () => withTimeout(api.getState({}), 30000, "加载"),
    // No full-state polling: getState carries every scan item (1000+ rows),
    // and refetching it every few seconds while a preview runs churns the
    // whole list. Background completion is polled via getOps below; the
    // full state refetches once when an op actually finishes.
  });
  const invalidate = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["state"] }),
    [queryClient],
  );

  const snap = restoredSnapshot;
  const [tab, setTab] = useState<Tab>(snap?.tab ?? "clean");
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(snap?.selected ?? []),
  );
  const [trashSelected, setTrashSelected] = useState<Set<number>>(
    () => new Set(snap?.trashSelected ?? []),
  );
  const [search, setSearch] = useState(snap?.search ?? "");
  const [sortAsc, setSortAsc] = useState(snap?.sortAsc ?? false);
  const [bigOnly, setBigOnly] = useState(snap?.bigOnly ?? false);
  const [riskFilter, setRiskFilter] = useState<RiskFilter>(snap?.riskFilter ?? "all");
  const [expandedTiers, setExpandedTiers] = useState<Set<string>>(
    () => new Set(snap?.expandedTiers ?? ["green"]),
  );
  const [collapsedCats, setCollapsedCats] = useState<Set<string>>(
    () => new Set(snap?.collapsedCats ?? []),
  );
  const [expandedCats, setExpandedCats] = useState<Set<string>>(
    () => new Set(snap?.expandedCats ?? []),
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirm, setConfirm] = useState<ConfirmKind>(null);
  const [purgeAck, setPurgeAck] = useState(false);
  const [lineInputs, setLineInputs] = useState<{
    clean: string | null;
    growth: string | null;
    dir: string | null;
  }>({ clean: null, growth: null, dir: null });
  const [thresholdError, setThresholdError] = useState("");
  const [bigShowAll, setBigShowAll] = useState(snap?.bigShowAll ?? false);
  const [theme, setTheme] = useState<ThemeChoice>(() => {
    try {
      const saved = localStorage.getItem("kong-jian-qing-li-theme");
      return saved === "light" || saved === "dark" ? saved : "system";
    } catch {
      return "system";
    }
  });
  const [preview, setPreview] = useState<PreviewState | null>(
    () => snap?.preview ?? null,
  );
  const autoScanned = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollYRef = useRef(snap?.scrollY ?? 0);
  const previewScrollRef = useRef(snap?.preview?.scrollY ?? 0);
  const scrollRestoredRef = useRef(false);
  // True only for a preview restored from the snapshot whose opId never
  // arrived (reload hit before the preview request returned): retrigger
  // it once data loads. Normal opens clear this.
  const restoredPreviewRef = useRef(Boolean(snap?.preview));

  const closePreview = useCallback(() => {
    setPreview(null);
    const y = previewScrollRef.current;
    if (y > 0) {
      // Land back exactly where the tapped row was, even if the page
      // behind the sheet jumped while it was open.
      requestAnimationFrame(() => window.scrollTo(0, y));
      setTimeout(() => {
        if (Math.abs(window.scrollY - y) > 4) window.scrollTo(0, y);
      }, 150);
    }
  }, []);

  // Persist the UI snapshot on every relevant change, on scroll
  // (throttled), and every 10s so its timestamp stays fresh while the
  // page sits open waiting for a background preview.
  const persistSnapshot = useCallback(() => {
    try {
      const previewToStore =
        preview && preview.data && JSON.stringify(preview.data).length > 300_000
          ? { ...preview, data: null }
          : preview;
      const snapshot: UiSnapshot = {
        savedAt: Date.now(),
        scrollY: scrollYRef.current,
        tab,
        selected: [...selected],
        trashSelected: [...trashSelected],
        search,
        sortAsc,
        bigOnly,
        riskFilter,
        expandedTiers: [...expandedTiers],
        collapsedCats: [...collapsedCats],
        expandedCats: [...expandedCats],
        bigShowAll,
        preview: previewToStore,
      };
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
    } catch { /* storage full/private mode: restore is best-effort */ }
  }, [
    tab, selected, trashSelected, search, sortAsc, bigOnly, riskFilter,
    expandedTiers, collapsedCats, expandedCats, bigShowAll, preview,
  ]);
  const persistRef = useRef(persistSnapshot);
  persistRef.current = persistSnapshot;
  useEffect(() => {
    persistSnapshot();
  }, [persistSnapshot]);
  useEffect(() => {
    let last = 0;
    const onScroll = () => {
      scrollYRef.current = window.scrollY;
      const now = Date.now();
      if (now - last > 400) {
        last = now;
        persistRef.current();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    const timer = setInterval(() => persistRef.current(), 10000);
    return () => {
      window.removeEventListener("scroll", onScroll);
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("kong-jian-qing-li-theme", theme);
    } catch { /* private mode */ }
  }, [theme]);

  // Undo toast stays 15 seconds so the undo button is reachable.
  useEffect(() => {
    if (!notice?.undoTrashIds?.length) return;
    const timer = setTimeout(() => setNotice(null), 15000);
    return () => clearTimeout(timer);
  }, [notice]);

  const showNotice = useCallback((text: string, undoTrashIds?: number[]) => {
    setNotice({ text, undoTrashIds });
  }, []);

  const copyPath = useCallback(
    async (path: string) => {
      try {
        await navigator.clipboard.writeText(path);
        showNotice(`已复制 ${path}`);
      } catch {
        showNotice(`复制失败，路径是 ${path}`);
      }
    },
    [showNotice],
  );

  const scan = useMutation({
    mutationFn: () => withTimeout(api.scan({}), 240000, "扫描"),
    onSuccess: (result) => {
      setSelected(new Set());
      showNotice(
        result.ops.some((op) => op.kind === "scan" && op.status === "pending")
          ? "正在后台帮你扫描，扫完页面会自动更新。扫描只看不动，不会删任何东西。"
          : "扫描完成。只看不动，没有删除任何东西。",
      );
    },
    onError: (e) => showNotice(`扫描失败：${e instanceof Error ? e.message : "未知错误"}`),
    onSettled: invalidate,
  });

  useEffect(() => {
    if (
      state.data &&
      !state.data.restricted &&
      !state.data.scan &&
      !autoScanned.current &&
      !scan.isPending
    ) {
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
      let result: Record<string, unknown> = {};
      try {
        result = op.result ? (JSON.parse(op.result) as Record<string, unknown>) : {};
      } catch { /* malformed op result: ignore */ }
      if (op.status === "failed") {
        showNotice(
          typeof result.error === "string" ? result.error : "后台处理失败，请重试",
        );
        setPreview((p) =>
          p && p.opId === op.id && !p.data
            ? { ...p, opId: null, data: null }
            : p,
        );
        continue;
      }
      if (op.kind === "scan") {
        showNotice("后台扫描完成。只看不动，没有删除任何东西。");
      } else if (op.kind === "preview") {
        const previewData = result.preview as Preview | undefined;
        if (previewData)
          setPreview((p) => (p && p.opId === op.id ? { ...p, data: previewData } : p));
      } else {
        // Internal lock rows must never toast: a superseded lock (legacy
        // rows) carries no counts and read as 「已移入回收站 0 项，共 0 B」
        // while the real move was still running; a direct lock was already
        // reported through its mutation response.
        if (result.superseded || result.direct) continue;
        if (typeof result.okCount !== "number" || typeof result.totalBytes !== "number")
          continue;
        const verb =
          op.kind === "trash" ? "已移入回收站" : op.kind === "restore" ? "已恢复" : "已彻底删除，释放";
        const okCount = result.okCount;
        const totalBytes = result.totalBytes;
        const failCount = typeof result.failCount === "number" ? result.failCount : 0;
        const errors = Array.isArray(result.errors)
          ? result.errors.filter((e): e is string => typeof e === "string")
          : [];
        const trashIds = Array.isArray(result.trashIds)
          ? result.trashIds.filter((id): id is number => typeof id === "number")
          : undefined;
        showNotice(
          `${verb} ${okCount} 项，共 ${fmtSize(totalBytes)}` +
            (errors.length
              ? `。${failCount > 0 ? `${failCount} 项没成：` : ""}${errors.join("；")}`
              : ""),
          op.kind === "trash" && trashIds?.length ? trashIds : undefined,
        );
        setSelected(new Set());
        setTrashSelected(new Set());
      }
    }
  }, [state.data, showNotice]);

  const setThreshold = useMutation({
    mutationFn: (args: { thresholdMB: number; growthMB: number; dirMB: number }) =>
      withTimeout(api.setThreshold(args), 30000, "保存提醒线"),
    onSuccess: () => {
      setLineInputs({ clean: null, growth: null, dir: null });
      setThresholdError("");
      showNotice("提醒线已保存。超过线会在这里提醒你，每周自动扫描后也会提醒；只提醒，绝不自动删除。");
    },
    onError: (e) =>
      setThresholdError(`保存失败：${e instanceof Error ? e.message : "未知错误"}`),
    onSettled: invalidate,
  });

  const previewItem = useMutation({
    mutationFn: (itemId: number) =>
      withTimeout(api.previewItem({ itemId }), 60000, "打开预览"),
    onSuccess: (result) =>
      setPreview((p) => (p ? { ...p, data: result.preview, opId: result.opId } : p)),
    onError: (e) => {
      showNotice(`没打开成功：${e instanceof Error ? e.message : "未知错误"}`);
      closePreview();
    },
    onSettled: invalidate,
  });
  const previewTrash = useMutation({
    mutationFn: (trashId: number) =>
      withTimeout(api.previewTrashItem({ trashId }), 60000, "打开预览"),
    onSuccess: (result) =>
      setPreview((p) => (p ? { ...p, data: result.preview, opId: result.opId } : p)),
    onError: (e) => {
      showNotice(`没打开成功：${e instanceof Error ? e.message : "未知错误"}`);
      closePreview();
    },
    onSettled: invalidate,
  });

  const restore = useMutation({
    mutationFn: (ids: number[]) => withTimeout(api.restoreTrash({ trashIds: ids }), 180000, "恢复"),
    onSuccess: (r) => {
      afterOp("已恢复")(r);
      setTrashSelected(new Set());
    },
    onError: (e) => showNotice(`操作失败：${e instanceof Error ? e.message : "未知错误"}`),
    onSettled: invalidate,
  });
  const afterOp = (verb: string) => (r: {
    pending: boolean;
    okCount: number;
    failCount: number;
    totalBytes: number;
    errors: string[];
    trashIds: number[];
  }) => {
    if (r.pending) {
      showNotice(
        "正在后台处理，完成后页面会自动更新。" +
          (r.errors.length ? r.errors.join("；") : ""),
      );
      setConfirm(null);
      setPurgeAck(false);
      return;
    }
    const parts = [`${verb} ${r.okCount} 项，共 ${fmtSize(r.totalBytes)}`];
    if (r.failCount > 0) parts.push(`${r.failCount} 项失败：${r.errors.join("；")}`);
    else if (r.errors.length > 0) parts.push(r.errors.join("；"));
    showNotice(
      parts.join("。"),
      verb === "已移入回收站" && r.trashIds.length ? r.trashIds : undefined,
    );
    setConfirm(null);
    setPurgeAck(false);
  };
  const opError = (e: unknown) =>
    showNotice(`操作失败：${e instanceof Error ? e.message : "未知错误"}`);

  const moveToTrash = useMutation({
    mutationFn: (ids: number[]) => withTimeout(api.moveToTrash({ itemIds: ids }), 240000, "移入回收站"),
    onSuccess: (r) => {
      afterOp("已移入回收站")(r);
      setSelected(new Set());
    },
    onError: opError,
    onSettled: invalidate,
  });
  const purge = useMutation({
    mutationFn: (ids: number[]) => withTimeout(api.purgeTrash({ trashIds: ids }), 180000, "彻底删除"),
    onSuccess: (r) => {
      afterOp("已彻底删除，释放")(r);
      setTrashSelected(new Set());
    },
    onError: opError,
    onSettled: invalidate,
  });

  const reconcile = useMutation({
    mutationFn: () => withTimeout(api.reconcileTrash({}), 60000, "回收站对账"),
    onSuccess: (r) => showNotice(r.restricted
      ? "这次没看清回收站磁盘，未做对账（不会误删）。"
      : `对账完成：磁盘 ${r.physical} 项，补登 ${r.registered} 项，清幽灵行 ${r.ghostsCleared} 项，未删除任何文件。`),
    onError: opError,
    onSettled: invalidate,
  });

  const data = state.data;

  // Lightweight background-op polling. While any op is pending (or a
  // restored preview is waiting on its op), poll getOps every 2s instead
  // of refetching the full scan state. When an op finishes, fill the
  // preview modal directly from its result and refetch full state once
  // (previewed flags / trash / scan numbers) — all in place, no reload.
  const previewWaiting =
    preview !== null && preview.data === null && preview.opId !== null;
  const opsQuery = useQuery({
    queryKey: ["ops"],
    queryFn: () => withTimeout(api.getOps({}), 15000, "查后台进度"),
    enabled: Boolean(
      data &&
        !data.restricted &&
        (data.ops.some((op) => op.status === "pending") || previewWaiting),
    ),
    refetchInterval: 2000,
  });
  const handledOpsRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!opsQuery.data || !data) return;
    for (const op of opsQuery.data.ops) {
      if (op.status === "pending" || handledOpsRef.current.has(op.id)) continue;
      const wasPending = data.ops.some(
        (o) => o.id === op.id && o.status === "pending",
      );
      const isPreviewOp = preview?.opId === op.id && !preview.data;
      if (!wasPending && !isPreviewOp) continue;
      handledOpsRef.current.add(op.id);
      if (isPreviewOp) {
        if (op.status === "done") {
          try {
            const result = op.result
              ? (JSON.parse(op.result) as Record<string, unknown>)
              : {};
            const previewData = result.preview as Preview | undefined;
            if (previewData)
              setPreview((p) =>
                p && p.opId === op.id ? { ...p, data: previewData } : p,
              );
          } catch { /* malformed result: full-state effect will surface it */ }
        } else {
          setPreview((p) => (p && p.opId === op.id ? { ...p, opId: null } : p));
        }
      }
      void invalidate();
    }
  }, [opsQuery.data, data, preview, invalidate]);

  // A preview restored from the snapshot whose request never returned
  // (reload hit first): re-issue it once state is loaded.
  useEffect(() => {
    if (!data || data.restricted || !restoredPreviewRef.current) return;
    if (!preview || preview.data || preview.opId !== null) {
      restoredPreviewRef.current = false;
      return;
    }
    restoredPreviewRef.current = false;
    if (preview.itemId !== null) previewItem.mutate(preview.itemId);
    else if (preview.trashId !== null) previewTrash.mutate(preview.trashId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // Restore scroll position after a reload, once real content is back.
  useEffect(() => {
    if (!data || data.restricted || scrollRestoredRef.current) return;
    scrollRestoredRef.current = true;
    const y = snap?.scrollY ?? 0;
    if (y > 0) {
      requestAnimationFrame(() => window.scrollTo(0, y));
      setTimeout(() => window.scrollTo(0, y), 350);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const items = useMemo(() => data?.scan?.items ?? [], [data]);
  const selectedItems = useMemo(() => {
    const byPath = new Map<string, Item>();
    for (const item of items) {
      if (!selected.has(item.id)) continue;
      const existing = byPath.get(item.path);
      if (!existing || (existing.tier === "red" && item.tier !== "red"))
        byPath.set(item.path, item);
    }
    // Match the server: an item inside a selected directory rides along
    // with it, so it must not inflate the count/bytes shown here.
    const deduped = [...byPath.values()].filter(
      (item) =>
        ![...byPath.values()].some(
          (other) => other.path !== item.path && item.path.startsWith(other.path + "/"),
        ),
    );
    return deduped.sort((a, b) => b.size - a.size);
  }, [items, selected]);
  // Duplicate keeper copies (the one the dup section locks) must stay
  // unselectable from the preview sheet too.
  const keeperIds = useMemo(() => {
    const groups = new Map<string, Item[]>();
    for (const item of items) {
      if (item.category !== "重复副本" || !item.groupKey) continue;
      const list = groups.get(item.groupKey) ?? [];
      list.push(item);
      groups.set(item.groupKey, list);
    }
    const ids = new Set<number>();
    for (const copies of groups.values()) {
      if (copies.length < 2) continue;
      const keeper = [...copies].sort(
        (a, b) => keeperScore(a) - keeperScore(b) || a.mtimeMs - b.mtimeMs,
      )[0];
      if (keeper) ids.add(keeper.id);
    }
    return ids;
  }, [items]);
  const selectedBytes = useMemo(
    () => selectedItems.reduce((s, i) => s + i.size, 0),
    [selectedItems],
  );
  // What the one-click green entry can actually select right now: listed
  // green rows only (a truncated scan may have more unlisted), deduped by
  // path and with rows nested inside a green directory folded into it, so
  // the shortcut label matches the confirmation dialog exactly.
  const greenSelectable = useMemo(() => {
    const byPath = new Map<string, Item>();
    for (const item of items) {
      if (item.tier === "green" && !byPath.has(item.path)) byPath.set(item.path, item);
    }
    return [...byPath.values()].filter(
      (item) =>
        ![...byPath.values()].some(
          (other) => other.path !== item.path && item.path.startsWith(other.path + "/"),
        ),
    );
  }, [items]);
  const greenSelectableBytes = greenSelectable.reduce((s, i) => s + i.size, 0);
  const trashSelectedItems = useMemo(
    () => (data?.trash ?? []).filter((t) => trashSelected.has(t.id)),
    [data, trashSelected],
  );
  const trashSelectedBytes = trashSelectedItems.reduce((s, t) => s + t.size, 0);

  const toggleSelect = useCallback((item: Item) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  }, []);
  const toggleTrashSelect = useCallback((id: number) => {
    setTrashSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const toggleTier = useCallback((tier: Tier) => {
    setExpandedTiers((prev) => {
      const next = new Set(prev);
      if (next.has(tier)) next.delete(tier);
      else next.add(tier);
      return next;
    });
  }, []);
  const toggleCategory = useCallback((key: string, currentlyOpen: boolean) => {
    if (key.startsWith("green:")) {
      setCollapsedCats((prev) => {
        const next = new Set(prev);
        if (currentlyOpen) next.add(key);
        else next.delete(key);
        return next;
      });
    } else {
      setExpandedCats((prev) => {
        const next = new Set(prev);
        if (currentlyOpen) next.delete(key);
        else next.add(key);
        return next;
      });
    }
  }, []);

  const openPreview = useCallback(
    (item: Item) => {
      restoredPreviewRef.current = false;
      previewScrollRef.current = window.scrollY;
      scrollYRef.current = window.scrollY;
      setPreview({
        title: item.name,
        subtitle: item.displayPath,
        reason: item.reason,
        data: null,
        itemId: item.id,
        trashId: null,
        opId: null,
        openedAt: Date.now(),
        scrollY: window.scrollY,
      });
      previewItem.mutate(item.id);
    },
    [previewItem],
  );
  const openTrashPreview = useCallback(
    (item: TrashItem) => {
      restoredPreviewRef.current = false;
      previewScrollRef.current = window.scrollY;
      scrollYRef.current = window.scrollY;
      setPreview({
        title: item.name,
        subtitle: `原位置：${item.displayPath}`,
        reason: item.category,
        data: null,
        itemId: null,
        trashId: item.id,
        opId: null,
        openedAt: Date.now(),
        scrollY: window.scrollY,
      });
      previewTrash.mutate(item.id);
    },
    [previewTrash],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (bigOnly && item.size <= 10 * 1024 * 1024) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.displayPath.toLowerCase().includes(q))
        return false;
      return true;
    });
  }, [items, search, bigOnly]);

  // Single-pass tier totals (in-use node_modules excluded from cleanable).
  const tierStats = useMemo(() => {
    const stats: Record<Tier, { bytes: number; count: number }> = {
      green: { bytes: 0, count: 0 },
      yellow: { bytes: 0, count: 0 },
      red: { bytes: 0, count: 0 },
    };
    for (const item of items) {
      if (item.category === "重复副本") continue;
      if (item.category === INUSE_CATEGORY) {
        stats.yellow.count += 1;
        continue;
      }
      stats[item.tier].bytes += item.size;
      stats[item.tier].count += 1;
    }
    return stats;
  }, [items]);

  // Keyboard: / focuses search, 1/2/3 switch tabs (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (e.key === "/") {
        e.preventDefault();
        setTab("clean");
        searchRef.current?.focus();
      } else if (e.key === "1") setTab("clean");
      else if (e.key === "2") setTab("trash");
      else if (e.key === "3") setTab("log");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  if (state.isPending) {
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
  // Background refresh failure with data on screen: banner, not a crash.
  if (!data) {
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

  if (data.restricted) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto w-full max-w-3xl px-4 pb-32">
          <section className="mt-10 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-5 text-center">
            <p className="font-medium">这个空间只有主人能用</p>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              空间清理会扫描并移动主人的文件，所以扫描结果、回收站和清理操作都只对主人开放。
            </p>
          </section>
        </main>
      </div>
    );
  }

  const scanData = data.scan;
  const tierTotals = (tier: Tier) => {
    if (scanData?.truncatedNote && tier !== "red") {
      return {
        bytes: tier === "green" ? scanData.greenBytes : scanData.yellowBytes,
        count: tier === "green" ? scanData.greenCount : scanData.yellowCount,
      };
    }
    return tierStats[tier];
  };
  const scanPending =
    scan.isPending || data.ops.some((op) => op.kind === "scan" && op.status === "pending");
  const cleanable = scanData ? tierTotals("green").bytes + tierTotals("yellow").bytes : 0;
  const busy = moveToTrash.isPending || restore.isPending || purge.isPending;
  const showSection = (key: RiskFilter) => riskFilter === "all" || riskFilter === key;
  const darkNow =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-32">
        <div className="frosted sticky top-0 z-20 -mx-4 px-4 pb-2 pt-3">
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
              aria-label={darkNow ? "切到浅色" : "切到深色"}
              title={darkNow ? "切到浅色" : "切到深色"}
              onClick={() => setTheme(darkNow ? "light" : "dark")}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--dim)]"
            >
              <ThemeIcon dark={darkNow} />
            </button>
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

        {state.error && (
          <div
            role="alert"
            className="mt-2 flex items-center gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-2.5 text-sm"
          >
            <span className="flex-1">刚才刷新没成功，下面还是上次的数据。</span>
            <button
              type="button"
              onClick={() => state.refetch()}
              className="shrink-0 rounded-full bg-[var(--surface-alt)] px-3 py-1 font-medium"
            >
              再试一次
            </button>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="frosted-surface fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-3xl items-start gap-2 rounded-[var(--radius)] px-3 py-2.5 text-sm shadow-[0_8px_32px_rgba(0,0,0,0.28)]"
          >
            <span className="flex-1">{notice.text}</span>
            {notice.undoTrashIds && notice.undoTrashIds.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  restore.mutate(notice.undoTrashIds as number[]);
                  setNotice(null);
                }}
                className="shrink-0 rounded-full bg-[var(--accent)] px-3.5 py-1 font-semibold text-[var(--on-accent)]"
              >
                撤销本次移入
              </button>
            )}
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setNotice(null)}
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
                <section className="min-h-[232px] pt-4">
                  <p className="text-sm text-[var(--dim)]">现在能清出这么多</p>
                  <p className="mt-1 font-mono text-5xl font-bold tracking-tight tabular-nums">
                    {fmtSize(cleanable)}
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
                    <span>
                      {fmtDateTime(scanData.scannedAtMs)} 扫描的（{fmtAgo(scanData.scannedAtMs)}）
                      {scanData.totalBytes > 0
                        ? ` · 可见总量 ${fmtSize(scanData.totalBytes)}（按实际占用估算）`
                        : ""}
                    </span>
                    {Date.now() - scanData.scannedAtMs > 7 * 24 * 60 * 60 * 1000 ? (
                      <Capsule tone="amber">数据有点旧，重新扫描看最新</Capsule>
                    ) : (
                      <Capsule tone="green">数据还新</Capsule>
                    )}
                    {scanData.truncatedNote ? <span>{scanData.truncatedNote}</span> : null}
                  </p>
                  {scanData.inuseBytes > 0 && (
                    <p className="mt-1 text-xs text-[var(--dim)]">
                      另有在用的依赖包 {fmtSize(scanData.inuseBytes)} 单独列在「先看再决定」里，
                      没算进上面的能清总量（删了项目跑不起来）。
                    </p>
                  )}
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
                            setRiskFilter("all");
                            setExpandedTiers((prev) => new Set(prev).add(tier));
                            const reduced = window.matchMedia(
                              "(prefers-reduced-motion: reduce)",
                            ).matches;
                            document
                              .getElementById(`tier-${tier}`)
                              ?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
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
                  {greenSelectable.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-alt)] px-3 py-2.5 text-sm">
                      <span className="text-xs text-[var(--dim)]">
                        只想快速清一轮？当前列出的 🟢 放心清共 {greenSelectable.length} 项（
                        <span className="font-mono font-medium text-[var(--text)]">
                          {fmtSize(greenSelectableBytes)}
                        </span>
                        ），点完先看确认清单，移入回收站后还能恢复。
                      </span>
                      <button
                        type="button"
                        disabled={
                          busy ||
                          scanPending ||
                          data.ops.some(
                            (op) =>
                              op.status === "pending" &&
                              (op.kind === "trash" ||
                                op.kind === "restore" ||
                                op.kind === "purge"),
                          )
                        }
                        onClick={() => {
                          setSelected(new Set(greenSelectable.map((i) => i.id)));
                          setConfirm("trash");
                        }}
                        className="shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold disabled:opacity-40"
                        style={{
                          background: "var(--green-capsule)",
                          color: "var(--on-green-capsule)",
                        }}
                      >
                        一键清无风险缓存
                      </button>
                    </div>
                  )}
                </section>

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
                            <AlertIcon warn={alert.level === "warn"} />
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

                <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="按风险筛选">
                  {(
                    [
                      ["all", "全部"],
                      ["green", "放心清"],
                      ["yellow", "先看再决定"],
                      ["red", "最大的文件"],
                      ["dup", "重复文件"],
                    ] as [RiskFilter, string][]
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={riskFilter === key}
                      onClick={() => setRiskFilter(key)}
                      className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
                        riskFilter === key
                          ? "bg-[var(--accent)] text-[var(--on-accent)]"
                          : "bg-[var(--surface)] text-[var(--dim)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {showSection("red") && (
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
                )}

                {showSection("dup") && (
                  <DupSection
                    items={items.filter((i) => i.category === "重复副本")}
                    scannedWithDupCheck={scanData.totalBytes > 0}
                    dupTruncated={scanData.dupTruncated}
                    selected={selected}
                    onToggleSelect={toggleSelect}
                    onPreview={openPreview}
                    onSelectExtras={(ids) =>
                      setSelected((prev) => new Set([...prev, ...ids]))
                    }
                  />
                )}

                <section className="mt-4 flex flex-wrap items-center gap-2">
                  <input
                    ref={searchRef}
                    aria-label="搜索文件名或路径"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜文件名，或者它在哪个文件夹（按 / 快速搜索）"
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

                {(["green", "yellow"] as Tier[])
                  .filter((tier) => showSection(tier))
                  .map((tier) => (
                    <TierSection
                      key={tier}
                      tier={tier}
                      items={filtered.filter(
                        (i) => i.tier === tier && i.category !== "重复副本",
                      )}
                      selected={selected}
                      tierExpanded={expandedTiers.has(tier)}
                      collapsedCats={collapsedCats}
                      expandedCats={expandedCats}
                      sortAsc={sortAsc}
                      onToggleTier={toggleTier}
                      onToggleCategory={toggleCategory}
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
                {(showSection("green") || showSection("yellow")) &&
                  filtered.filter((i) => i.tier !== "red").length === 0 && (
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

                <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3 text-sm leading-relaxed">
                  <p className="font-medium">重要的东西不会出现在这里，放心</p>
                  <p className="mt-1 text-[var(--dim)]">
                    你的记忆、项目档案、目标文件、空间的构建目录和源码、密码密钥和登录信息，
                    永远不会进可清列表，也删不掉。资料里提到过的文件也会被保护起来。
                  </p>
                  <p className="mt-2 text-[var(--dim)]">
                    想自己钉住不删的，把文件放进{" "}
                    <button type="button" onClick={() => void copyPath("your_files/keep/")} aria-label="复制路径 your_files/keep/" className="min-h-0 px-0.5 font-mono text-[var(--text)] underline decoration-dotted underline-offset-4">your_files/keep/</button> 或{" "}
                    <button type="button" onClick={() => void copyPath("your_files/archive/")} aria-label="复制路径 your_files/archive/" className="min-h-0 px-0.5 font-mono text-[var(--text)] underline decoration-dotted underline-offset-4">your_files/archive/</button>
                    ：这两个文件夹和{" "}
                    <button type="button" onClick={() => void copyPath("workspace/archive/")} aria-label="复制路径 workspace/archive/" className="min-h-0 px-0.5 font-mono text-[var(--text)] underline decoration-dotted underline-offset-4">workspace/archive/</button>{" "}
                    一样整夹硬保护，永远不会进可清列表、也删不掉。以后想清了，自己把文件挪出来就行。
                  </p>
                </section>
              </>
            )}
          </>
        )}

        {tab === "trash" && (
          <TrashSection
            trash={data.trash}
            trashBytes={data.trashBytes}
            selected={trashSelected}
            onToggleSelect={toggleTrashSelect}
            onPreview={openTrashPreview}
            onSelectIds={(ids) => setTrashSelected(new Set(ids))}
            onClearSelection={() => setTrashSelected(new Set())}
            onReconcile={() => reconcile.mutate()}
            reconciling={reconcile.isPending}
          />
        )}

        {tab === "log" && <LedgerSection data={data} />}
      </main>

      {tab === "clean" && selectedItems.length > 0 && (
        <div className="frosted-surface fixed inset-x-0 bottom-0 z-20 pb-safe shadow-[0_-4px_24px_rgba(0,0,0,0.18)]">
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
              className="shrink-0 rounded-full px-5 py-2.5 font-semibold disabled:opacity-50"
              style={{ background: "var(--amber-capsule)", color: "var(--on-amber-capsule)" }}
            >
              移入回收站
            </button>
          </div>
        </div>
      )}
      {tab === "trash" && trashSelectedItems.length > 0 && (
        <div className="frosted-surface fixed inset-x-0 bottom-0 z-20 pb-safe shadow-[0_-4px_24px_rgba(0,0,0,0.18)]">
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 py-3">
            <p className="min-w-0 flex-1 font-medium">
              已选 {trashSelectedItems.length} 项 ·{" "}
              <span className="font-mono">{fmtSize(trashSelectedBytes)}</span>
            </p>
            <button
              type="button"
              onClick={() => setTrashSelected(new Set())}
              className="shrink-0 px-1 text-sm text-[var(--dim)]"
            >
              清空
            </button>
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
              className="shrink-0 rounded-full px-4 py-2.5 font-semibold disabled:opacity-50"
              style={{ background: "var(--red-capsule)", color: "var(--on-red-capsule)" }}
            >
              彻底删除
            </button>
          </div>
        </div>
      )}

      {preview && (
        <Modal label={`看一眼 ${preview.title}`} onClose={closePreview}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="break-all font-semibold">{preview.title}</p>
              <p className="mt-0.5 select-text break-all font-mono text-xs text-[var(--dim)]">
                {preview.subtitle}
              </p>
            </div>
            <button
              type="button"
              aria-label="关闭"
              onClick={closePreview}
              className="shrink-0 rounded-full bg-[var(--surface-alt)] px-3 py-1.5 text-sm"
            >
              关闭
            </button>
          </div>
          <p className="mt-2 text-sm text-[var(--dim)]">{preview.reason}</p>
          {!preview.data ? (
            <PreviewWaiting
              openedAt={preview.openedAt}
              opId={preview.opId}
              onClose={closePreview}
            />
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
                        {entry.kind === "dir" && <FolderIcon />}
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
              {!preview.data.ok && (
                <p className="mt-2 text-sm font-medium text-[var(--red)]">
                  这次没能打开预览，所以还不能勾选这一项。关掉后重新点「看一眼」再试。
                </p>
              )}
              {preview.itemId !== null && preview.data.ok && keeperIds.has(preview.itemId) && (
                <p className="mt-4 rounded-[var(--radius)] bg-[var(--surface-alt)] px-3.5 py-2.5 text-center text-sm font-medium">
                  这是重复文件里建议保留的那一份，不能勾选清理。
                </p>
              )}
              {preview.itemId !== null && preview.data.ok && !keeperIds.has(preview.itemId) && (
                <button
                  type="button"
                  onClick={() => {
                    const item = items.find((i) => i.id === preview.itemId);
                    if (item && !selected.has(item.id)) toggleSelect(item);
                    closePreview();
                  }}
                  className="mt-4 w-full rounded-full bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)]"
                >
                  {selected.has(preview.itemId) ? "已勾选，关掉" : "看过了，勾选这一项"}
                </button>
              )}
            </div>
          )}
        </Modal>
      )}

      {confirm === "trash" && (
        <ConfirmModal
          title="移入回收站？"
          onCancel={() => setConfirm(null)}
          confirmLabel={`移入回收站（${fmtSize(selectedBytes)}）`}
          confirmColor="var(--amber-capsule)"
          confirmTextColor="var(--on-amber-capsule)"
          busy={moveToTrash.isPending}
          onConfirm={() => moveToTrash.mutate(selectedItems.map((i) => i.id))}
        >
          <p className="text-sm text-[var(--dim)]">
            下面 {selectedItems.length} 项会从原来的地方移进回收站，之后还能恢复；去回收站彻底删除时才真省下{" "}
            {fmtSize(selectedBytes)}。移入后几秒内可以一键撤销。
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
          confirmTextColor="var(--on-accent)"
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
          confirmColor="var(--red-capsule)"
          confirmTextColor="var(--on-red-capsule)"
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
