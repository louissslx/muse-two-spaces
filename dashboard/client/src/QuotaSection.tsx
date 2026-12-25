import { useState, type ReactNode } from "react";
import { Gauge, Plus } from "lucide-react";
import { Section, fmtDateTime, type Dashboard, type GithubQuotaAccount, type SectionRefreshProp } from "./shared";

// ---- 额度卡 (quota card, multi-account) ----
// Fixed-height rows so adding an account or refreshing numbers never
// shifts the layout. Status colours by used %: <70 green, 70-85 yellow,
// 85-95 orange, >=95 red; locked grey; not-connected dashed.
export function fmtPct(pct: number): string {
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

// Invite-reward pool left, in tokens. The source reports it rounded
// (29B), so callers prefix 约. Keep one decimal at most: 29B, 1.5M.
export function fmtTokens(tokens: number): string {
  const trim = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}`;
  if (tokens >= 1_000_000_000) return `${trim(tokens / 1_000_000_000)}B`;
  if (tokens >= 1_000_000) return `${trim(tokens / 1_000_000)}M`;
  if (tokens >= 1_000) return `${trim(tokens / 1_000)}K`;
  return `${Math.round(tokens)}`;
}

function quotaBarColor(pct: number): string {
  if (pct >= 95) return "bg-red-500";
  if (pct >= 85) return "bg-orange-500";
  if (pct >= 70) return "bg-amber-400";
  return "bg-emerald-500";
}

function quotaTextColor(pct: number): string {
  if (pct >= 95) return "text-red-600 dark:text-red-400";
  if (pct >= 85) return "text-orange-600 dark:text-orange-400";
  if (pct >= 70) return "text-amber-600 dark:text-amber-400";
  return "text-emerald-600 dark:text-emerald-400";
}

export function isStaleQuota(checkedAt: string | null | undefined, now: number): boolean {
  if (!checkedAt) return false;
  const t = new Date(checkedAt).getTime();
  return !Number.isNaN(t) && now - t > 26 * 3_600_000;
}

function QuotaBar({ pct, colorClass }: { pct: number; colorClass: string }) {
  return (
    <div
      className="h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"
      role="progressbar"
      aria-valuenow={Math.round(Math.min(100, Math.max(0, pct)))}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={`h-full rounded-full ${colorClass}`}
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </div>
  );
}

function QuotaRow({
  title,
  badge,
  right,
  bar,
  primary,
  more,
  dashed,
  dimmed,
}: {
  title: string;
  badge?: string;
  right: ReactNode;
  bar: ReactNode;
  primary: string;
  more?: string;
  dashed?: boolean;
  dimmed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={`rounded-[var(--radius)] px-4 py-3 ${
        dashed ? "border border-dashed border-[var(--border)]" : "bg-[var(--surface)]"
      } ${dimmed ? "opacity-70" : ""}`}
    >
      <div className="flex items-baseline gap-2">
        <p className="min-w-0 truncate text-sm font-semibold">{title}</p>
        {badge && (
          <span className="shrink-0 rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs text-[var(--dim)]">
            {badge}
          </span>
        )}
        <span className="mono ml-auto shrink-0 text-base font-semibold">{right}</span>
      </div>
      <div className="mt-2">{bar}</div>
      <div className="mt-1.5 flex items-start gap-2">
        <p className="min-w-0 flex-1 text-xs leading-5 text-[var(--dim)]">{primary}</p>
        {more && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "收起" : "展开"}${title}额度详情`}
            onClick={() => setOpen((v) => !v)}
            className="shrink-0 text-xs font-medium text-[var(--accent)]"
            style={{ minHeight: "1.25rem" }}
          >
            {open ? "收起" : "详情"}
          </button>
        )}
      </div>
      {open && more && (
        <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{more}</p>
      )}
    </div>
  );
}

