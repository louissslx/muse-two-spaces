// 浏览器/IP 状态 — 极简：一屏看当前环境与 IP 好坏，两个大按钮选环境，
// 一个实测按钮，被拦日志与实测记录折叠。只测助手自己的出口。

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import {
  CHANNEL_LABEL,
  LOG_STATUS_LABEL,
  aggregateSiteBlocks,
  buildDiagnosticSummary,
  fmtAge,
  fmtDateOnly,
  fmtDateTime,
  fmtMonthDayTime,
  fmtRiskScore,
  isStale,
  maskIp,
  riskTone,
  staleDaysOf,
  type BlockLog,
  type BrowserMeasureState,
  type Channel,
  type Env,
  type LogChannel,
  type Measurement,
  type Preference,
  type Status,
} from "./shared";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((_error, message) => `没成功：${message}。再试一次，还不行就在聊天里喊助手。`);

const TONE_COLOR: Record<string, string> = {
  ok: "var(--ok)",
  warn: "var(--warn)",
  alert: "var(--alert)",
  neutral: "var(--dim)",
};

const ENV_NAME: Record<Env, string> = {
  browser_env2: "住宅环境",
  browser_env1: "机房环境",
};
const ENV_SUB: Record<Env, string> = {
  browser_env2: "环境2",
  browser_env1: "环境1",
};

function scoreLine(m: Measurement | null): string {
  if (!m) return "未实测";
  if (m.riskScore === null) return m.ipType ?? "已实测";
  return `IPPure ${fmtRiskScore(m.riskScore)}%${m.riskLabel ? ` · ${m.riskLabel}` : ""}`;
}

// Sync line lifecycle: 同步中 while the agent confirmation is fresh,
// 已同步 for a few seconds after it lands, then gone. If confirmation
// never arrives, the line turns into a timeout + retry prompt instead
// of hanging on 同步中 forever.
const SYNC_TIMEOUT_MS = 3 * 60 * 1000;
const CONFIRMED_SHOW_MS = 20 * 1000;
const BROWSER_MEASURE_TIMEOUT_MS = 5 * 60 * 1000;
const BROWSER_MEASURE_POLL_WINDOW_MS = 10 * 60 * 1000;
const MASK_STORAGE_KEY = "browser_ip_mask_v1";

/** Browser measure still outstanding (requested, not failed, no write-back
 *  since the request). */
function browserMeasurePending(bm: BrowserMeasureState): boolean {
  if (!bm.requestedAt || bm.failed) return false;
  const req = new Date(bm.requestedAt).getTime();
  const done = bm.completedAt ? new Date(bm.completedAt).getTime() : 0;
  return !Number.isNaN(req) && done < req;
}

function syncStuck(pref: Preference, now: number): boolean {
  return Boolean(
    pref.updatedAt &&
      !pref.confirmedAt &&
      (pref.notifyFailed || now - new Date(pref.updatedAt).getTime() >= SYNC_TIMEOUT_MS),
  );
}

