# Data Plan

## Context provenance
- `按方案文件优化版建空间「浏览器/IP 状态」：虚拟机出口卡+云浏览器出口卡（实测时间标注）、一键实测触发说明、被拦日志、换环境说明；不做重启VM/选IP/自动绕封。` (verbatim build request; defines scope and exclusions)
- `虚拟机出口：我跑命令/脚本的出口，2026-12-14 19:05 实测 Cloudflare WARP、美国丹佛，IP 在两个地址间轮换（此处换示例 IP：203.0.113.10 / 203.0.113.11）。` (方案文件 handed-off finding; seeded as first VM measurement with its real timestamp)
- `浏览器有云浏览器（两个环境，出口不同：一个机房 IP 风险高、一个住宅 IP 纯净，2026-11-29 实测）` + TOOLS.md `云浏览器默认走 Environment 2：2026-11-29 在 ippure.com 测得原生住宅 IP（Verizon，IPPure 系数 8% 极度纯净）；Environment 1 是 Cloudflare 机房 IP（IPPure 86% 极度风险）` (seeded as the two browser-environment measurements, IP 未记录不编造；MEMORY 另注 Env2 同页 Cloudflare 系数 99% 与 8% 矛盾，卡片备注如实标注)
- `测的是我自己的，不是你的` / `手机浏览器出口：用户自己的 IP，空间不测、不显示` (scope: only Muse's own egress; user's phone IP never measured or shown)
- `不做：重启虚拟机、节点列表选 IP、自动换 IP 绕封——平台不支持或有账号风险，明示不摆样子` (shown as an explicit 不做说明， no fake controls)

## Tested sources
### ip-api.com (VM egress measurement, primary)
**Used by**: `measureVmNow` server action (plain fetch, appends a measurement row; failure returns error and keeps old rows)
**Test command**: `curl -s --max-time 15 'http://ip-api.com/json/?fields=status,country,regionName,city,isp,org,as,query,proxy,hosting'`
**Sample output**: `{"status":"success","country":"United States","regionName":"Texas","city":"Fort Worth","isp":"Cloudflare, Inc.","org":"Cloudflare WARP","as":"AS13335 Cloudflare, Inc.","proxy":true,"hosting":false,"query":"203.0.113.12"}`
**Processing**: query→ip (sample query above is an example IP, real address removed), city/regionName/country→location, isp/org/as stored verbatim; proxy=true→类型「代理（WARP）」; measured_at = action run time. Free tier is HTTP-only, so fallbacks below cover HTTPS-only egress.

### ipwho.is + api.ipify.org (fallbacks)
**Used by**: `measureVmNow` when ip-api fails
**Test command**: `curl -s https://ipwho.is/` and `curl -s 'https://api.ipify.org?format=json'`
**Sample output**: ipwho.is 返回了一个 IPv6（已打码）, Miami FL, Cloudflare AS13335; ipify returned `{"ip":"203.0.113.13"}`（示例 IP）. ipapi.co was tried and rate-limited, rejected.
**Processing**: same fields where present; ipify-only result stores IP with location/ISP empty (shown as 未知）, never invented.

### Rotation evidence (design driver)
Three probes within ~2 minutes returned three different addresses (shown here as example IPs 203.0.113.13 / 203.0.113.14 / 203.0.113.12) plus an IPv6 （已打码）, geo varying FL/TX (scheme file: Denver earlier). Conclusion baked into UI: VM egress rotates per request from a Cloudflare WARP pool; every card shows 实测时间 + 「IP 会轮换」 and a short measurement history instead of pretending one fixed IP.

## Agent-task sources
### Cloud browser egress measurement (ippure.com)
**Delivered by**: `requestBrowserMeasure` -> `ctx.agent.spawnTask` -> agent opens ippure.com in the cloud browser (measures only the currently selected environment pinned by browser="cloud 2" / "cloud 1") -> `recordMeasurement` save action
**Checked with**: 2026-11-29 real measurement already on record (above); the space cannot read the browser egress itself, so the button triggers the agent and the UI explains it takes a few minutes and results write back here. Manual 补录 form covers measurements taken in chat.

## Long-term data behavior
- **Refresh policy**: manual only — VM card 立即实测 button (server fetch), browser card trigger button (agent task). No schedule: VM IP rotates per request so a timed snapshot has little value; every value carries its measured-at time and stale data is labeled by age.
- **Growth**: measurements append-only history (prune display to recent; rows kept), block logs user/agent-managed with status.
- **Ordering**: newest first everywhere; cards show latest per channel （虚拟机 / 环境2 / 环境1).
- **Time semantics**: measured_at/occurred_at are instants rendered viewer-local (Asia/Shanghai) with relative age; seeded rows keep their real historical timestamps (2026-11-29, 2026-12-14 19:05 CST), seeded once only when the table is empty.