// GitHub Actions quota resets on the 1st of each month at 00:00 UTC,
// which is 08:00 Beijing time the same day.
export function nextGithubReset(now: number): Date {
  const d = new Date(now);
  let candidate = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  if (candidate <= now) {
    candidate = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return new Date(candidate);
}

function fmtResetDayTime(date: Date, now: number): string {
  const year =
    date.getUTCFullYear() !== new Date(now).getFullYear()
      ? `${date.getUTCFullYear()}年`
      : "";
  return `${year}${date.getUTCMonth() + 1}月1日 08:00（北京时间）`;
}

function fmtMonthDayTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

function countdownText(targetMs: number, now: number): string {
  const diff = targetMs - now;
  if (diff <= 0) return "已到重置时间，点刷新看新额度";
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  const minutes = Math.floor((diff % 3_600_000) / 60_000);
  if (days >= 1) return `还剩 ${days} 天${hours > 0 ? ` ${hours} 小时` : ""}`;
  if (hours >= 1) return `还剩 ${hours} 小时${minutes > 0 ? ` ${minutes} 分` : ""}`;
  return `还剩 ${Math.max(1, minutes)} 分钟`;
}

export function githubResetText(now: number): string {
  const reset = nextGithubReset(now);
  return `${fmtResetDayTime(reset, now)}重置（每月1号，${countdownText(reset.getTime(), now)}）`;
}

// Remaining money/minutes + roughly how many more compile rounds it buys
// at this month's average cost per round. Estimate stays labelled.
function githubRemainingText(a: GithubQuotaAccount): string {
  const parts: string[] = [];
  if (a.gross_usd != null && a.included_usd_ref != null) {
    const remaining = a.included_usd_ref - a.gross_usd;
    if (remaining > 0) {
      parts.push(`还剩约 $${remaining.toFixed(2)}`);
      if (a.runs != null && a.runs > 0 && a.gross_usd > 0) {
        const rounds = Math.floor(remaining / (a.gross_usd / a.runs));
        parts.push(`按本月平均还够约 ${rounds} 轮`);
      }
    } else if (a.net_usd != null && a.net_usd > 0) {
      parts.push(`免费额度已用完，已超出 $${a.net_usd.toFixed(2)}`);
    } else {
      parts.push("免费额度已用完");
    }
  } else if (a.minutes_used != null && a.included_minutes != null) {
    const remaining = Math.max(0, a.included_minutes - a.minutes_used);
    parts.push(`还剩 ${Math.round(remaining)} 分钟`);
  }
  return parts.join("，");
}

function githubPrimaryText(a: GithubQuotaAccount, now: number): string {
  const reset = githubResetText(now);
  if (a.manual_status === "locked") return `不再编译 · 下次${reset}`;
  if (a.status === "not_connected")
    return `${a.message || "待填令牌，填完自动出数"} · 下次${reset}`;
  if (a.status === "error")
    return `${a.message || "查询出错，点刷新再查"} · 下次${reset}`;
  const remaining = githubRemainingText(a);
  return [remaining, reset].filter(Boolean).join(" · ") || reset;
}

function githubMoreText(a: GithubQuotaAccount): string {
  const parts: string[] = [];
  if (a.manual_status === "locked") {
    parts.push(
      a.status === "not_connected"
        ? "令牌待填，填后可核实数"
        : a.message || "待核官方数",
    );
  }
  if (a.runs != null) {
    const failShare =
      a.runs > 0 && a.runs_failure != null
        ? Math.round((a.runs_failure / a.runs) * 100)
        : null;
    parts.push(
      `本月 ${a.runs} 轮（成功 ${a.runs_success ?? 0} · 失败 ${a.runs_failure ?? 0}${
        failShare !== null && failShare >= 50
          ? `，失败占 ${failShare}%，攒批能省额度`
          : ""
      }）`,
    );
  }
  if (a.gross_usd != null) {
    parts.push(
      `${a.estimate ? "估算已用" : "已用"} $${a.gross_usd.toFixed(2)}${
        a.included_usd_ref != null ? `/$${a.included_usd_ref} 参考` : ""
      }`,
    );
  } else if (a.minutes_used != null) {
    parts.push(
      `已用 ${a.minutes_used} 分钟${
        a.included_minutes != null ? `/${a.included_minutes} 分钟` : ""
      }`,
    );
  }
  if (a.estimate) parts.push("按编译记录估的，非官方账单数");
  else if (a.alert_message) parts.push(a.alert_message);
  if (a.checked_at) parts.push(`${fmtDateTime(a.checked_at)} 查`);
  return parts.join(" · ");
}

export function QuotaSection({
  quota,
  refresh,
}: {
  quota: Dashboard["quota"];
  refresh: SectionRefreshProp;
}) {
  const [showAddHelp, setShowAddHelp] = useState(false);
  const now = Date.now();
  const muse = quota?.muse ?? null;
  const accounts = quota?.github.accounts ?? [];
  const stale =
    quota !== null &&
    (isStaleQuota(quota.checked_at, now) ||
      isStaleQuota(muse?.checked_at, now) ||
      accounts.some((a) => isStaleQuota(a.checked_at, now)));

  return (
    <Section
      id="sec-quota"
      icon={<Gauge size={18} />}
      title="额度"
      aside={
        quota
          ? `百分比是已用的 · 查于 ${fmtDateTime(quota.checked_at)}${stale ? " · 已旧" : ""}`
          : "还没查过"
      }
      refresh={refresh}
    >
      {!quota ? (
        <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-4 text-center">
          <p className="text-sm font-medium">额度还没采集</p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            点上面的「全部刷新」，或在聊天里让Muse查一次。
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {muse ? (
            <>
              <QuotaRow
                title="Muse"
                badge={muse.plan_label}
                right={
                  <span className={quotaTextColor(muse.used_pct)}>
                    {fmtPct(muse.used_pct)}
                  </span>
                }
                bar={<QuotaBar pct={muse.used_pct} colorClass={quotaBarColor(muse.used_pct)} />}
                primary={[
                  `还剩 ${fmtPct(Math.max(0, 100 - muse.used_pct))}`,
                  muse.reset_at
                    ? `${fmtMonthDayTime(muse.reset_at)}重置（${countdownText(new Date(muse.reset_at).getTime(), now)}）`
                    : "重置时间还没查到",
                ].join(" · ")}
                more={[
                  `${fmtDateTime(muse.checked_at)} 实查${isStaleQuota(muse.checked_at, now) ? " · 已旧，点刷新重查" : ""}`,
                  muse.note,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
              {/* 邀请奖励额度：不会过期、用一点少一点的完整池子，
                  与周额度并排可视化。数字只来自 subscription-status
                  实查（刷新真查），查不到就如实标未查，不写死。 */}
              {muse.invite_reward_used_pct !== null ? (
                <QuotaRow
                  title="Muse · 邀请奖励"
                  badge="不会过期"
                  right={
                    <span className={quotaTextColor(muse.invite_reward_used_pct)}>
                      {fmtPct(muse.invite_reward_used_pct)}
                    </span>
                  }
                  bar={
                    <QuotaBar
                      pct={muse.invite_reward_used_pct}
                      colorClass={quotaBarColor(muse.invite_reward_used_pct)}
                    />
                  }
                  primary={[
                    `还剩 ${fmtPct(Math.max(0, 100 - muse.invite_reward_used_pct))}`,
                    muse.invite_reward_remaining_tokens != null
                      ? `约 ${fmtTokens(muse.invite_reward_remaining_tokens)} tokens`
                      : "剩余量点刷新查",
                    "不过期，用一点少一点",
                  ].join(" · ")}
                  more={[
                    "周额度用完后从这里扣",
                    `${fmtDateTime(muse.checked_at)} 实查${isStaleQuota(muse.checked_at, now) ? " · 已旧，点刷新重查" : ""}`,
                  ].join(" · ")}
                />
              ) : (
                <QuotaRow
                  title="Muse · 邀请奖励"
                  badge="不会过期"
                  right={<span className="text-[var(--dim)]">未查</span>}
                  bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
                  primary="还没查到邀请奖励额度，点刷新真查一次"
                  dashed
                />
              )}
            </>
          ) : (
            <QuotaRow
              title="Muse"
              right={<span className="text-[var(--dim)]">未查</span>}
              bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
              primary="还没查到 Muse 额度，在聊天里让Muse查一次"
              dashed
            />
          )}

          {accounts.map((a) => {
            const locked = a.manual_status === "locked";
            const pct = a.used_pct ?? null;
            const more = githubMoreText(a);
            if (locked) {
              return (
                <QuotaRow
                  key={a.login}
                  title={`GitHub · ${a.login}`}
                  badge={a.role || undefined}
                  right={<span className="text-[var(--dim)]">已锁定</span>}
                  bar={<QuotaBar pct={100} colorClass="bg-zinc-400 dark:bg-zinc-600" />}
                  primary={githubPrimaryText(a, now)}
                  more={more || undefined}
                  dimmed
                />
              );
            }
            if (a.status !== "ok" || pct === null) {
              return (
                <QuotaRow
                  key={a.login}
                  title={`GitHub · ${a.login}`}
                  badge={a.role || undefined}
                  right={
                    <span className="text-sm text-[var(--dim)]">
                      {a.status === "not_connected" ? "待填令牌" : "查不到"}
                    </span>
                  }
                  bar={<QuotaBar pct={0} colorClass="bg-[var(--border)]" />}
                  primary={githubPrimaryText(a, now)}
                  more={more || undefined}
                  dashed={a.status === "not_connected"}
                />
              );
            }
            return (
              <QuotaRow
                key={a.login}
                title={`GitHub · ${a.login}`}
                badge={a.role || undefined}
                right={
                  <span className={quotaTextColor(pct)}>
                    {fmtPct(pct)}
                    {a.estimate && (
                      <span className="ml-1 rounded-full bg-[var(--warn-bg)] px-1.5 py-0.5 text-xs font-medium text-[var(--warn)]">
                        估算
                      </span>
                    )}
                  </span>
                }
                bar={<QuotaBar pct={pct} colorClass={quotaBarColor(pct)} />}
                primary={`${githubPrimaryText(a, now)}${isStaleQuota(a.checked_at, now) ? " · 数据已旧" : ""}`}
                more={more || undefined}
              />
            );
          })}

          <button
            type="button"
            onClick={() => setShowAddHelp((v) => !v)}
            aria-expanded={showAddHelp}
            className="inline-flex items-center gap-1 text-sm text-[var(--dim)]"
          >
            <Plus size={14} /> 加 GitHub 账号
          </button>
          {showAddHelp && (
            <p className="rounded-[var(--radius)] bg-[var(--surface)] p-3 text-sm leading-6 text-[var(--dim)]">
              在聊天里跟Muse说一声，他会发填写链接，你登录 GitHub 生成一串钥匙粘进去，这里自动多一行。两个账号都快用完时Muse也会提醒你加。
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

// ---- 健康告警 ----
// Real checks over the latest snapshot + registry, not static text:
// expected-connected services, task last-run outcomes, data staleness,
// project attention items, available updates, pending real-disables and
// 90-day-unused capabilities. Unknown is reported as unknown.
