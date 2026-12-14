# Muse 仪表盘 · 源码包

一个 Muse TypeScript 空间（web artifact）：把目标/项目、定时任务、技能、文件目录、已连接服务、记忆概况、额度卡和「能力库」收进一个管控中心。中文界面，手机优先，明暗双模式。

本包是**清理过的模板源码**：不含任何人的目标、任务、文件清单、能力库记录、服务状态、账号或凭据；能力库种子为空，快照由新用户自己的 Muse 首次刷新时采集。

## 功能一览

- **额度卡（多账号）**：Muse 周额度 + GitHub 编译额度每账号一行（进度条、状态色、查询时间、数据旧标旧、固定行高防跳版）；估算数明确标「估算·非官方账单数」；`saveQuota` 供主对话/定时刷新写入，结构见 server schema（GitHub 部分 snake_case 原样）。
- **空间健康灯**：每个空间绿/黄/红灯——数据最近更新时间 + 自己的定时刷新任务上次跑没跑成功；红=刷新失败，黄=还没查过/没跑过/数据超 30 天。
- **能力库使用频率**：顶部汇总用过/超过 90 天没用/还没有使用记录，可只看久未用/没记录；每项标用过几次、多久没用。
- **概览与健康告警**：项目/任务/技能/服务/文件计数；「需要注意」由真实检查生成——应连接服务断开（红）/状态未知（黄）、任务最近运行失败、数据过期（>26 小时黄、>48 小时红）或刷新失败、项目待决事项、能力可更新、待真停用、90 天未用；全正常显示「一切正常 + 检查时间」。
- **项目/目标、定时任务、文件、已连接服务、记忆概况**：来自状态快照（见下）。记忆只报概况（条目数、日记篇数等），不展示正文。未连接服务如实标注，不编造未读数。
- **置顶与自加条目**：任意项目/技能/目录/服务/任务/空间可置顶；用户可手加条目（名字+备注+链接）。独立表持久保存，刷新不覆盖。
- **能力库**：按用途分八类（视频与媒体/文档与办公/项目与运营/生活服务/财务/健康/沟通与社交/系统与工具），按来历筛选（系统自带/自定义技能/GitHub外装/已连接服务/我们建的空间）。系统自带默认隐藏（开关持久保存）。快照里的技能/服务/空间按名归类，登记表存外装工具与元数据覆盖，按 refKey 合并去重，刷新不覆盖登记。
- **启用/停用开关**：每项与每整类都有开关，停用置灰标「已停用」。如实语义见下文。
- **使用记录与更新检查**：`logCapabilityUsage` 记录真实使用，状态（常用/偶尔/没用过）有记录时按记录推导（≥5 次且 30 天内=常用，90 天内=偶尔，超 90 天=没用过），无记录时是登记估算并标「估算」。GitHub 外装可查上游最新提交与安装日期对比，标可更新/已是最新/无法检查；只提示，绝不自动更新。

## 目录结构

```
client/src/App.tsx        全部界面（单文件，含健康告警、能力库合并与分类映射）
client/src/api.ts         类型化 RPC 客户端
client/src/main.tsx       入口（QueryClientProvider + hatch-space-root）
client/src/theme.css      语义色 token，明暗双模式
client/index.html         入口页
client/build.mjs          SDK 客户端打包
server/src/actions.ts     全部服务端 action + 快照 schema + 刷新指令 + 能力库种子（空）
server/src/schema.ts      Drizzle 表定义
drizzle/0001–0007_*.sql   迁移（按序应用；0001 是脚手架表，0002 起是本空间的表）
space.json / package.json 空间元数据与依赖（@hatch/space-sdk、lucide-react 由 Muse 平台提供）
```

## 数据表结构

| 表 | 用途 |
|---|---|
| `snapshots` | 最新状态快照单行（id=1，JSON payload + 采集时间），刷新整行替换 |
| `pins` | 置顶（kind + ref_key 唯一，label 兜底显示） |
| `custom_entries` | 用户手加条目 |
| `capability_entries` | 能力库登记与覆盖：分类/来历/说明/来源链接/安装日期/版本/状态/备注、停用开关与联动时间、使用记录（last_used_at/use_count）、更新检查结果 |
| `capability_category_states` | 整类停用开关 |
| `capability_display_prefs` | 是否显示系统自带（单行，默认隐藏） |
| `quota_state` | 额度卡单行（Muse + GitHub 多账号 JSON，`saveQuota` 写入，与快照分离互不冲） |