## Rejected approaches
- **Tried**: ipapi.co for VM measurement. **Why rejected**: rate-limited on first probe.
- **Tried**: presenting one fixed VM IP / auto-refresh on open. **Why rejected**: egress rotates per request; a fixed-looking value would be dishonest. Manual measure + timestamp + history instead.
- **Tried**: restart-VM / node-picker / auto-rotate controls. **Why rejected**: platform does not support them and auto-rotation risks account flags; scheme file explicitly excludes them — UI states this plainly with the working alternatives （换环境重试/手机浏览器/接管手动/连接器）。

## Post-build
- Source (client/server/drizzle, de-sensitized: no credentials exist in code; real measured IPs in this plan have been replaced with example IPs) synced to a private repo; report space entry + repo path. If push auth is unavailable, report that honestly instead of claiming sync.

## Edit 2026-12-14 (极简版)
- User: remove impossible features + filler copy; minimalist one screen (current env + IP quality, two big env buttons, one measure button, block log folded).
- New `env_preference` table + `setEnvPreference`: button records choice, spawns agent task instructing Muse to record it as standing default (TOOLS.md) for future browser tasks; agent confirms via `confirmEnvPreference`, space shows 当前选择/同步状态. Notify failure is persisted (`notify_failed`) and shown honestly with chat fallback. In the audit sandbox spawnTask is blocked, so notified=false there; production path unverified until first real tap.
- Removed GuideSection （被拦怎么办/做不到清单） and all long explanatory copy; block log + history + manual 补录 folded.

## Edit 2026-12-14 (防忽闪 + UI 提升)
- User: toggling environments made the whole page flicker; asked for UI improvement.
- Causes fixed: disabled:opacity-60 dimming both env buttons on every tap; success/error lines appearing and pushing content; solid-accent selected block jumping sides; selection waiting on server round-trip + full status refetch; hero meta line changing height per environment.
- Fixes: optimistic preference update with rollback, success writes response into cache (no invalidate refetch), placeholderData keeps previous data through refetches/polling, selected state is accent tint + 2px border + check disc with 300ms color transitions (motion-safe), feedback lines are always-rendered reserved slots, hero meta/score/sync slots have fixed heights, tapping the current environment is a no-op (client guard + server early-return when already confirmed, no duplicate agent task).
- UI: risk dot by 当前环境， IPPure 系数 caption over the score, env buttons show 环境N + colored score, sync stamp shortened to MM-DD HH:mm.

## Edit 2026-12-14 (截图三问题)
- User screenshot: hero showed IP 未记录 placeholder, 已记录，同步中… hanging, measurement 14 days old with no stale marking.
- No-IP: hero IP line, history rows, and widget VM row omit the IP entirely instead of 未记录 placeholder; measure-button feedback slot prompts 实测补上 when the current env has no IP.
- Sync line lifecycle: 同步中 only for 3 minutes after the tap, then 已记录，同步确认超时，点当前环境重试 (retry tap re-sends; server already respawns when unconfirmed). 已同步 shows green for 20s after confirmation lands, then disappears (slot height kept, no layout jump); reopening later shows no sync line. Polling extended to 10 minutes so a late confirmation still flips the UI. 现有默认 line removed.
- Stale: measurements older than 7 days get a 数据较旧 pill in the hero, a 较旧 mark in the widget caption, and a prompt under 实测出口 (「住宅环境数据已 N 天、还没记到 IP，建议实测更新」). Threshold in shared.ts `isStale`.

## Edit 2026-12-14 (闪动跳跃再修)
- User: page flickers/jumps again after the previous fix.
- Causes found in source: (1) removing the IP placeholder line made hero height depend on whether the selected env has an IP; (2) no-score env rendered a one-line 未实测 vs the three-line score block (~36px jump on switch); (3) 300ms color transitions on switch read as flicker; (4) VM line / measure feedback wrap 1↔2 lines on phones, pushing content; (5) env-button sub-line height depended on wrapping; (6) loading state was a text line, content landing jumped the page; (7) hero title/score row could wrap at phone width.
- Fixes: every hero row fixed height (header h-6, score block h-[4.75rem] in both states, IP slot always reserved h-7 with no placeholder text, meta fixed h with line-clamp, sync h-4), title row flex-nowrap, all color transitions removed (instant state change), env sub-line min-h-10, VM line fixed h + clamp, feedback slot reserves 2 lines on phones, loading is a static same-height skeleton (no pulse).