function Hero({
  pref,
  current,
  isOwner,
  masked,
  onToggleMask,
  copyState,
  onCopyDiagnostic,
}: {
  pref: Preference;
  current: Measurement | null;
  isOwner: boolean;
  masked: boolean;
  onToggleMask: () => void;
  copyState: "idle" | "copied" | "failed";
  onCopyDiagnostic: () => void;
}) {
  const color = TONE_COLOR[riskTone(current?.riskScore ?? null)];
  const [now, setNow] = useState(() => Date.now());
  const stale = current ? isStale(current.measuredAt, now) : false;
  // Tick once a second only while the sync line can still change
  // (waiting for confirmation, or showing 已同步 before it fades).
  const needsTick = Boolean(
    pref.updatedAt &&
      !pref.notifyFailed &&
      (!pref.confirmedAt || Date.now() - new Date(pref.confirmedAt).getTime() < CONFIRMED_SHOW_MS),
  );
  useEffect(() => {
    if (!needsTick) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [needsTick]);

  let sync = "";
  let syncColor = "var(--dim)";
  if (pref.confirmedAt) {
    if (now - new Date(pref.confirmedAt).getTime() < CONFIRMED_SHOW_MS) {
      sync = `已同步给助手 · ${fmtMonthDayTime(pref.confirmedAt)}`;
      syncColor = "var(--ok)";
    }
  } else if (pref.updatedAt && pref.notifyFailed) {
    sync = "已记录，通知助手没成功，点当前环境重试";
    syncColor = "var(--alert)";
  } else if (pref.updatedAt) {
    if (now - new Date(pref.updatedAt).getTime() < SYNC_TIMEOUT_MS) {
      sync = "已记录，同步给助手中…";
      syncColor = "var(--warn)";
    } else {
      sync = "已记录，同步确认超时，点当前环境重试";
      syncColor = "var(--alert)";
    }
  }
  return (
    <section
      className="rounded-3xl p-5 sm:p-6"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      aria-label="当前环境"
    >
      {/* Fixed-height rows everywhere in this card: switching environments
          must never change the card height, or everything below jumps. */}
      <div className="flex h-6 items-center justify-between gap-2 text-sm" style={{ color: "var(--dim)" }}>
        <p className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: color }}
          />
          当前环境
          {stale ? (
            <span
              className="rounded-full px-2 py-0.5 text-xs font-medium"
              style={{ border: "1px solid var(--warn)", color: "var(--warn)" }}
            >
              数据较旧
            </span>
          ) : null}
        </p>
        {isOwner ? (
          <span className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onCopyDiagnostic}
              aria-label="复制脱敏诊断摘要"
              className="rounded-lg px-2 py-0.5 text-xs"
              style={{
                border: "1px solid var(--border)",
                color: copyState === "copied" ? "var(--ok)" : copyState === "failed" ? "var(--alert)" : "var(--dim)",
                minHeight: "1.5rem",
              }}
            >
              {copyState === "copied" ? "已复制摘要" : copyState === "failed" ? "复制失败" : "复制诊断"}
            </button>
            <button
              type="button"
              onClick={onToggleMask}
              aria-label={masked ? "显示完整 IP" : "隐私打码"}
              aria-pressed={masked}
              className="rounded-lg px-2 py-0.5 text-xs"
              style={{ border: "1px solid var(--border)", color: "var(--dim)", minHeight: "1.5rem" }}
            >
              {masked ? "显示完整 IP" : "隐私打码"}
            </button>
          </span>
        ) : null}
      </div>
      <div className="mt-1 flex flex-nowrap items-end justify-between gap-x-4">
        <h1 className="whitespace-nowrap text-4xl font-bold tracking-tight">
          {ENV_NAME[pref.env]}
          <span className="ml-2 text-lg font-medium" style={{ color: "var(--dim)" }}>
            {ENV_SUB[pref.env]}
          </span>
        </h1>
        {/* Same three-line block with or without a score, so the row height
            is identical for both environments. */}
        <p className="flex h-[4.75rem] min-w-[6rem] shrink-0 flex-col items-end justify-end text-right">
          <span className="block text-xs leading-4" style={{ color: "var(--dim)" }}>
            IPPure 系数
          </span>
          {current && current.riskScore !== null ? (
            <span className="font-mono text-4xl font-bold leading-10 tabular-nums" style={{ color }}>
              {fmtRiskScore(current.riskScore)}%
            </span>
          ) : (
            // A record without a score （备用测法） is still a measurement:
            // 无系数， not 未实测. Only no record at all is 未实测.
            <span className="text-2xl font-bold leading-10" style={{ color: "var(--dim)" }}>
              {current ? "无系数" : "未实测"}
            </span>
          )}
          <span className="block h-5 text-sm font-medium leading-5" style={{ color }}>
            {current?.riskLabel ?? ""}
          </span>
        </p>
      </div>
      {/* IP slot is always reserved (empty when none on record, no
          placeholder text) so the card height never changes on switch. */}
      <p className="mt-3 h-7 truncate font-mono text-xl font-semibold leading-7">{maskIp(current?.ip, masked)}</p>
      {/* Fixed three-line slot on phones so switching environments (whose
          meta lines differ in length) never changes the card height. */}
      <p
        className="mt-1 h-[3.75rem] overflow-hidden text-sm leading-5 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:3] sm:h-10 sm:[-webkit-line-clamp:2]"
        style={{ color: "var(--dim)" }}
      >
        {[
          current?.location,
          current?.isp,
          current?.ipType,
          current
            ? `${current.measuredDateOnly ? fmtDateOnly(current.measuredAt) : fmtDateTime(current.measuredAt)} 实测（${fmtAge(current.measuredAt, now, current.measuredDateOnly)}）`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {/* Note slot always reserved (empty when none) so switching
          environments never changes the card height. */}
      <p className="mt-1 h-4 truncate text-xs leading-4" style={{ color: "var(--dim)" }} title={current?.note ?? undefined}>
        {current?.note ? `注：${current.note}` : ""}
      </p>
      <p
        className="mt-2 h-4 truncate text-xs leading-4"
        style={{ color: syncColor }}
        role="status"
      >
        {sync}
      </p>
    </section>
  );
}