快照 payload 字段（`saveSnapshot` 的 schema 为准）：`projects / tasks / skills / dirs / services / spaces / memory / workspaceTotalBytes / workspaceFileCount / systemTaskCount / collectedAt`。服务状态三态：`connected / not_connected / unknown`；任务含最近运行健康字段 `lastRunStatus / lastRunAt / lastRunDetail`；空间含健康灯字段 `dataUpdatedAt / taskLabel / taskStatus / taskLastRunAt / healthNote`（可选，旧快照无字段时页面标「还没查过」）。

## 数据怎么来：快照刷新

服务端 action 读不到用户工作区，所以刷新走后台 agent：

1. `refreshDashboard` 用 `startBackgroundRefresh` 启动后台任务，指令在 `server/src/actions.ts` 的 `REFRESH_MESSAGE`：只读采集目标（`~/workspace/goals/*/GOAL.md`）、定时任务（cron.list + cron.runs 查最近运行）、技能目录（`/opt/muse/skills` + `~/workspace/custom-skills`）、工作区目录大小与大文件、连接器状态、空间列表、记忆概况；查不到如实标 unknown，不编造；记忆只报概况。
2. 采集完调用 `saveSnapshot` 回写，`finishBackgroundRefresh` 收尾；失败保留旧快照，页面用 RefreshStatusLine 说明。
3. **每日自动刷新**：给空间装一条每日定时（cron daily，owner 为该空间）调用 `refreshDashboard`；页面另有手动刷新按钮，并标注数据更新时间。

## 能力库停用开关语义（如实标注，不假装）

- **系统技能**：软开关。Muse 不再主动使用，相关请求先提醒已停用；技能本身卸载不了。`getDisabledCapabilities` 返回停用清单，Muse 工作前核对。
- **自定义技能 / GitHub 外装**：开关关掉后卡片标「已停用，待 Muse 在聊天中真正移走/停服务」；`getPendingDisableActions` 列待执行项，Muse 执行（移出 custom-skills / 停服务）后调 `markDisableExecuted` 回写，卡片变「已真正停用 + 日期」。重新启用清空联动状态。
- **已连接服务**：真正断开要在 Muse 设置里操作，卡片给指引。
- **整类停用**：该类全部视为停用，语义同上。

## 给另一台 Muse 的重建步骤

1. 新建 TypeScript 空间，把本包文件按原路径放进去（`space.json` 的 slug 改成新空间的 slug；依赖以平台脚手架为准，`package.json` 里 `*` 的两项由平台提供）。
2. 应用 `drizzle/` 迁移 0001–0006（或按 `server/src/schema.ts` 一次建齐六张表，结构等价即可）。
3. **填新用户自己的登记**：先探查其真实情况——自定义技能、外装工具（来源仓库、安装日期、版本）、已连接服务、已建空间——写进 `CAPABILITY_SEED`（refKey 约定：`skill:<技能名>`、`service:<服务名>`、`space:<slug>`、独立条目 `entry:<自拟>`），或建好后用 `upsertCapability` 逐条登记。不要照抄任何示例数据；没有的就不登记。
4. 把 `client/src/App.tsx` 里 `EXPECTED_CONNECTED` 填成该用户实际已连接、期望保持连接的服务名（与快照 services 名称写法一致）；如需给某个空间指定能力库分类，填 `SPACE_CATEGORY`。
5. 构建发布后，post-submit 依次调 `seedCapabilityLibrary`（种子为空则跳过）和 `refreshDashboard` 采首份快照；装每日定时刷新（cron daily 调 `refreshDashboard`）。
6. 以后每从外部装一个东西（GitHub 工具、自定义技能、新连接服务、新空间），Muse 自动调 `upsertCapability` 登记进能力库；每次真正使用某能力后调 `logCapabilityUsage` 记录；用技能/工具前先查 `getDisabledCapabilities`。

## 验收清单

- [ ] 首屏有真实快照（项目/任务/技能/文件/服务/记忆概况），标注更新时间；手动刷新能跑通并更新时间。
- [ ] 未连接服务如实标注，无编造未读数；查不到的服务标未知。
- [ ] 健康告警与真实状态一致（可临时断开一个应连接服务验证亮红，恢复后消失）。
- [ ] 置顶、自加条目增删后刷新页面仍在，快照刷新后仍在。
- [ ] 能力库：八类与来历筛选正确，系统自带默认隐藏且开关持久；登记/编辑/删除一条外装条目正常。
- [ ] 停用一个自定义技能：卡片标待真停用，`getPendingDisableActions` 能列出，执行并回写后标已真正停用；重新启用恢复。
- [ ] GitHub 外装更新检查能给出可更新/已是最新/无法检查之一，且不自动更新。
- [ ] 手机宽度无横向滚动，明暗模式都可读。