## V1.1 (2026-12-25, 外部审查审查补丁包第四/六/七章，用户拍板)
- 访客策略 B 脱敏只读：非主人 getStatus 隐藏 ip/note、清空 blockLogs，前端只读；写/触发 action 主人校验。Agent 回调（recordMeasurement/confirmEnvPreference）按 SDK 约定无 ctx.viewer，仅在待回写/待确认状态下放行。
- app_meta 表（迁移 0006）：measurements_seeded 只种一次；浏览器实测 requested/completed/failed 持久状态 + 60 秒冷却；两个联合索引。
- 7 天低频巡检：cron `browser-ip-weekly-patrol` 每周一清晨（Asia/Shanghai 空闲时段窗口）调用 `weeklyBrowserPatrol`，测当前默认环境回写；仅住宅环境 IPPure > 40 时聊天轻提醒，正常静默。数据源仍为 ippure.com（同上），无新增外部源。
- 隐私打码（主界面默认明文一键打码、小组件默认打码）、一键复制脱敏诊断包、站点风控档案 + teachSiteRule（记 TOOLS.md 站点出口规则）。

## Edit 2026-12-26 （派单环境写死）
- 真机实测发现：`triggerBrowserMeasure` 的 spawnTask 指令未强制指定浏览器环境，平台挑了机房环境（cloud 1，Cloudflare WARP 代理池），结果却记入 browser_env2 住宅通道（90% 极度风险）；对照实测明确指定 cloud 2 出口为 AT&T 住宅 IP（俄亥俄克利夫兰）。
- 修法（只改派单指令文案，不动鉴权/表结构）：manual 指令写死 browser_env2 必须 browser="cloud 2"、browser_env1 必须 browser="cloud 1"，两环境分别开两个浏览器任务，先测用户当前选的环境；patrol 只测默认环境但同样必须指定对应 cloud 名称，提醒规则不变；无法指定/指定失败/出口与目标环境明显不符时不许 recordMeasurement 冒记该 channel，聊天如实回报，不回写靠前端 pending 超时收尾（现有机制，无专用失败 action）。`setEnvPreference` 派单补 cloud 名称对应，写 TOOLS.md 默认行带 cloud 名称。manual 与 weeklyBrowserPatrol 共用 `triggerBrowserMeasure`，改一处两处生效。

## Edit 2026-12-26 （可靠性收尾：单环境实测 + 切换防乱序）
- 证据：v8 manual 要求两环境分别开两个浏览器任务后，00:34 住宅实测派单卡住超 5 分钟无回写；而直接指定 cloud 2 测 ippure 一分钟成功（AT&T 住宅 3%）。manual 改为只测当前选的环境、只开一个写死 cloud 名称的浏览器任务（住宅=cloud 2、机房=cloud 1），明确不要顺带测另一个环境；另一环境最新值靠切换选择后再实测。界面按钮文案改「实测当前环境」，触发反馈改「当前环境实测已触发」。patrol 只测默认环境不变，补明只开一个任务。指定失败/无法指定/出口明显不符仍不许 recordMeasurement 冒记、聊天如实回报，服务端 failed 机制不变。
- `setEnvPreference` 派单带 preference updatedAt：agent 写 TOOLS.md 前先 getStatus 核对 preference.env 仍等于目标 env 且 updatedAt 不早于派单所带值，不等则不写 TOOLS.md、不 confirm 旧选择、聊天说明已过期（修快速切换派单乱序导致 TOOLS 与空间选择不一致）。鉴权（30 分钟回调窗口/主人无条件/非主人拒绝）、表结构、其他功能未动。bun run typecheck 通过。

## Edit 2026-12-26 （第十二章：自动回写容错）
- `recordMeasurement` 入参宽松化（null/空串、字符串分数、宽松时间），新增 `reportBrowserMeasureFailure` 失败回写（`browser_measure_error`），60 秒冷却按目标环境区分（`browser_measure_target_env`）+ 无 viewer 回调通道硬校验，`confirmEnvPreference` 加 `expectedUpdatedAt` 防旧任务误确认；前端展示失败原因。数据源仍为 ippure.com，无新增外部源。