function EnvButtons({
  pref,
  env2,
  env1,
}: {
  pref: Preference;
  env2: Measurement | null;
  env1: Measurement | null;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const choose = useMutation({
    mutationFn: (env: Env) => api.setEnvPreference({ env }),
    // Optimistic: the selection (and hero) switch on tap, in one render,
    // instead of after the server round-trip. No refetch on success — the
    // response carries the stored preference.
    onMutate: async (env: Env) => {
      setError(null);
      await queryClient.cancelQueries({ queryKey: ["status"] });
      const previous = queryClient.getQueryData<Status>(["status"]);
      queryClient.setQueryData<Status>(["status"], (old) =>
        old
          ? {
              ...old,
              preference: {
                env,
                updatedAt: new Date().toISOString(),
                confirmedAt: null,
                notifyFailed: false,
              },
            }
          : old,
      );
      return { previous };
    },
    onSuccess: (res) => {
      queryClient.setQueryData<Status>(["status"], (old) =>
        old ? { ...old, preference: res.preference } : old,
      );
      // Notify failure is already shown on the hero sync line; only
      // request-level errors belong here (no duplicate red text).
      setError(null);
    },
    onError: (e, _env, context) => {
      if (context?.previous) queryClient.setQueryData(["status"], context.previous);
      setError(e instanceof Error ? e.message : "没成功，再试一次");
    },
  });

  const button = (env: Env, m: Measurement | null) => {
    const selected = pref.env === env;
    return (
      <button
        type="button"
        // Tapping the current environment does nothing (no duplicate
        // instruction) — unless the last sync failed or timed out, in
        // which case tapping it again retries sending the instruction.
        // While a switch is in flight, taps are ignored. No disabled
        // dimming: fading both buttons on every tap was the main flicker.
        onClick={() => {
          if (choose.isPending) return;
          if (selected && !syncStuck(pref, Date.now())) return;
          choose.mutate(env);
        }}
        aria-pressed={selected}
        aria-label={`用${ENV_NAME[env]}${selected ? (syncStuck(pref, Date.now()) ? "（当前选择，点按重试通知）" : "（当前选择）") : ""}`}
        className="relative rounded-3xl px-4 py-4 text-left"
        style={
          selected
            ? {
                background: "color-mix(in srgb, var(--accent) 12%, var(--surface))",
                color: "var(--text)",
                border: "2px solid var(--accent)",
              }
            : {
                background: "var(--surface)",
                color: "var(--text)",
                border: "2px solid var(--border)",
              }
        }
      >
        <span className="flex items-center justify-between gap-2">
          <span className="text-xl font-bold">用{ENV_NAME[env]}</span>
          <span
            aria-hidden="true"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-sm font-bold"
            style={
              selected
                ? { background: "var(--accent)", color: "var(--on-accent)" }
                : { background: "transparent", color: "transparent", border: "2px solid var(--border)" }
            }
          >
            ✓
          </span>
        </span>
        {/* Two lines reserved: one environment's score wraps, the other's
            may not — the buttons must not change height as data updates. */}
        <span className="mt-1 block min-h-10 text-sm leading-5" style={{ color: "var(--dim)" }}>
          {ENV_SUB[env]}
          {" · "}
          <span
            className="font-medium"
            style={{ color: TONE_COLOR[riskTone(m?.riskScore ?? null)] }}
          >
            {scoreLine(m)}
          </span>
        </span>
      </button>
    );
  };

  return (
    <section aria-label="选择环境">
      <div className="grid grid-cols-2 gap-3">
        {button("browser_env2", env2)}
        {button("browser_env1", env1)}
      </div>
      {/* Always-rendered slot: feedback appearing/disappearing used to push
          everything below up and down. Success needs no line here — the
          hero's sync status already says 同步中 / 已同步. */}
      <p className="mt-2 min-h-5 text-sm leading-5" style={{ color: "var(--alert)" }} role="alert">
        {error ?? ""}
      </p>
    </section>
  );
}

function MeasureRow({
  vm,
  hint,
  browserMeasure,
  masked,
}: {
  vm: Measurement | null;
  hint: string | null;
  browserMeasure: BrowserMeasureState;
  masked: boolean;
}) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const pending = browserMeasurePending(browserMeasure);
  const reqMs = browserMeasure.requestedAt ? new Date(browserMeasure.requestedAt).getTime() : 0;
  const elapsed = reqMs ? Math.max(0, now - reqMs) : 0;
  const isMeasuring = pending && elapsed < BROWSER_MEASURE_TIMEOUT_MS;
  const isTimedOut = pending && elapsed >= BROWSER_MEASURE_TIMEOUT_MS;

  // Tick while a browser measure is outstanding so the line flips to the
  // honest timeout prompt at 5 minutes without a manual refresh.
  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [pending]);

  const measure = useMutation({
    mutationFn: async () => {
      const [vmRes, browserRes] = await Promise.all([api.measureVmNow({}), api.requestBrowserMeasure({})]);
      return { vmRes, browserRes };
    },
    onSuccess: ({ vmRes, browserRes }) => {
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      const parts: string[] = [];
      if (vmRes.ok && vmRes.measurement) parts.push(`虚拟机出口 ${maskIp(vmRes.measurement.ip, masked)} 已更新`);
      if (browserRes.ok && !browserRes.skipped) parts.push("实测已触发，几分钟后按测到的类型记回页面");
      if (browserRes.skipped) parts.push("浏览器实测已在进行中");
      setMessage(parts.length ? parts.join("；") + "。" : null);
      const errs = [!vmRes.ok ? vmRes.error : null, !browserRes.ok ? browserRes.error : null].filter(Boolean);
      setError(errs.length ? errs.join("；") : null);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "实测没成功，再试一次"),
  });

  const measureVmOnly = useMutation({
    mutationFn: () => api.measureVmNow({}),
    onSuccess: (vmRes) => {
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      if (vmRes.ok && vmRes.measurement) {
        setMessage(`虚拟机出口 ${maskIp(vmRes.measurement.ip, masked)} 已更新（池内轮换）。`);
        setError(null);
      } else {
        setError(vmRes.error ?? "虚拟机实测失败");
      }
    },
    onError: (e) => setError(e instanceof Error ? e.message : "虚拟机实测失败"),
  });

  const persistedStatus = browserMeasure.failed
    ? (browserMeasure.error ?? "上次浏览器实测触发失败，可点上面重试")
    : isMeasuring
      ? `云浏览器实测中（已等待 ${Math.max(1, Math.floor(elapsed / 60000))} 分钟），回写后自动刷新…`
      : isTimedOut
        ? "浏览器实测超过 5 分钟暂未回写，可重试或在聊天里问助手"
        : null;

  const displayText =
    [error, persistedStatus, message].filter(Boolean).join("；") || hint || "";
  const displayColor =
    error || browserMeasure.failed || isTimedOut
      ? "var(--alert)"
      : message && !isMeasuring
        ? "var(--ok)"
        : "var(--warn)";

  return (
    <section aria-label="实测">
      <button
        type="button"
        onClick={() => measure.mutate()}
        disabled={measure.isPending || isMeasuring}
        className="w-full rounded-3xl px-4 py-4 text-lg font-bold disabled:opacity-70"
        style={{ background: "var(--surface)", color: "var(--accent)", border: "2px solid var(--accent)" }}
      >
        {measure.isPending ? "实测中…" : isMeasuring ? "云浏览器实测中…" : "测一下浏览器 IP"}
      </button>
      <div
        className="mt-2 flex h-10 items-center justify-center gap-2 text-center text-sm leading-5 sm:h-5"
        style={{ color: "var(--dim)" }}
      >
        <p className="min-w-0 truncate">
          虚拟机出口{" "}
          <span className="font-mono" style={{ color: "var(--text)" }}>
            {vm?.ip ? maskIp(vm.ip, masked) : "未实测"}
          </span>
          {vm ? `（池内轮换）· ${[vm.location, fmtAge(vm.measuredAt) + "实测"].filter(Boolean).join(" · ")}` : ""}
        </p>
        <button
          type="button"
          onClick={() => measureVmOnly.mutate()}
          disabled={measureVmOnly.isPending || measure.isPending}
          aria-label="仅测虚拟机出口"
          className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium disabled:opacity-50"
          style={{ border: "1px solid var(--border)", color: "var(--accent)", minHeight: "1.5rem" }}
        >
          {measureVmOnly.isPending ? "测中…" : "仅测 VM"}
        </button>
      </div>
      {/* Reserved feedback slot, same anti-jump reason as the env buttons.
          With no fresh feedback it carries the persisted browser-measure
          state or the stale / no-IP prompt. */}
      <p
        className="mt-1 min-h-10 text-center text-sm leading-5 sm:min-h-5"
        style={{ color: displayColor }}
        role={error || browserMeasure.failed || isTimedOut ? "alert" : "status"}
      >
        {displayText}
      </p>
      {/* Standing plain-language note: the dispatched task cannot always
          pin which environment it lands in, so the result is filed by
          its real type — the other column may be the one that updates;
          and when the measuring site's daily free quota runs out, the
          same task switches site, which may have no score. Fixed height
          (3 lines on phones, 2 on wider screens) so nothing below jumps. */}
      <p
        className="mt-1 h-[3.75rem] overflow-hidden text-center text-xs leading-5 sm:h-10"
        style={{ color: "var(--dim)" }}
      >
        点实测会尽量测你选的环境，实际测到的可能是另一栏，测到什么记什么、不会记错。测的网站当天次数用完，会自动换个网站测，那次可能没有系数。
      </p>
    </section>
  );
}

