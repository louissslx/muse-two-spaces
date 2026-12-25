# 数据说明（通用版）

## 数据来源与执行路径
- **只读扫描**：遍历 `~/workspace`、`~/.cache`、`~/.bun/install/cache`、`~/.npm`（存在才扫），仅用 `lstat`、绝不跟随符号链接。受保护子树在分类前直接剪枝。
- **双引擎一致**：宿主机可见工作区时走 `server/src/privileged.ts` 直连；受限沙箱时派后台任务运行 `tools/cleanup_tool.py`（Python 3 零第三方依赖），结果经 token 校验回写并由服务端二次核验。

## 分类与安全底线
- 🟢 **无风险**：可重建缓存目录（`__pycache__`、`.pytest_cache`、`~/.cache` 已知可重建子目录、npm/bun 下载缓存等）、临时文件、历史构建产物与审计截图。
- 🟡 **谨慎**（必须先预览解锁）：AI 生成素材、媒体库、未被引用的项目素材、旧安装包、`node_modules`/`.venv` 等聚合目录、日志。
- 🔴 **大文件 Top 40**：未受保护且不在聚合目录内的最大独立文件，预览后才可勾选。
- **重复副本**：1MB 以上独立文件先按大小分组，再做首尾预哈希与 SHA-256；每组强制保留一份（优先 `your_files/`、延后 `feed/`），服务端与前端双重拦截全删。
- **硬保护**：记忆与身份文件（`MEMORY.md`/`USER.md`/`IDENTITY.md`/`SOUL.md`/`AGENTS.md`/`GOAL.md`/`space.json`）、`workspace/memory`、`archive/`、`your_files/keep` 与 `your_files/archive`、重点项目档案与被引用素材、`.git`/`.ssh`/凭据类文件、数据库文件（`.db`/`.sqlite*`）、系统与空间自身目录及 `.space-build*`。
- **回收站与恢复**：移入 `~/.local/share/kong-jian-qing-li/trash/<时间戳>/`（跨设备拷贝校验后原子落盘，失败回滚）；恢复使用原子排他方式，绝不覆盖已有文件；彻底删除需二次确认并严格校验为回收站二级子项。

## 持久化与隐私
- 所有扫描快照、回收站记录、清理账本与提醒线设置均保存在空间本地数据库（`scan_runs`、`scan_items`、`trash_items`、`cleanup_log`、`ops`、`settings`），不上传任何外部服务。
- 本仓库不含任何真实文件路径、扫描历史、清理记录或个人项目数据。
