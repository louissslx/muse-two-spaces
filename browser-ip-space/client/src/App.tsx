// 浏览器/IP 状态 — 极简：一屏看当前环境与 IP 好坏，两个大按钮选环境，
// 一个实测按钮，被拦日志与实测记录折叠。只测小弟自己的出口。

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import {
  CHANNEL_LABEL,
  LOG_STATUS_LABEL,
  fmtAge,
  fmtDateOnly,
  fmtDateTime,
  fmtMonthDayTime,
  isStale,
  riskTone,
  type BlockLog,
  type Channel,
  type Env,
  type LogChannel,
  type Measurement,
  type Preference,
  type Status,
} from "./shared";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((_error, message) => `没成功：${message}。再试一次，还不行就在聊天里喊小弟。`);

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
  return `IPPure ${m.riskScore}%${m.riskLabel ? ` · ${m.riskLabel}` : ""}`;
}

// Sync line lifecycle: 同步中 while the agent confirmation is fresh,
// 已同步 for a few seconds after it lands, then gone. If confirmation
// never arrives, the line turns into a timeout + retry prompt instead
// of hanging on 同步中 forever.
const SYNC_TIMEOUT_MS = 3 * 60 * 1000;
const CONFIRMED_SHOW_MS = 20 * 1000;

function syncStuck(pref: Preference, now: number): boolean {
  return Boolean(
    pref.updatedAt &&
      !pref.confirmedAt &&
      (pref.notifyFailed || now - new Date(pref.updatedAt).getTime() >= SYNC_TIMEOUT_MS),
  );
}

