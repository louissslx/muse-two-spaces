// Widget: one glance — how clean the cloud browser's default egress
// (Environment 2, residential) last measured, with the VM egress and the
// other environment as rows at larger sizes. No controls: tapping opens
// the space. Strings stay short so nothing truncates at small size.

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { fmtAge, isStale, riskTone } from "./shared";
import { widgetId } from "./spaceTarget";
import { Glance, WidgetFrame } from "./widget-kit";

export function Widget() {
  const status = useQuery({
    queryKey: ["status"],
    queryFn: () => api.getStatus({}),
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
  const openCount = data?.blockLogs.filter((l) => l.status === "open").length ?? 0;
  const tone = riskTone(current?.riskScore ?? null);

  const rows = data
    ? [
        {
          id: "vm",
          title: "虚拟机出口",
          detail: vm ? [vm.ip, fmtAge(vm.measuredAt)].filter(Boolean).join(" · ") : "未实测",
        },
        {
          id: "other",
          title: otherName,
          detail: other
            ? `${other.riskScore !== null ? `IPPure ${other.riskScore}%${other.riskLabel ? ` ${other.riskLabel}` : ""} · ` : ""}${fmtAge(other.measuredAt)}`
            : "未实测",
        },
        {
          id: "blocks",
          title: "被拦日志",
          detail: openCount > 0 ? `未解决 ${openCount} 条` : "无未解决",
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
            value={current && current.riskScore !== null ? `${current.riskScore}%` : "未实测"}
            level={current?.riskLabel ?? undefined}
            tone={tone === "warn" ? "neutral" : tone}
            caption={
              current
                ? `${fmtAge(current.measuredAt).replace(/\s/g, "")}实测${isStale(current.measuredAt) ? " · 较旧" : ""}`
                : "点开空间测一次"
            }
            rows={rows}
          />
        )}
      </div>
    </WidgetFrame>
  );
}
