# 空间清理 · 完整源代码包

一个 Muse TypeScript 空间（web artifact）：扫描使用者的 Muse 工作区，
把可清理文件按风险分三档（🟢 无风险 / 🟡 谨慎 / 🔴 大文件），
预览后勾选，先移入可恢复的回收站，确认后再彻底删除。
另含占用提醒（超线/暴涨/数据旧，三条提醒线可调）、大文件榜、清理账本、
重复文件检测、占用变化、每周扫描提醒。界面全大白话，固定布局防闪跳。

本包是空间的**完整源码**（不是规格说明书）：照下面步骤，另一台 Muse
可以重建出功能与界面一致的空间。包内**不含任何真实文件路径清单、
扫描历史、清理记录、凭据或数据库文件**；种子数据为空，
重建后从空状态开始，第一次打开自动只读扫描使用者自己的工作区。

安全底线（改代码时不要动摇）：

- **扫描只读**，绝不自动删除任何东西；所有移动/删除都必须由使用者在界面里勾选确认。
- **回收站优先**：清理 = 移动到回收站（可恢复），彻底删除是另一个独立动作、需二次确认。
- **硬保护清单**里的路径永不出现在可清理列表里，也永不被移动/删除（见下）。

## 目录结构

```
space.json                  空间元信息（slug: kong-jian-qing-li，可改名，见「改名注意」）
package.json                依赖（React 19 / TanStack Query / Drizzle / Recharts / Zod / Tailwind 4）
bunfig.toml                 bun 安装配置
tsconfig.base.json          TS 基础配置
client/
  index.html                入口页
  build.mjs                 客户端打包（SDK buildClient）
  tsconfig.json
  src/
    App.tsx                 全部界面：总览、占用提醒、大文件榜、三类列表、回收站、清理账本、趋势、重复文件、提醒线设置
    api.ts                  类型化 action 客户端
    components.tsx          界面组件
    lib.ts                  界面工具函数
    main.tsx                React 入口（勿删 hatch-space-root 包裹）
    theme.css               主题 token（跟随系统深/浅色）
    globals.d.ts
server/
  tsconfig.json
  src/
    schema.ts               Drizzle 表结构（见下）
    actions.ts              全部 server actions（见下）
    privileged.ts           宿主能力：扫描/预览/移动/恢复/彻底删除（文件系统直连）
    rules.json              保护/分类规则单一真相源（privileged.ts、actions.ts 守卫、tools/cleanup_tool.py 三端共读）
    shared.ts               keeperScore 等共享纯函数
drizzle/
  0001_initial.sql          脚手架初始表（entries，随后被 0002 删除）
  0002_cleanup_tables.sql   扫描/回收站/清理日志表
  0003_ops_table.sql        后台任务表（ops）+ scan_runs.mode
  0004_trend_duplicates_settings.sql
                            趋势快照列、重复组列、settings 表
  0005_dup_truncated_and_inuse_bytes.sql
                            重复检测截断标记、在用占用列
  meta/_journal.json        迁移日志
tools/
  cleanup_tool.py           确定性文件工具（Python 3，无第三方依赖）：读 server/src/rules.json，
                            与 privileged.ts 同一套分类/保护规则，供后台 agent 路径调用
tests/
  test_safety.py            安全回归测试（规则三端一致、硬保护、凭证拦截、移动/恢复/彻底删除）
DATA-PLAN.md                数据来源与规则说明（通用版）
```

未包含（重建时由平台生成或不需要）：`app.db` 数据库（及 `-wal`/`-shm`）、
`client/dist`、`server/dist`、`node_modules`、图标、审计截图、`__pycache__`。
（注：`bun.lock` 与 `server/.generated/privileged.contract.ts` 已随源码附带；若修改了 `server/src/privileged.ts`，重建时由平台重新生成契约文件。）

## 重建步骤（给另一台 Muse）

1. 在使用者机器上新建一个 TypeScript 空间（web artifact），
   slug 建议沿用 `kong-jian-qing-li`（改名见下）。
2. 把本包文件按目录结构原样放入空间目录，覆盖脚手架同名文件；
   `space.json` 保留平台字段，只改 `name`/`description`/`slug` 如需。
3. **个性化保护名单（重要）**：只改一处——`server/src/rules.json`：
   - `protectedProjects`（示例 `example-project`）：你的重点项目目录名列表。其根目录 `.md` 项目档案受硬保护，`assets/` 被引用素材受保护、未引用素材进 🟡 谨慎档。没有这类项目就保留示例名（目录不存在时规则自动失效）。
   - `cautionToolDirs`（示例 `example-tool`/`test-output`）：工具测试输出目录，进 🟡 谨慎档。同理改名或保留。
   三端（privileged.ts、actions.ts 守卫、cleanup_tool.py）共读这份 rules.json，改完跑验收测试确认一致。
