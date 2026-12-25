import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Blocks, ChevronDown, CircleCheck, Download, ExternalLink, Pencil, SlidersHorizontal, Plus, RefreshCw, RotateCcw, Search, Trash2, TriangleAlert } from "lucide-react";
import { api } from "./api";
import { CAP_OPEN_CATS_KEY, CAP_OPEN_ITEM_KEY, DUP_IGNORE_KEY, FIELDS, PinButton, Section, daysSince, fmtDateTime, fmtDay, safeHref, sessionGet, sessionSet, storageGet, storageSet, type CapabilityUpdateRequest, type Dashboard, type PinPropsFn, type SectionRefreshProp } from "./shared";
import { CAPABILITY_CATEGORIES, CAPABILITY_ORIGINS, CAPABILITY_STATUSES, ORIGIN_ORDER, STATUS_ORDER, capabilityDomId, decisionExplanation, disabledHint, findDuplicateGroups, isApprovedRepeatBlock, latestRequestByRefKey, rollbackAvailableFor, type CapabilityCategory, type CapabilityItem, type CapabilityOrigin, type CapabilityStatus, type DuplicateGroup } from "./capabilityModel";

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

export function CapabilitySection({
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