function Hero({ pref, current }: { pref: Preference; current: Measurement | null }) {
  const color = TONE_COLOR[riskTone(current?.riskScore ?? null)];
  const stale = current ? isStale(current.measuredAt) : false;
  // Tick once a second only while the sync line can still change
  // (waiting for confirmation, or showing 已同步 before it fades).
  const [now, setNow] = useState(() => Date.now());
  const needsTick = Boolean(
    pref.updatedAt &&
      !pref.notifyFailed &&
      (!pref.confirmedAt || Date.now() - new Date(pref.confirmedAt).getTime() < CONFIRMED_SHOW_MS),
  );
  useEffect(() => {
    if (!needsTick) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [needsTick]);

  let sync = "";
  let syncColor = "var(--dim)";
  if (pref.confirmedAt) {
    if (now - new Date(pref.confirmedAt).getTime() < CONFIRMED_SHOW_MS) {
      sync = `已同步给小弟 · ${fmtMonthDayTime(pref.confirmedAt)}`;
      syncColor = "var(--ok)";
    }
  } else if (pref.updatedAt && pref.notifyFailed) {
    sync = "已记录，通知小弟没成功，点当前环境重试";
    syncColor = "var(--alert)";
  } else if (pref.updatedAt) {
    if (now - new Date(pref.updatedAt).getTime() < SYNC_TIMEOUT_MS) {
      sync = "已记录，同步给小弟中…";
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
      <p className="flex h-6 items-center gap-2 text-sm" style={{ color: "var(--dim)" }}>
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
              {current.riskScore}%
            </span>
          ) : (
            <span className="text-2xl font-bold leading-10" style={{ color: "var(--dim)" }}>
              未实测
            </span>
          )}
          <span className="block h-5 text-sm font-medium leading-5" style={{ color }}>
            {current?.riskLabel ?? ""}
          </span>
        </p>
      </div>
      {/* IP slot is always reserved (empty when none on record, no
          placeholder text) so the card height never changes on switch. */}
      <p className="mt-3 h-7 truncate font-mono text-xl font-semibold leading-7">{current?.ip ?? ""}</p>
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
            ? `${current.measuredDateOnly ? fmtDateOnly(current.measuredAt) : fmtDateTime(current.measuredAt)} 实测（${fmtAge(current.measuredAt)}）`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}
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
      setError(res.notified ? null : (res.error ?? "已记录，通知没成功"));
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

function MeasureRow({ vm, hint }: { vm: Measurement | null; hint: string | null }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const measure = useMutation({
    mutationFn: async () => {
      const [vmRes, browserRes] = await Promise.all([api.measureVmNow({}), api.requestBrowserMeasure({})]);
      return { vmRes, browserRes };
    },
    onSuccess: ({ vmRes, browserRes }) => {
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      const parts: string[] = [];
      if (vmRes.ok && vmRes.measurement) parts.push(`虚拟机出口 ${vmRes.measurement.ip ?? ""} 已更新`);
      if (browserRes.ok) parts.push("浏览器实测已触发，几分钟后更新");
      setMessage(parts.length ? parts.join("；") + "。" : null);
      const errs = [!vmRes.ok ? vmRes.error : null, !browserRes.ok ? browserRes.error : null].filter(Boolean);
      setError(errs.length ? errs.join("；") : null);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "实测没成功，再试一次"),
  });

  return (
    <section aria-label="实测">
      <button
        type="button"
        onClick={() => measure.mutate()}
        disabled={measure.isPending}
        className="w-full rounded-3xl px-4 py-4 text-lg font-bold"
        style={{ background: "var(--surface)", color: "var(--accent)", border: "2px solid var(--accent)" }}
      >
        {measure.isPending ? "实测中…" : "实测出口"}
      </button>
      <p
        className="mt-2 h-10 overflow-hidden text-center text-sm leading-5 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] sm:h-5 sm:[-webkit-line-clamp:1]"
        style={{ color: "var(--dim)" }}
      >
        虚拟机出口{" "}
        <span className="font-mono" style={{ color: "var(--text)" }}>
          {vm?.ip ?? "未实测"}
        </span>
        {vm ? ` · ${[vm.location, fmtAge(vm.measuredAt) + "实测"].filter(Boolean).join(" · ")}` : ""}
      </p>
      {/* Reserved feedback slot, same anti-jump reason as the env buttons.
          With no fresh feedback it carries the stale / no-IP prompt, so
          the nudge to re-measure sits right under the button. */}
      <p
        className="mt-1 min-h-10 text-center text-sm leading-5 sm:min-h-5"
        style={{ color: error ? "var(--alert)" : message ? "var(--ok)" : "var(--warn)" }}
        role={error ? "alert" : "status"}
      >
        {[message, error].filter(Boolean).join("；") || hint || ""}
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
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["status"] });
  const update = useMutation({
    mutationFn: (status: BlockLog["status"]) => api.updateBlockLog({ id: log.id, status }),
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : "更新失败"),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteBlockLog({ id: log.id }),
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : "删除失败"),
  });
  const tone = log.status === "resolved" ? "ok" : log.status === "watching" ? "warn" : "alert";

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
      <div className="mt-2 flex flex-wrap gap-2">
        {log.status !== "resolved" ? (
          <button
            type="button"
            onClick={() => update.mutate("resolved")}
            disabled={update.isPending}
            className="rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-60"
            style={{ border: "1px solid var(--ok)", color: "var(--ok)" }}
          >
            标为已解决
          </button>
        ) : (
          <button
            type="button"
            onClick={() => update.mutate("open")}
            disabled={update.isPending}
            className="rounded-lg px-3 py-1.5 text-xs disabled:opacity-60"
            style={{ border: "1px solid var(--border)", color: "var(--dim)" }}
          >
            重新打开
          </button>
        )}
        <button
          type="button"
          onClick={() => remove.mutate()}
          disabled={remove.isPending}
          aria-label={`删除 ${log.site} 的被拦记录`}
          className="rounded-lg px-3 py-1.5 text-xs disabled:opacity-60"
          style={{ border: "1px solid var(--border)", color: "var(--dim)" }}
        >
          删除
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
    if (riskScore.trim() && Number.isNaN(Number(riskScore))) {
      return setError("IPPure 系数要填数字，比如 8 或 86。");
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

function History({ history }: { history: Measurement[] }) {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteMeasurement({ id }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["status"] }),
    onError: (e) => setError(e instanceof Error ? e.message : "删除失败"),
  });

  return (
    <div>
      {history.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--dim)" }}>
          还没有记录。
        </p>
      ) : (
        <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
          {history.slice(0, 10).map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">
                  <span className="font-medium">{CHANNEL_LABEL[m.channel]}</span>
                  {m.ip ? (
                    <>
                      {" "}
                      <span className="font-mono">{m.ip}</span>
                    </>
                  ) : null}
                  {m.riskScore !== null ? (
                    <span className="font-mono" style={{ color: TONE_COLOR[riskTone(m.riskScore)] }}>
                      {" "}
                      · {m.riskScore}%
                    </span>
                  ) : null}
                </p>
                <p className="text-xs" style={{ color: "var(--dim)" }}>
                  {m.measuredDateOnly ? fmtDateOnly(m.measuredAt) : fmtDateTime(m.measuredAt)} · {m.source}
                </p>
              </div>
              <button
                type="button"
                onClick={() => remove.mutate(m.id)}
                disabled={remove.isPending}
                aria-label={`删除 ${fmtDateTime(m.measuredAt)} 的${CHANNEL_LABEL[m.channel]}实测记录`}
                className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs disabled:opacity-60"
                style={{ border: "1px solid var(--border)", color: "var(--dim)" }}
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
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
  const openCount = status.blockLogs.filter((l) => l.status === "open").length;
  const staleDays = current
    ? Math.floor((Date.now() - new Date(current.measuredAt).getTime()) / (24 * 60 * 60 * 1000))
    : 0;
  const measureHint = !current
    ? "当前环境还没实测过，点上面测一次"
    : isStale(current.measuredAt)
      ? `${ENV_NAME[pref.env]}数据已 ${staleDays} 天${current.ip ? "" : "、还没记到 IP"}，建议实测更新`
      : !current.ip
        ? `${ENV_NAME[pref.env]}还没记到 IP，建议实测补上`
        : null;
  return (
    <div className="grid grid-cols-1 gap-3">
      <Hero pref={pref} current={current} />
      <EnvButtons pref={pref} env2={status.latest.browser_env2} env1={status.latest.browser_env1} />
      <MeasureRow vm={status.latest.vm} hint={measureHint} />
      <Fold title="被拦日志" hint={openCount > 0 ? `未解决 ${openCount}` : `${status.blockLogs.length} 条`}>
        <BlockLogs logs={status.blockLogs} />
      </Fold>
      <Fold title="实测记录" hint={`${status.history.length} 条`}>
        <History history={status.history} />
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
      const pref = query.state.data?.preference;
      // Poll while confirmation is outstanding, past the 3-minute timeout
      // line, so a late confirmation still flips the UI to 已同步.
      const syncing =
        pref?.updatedAt &&
        !pref.confirmedAt &&
        !pref.notifyFailed &&
        Date.now() - new Date(pref.updatedAt).getTime() < 10 * 60 * 1000;
      return syncing ? 10000 : false;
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
            {["h-[17rem] sm:h-[16.75rem]", "h-[8.25rem]", "h-[9.5rem] sm:h-28", "h-[3.75rem]", "h-[3.75rem]"].map(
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