4. 通过平台的依赖安装流程装 `package.json` 里的依赖（不要手动改版本号）。
5. 构建并打开空间：首次打开无扫描快照时自动跑一次只读扫描；
   扫描结果、回收站、日志都从空开始，没有种子数据要导入。
6. **每周扫描与提醒**：空间本身不带定时器，需要使用者（或其 Muse）
   建一个每周一上午的定时任务，调用 action `scheduledScanCheck`：
   它只读扫描并返回 `shouldRemind`/`summary`，超过阈值才提醒使用者打开空间勾选，
   **绝不自动删除**。若返回 `pending: true`，说明扫描转入后台 agent 路径，
   稍后用 `getState` 看最终数字再判断是否提醒。
   三条提醒线默认：能清的 500MB、暴涨 +100MB、单文件夹 1GB，使用者可在界面「提醒线」区修改（`setThreshold`）。
7. 验收：仓库根目录跑 `python3 -m unittest -v cleanup/tests/test_safety.py`（7 项全绿），
   再按文末「验收清单」逐项自测后再交付。

### 改名注意

slug 若不叫 `kong-jian-qing-li`，需全局搜索替换 `kong-jian-qing-li`，否则自保护/回收站/缓存键会错位：

- `space.json` 与 `package.json`（`slug` 与包名）；
- `server/src/privileged.ts` 与 `tools/cleanup_tool.py`：`TRASH_ROOT`、`OWN_SPACE` 及回收站父目录保护；
- `server/src/actions.ts`：`SCRIPT` 路径、`isForbiddenStoredPath` 自保护规则、临时文件前缀与后台任务 `dedupeKey`；
- `client/src/App.tsx`：`localStorage` 状态存储键；
- 若同时安装了 `dashboard/`，还需同步修改 `dashboard/server/src/actions.ts` 中对 `kong-jian-qing-li` 与每周定时任务 ID（`kong-jian-qing-li-weekly-scan`）的引用。

## 工作原理

### 两条执行路径

文件系统工作有两条等价路径，`actions.ts` 自动选择：

1. **直连**：`privileged.ts` 的 handlers 在宿主侧直接扫盘/移动（快、同步）。
2. **后台 agent**：当直连沙箱看不到 `~/workspace`（只挂载了 ts-spaces）时，
   action 用 `ctx.agent.spawnTask` 派后台任务运行 `tools/cleanup_tool.py`，
   结果经 `saveScanResult` / `savePreviewResult` / `saveOpResult` 回写。
   后台 agent 只做确定性执行、不做判断；保护规则在脚本内强制、回写时服务端再校验。
   任务状态存 `ops` 表，界面轮询展示；pending 超过 15 分钟自动标记失败，避免界面无限转圈。

### 扫描范围

`~/workspace`、`~/.cache`、`~/.bun/install/cache`、`~/.npm`（存在才扫）。
只用 `lstat`，永不跟随符号链接。受保护子树在分类前整棵剪掉、永不返回。

### 三档分类

- 🟢 **无风险**（可直接勾选）：可重建缓存（`__pycache__`、`.pytest_cache` 等缓存目录、
  `~/.cache` 各子目录、pip/npm/bun 下载缓存）、临时文件（`*.tmp`/`*.pyc`/`.DS_Store` 等）、
  文件历史版本快照（`file-versions`）、空间审计截图与历史构建产物、AI 生成记录文件。
  目录按聚合单元计（一整个缓存目录 = 一行，带文件数），不逐个列小文件。
- 🟡 **谨慎**（必须先逐个预览，预览后才解锁勾选，服务端强制）：
  AI 生成图片/视频、头像素材、媒体库素材、未被引用的项目素材、旧安装包
  （`.AppImage`/`.apk`/`.ipa`/`.exe`/`.dmg` 等）、较大的压缩包、
  `node_modules`/`.venv`/解压程序目录（聚合单元）、日志、旧回收站遗留、大媒体文件。
- 🔴 **大文件 Top 40**：未受保护、不在聚合单元内的最大独立文件。
  只展示、不默认勾选；预览确认后才可勾选。与绿/黄档重叠的部分不重复计数：
  可清理总量 = 绿 + 黄的唯一字节数。
- **重复副本**（独立区块）：1MB 以上独立文件（已取消 100MB 上限）先按大小分组、同大小再做首尾预哈希与 SHA-256
  （上限：哈希 400 个文件 / 3GB、展示 50 组、每组 20 份）。
  每组推荐保留一份（优先有人类可读名字、路径浅的），其余副本可勾选进回收站；
  重复可省字节不计入黄档总量，避免双算。受保护文件与聚合单元内部文件不参与查重。
- 每档最多列最大的 800 项，超出时界面显示截断说明。

