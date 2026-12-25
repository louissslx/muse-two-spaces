import { useEffect, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlarmClock, ChevronDown, ExternalLink, LayoutGrid, Pin, Plus, Target, Trash2, TriangleAlert } from "lucide-react";
import { api } from "./api";
import { FIELDS, HealthDot, PinButton, Section, fmtDateTime, fmtDay, safeHref, spaceHealth, type Dashboard, type PinKind, type PinPropsFn, type SectionRefreshProp, type Snapshot } from "./shared";

const KIND_LABEL: Record<PinKind, string> = {
  project: "项目",
  skill: "技能",
  dir: "目录",
  service: "服务",
  task: "任务",
  space: "空间",
};

export function PinnedSection({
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

export function ProjectsSection({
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

export function TasksSection({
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

export function SpacesSection({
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