function Fold({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section
      className="rounded-3xl"
      style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
      aria-label={title}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-5 py-4 text-left"
      >
        <span className="text-base font-semibold">{title}</span>
        <span className="text-sm" style={{ color: "var(--dim)" }}>
          {hint ? `${hint} ` : ""}
          {open ? "收起 ▴" : "展开 ▾"}
        </span>
      </button>
      {open ? <div className="px-5 pb-5">{children}</div> : null}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium" style={{ color: "var(--dim)" }}>
        {label}
      </span>
      {children}
    </label>
  );
}

const inputClass = "w-full rounded-lg px-3 py-2 text-sm outline-none focus:ring-2";
const inputStyle = {
  background: "var(--surface-alt)",
  color: "var(--text)",
  border: "1px solid var(--border)",
  ["--tw-ring-color" as string]: "var(--accent)",
} as React.CSSProperties;

function BlockLogItem({ log }: { log: BlockLog }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingRes, setEditingRes] = useState(false);
  const [resDraft, setResDraft] = useState(log.resolution ?? "");
  const invalidate = () => {
    setError(null);
    void queryClient.invalidateQueries({ queryKey: ["status"] });
  };
  const update = useMutation({
    mutationFn: (patch: { status?: BlockLog["status"]; resolution?: string }) =>
      api.updateBlockLog({ id: log.id, ...patch }),
    onSuccess: () => {
      setEditingRes(false);
      invalidate();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "更新失败"),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteBlockLog({ id: log.id }),
    onSuccess: invalidate,
    onError: (e) => {
      setConfirmDelete(false);
      setError(e instanceof Error ? e.message : "删除失败");
    },
  });
  const tone = log.status === "resolved" ? "ok" : log.status === "watching" ? "warn" : "alert";
  const btnClass = "rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-60";

  return (
    <li className="rounded-xl p-3" style={{ background: "var(--surface-alt)", border: "1px solid var(--border)" }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{log.site}</span>
        <span className="text-xs font-medium" style={{ color: TONE_COLOR[tone] }}>
          {LOG_STATUS_LABEL[log.status]}
        </span>
        <span className="text-xs" style={{ color: "var(--dim)" }}>
          {CHANNEL_LABEL[log.channel]} · {fmtDateTime(log.occurredAt)}
        </span>
      </div>
      <p className="mt-1 text-sm">{log.symptom}</p>
      {log.resolution ? (
        <p className="mt-0.5 text-sm" style={{ color: "var(--dim)" }}>
          处理：{log.resolution}
        </p>
      ) : null}
      {editingRes ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            {...FIELDS.updateBlockLog.resolution}
            aria-label={`补充 ${log.site} 的处理方式`}
            value={resDraft}
            onChange={(e) => setResDraft(e.target.value)}
            placeholder="如 换住宅环境重试通过"
            className={`${inputClass} min-w-0 flex-1`}
            style={inputStyle}
          />
          <button
            type="button"
            onClick={() => update.mutate({ resolution: resDraft.trim() })}
            disabled={update.isPending}
            className={btnClass}
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          >
            保存处理
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingRes(false);
              setResDraft(log.resolution ?? "");
            }}
            className={btnClass}
            style={{ border: "1px solid var(--border)", color: "var(--dim)" }}
          >
            取消
          </button>
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {log.status !== "resolved" ? (
          <button
            type="button"
            onClick={() => update.mutate({ status: "resolved" })}
            disabled={update.isPending}
            className={btnClass}
            style={{ border: "1px solid var(--ok)", color: "var(--ok)" }}
          >
            标为已解决
          </button>
        ) : (
          <button
            type="button"
            onClick={() => update.mutate({ status: "open" })}
            disabled={update.isPending}
            className={btnClass}
            style={{ border: "1px solid var(--border)", color: "var(--dim)" }}
          >
            重新打开
          </button>
        )}
        {log.status !== "watching" ? (
          <button
            type="button"
            onClick={() => update.mutate({ status: "watching" })}
            disabled={update.isPending}
            className={btnClass}
            style={{ border: "1px solid var(--warn)", color: "var(--warn)" }}
          >
            转观察中
          </button>
        ) : null}
        {!editingRes ? (
          <button
            type="button"
            onClick={() => {
              setResDraft(log.resolution ?? "");
              setEditingRes(true);
            }}
            className={btnClass}
            style={{ border: "1px solid var(--border)", color: "var(--text)" }}
          >
            {log.resolution ? "改处理" : "补写处理"}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => (confirmDelete ? remove.mutate() : setConfirmDelete(true))}
          onBlur={() => setConfirmDelete(false)}
          disabled={remove.isPending}
          aria-label={`删除 ${log.site} 的被拦记录`}
          className={btnClass}
          style={
            confirmDelete
              ? { border: "1px solid var(--alert)", color: "var(--alert)" }
              : { border: "1px solid var(--border)", color: "var(--dim)" }
          }
        >
          {confirmDelete ? "确认删除？" : "删除"}
        </button>
      </div>
      {error ? (
        <p className="mt-2 text-sm" style={{ color: "var(--alert)" }} role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function SiteRuleArchive({ logs }: { logs: BlockLog[] }) {
  const stats = aggregateSiteBlocks(logs);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const teach = useMutation({
    mutationFn: (vars: { site: string; recommendedEnv: "browser_env2" | "browser_env1" | "phone"; reason?: string }) =>
      api.teachSiteRule(vars),
    onSuccess: (res, vars) => {
      if (res.ok) {
        setNotice(`已通知助手记住：${vars.site} 优先走住宅环境`);
        setError(null);
      } else {
        setError(res.error ?? "通知没成功");
        setNotice(null);
      }
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : "通知没成功");
      setNotice(null);
    },
  });

  if (stats.length === 0) return null;

  return (
    <div className="mb-3 rounded-xl p-3" style={{ background: "var(--surface-alt)", border: "1px solid var(--border)" }}>
      <p className="text-xs font-semibold" style={{ color: "var(--dim)" }}>
        站点风控档案（按被拦频次排序）
      </p>
      <ul className="mt-2 space-y-2">
        {stats.slice(0, 5).map((stat) => (
          <li key={stat.site} className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0 flex-1">
              <span className="font-medium" style={{ color: "var(--text)" }}>
                {stat.site}
              </span>
              <span className="ml-2" style={{ color: stat.unresolvedCount > 0 ? "var(--alert)" : "var(--dim)" }}>
                累计被拦 {stat.count} 次{stat.unresolvedCount > 0 ? `（未闭环 ${stat.unresolvedCount}）` : ""}
              </span>
              <span className="ml-2" style={{ color: "var(--dim)" }}>
                最近：{fmtAge(stat.lastOccurredAt)}
              </span>
            </div>
            <button
              type="button"
              disabled={teach.isPending}
              aria-label={`教助手记 ${stat.site} 走住宅环境`}
              onClick={() =>
                teach.mutate({
                  site: stat.site,
                  recommendedEnv: "browser_env2",
                  reason: `累计被拦 ${stat.count} 次，最近症状：${stat.lastSymptom}`,
                })
              }
              className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-60"
              style={{ border: "1px solid var(--accent)", color: "var(--accent)", minHeight: "1.75rem" }}
            >
              教助手记：走住宅
            </button>
          </li>
        ))}
      </ul>
      {notice ? (
        <p className="mt-2 text-xs" style={{ color: "var(--ok)" }} role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="mt-2 text-xs" style={{ color: "var(--alert)" }} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function BlockLogs({ logs }: { logs: BlockLog[] }) {
  const queryClient = useQueryClient();
  const [site, setSite] = useState("");
  const [channel, setChannel] = useState<LogChannel>("browser_env2");
  const [symptom, setSymptom] = useState("");
  const [resolution, setResolution] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = useMutation({
    mutationFn: () =>
      api.addBlockLog({
        site: site.trim(),
        channel,
        symptom: symptom.trim(),
        resolution: resolution.trim() || undefined,
        status: resolution.trim() ? "resolved" : "open",
      }),
    onSuccess: () => {
      setSite("");
      setSymptom("");
      setResolution("");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["status"] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "保存失败"),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!site.trim()) return setError("站点要填，比如 github.com。");
    if (!symptom.trim()) return setError("症状要填，比如「登录页直接 403」。");
    setError(null);
    add.mutate();
  };

  return (
    <div>
      <SiteRuleArchive logs={logs} />
      {logs.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--dim)" }}>
          还没有记录。
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-2">
          {logs.map((log) => (
            <BlockLogItem key={log.id} log={log} />
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="记一条被拦记录">
        <Field label="站点">
          <input
            {...FIELDS.addBlockLog.site}
            aria-label="站点"
            value={site}
            onChange={(e) => setSite(e.target.value)}
            placeholder="如 github.com"
            className={inputClass}
            style={inputStyle}
          />
        </Field>
        <Field label="在哪个出口被拦">
          <select
            aria-label="在哪个出口被拦"
            value={channel}
            onChange={(e) => setChannel(e.target.value as LogChannel)}
            className={inputClass}
            style={inputStyle}
          >
            <option value="browser_env2">云浏览器 · 环境2（住宅）</option>
            <option value="browser_env1">云浏览器 · 环境1（机房）</option>
            <option value="vm">虚拟机出口</option>
            <option value="phone">手机浏览器</option>
            <option value="other">其他</option>
          </select>
        </Field>
        <Field label="症状">
          <input
            {...FIELDS.addBlockLog.symptom}
            aria-label="症状"
            value={symptom}
            onChange={(e) => setSymptom(e.target.value)}
            placeholder="如 登录页直接 403"
            className={inputClass}
            style={inputStyle}
          />
        </Field>
        <Field label="处理 / 结果（填了算已解决）">
          <input
            {...FIELDS.addBlockLog.resolution}
            aria-label="处理或结果"
            value={resolution}
            onChange={(e) => setResolution(e.target.value)}
            placeholder="如 换环境重试通过"
            className={inputClass}
            style={inputStyle}
          />
        </Field>
        {error ? (
          <p className="text-sm sm:col-span-2" style={{ color: "var(--alert)" }} role="alert">
            {error}
          </p>
        ) : null}
        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={add.isPending}
            className="rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
            style={{ background: "var(--accent)", color: "var(--on-accent)" }}
          >
            {add.isPending ? "保存中…" : "记一条"}
          </button>
        </div>
      </form>
    </div>
  );
}

function ManualRecordForm({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [channel, setChannel] = useState<Channel>("browser_env2");
  const [ip, setIp] = useState("");
  const [location, setLocation] = useState("");
  const [isp, setIsp] = useState("");
  const [ipType, setIpType] = useState("");
  const [riskScore, setRiskScore] = useState("");
  const [riskLabel, setRiskLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api.recordMeasurement({
        channel,
        ip: ip.trim() || undefined,
        location: location.trim() || undefined,
        isp: isp.trim() || undefined,
        ipType: ipType.trim() || undefined,
        riskScore: riskScore.trim() ? Number(riskScore) : undefined,
        riskLabel: riskLabel.trim() || undefined,
        source: "手动补录",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      onDone();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "保存失败"),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ip.trim() && !riskScore.trim() && !location.trim()) {
      return setError("至少填一项：IP、IPPure 系数或位置。");
    }
    if (riskScore.trim()) {
      const score = Number(riskScore);
      if (Number.isNaN(score) || score < 0 || score > 100) {
        return setError("IPPure 系数要填 0 到 100 之间的数字，比如 8 或 86。");
      }
    }
    setError(null);
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="手动补录实测">
      <Field label="哪个出口">
        <select
          aria-label="哪个出口"
          value={channel}
          onChange={(e) => setChannel(e.target.value as Channel)}
          className={inputClass}
          style={inputStyle}
        >
          <option value="browser_env2">云浏览器 · 环境2（住宅）</option>
          <option value="browser_env1">云浏览器 · 环境1（机房）</option>
          <option value="vm">虚拟机出口</option>
        </select>
      </Field>
      <Field label="IP">
        <input
          {...FIELDS.recordMeasurement.ip}
          aria-label="IP"
          value={ip}
          onChange={(e) => setIp(e.target.value)}
          placeholder="如 203.0.113.7"
          className={`${inputClass} font-mono`}
          style={inputStyle}
        />
      </Field>
      <Field label="位置">
        <input
          {...FIELDS.recordMeasurement.location}
          aria-label="位置"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          className={inputClass}
          style={inputStyle}
        />
      </Field>
      <Field label="运营商">
        <input
          {...FIELDS.recordMeasurement.isp}
          aria-label="运营商"
          value={isp}
          onChange={(e) => setIsp(e.target.value)}
          className={inputClass}
          style={inputStyle}
        />
      </Field>
      <Field label="IP 类型">
        <input
          {...FIELDS.recordMeasurement.ipType}
          aria-label="IP 类型"
          value={ipType}
          onChange={(e) => setIpType(e.target.value)}
          placeholder="原生住宅 IP / 机房 IP"
          className={inputClass}
          style={inputStyle}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="IPPure 系数 %">
          <input
            {...FIELDS.recordMeasurement.riskScore}
            aria-label="IPPure 系数"
            value={riskScore}
            onChange={(e) => setRiskScore(e.target.value)}
            inputMode="decimal"
            className={`${inputClass} font-mono`}
            style={inputStyle}
          />
        </Field>
        <Field label="等级词">
          <input
            {...FIELDS.recordMeasurement.riskLabel}
            aria-label="等级词"
            value={riskLabel}
            onChange={(e) => setRiskLabel(e.target.value)}
            className={inputClass}
            style={inputStyle}
          />
        </Field>
      </div>
      {error ? (
        <p className="text-sm sm:col-span-2" style={{ color: "var(--alert)" }} role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2 sm:col-span-2">
        <button
          type="submit"
          disabled={save.isPending}
          className="rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-60"
          style={{ background: "var(--accent)", color: "var(--on-accent)" }}
        >
          {save.isPending ? "保存中…" : "保存"}
        </button>
        <button
          type="button"
          onClick={onDone}
          className="rounded-xl px-4 py-2 text-sm"
          style={{ border: "1px solid var(--border)", color: "var(--dim)" }}
        >
          取消
        </button>
      </div>
    </form>
  );
}

function History({ history, masked }: { history: Measurement[]; masked: boolean }) {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [filter, setFilter] = useState<"all" | Channel>("all");
  const [visibleCount, setVisibleCount] = useState(10);
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteMeasurement({ id }),
    onSuccess: () => {
      setError(null);
      setConfirmId(null);
      void queryClient.invalidateQueries({ queryKey: ["status"] });
    },
    onError: (e) => {
      setConfirmId(null);
      setError(e instanceof Error ? e.message : "删除失败");
    },
  });

  const filtered = filter === "all" ? history : history.filter((m) => m.channel === filter);
  const shown = filtered.slice(0, visibleCount);
  const chips: Array<{ value: "all" | Channel; label: string }> = [
    { value: "all", label: "全部" },
    { value: "browser_env2", label: "住宅" },
    { value: "browser_env1", label: "机房" },
    { value: "vm", label: "虚拟机" },
  ];

  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="按通道筛选实测记录">
        {chips.map((chip) => (
          <button
            key={chip.value}
            type="button"
            aria-pressed={filter === chip.value}
            onClick={() => {
              setFilter(chip.value);
              setVisibleCount(10);
            }}
            className="rounded-full px-3 py-1 text-xs font-medium"
            style={
              filter === chip.value
                ? { background: "var(--accent)", color: "var(--on-accent)", border: "1px solid var(--accent)", minHeight: "1.75rem" }
                : { border: "1px solid var(--border)", color: "var(--dim)", minHeight: "1.75rem" }
            }
          >
            {chip.label}
          </button>
        ))}
        <span className="ml-auto self-center text-xs" style={{ color: "var(--dim)" }}>
          显示 {shown.length} / {filtered.length} 条
        </span>
      </div>
      {filtered.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--dim)" }}>
          还没有记录。
        </p>
      ) : (
        <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
          {shown.map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">
                  <span className="font-medium">{CHANNEL_LABEL[m.channel]}</span>
                  {m.ip ? (
                    <>
                      {" "}
                      <span className="font-mono">{maskIp(m.ip, masked)}</span>
                    </>
                  ) : null}
                  {m.riskScore !== null ? (
                    <span className="font-mono" style={{ color: TONE_COLOR[riskTone(m.riskScore)] }}>
                      {" "}
                      · {fmtRiskScore(m.riskScore)}%
                    </span>
                  ) : null}
                </p>
                <p className="text-xs" style={{ color: "var(--dim)" }}>
                  {m.measuredDateOnly ? fmtDateOnly(m.measuredAt) : fmtDateTime(m.measuredAt)} · {m.source}
                  {[m.location, m.isp, m.asn].filter(Boolean).length
                    ? ` · ${[m.location, m.isp, m.asn].filter(Boolean).join(" · ")}`
                    : ""}
                </p>
                {m.note ? (
                  <p className="truncate text-xs" style={{ color: "var(--dim)" }} title={m.note}>
                    注：{m.note}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => (confirmId === m.id ? remove.mutate(m.id) : setConfirmId(m.id))}
                onBlur={() => setConfirmId((v) => (v === m.id ? null : v))}
                disabled={remove.isPending}
                aria-label={`删除 ${fmtDateTime(m.measuredAt)} 的${CHANNEL_LABEL[m.channel]}实测记录`}
                className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs disabled:opacity-60"
                style={
                  confirmId === m.id
                    ? { border: "1px solid var(--alert)", color: "var(--alert)" }
                    : { border: "1px solid var(--border)", color: "var(--dim)" }
                }
              >
                {confirmId === m.id ? "确认删除？" : "删除"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {filtered.length > shown.length ? (
        <button
          type="button"
          onClick={() => setVisibleCount((c) => c + 10)}
          className="mt-2 w-full rounded-lg px-3 py-1.5 text-xs"
          style={{ border: "1px solid var(--border)", color: "var(--dim)" }}
        >
          展开更多（剩余 {filtered.length - shown.length} 条）
        </button>
      ) : null}
      {error ? (
        <p className="mt-2 text-sm" style={{ color: "var(--alert)" }} role="alert">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        onClick={() => setShowForm((v) => !v)}
        aria-expanded={showForm}
        className="mt-3 rounded-lg px-3 py-2 text-sm"
        style={{ border: "1px solid var(--border)", color: "var(--text)" }}
      >
        手动补录
      </button>
      {showForm ? <ManualRecordForm onDone={() => setShowForm(false)} /> : null}
    </div>
  );
}

function Main({ status }: { status: Status }) {
  const pref = status.preference;
  const current = pref.env === "browser_env2" ? status.latest.browser_env2 : status.latest.browser_env1;
  const unresolvedCount = status.blockLogs.filter((l) => l.status !== "resolved").length;
  const staleDays = current ? staleDaysOf(current.measuredAt) : 0;
  const measureHint = !current
    ? "当前环境还没实测过，点上面测一次"
    : isStale(current.measuredAt)
      ? `${ENV_NAME[pref.env]}数据已 ${staleDays} 天${current.ip ? "" : "、还没记到 IP"}，建议实测更新`
      : !current.ip
        ? `${ENV_NAME[pref.env]}还没记到 IP，建议实测补上`
        : null;

  // Privacy mask: main view defaults to plain text, one tap masks every
  // IP on the page; the choice is remembered on this device.
  const [masked, setMasked] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MASK_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleMask = () =>
    setMasked((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MASK_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // storage unavailable: mask still applies for this session
      }
      return next;
    });

  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const handleCopyDiagnostic = async () => {
    const text = buildDiagnosticSummary(status);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // WebView without clipboard API: legacy textarea fallback.
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    setCopyState(ok ? "copied" : "failed");
    setTimeout(() => setCopyState("idle"), 2000);
  };

  const hero = (
    <Hero
      pref={pref}
      current={current}
      isOwner={status.isOwner}
      masked={masked}
      onToggleMask={toggleMask}
      copyState={copyState}
      onCopyDiagnostic={() => void handleCopyDiagnostic()}
    />
  );

  // Visitor strategy B: redacted read-only — current environment and
  // score only, no operation controls, no block log or history.
  if (!status.isOwner) {
    return (
      <div className="grid grid-cols-1 gap-3">
        {hero}
        <p className="text-center text-sm" style={{ color: "var(--dim)" }}>
          当前为访客只读视图
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-3">
      {hero}
      <EnvButtons pref={pref} env2={status.latest.browser_env2} env1={status.latest.browser_env1} />
      <MeasureRow vm={status.latest.vm} hint={measureHint} browserMeasure={status.browserMeasure} masked={masked} />
      <Fold
        title="被拦日志"
        hint={unresolvedCount > 0 ? `未闭环 ${unresolvedCount}` : `${status.blockLogs.length} 条`}
      >
        <BlockLogs logs={status.blockLogs} />
      </Fold>
      <Fold title="实测记录" hint={`${status.history.length} 条`}>
        <History history={status.history} masked={masked} />
      </Fold>
    </div>
  );
}

export function App() {
  const status = useQuery({
    queryKey: ["status"],
    queryFn: () => api.getStatus({}),
    // Keep showing the previous data through every refetch (server-pushed
    // invalidations, sync polling) so the page never blanks or flashes.
    placeholderData: (previous) => previous,
    staleTime: 10_000,
    refetchInterval: (query) => {
      const data = query.state.data;
      const pref = data?.preference;
      const bm = data?.browserMeasure;
      // Poll while confirmation is outstanding, past the 3-minute timeout
      // line, so a late confirmation still flips the UI to 已同步.
      const syncing = Boolean(
        pref?.updatedAt &&
          !pref.confirmedAt &&
          !pref.notifyFailed &&
          Date.now() - new Date(pref.updatedAt).getTime() < 10 * 60 * 1000,
      );
      // Poll while a browser measure write-back is outstanding (first
      // 10 minutes); the persisted state survives a page refresh.
      const measuring = Boolean(
        bm &&
          browserMeasurePending(bm) &&
          bm.requestedAt &&
          Date.now() - new Date(bm.requestedAt).getTime() < BROWSER_MEASURE_POLL_WINDOW_MS,
      );
      return syncing || measuring ? 10000 : false;
    },
  });

  return (
    <div className="min-h-full" style={{ background: "var(--bg)", color: "var(--text)" }}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-10 pt-4 sm:px-6">
        {status.isPending ? (
          // Static same-height skeleton (no pulse — that reads as flashing)
          // so the real content lands without the page jumping.
          <div className="grid grid-cols-1 gap-3" aria-busy="true" aria-label="读取中">
            {/* First block = Hero height incl. the note row: mobile
                292px (p-5 + fixed rows), sm 280px (p-6, meta 2 lines). */}
            {["h-[18.25rem] sm:h-[17.5rem]", "h-[8.25rem]", "h-[13.5rem] sm:h-[9.75rem]", "h-[3.75rem]", "h-[3.75rem]"].map(
              (h, i) => (
                <div
                  key={i}
                  className={`${h} rounded-3xl`}
                  style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
                />
              ),
            )}
          </div>
        ) : status.isError ? (
          <div className="mt-8">
            <p className="text-sm" style={{ color: "var(--alert)" }} role="alert">
              没读出来：{status.error instanceof Error ? status.error.message : "未知错误"}
            </p>
            <button
              type="button"
              onClick={() => void status.refetch()}
              className="mt-3 rounded-xl px-4 py-2.5 text-sm font-semibold"
              style={{ background: "var(--accent)", color: "var(--on-accent)" }}
            >
              重新读取
            </button>
          </div>
        ) : status.data ? (
          <Main status={status.data} />
        ) : null}
      </main>
    </div>
  );
}