### 硬保护（永不出现、永不移动）

- 记忆与身份：`~/MEMORY.md`、`~/USER.md` 等（不在扫描根内）、`~/memory`、`workspace/memory`、
  `profile-images`、目标档案 `goals/*/GOAL.md` 与 `goals/*/files/**`、
  重点项目（`example-project`）根目录 `.md` 档案及其被引用的 `assets` 素材。
- 系统与配置：`.git`、`.ssh`、`.config`、`config` 目录（ts-spaces 内除外）、
  `.hatch-browser`、`agents/`、`system/`、`cron.d`、`scheduler`、`proactivity`、
  `custom-skills`、`custom-connectors`、空间自身目录、回收站自身目录。
- 凭据文件模式：`.env*`、`*.pem`/`*.key`/`*.p12` 等、`id_rsa*`、
  `session.json`/`owner.json`/`auth.json` 及文件名含 secret/credential/password/token 等。
- **被引用文件保护**：解析 `~/MEMORY.md`、`~/USER.md`、`~/memory/**/*.md`、
  重点项目档案、`goals/*/GOAL.md` 中提到的路径——精确文件提及保护该文件；
  足够具体的目录提及（workspace 下 ≥3 段）保护整棵子树；
  项目 `assets` 素材只要文件名在档案里出现即受保护。
  含受保护内容的聚合目录不会被整目录列为可清理。

移动前服务端与脚本都会再校验一遍保护清单与路径存在性，被拒绝的项如实回报、不绕过。

### 预览

文本看头部 20KB；图片直接显示（约 12MB 上限）；视频/音频存入 blob 播放
（超过约 80MB 显示路径与大小说明，同样算已预览可勾选）；目录列出按大小排序的前 50 个条目；其他类型只显示路径与大小。
预览会给扫描项打 `previewed_at` 标记——🟡/🔴 项没预览过，服务端拒绝移入回收站
（重复副本除外，其内容与保留份哈希一致）。

### 回收站机制

- 清理 = 移动到 `~/.local/share/kong-jian-qing-li/trash/<时间戳>/`（跨设备时复制+删除兜底），
  原路径、档位、类别、大小记入 `trash_items` 表；扫描列表同步移除已移动项。
  注意：移入回收站**不释放空间**，只是换了位置——界面明确区分「回收站待释放」与「累计已释放」。
- **恢复**：移回原路径；原位置已被占用则报错、不覆盖。
- **彻底删除**：独立动作 + 界面二次确认，这一步才真正释放空间；
  释放字节累计进「累计已释放」。不可恢复。
- 回收站条目显示存放天数，超过 30 天标黄并支持一键勾选（仍需走彻底删除确认）。
- 全部动作写入 `cleanup_log` 审计日志（移入/恢复/彻底删除，含名称、路径、大小、时间）。

### 趋势

每次扫描存一条快照（`scan_runs`）：扫描总占用、可清理量、占用最大的 30 个目录。
界面展示最近 12 次柱状趋势、与上次的增减、增长最快的目录；
不足 2 次快照时显示「数据积累中」，不编造历史。

## 数据表（schema.ts / drizzle）

| 表 | 用途 |
|---|---|
| `scan_runs` | 每次扫描的汇总：三档字节/计数、总占用、Top 目录 JSON、重复浪费、模式（direct/agent） |
| `scan_items` | 最新一次扫描的条目（每次扫描整表替换）：路径、档位、类别、原因、大小、重复组键、预览标记 |
| `trash_items` | 回收站条目：原路径、回收站路径、状态（in_trash/restored/purged）、时间 |
| `cleanup_log` | 审计日志：动作、名称、路径、大小、详情、时间 |
| `ops` | 后台 agent 任务：类型、状态、请求/结果 JSON、时间 |
| `settings` | 键值设置（三条提醒线 `thresholdBytes`/`growthThresholdBytes`/`dirThresholdBytes`） |

无种子数据：所有表从空开始，提醒线未设置时用代码默认值（500MB/+100MB/1GB）。

## Actions 一览（actions.ts）

| Action | 作用 |
|---|---|
| `getState` | 最新扫描、占用提醒、趋势、回收站、清理账本、后台任务、三条提醒线与累计释放 |
| `getOps` | 轻量轮询最近 8 条后台任务状态，供界面原地更新进度 |
| `scan` | 只读扫描（直连或转后台），存快照 |
| `previewItem` / `previewTrashItem` | 预览扫描项/回收站项；前者解锁勾选 |
| `moveToTrash` | 勾选项移入回收站（未预览的黄/红项拒绝） |
| `restoreTrash` | 回收站项恢复原位 |
| `purgeTrash` | 彻底删除回收站项（真正释放空间） |
| `setThreshold` | 设置三条提醒线（MB） |
| `scheduledScanCheck` | 每周定时任务入口：只读扫描 + 是否提醒 |
| `saveScanResult` / `savePreviewResult` / `saveOpResult` | 后台 agent 回写结果（内部用） |

