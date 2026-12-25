import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { api } from "./api";
import { DUP_IGNORE_KEY, storageGet, storageSet } from "./shared";
import { type CapabilityItem, type DuplicateGroup } from "./capabilityModel";

export function DuplicateGroupCard({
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

export function DuplicateMergePanel({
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