## Edit 2026-12-26 （测到什么记什么，不冒记）
- 证据：第十二章修复后 01:21 真机实测，失败原因自动记回跑通，原因为空间派出的后台任务无法指定或确认 browser="cloud 2" 住宅环境、未测量；主聊天直接指定住宅环境多次成功，卡在空间派任务层。用户批准改法：「测到什么记什么，不冒记」。
- 派单指令（manual 与 weeklyBrowserPatrol 共用 `triggerBrowserMeasure`）：不再硬要求指定环境。优先所选环境（能指定就指定：住宅 cloud 2、机房 cloud 1），指定不了不许放弃，用能打开的云浏览器测完，按测到的真实类型记：住宅 IP 记 browser_env2、机房/代理 IP 记 browser_env1；备注写清实际测到哪类、与所选/默认是否一致。类型判不清或测不了走 `reportBrowserMeasureFailure` 如实回报，不硬记。仍只开一个浏览器任务。
- 通道硬校验保留并换口径：`recordMeasurement` 不再要求 channel 等于所选环境（targetEnv 只留作 60 秒冷却按环境区分），改为核对 channel 与 ipType 是否一致（住宅↔browser_env2、机房/代理↔browser_env1），不一致一律拒绝并指明应记哪栏（agent 回调与手动补录都拦）；agent 回调 ipType 判不清（缺失/无法分类）同样拒绝、引导走失败回报，主人手动补录类型词不认识时仍可记。第十二章其余修复（宽松参数、失败回写、冷却按环境区分、confirmEnvPreference expectedUpdatedAt、回调 30 分钟窗口、访客脱敏只读）全部保留。
- 周巡检同逻辑：测到什么记什么；仅实际测到住宅 IP 且 IPPure > 40 才聊天提醒，测到机房静默记入机房栏、不误报住宅风险；判不清/测不了失败回写 + 聊天如实回报。
- 页面文案（大白话）：按钮改「测一下浏览器 IP」，常驻说明「点实测会尽量测你选的环境，但实际测到的可能是另一栏；测到住宅记住宅、测到机房记机房，不会记错」；触发反馈与失败原因展示保留。README 同步说明限制与改法，并诚实标注自动记回待真机点一次验证。数据源仍为 ippure.com，无新增外部源；未触发真实实测、未改数据、未推仓库。

## Edit 2026-12-26 （备用测法）
- 起因：ippure.com 免费但对每个来访 IP 有当天次数限制；当晚来回测了十几次把次数用完，真机点实测回来「次数用完」未记入页面（失败原因自动记回跑通、没冒记）。用户批准加备用测法：次数用完就换个网站测。
- 备用链（manual 与 weeklyBrowserPatrol 共用 `triggerBrowserMeasure`，仍只开一个浏览器任务）：先测 ippure.com；若显示当天免费次数用完（quota exhausted）或没显示 IP 类型/判不清，不直接报失败，同一浏览器任务里改开 `http://ip-api.com/json/?fields=status,country,regionName,city,isp,org,as,query,proxy,hosting` 判类型；ip-api 打不开/读不到 proxy/hosting，再开 `https://ipwho.is/` 读 `connection.type`；两个备用都判不清才 `reportBrowserMeasureFailure`，reason 一句话写清。ip-api / ipwho.is 本就是 VM 实测的既有数据源（见上 Tested sources），无新增外部源。
- 判型规则：ip-api 看 hosting/proxy——hosting=true 判机房，proxy=true 且 hosting 非 true 判代理，两者 false 判住宅；运营商 isp、地区 country/regionName/city、IP 看 query。ipwho.is 看 connection.type——hosting 判机房、isp 判住宅、其他判不清；运营商 connection.isp、地区 country/region/city、IP 看 ip。
- 备用回写按真实类型记（住宅 browser_env2、机房/代理 browser_env1，不冒记，硬校验代码未改）；ipType 必须写「住宅IP（备用测法）」「机房IP（备用测法）」或「代理IP（备用测法）」（不许「普通宽带」，硬校验不认）；riskScore/riskLabel 留空不编系数；source 写「ip-api.com 备用测法」或「ipwho.is 备用测法」；note 写清 ippure 次数用完（或没显示类型）改备用、无系数、实际测到哪类与所选/默认是否一致。
- 巡检同规矩：备用无系数不发提醒，只有 ippure 住宅系数 > 40 才提醒；测到机房静默记入机房栏、不误报。
- 页面：实测按钮下常驻说明改「点实测会尽量测你选的环境，实际测到的可能是另一栏，测到什么记什么、不会记错。测的网站当天次数用完，会自动换个网站测，那次可能没有系数。」固定高度防闪跳；顶部系数大字在最新记录存在但没系数时显示「无系数」，真没记录才「未实测」。README 大白话同步（怎么用/更新记录），保留待真机验口径。
- 自动记回已真机验证（2026-12-26 01:44/01:45 两次点实测均自动记回页面，测到机房 IP 如实记入机房栏、不冒记，失败原因也能自动记回）；备用测法已做好并过代码检查，但真机实测时 ippure 次数已恢复，还没在真机撞到次数用完走一遍，等下次撞到再确认。

## Edit 2026-12-26 （第十六章 3 条黄项收尾）
- 小组件同步「无系数」口径：有最新记录但无系数显示「无系数」，真无记录才「未实测」。
- README「还没完全弄好的地方」同步自动记回已真机验过、备用测法待撞到次数用完再确认（同上句口径）；大白话与「换 IP 按钮做不了」保留。
- actions.ts 两处小加固：`classifyIpType` 先算机房/代理与住宅（排除「非住宅」），两者都有返回 null、机房优先；`getStatus` 非主人访客 `browserMeasure.error` 置 null。数据源无新增。
