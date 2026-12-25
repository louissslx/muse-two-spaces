import { useState } from "react";
import { ChevronDown, CircleCheck, TriangleAlert } from "lucide-react";
import { fmtBytes, fmtDateTime, fmtDay, refreshErrorText, spaceHealth, type Dashboard, type Snapshot } from "./shared";
import { fmtPct, fmtTokens, githubResetText } from "./QuotaSection";
import { capabilityDomId, isApprovedRepeatBlock, type CapabilityItem } from "./capabilityModel";

export interface HealthAlert {
  // green = 好消息（服务恢复连接），不进页签角标计数。
  level: "red" | "yellow" | "green";
  title: string;
  detail: string;
  target: string;
  // 服务状态变化事件 id：有它就能点「知道了」确认，不再重复报。
  eventId?: number;
}

export type ServiceEvent = Dashboard["serviceEvents"][number];

const SERVICE_STATUS_LABEL: Record<ServiceEvent["toStatus"], string> = {
  connected: "已连接",
  not_connected: "已断开",
  unknown: "状态未知",
  missing: "这次采集里没了",
};

const EXPECTED_CONNECTED = ["消息桥", "示例设计服务", "Facebook", "Instagram", "Threads", "GitHub"];

export function buildHealthAlerts(
  snapshot: Snapshot,
  capabilities: CapabilityItem[],
  status: Dashboard["status"],
  now: number,
  quota: Dashboard["quota"],
  serviceEvents: ServiceEvent[],
): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  // Quota thresholds 70/85/95: >=95 red, 85-95 yellow here (the card
  // itself shows the full green/yellow/orange/red scale). A locked old
  // account alone is known state, not an alert; all accounts locked or
  // >=95 means it is time to add another account.
  if (quota?.muse) {
    const pct = quota.muse.used_pct;
    const invitePct = quota.muse.invite_reward_used_pct;
    const inviteLeft =
      quota.muse.invite_reward_remaining_tokens != null
        ? `约 ${fmtTokens(quota.muse.invite_reward_remaining_tokens)} tokens`
        : invitePct !== null
          ? `还剩 ${fmtPct(Math.max(0, 100 - invitePct))}`
          : null;
    if (pct >= 85) {
      alerts.push({
        level: pct >= 95 ? "red" : "yellow",
        title: `Muse ${quota.muse.plan_label}已用 ${fmtPct(pct)}`,
        detail:
          pct >= 95
            ? inviteLeft
              ? `接下来扣邀请奖励额度（${inviteLeft}，不会过期），大工程先攒批，点开看额度卡`
              : "省着用，大工程先攒批，点开看额度卡"
            : "注意节奏，点开看额度卡",
        target: "sec-quota",
      });
    }
    // The invite pool never expires but only shrinks; warn on its own
    // thresholds so it cannot silently run dry behind the weekly row.
    if (invitePct !== null && invitePct >= 85) {
      alerts.push({
        level: invitePct >= 95 ? "red" : "yellow",
        title: `Muse 邀请奖励额度已用 ${fmtPct(invitePct)}`,
        detail: `这部分不会过期但用完就没了${inviteLeft ? `，还剩 ${inviteLeft}` : ""}，点开看额度卡`,
        target: "sec-quota",
      });
    }
  }
  if (quota) {
    const accounts = quota.github.accounts;
    for (const a of accounts) {
      if (a.manual_status === "locked") continue;
      const pct = a.used_pct ?? null;
      if (a.status === "ok" && pct !== null && pct >= 85) {
        alerts.push({
          level: pct >= 95 ? "red" : "yellow",
          title: `GitHub ${a.login} 编译额度已用 ${fmtPct(pct)}${a.estimate ? "（估算）" : ""}`,
          detail: pct >= 95 ? "立即停编译或切账号，点开看额度卡" : "额度紧张，攒批编译，点开看额度卡",
          target: "sec-quota",
        });
      } else if (a.status === "error") {
        alerts.push({
          level: "yellow",
          title: `GitHub ${a.login} 额度查不到`,
          detail: `${a.message || "查询出错，点额度区刷新再查"}；下次${githubResetText(now)}`,
          target: "sec-quota",
        });
      }
    }
    // Only known-exhausted accounts count toward "all unusable": an
    // error/not_connected account might be a token problem, not a
    // reason to demand a third account.
    const exhausted = accounts.filter(
      (a) =>
        a.manual_status === "locked" ||
        (a.status === "ok" && (a.used_pct ?? 0) >= 95),
    );
    if (accounts.length > 0 && exhausted.length === accounts.length) {
      alerts.push({
        level: "red",
        title: "GitHub 编译账号全都用不了了",
        detail: "该加第三个账号了，在聊天里让Muse发令牌链接",
        target: "sec-quota",
      });
    }
  }
  // 服务掉线前后对比：有未确认的状态变化事件时，报「刚掉线/已恢复」
  // 并带上前后状态与时间；没有新变化的长期断开只报现状，不冒充新掉线。
  const latestEventByName = new Map<string, ServiceEvent>();
  for (const event of serviceEvents) {
    if (!latestEventByName.has(event.name)) latestEventByName.set(event.name, event);
  }
  const serviceNames = new Set<string>([
    ...EXPECTED_CONNECTED,
    ...snapshot.services.map((svc) => svc.name),
    ...latestEventByName.keys(),
  ]);
  for (const name of serviceNames) {
    const svc = snapshot.services.find((item) => item.name === name);
    const current: ServiceEvent["toStatus"] = svc?.status ?? "missing";
    const event = latestEventByName.get(name);
    const expected = EXPECTED_CONNECTED.includes(name);
    if (event && !event.acknowledgedAt) {
      const when = fmtDateTime(event.changedAt);
      if (event.fromStatus === "connected" && event.toStatus !== "connected" && current !== "connected") {
        alerts.push({
          level: event.toStatus === "not_connected" ? "red" : "yellow",
          title:
            event.toStatus === "not_connected"
              ? `${name} 刚掉线了`
              : `${name} 连接状态变未知了`,
          detail: `上次采集还连着，${when} 变为${SERVICE_STATUS_LABEL[event.toStatus]}${svc?.note ? `（${svc.note}）` : ""}，在聊天里让Muse排查或去设置重连`,
          target: "sec-capabilities",
          eventId: event.id,
        });
        continue;
      }
      if (event.toStatus === "connected" && current === "connected") {
        const ageMs = now - new Date(event.changedAt).getTime();
        if (ageMs >= 0 && ageMs <= 3 * 86_400_000) {
          alerts.push({
            level: "green",
            title: `${name} 已恢复连接`,
            detail: `之前${SERVICE_STATUS_LABEL[event.fromStatus]}，${when} 重新连上了`,
            target: "sec-capabilities",
            eventId: event.id,
          });
        }
        continue;
      }
      if (current !== "connected") {
        alerts.push({
          level: current === "not_connected" ? "red" : "yellow",
          title: `${name} 变为${SERVICE_STATUS_LABEL[current]}`,
          detail: `${when} 从${SERVICE_STATUS_LABEL[event.fromStatus]}变为${SERVICE_STATUS_LABEL[event.toStatus]}${svc?.note ? `（${svc.note}）` : ""}，刷新后确认`,
          target: "sec-capabilities",
          eventId: event.id,
        });
        continue;
      }
    }
    if (!expected) continue;
    if (!svc) {
      alerts.push({
        level: "yellow",
        title: `${name} 状态未知`,
        detail: "这次采集里没有这项，刷新后确认是否还连着",
        target: "sec-capabilities",
      });
    } else if (svc.status === "not_connected") {
      alerts.push({
        level: "red",
        title: `${name} 已断开`,
        detail: `${
          event?.toStatus === "not_connected"
            ? `自 ${fmtDateTime(event.changedAt)} 起断开，不是这次新掉的`
            : "相关功能暂时用不了"
        }${svc.note ? `（${svc.note}）` : ""}，在聊天里让Muse排查或去设置重连`,
        target: "sec-capabilities",
      });
    } else if (svc.status === "unknown") {
      alerts.push({
        level: "yellow",
        title: `${name} 状态未知`,
        detail: svc.note || "这次采集无法确认连接状态，刷新后再看",
        target: "sec-capabilities",
      });
    }
  }
  for (const t of snapshot.tasks) {
    if (t.lastRunStatus === "failed") {
      alerts.push({
        level: "red",
        title: `定时任务「${t.title}」最近一次运行失败`,
        detail: `${t.lastRunAt ? `${fmtDateTime(t.lastRunAt)} · ` : ""}${t.lastRunDetail || "原因未记录"}，在聊天里让Muse查运行记录`,
        target: "sec-tasks",
      });
    } else if (t.enabled && (t.lastRunStatus === "unknown" || t.lastRunStatus === undefined)) {
      // A future one-time reminder has legitimately never run; only
      // recurring/already-due tasks with no record are worth flagging.
      const nextMs = t.nextRun ? new Date(t.nextRun).getTime() : Number.NaN;
      const futureOneTime =
        t.scheduleLabel.includes("一次性") && !Number.isNaN(nextMs) && nextMs > now;
      if (!futureOneTime) {
        alerts.push({
          level: "yellow",
          title: `定时任务「${t.title}」最近运行状态未知`,
          detail: "这次采集没查到运行记录，刷新后确认",
          target: "sec-tasks",
        });
      }
    }
  }
  const collectedMs = new Date(snapshot.collectedAt).getTime();
  const ageHours = Number.isNaN(collectedMs) ? null : (now - collectedMs) / 3_600_000;
  if (status.error) {
    alerts.push({
      level: ageHours !== null && ageHours > 48 ? "red" : "yellow",
      title: "最近一次数据刷新失败",
      detail: `${refreshErrorText(status.error, "仪表盘数据")}，页面先显示上次采集的数据`,
      target: "sec-overview",
    });
  } else if (ageHours !== null && ageHours > 48) {
    alerts.push({
      level: "red",
      title: "仪表盘数据已过期",
      detail: `上次采集是 ${Math.floor(ageHours / 24)} 天前，每日自动刷新可能没跑起来，点手动刷新试试`,
      target: "sec-overview",
    });
  } else if (ageHours !== null && ageHours > 26) {
    alerts.push({
      level: "yellow",
      title: "仪表盘数据有点旧",
      detail: `上次采集在 ${Math.floor(ageHours)} 小时前，正常应每天刷新一次`,
      target: "sec-overview",
    });
  }
  for (const sp of snapshot.spaces) {
    const h = spaceHealth(sp, now);
    if (h.level === "red") {
      alerts.push({
        level: "red",
        title: `空间「${sp.name}」自动刷新失败了`,
        detail: `${h.detail}，在聊天里让Muse查一下`,
        target: "sec-spaces",
      });
    } else if (h.label === "有点旧") {
      alerts.push({
        level: "yellow",
        title: `空间「${sp.name}」数据有点旧`,
        detail: h.detail,
        target: "sec-spaces",
      });
    }
  }
  for (const p of snapshot.projects) {
    if (
      p.attention.trim() &&
      (p.status === "进行中" || p.status === "等待中")
    ) {
      alerts.push({
        level: "yellow",
        title: p.title,
        detail: p.attention,
        target: `item-project-${p.slug}`,
      });
    }
  }
  for (const c of capabilities) {
    const req = c.updateRequest;
    if (
      req &&
      isApprovedRepeatBlock(req) &&
      c.updateStatus === "update_available"
    ) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 更新停下了，不用再点`,
        detail:
          "你已拍板处理过，还是被同一个问题拦住，所以不再反复请你点继续。旧版没动、还能照常用，先放着",
        target: capabilityDomId(c),
      });
    } else if (req?.status === "needs_decision") {
      alerts.push({
        level: "yellow",
        title: req.decisionApprovedAt
          ? `${c.name} 更新出现新问题，等你看一眼`
          : `${c.name} 更新停下了，等你拍板`,
        detail: req.decisionApprovedAt
          ? "上次已拍板的那个问题没再让你重点；这次是不同问题。旧版没动、还能照常用，去能力库看原因再决定"
          : "旧版没动、还能照常用。去能力库看拦了什么、点继续会做什么，再决定要不要继续",
        target: capabilityDomId(c),
      });
    } else if (req?.status === "failed" && c.updateStatus === "update_available") {
      alerts.push({
        level: "yellow",
        title: `${c.name} 更新失败`,
        detail: `${req.resultSummary ?? "没更新成，旧版还在"}；去能力库点「重试」`,
        target: capabilityDomId(c),
      });
    } else if (
      c.updateStatus === "update_available" &&
      req?.status !== "queued" &&
      req?.status !== "processing"
    ) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 有新版本`,
        detail: `仓库最新提交 ${fmtDay(c.latestUpstreamAt)}，晚于安装日期 ${fmtDay(c.installedAt)}；去能力库点「更新到新版」，Muse会自动审装，审出可疑才找你拍板`,
        target: capabilityDomId(c),
      });
    }
    if (
      c.disabled &&
      !c.disableExecutedAt &&
      (c.origin === "自定义技能" || c.origin === "GitHub外装")
    ) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 已停用，待真正${c.origin === "自定义技能" ? "移走" : "停服务"}`,
        detail: "开关已关，在聊天里让Muse执行真停用并回写",
        target: capabilityDomId(c),
      });
    }
    if (c.staleDays !== null && !c.disabled) {
      alerts.push({
        level: "yellow",
        title: `${c.name} 已 ${c.staleDays} 天没用过`,
        detail: "超过 90 天未用，可以考虑停用或卸载，能力库别越堆越臃肿",
        target: capabilityDomId(c),
      });
    }
  }
  const levelOrder = { red: 0, yellow: 1, green: 2 } as const;
  return alerts.sort((a, b) => levelOrder[a.level] - levelOrder[b.level]);
}

// Only what needs attention, at the top. Reds first; anything past the
// first three folds away. No alerts = one slim green line, not a card.
export function AlertsCard({
  alerts,
  collectedAt,
  onNavigate,
  onAckEvent,
}: {
  alerts: HealthAlert[];
  collectedAt: string;
  onNavigate: (target: string) => void;
  onAckEvent: (id: number) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (alerts.length === 0) {
    return (
      <p className="mt-4 flex items-center gap-1.5 rounded-[var(--radius)] bg-[var(--good-bg)] px-4 py-2.5 text-sm font-medium text-[var(--good)]">
        <CircleCheck size={16} className="shrink-0" />
        一切正常
        <span className="truncate text-xs font-normal text-[var(--dim)]">
          服务、任务、空间都查过 · {fmtDateTime(collectedAt)}
        </span>
      </p>
    );
  }
  const warnCount = alerts.filter((a) => a.level !== "green").length;
  const hasRed = alerts.some((a) => a.level === "red");
  const visible = showAll ? alerts : alerts.slice(0, 3);
  return (
    <div
      className={`mt-4 rounded-[var(--radius)] px-4 py-3 ${
        hasRed
          ? "bg-red-100 dark:bg-red-950/60"
          : warnCount > 0
            ? "bg-[var(--warn-bg)]"
            : "bg-[var(--good-bg)]"
      }`}
    >
      <p
        className={`flex items-center gap-1.5 text-sm font-semibold ${
          hasRed
            ? "text-red-700 dark:text-red-300"
            : warnCount > 0
              ? "text-[var(--warn)]"
              : "text-[var(--good)]"
        }`}
      >
        {warnCount > 0 ? (
          <TriangleAlert size={16} className="shrink-0" />
        ) : (
          <CircleCheck size={16} className="shrink-0" />
        )}
        {warnCount > 0 ? `有 ${warnCount} 件事要注意` : "服务恢复了"}
      </p>
      <ul className="mt-1.5 space-y-1">
        {visible.map((a, index) => (
          <li
            key={`${a.title}-${a.target}-${index}`}
            className="flex items-start gap-2"
          >
            <button
              type="button"
              onClick={() => onNavigate(a.target)}
              className="min-w-0 flex-1 text-left text-sm leading-5"
              style={{ minHeight: "1.25rem" }}
            >
              <span
                aria-hidden
                className={`mr-1.5 inline-block h-2 w-2 rounded-full align-middle ${
                  a.level === "red"
                    ? "bg-red-500"
                    : a.level === "green"
                      ? "bg-emerald-500"
                      : "bg-amber-500"
                }`}
              />
              <span className="font-medium">{a.title}</span>
              <span className="text-[var(--dim)]"> — {a.detail}</span>
            </button>
            {a.eventId !== undefined && (
              <button
                type="button"
                aria-label={`知道了：${a.title}`}
                onClick={() => onAckEvent(a.eventId as number)}
                className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--accent)]"
                style={{ minHeight: "1.5rem" }}
              >
                知道了
              </button>
            )}
          </li>
        ))}
      </ul>
      {alerts.length > 3 && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
          className="mt-1 inline-flex items-center gap-0.5 text-sm font-medium text-[var(--accent)]"
          style={{ minHeight: "1.5rem" }}
        >
          {showAll ? "收起" : `还有 ${alerts.length - 3} 件，展开看`}
          <ChevronDown size={15} className={showAll ? "rotate-180" : ""} />
        </button>
      )}
    </div>
  );
}

// One slim row of counts that jump to their tab — replaces the old grid
// of big stat cards that repeated every section below.
export function SummaryStrip({
  snapshot,
  onNavigate,
}: {
  snapshot: Snapshot;
  onNavigate: (target: string) => void;
}) {
  const active = snapshot.projects.filter((p) => p.status === "进行中").length;
  const waiting = snapshot.projects.filter((p) => p.status === "等待中").length;
  const enabledTasks = snapshot.tasks.filter((t) => t.enabled).length;
  const now = Date.now();
  const spacesOk = snapshot.spaces.filter(
    (sp) => spaceHealth(sp, now).level === "green",
  ).length;
  const items: Array<{ value: string; label: string; target: string }> = [
    {
      value: waiting ? `${active}/${waiting}` : `${active}`,
      label: waiting ? "进行中/等待" : "进行中项目",
      target: "sec-projects",
    },
    { value: `${enabledTasks}`, label: "定时任务", target: "sec-tasks" },
    {
      value: `${spacesOk}/${snapshot.spaces.length}`,
      label: "空间正常",
      target: "sec-spaces",
    },
    {
      value: fmtBytes(snapshot.workspaceTotalBytes),
      label: "工作区文件",
      target: "sec-dirs",
    },
  ];
  return (
    <div id="sec-overview" className="mt-4 grid scroll-mt-20 grid-cols-4 gap-2">
      {items.map((item) => (
        <button
          key={item.target}
          type="button"
          onClick={() => onNavigate(item.target)}
          aria-label={`查看${item.label}`}
          className="rounded-[var(--radius)] bg-[var(--surface)] px-2 py-2.5 text-center"
        >
          <span className="mono block truncate text-lg font-semibold text-[var(--accent)]">
            {item.value}
          </span>
          <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">
            {item.label}
          </span>
        </button>
      ))}
    </div>
  );
}
