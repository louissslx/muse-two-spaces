import { useEffect, useState } from "react";
import { Brain, ChevronDown, FolderOpen } from "lucide-react";
import { PinButton, Section, fmtBytes, fmtDateTime, type PinPropsFn, type SectionRefreshProp, type Snapshot } from "./shared";

export function DirsSection({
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

export function MemorySection({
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