## 验收清单

- [ ] 首次打开自动只读扫描，绿/黄/红三档与可清理总量显示正常；扫描不删任何文件。
- [ ] 记忆、项目档案、目标文件、凭据类文件、空间自身目录不出现在任何可清理列表里。
- [ ] 🟡/🔴 项未预览时勾选被锁；逐个预览（图/视频/文本/目录各试一种）后解锁。
- [ ] 勾选绿档项移入回收站：原位置消失、回收站出现该项、扫描列表同步移除、日志有记录。
- [ ] 从回收站恢复：文件回到原路径；原位置被占用时报错不覆盖。
- [ ] 彻底删除需二次确认；删除后「累计已释放」增加、回收站占用减少。
- [ ] 重复文件区块：同内容多份只推荐保留一份，其余可勾选；可省字节不与黄档双算。
- [ ] 趋势区：扫两次后出现柱状图与增减；只有一次时显示「数据积累中」。
- [ ] 三条提醒线可改并保存；超线/暴涨在页面上方显著提醒并标扫描时间与新旧；`scheduledScanCheck` 任一提醒触发返回 `shouldRemind: true`，且不删任何文件。
- [ ] 大文件榜：排名/所在文件夹/大小/占比正确，先看过才能勾选，勾好走回收站确认。
- [ ] 清理账本：真省下/回收站里/已恢复三类汇总与每条状态正确。
- [ ] 手机宽度下列表、勾选、底部操作不横向溢出；深/浅色都可读。
- [ ] 直连不可见工作区时，后台 agent 路径能完成扫描/预览/移动并回写，界面有进度与失败提示。

## 隐私说明

本包导出时已清理：无真实文件路径清单、无扫描历史与清理记录、无凭据、
无数据库与缓存文件、种子数据为空。原作者的个人项目目录名已替换为
`example-project` / `example-tool` 占位（见重建步骤第 3 条）。
空间运行后产生的数据（扫描快照、回收站记录、日志）只存在使用者自己的
空间数据库与 `~/.local/share/kong-jian-qing-li/trash/` 里。

## 2026-12-25 更新（安全与体验大修）

这一版经过全代码审计和真实使用反馈修复，重点变化：

- **硬保护扩围**：空间构建目录（`.space-build*`）、`archive/` 存档区、`your_files/keep|archive` 钉住的交付物、身份与记忆文件、数据库文件等整类保护，扫描/预览/移动/恢复四条路径一致拦截；符号链接与 `..` 路径绕不过保护，聚合目录里藏着凭据/密钥时整包不列为可清理。
- **数字不再骗人**：重复文件可省空间不重复计数，扫描截断会明说，黄色类总数与顶部对齐，完成提示报真实项数和大小。
- **预览真能用**：预览自动转后台读取真实文件（不再误报「文件已不存在」），大图/大视频也能预览后勾选；点预览不闪回页面开头，展开与滚动位置在刷新后恢复。
- **防误操作**：预览失败不解锁谨慎/大文件档，恢复不覆盖已有文件，防重复点击与并发重放，跨设备移动失败自动回滚。
- **界面**：深/浅色主题、风险筛选、回收站搜索排序、撤销提示、键盘快捷键、长列表分页不卡。

## 常见问题

**扫描会不会删我东西？** 不会。扫描只读，移动和删除都必须你勾选确认，且先进回收站。

**回收站里的东西占地方吗？** 占，但可恢复；确认不要了再彻底删除（二次确认、列全路径）。

**为什么有些大目录没出现在可清理列表？** 里面含受保护内容（凭据、档案、数据库等）时整包不列，页面会说明，避免一锅端带走重要文件。

**想长期保留某个交付物？** 放进 `your_files/keep/` 或 `your_files/archive/`，自动硬保护。

---

## 支持这个项目

这个空间是日常真在用、持续维护的工具。如果它帮你省下了折腾时间，欢迎点个 **Star ⭐** 让更多 Muse 用户看到——对你有用，就点个星，这是最直接的支持。

如果你愿意请作者喝杯咖啡，也可以通过 [爱发电 · Louis大魔王](https://afdian.com/a/louisdamowang) 自愿打赏。收到的支持会用于测试设备、服务器等投入，帮助项目更快、更持续地更新迭代。

> **说明**：打赏纯属自愿感谢，**不包含**专属技术支持、优先排期或定制开发承诺；全部功能免费开源，不打赏也完全不影响使用。遇到问题欢迎去 [Issues](https://github.com/louissslx/muse-two-spaces/issues) 反馈，请勿贴出任何令牌、密码或个人凭据。
