// Widget: one glance — how clean the cloud browser's default egress
// (Environment 2, residential) last measured, with the VM egress and the
// other environment as rows at larger sizes. No controls: tapping opens
// the space. Strings stay short so nothing truncates at small size.

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { fmtAge, fmtRiskScore, isStale, maskIp, riskTone } from "./shared";
import { widgetId } from "./spaceTarget";
import { Glance, WidgetFrame } from "./widget-kit";

export function Widget() {
  const status = useQuery({
    queryKey: ["status"],
    queryFn: () => api.getStatus({}),
    placeholderData: (previous) => previous,
    staleTime: 10_000,
  });
  const data = status.data;
  const vm = data?.latest.vm ?? null;
  const env2 = data?.latest.browser_env2 ?? null;
  const env1 = data?.latest.browser_env1 ?? null;
  const selectedEnv = data?.preference.env ?? "browser_env2";
  const current = selectedEnv === "browser_env2" ? env2 : env1;
  const other = selectedEnv === "browser_env2" ? env1 : env2;
  const currentName = selectedEnv === "browser_env2" ? "住宅环境" : "机房环境";
  const otherName = selectedEnv === "browser_env2" ? "机房环境" : "住宅环境";
  const unresolvedCount = data?.blockLogs.filter((l) => l.status !== "resolved").length ?? 0;
  const tone = riskTone(current?.riskScore ?? null);

  const rows = data
    ? [
        {
          id: "vm",
          title: "虚拟机出口",
          detail: vm ? [maskIp(vm.ip, true), "池内轮换", fmtAge(vm.measuredAt)].filter(Boolean).join(" · ") : "未实测",
        },
        {
          id: "other",
          title: otherName,
          detail: other
            ? `${other.riskScore !== null ? `IPPure ${fmtRiskScore(other.riskScore)}%${other.riskLabel ? ` ${other.riskLabel}` : ""} · ` : ""}${fmtAge(other.measuredAt, Date.now(), other.measuredDateOnly)}`
            : "未实测",
        },
        {
          id: "blocks",
          title: "被拦日志",
          detail: !data.isOwner ? "仅主人可见" : unresolvedCount > 0 ? `未闭环 ${unresolvedCount} 条` : "无未闭环",
        },
      ]
    : [];

  return (
    <WidgetFrame>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        {status.isPending ? (
          <Glance label="当前环境" value="…" caption="读取中" />
        ) : status.isError || !data ? (
          <Glance label="当前环境" value="—" caption="点开空间看看" />
        ) : (
          <Glance
            label={`当前 · ${currentName}`}
            value={current && current.riskScore !== null ? `${fmtRiskScore(current.riskScore)}%` : current ? "无系数" : "未实测"}
            level={current?.riskLabel ?? undefined}
            tone={tone}
            caption={
              current
                ? `${fmtAge(current.measuredAt, Date.now(), current.measuredDateOnly).replace(/\s/g, "")}实测${isStale(current.measuredAt) ? " · 较旧" : ""}`
                : "点开空间测一次"
            }
            rows={rows}
          />
        )}
      </div>
    </WidgetFrame>
  );
}
