#!/usr/bin/env python3
"""Deterministic filesystem tool for the 空间清理 space.

The user's agent runs this script verbatim and relays the JSON output back
through the space's save actions. All classification and protection rules
live here (mirrored in server/src/privileged.ts for the direct path); the
agent makes no judgement calls.

Safety model (2026-12-25 hardening round):
- Paths are normalized and must match their normalized form exactly;
  `..`, sibling-prefix tricks and symlinks (the item itself or any
  intermediate directory under HOME) are rejected at operation time.
- `.space-build*` build directories, space roots, the workspace root and
  the trash root are hard-protected. Inside a space only explicitly
  cleanable subdirectories (node_modules / audits / caches) may be listed.
- Aggregate directories are deep-checked before listing/moving: if they
  contain credential-like files, .git, cookies, wallets, referenced files
  etc., the whole directory is never offered as one unit.
- Restore re-checks the destination and never overwrites (exclusive
  create); cross-device moves copy to a temp location, verify, then land
  atomically, rolling back on failure so no half copies remain.
- Preview reports ok=False on failure; only successful previews unlock
  yellow/red selection (enforced again server-side).
- Pinning convention (2026-12-25): workspace/archive/ and
  your_files/keep|archive/ are hard-protected whole subtrees — the user
  pins deliverables by moving them there; duplicate keeper prefers
  your_files/ and demotes feed/.

Commands:
  scan    --out FILE
  preview --request REQ.json --out META.json --media-out FILE
  move    --request REQ.json --out FILE   (REQ: {"items":[{"path","kind"}]})
  restore --request REQ.json --out FILE   (REQ: {"items":[{"trashPath","originalPath"}]})
  purge   --request REQ.json --out FILE   (REQ: {"items":[{"trashPath"}]})
"""
import argparse
import concurrent.futures
import hashlib
import json
import os
import random
import re
import shutil
import stat as stat_mod
import string
import time

HOME = os.path.expanduser("~")
WS = os.path.join(HOME, "workspace")
TRASH_ROOT = os.path.join(HOME, ".local", "share", "kong-jian-qing-li", "trash")
OWN_SPACE = os.path.join(WS, "ts-spaces", "kong-jian-qing-li")
CACHE_ROOT = os.path.join(HOME, ".cache")
BUN_CACHE = os.path.join(HOME, ".bun", "install", "cache")
NPM_ROOT = os.path.join(HOME, ".npm")
SCAN_ROOTS = [WS, CACHE_ROOT, BUN_CACHE, NPM_ROOT]
MAX_DEPTH = 28

PROTECTED_DIRS = [
    os.path.join(HOME, "memory"),
    os.path.join(HOME, ".ssh"),
    os.path.join(HOME, ".gnupg"),
    os.path.join(HOME, ".aws"),
    os.path.join(HOME, "config"),
    os.path.join(HOME, ".config"),
    os.path.join(WS, "memory"),
    os.path.join(WS, "profile-images"),
    os.path.join(WS, ".hatch-browser"),
    os.path.join(WS, ".content-migrations"),
    os.path.join(WS, "agents"),
    os.path.join(WS, "system"),
    os.path.join(WS, "cron.d"),
    os.path.join(WS, "scheduler"),
    os.path.join(WS, "proactivity"),
    os.path.join(WS, "custom-skills"),
    os.path.join(WS, "custom-connectors"),
    os.path.join(WS, "onboarding_tour"),
    # User archive + system-managed data (space app data/previews, device
    # screen snaps, cron definitions, self-improvement state): never
    # listed, never movable, restore into them refused.
    os.path.join(WS, "archive"),
    os.path.join(WS, "space_data"),
    os.path.join(WS, "spaces"),
    os.path.join(WS, "system-cron.d"),
    os.path.join(WS, "self_improvement"),
    os.path.join(WS, "nodes"),
    os.path.join(WS, "side-chats"),
    os.path.join(WS, "peer-connections"),
    os.path.join(WS, ".cleanup-trash"),
    OWN_SPACE,
    TRASH_ROOT,
]
# Pinned deliverables: anything under your_files/keep/ or
# your_files/archive/ (subdirectory name matched case-insensitively) is
# hard-protected. The user unpins by moving the file out themselves.
PINNED_ROOTS = [
    os.path.join(WS, "your_files", "keep"),
    os.path.join(WS, "your_files", "archive"),
]


def is_pinned(abs_path):
    rel_segs = os.path.relpath(abs_path, WS).split(os.sep)
    if len(rel_segs) < 2 or rel_segs[0] != "your_files":
        return False
    return rel_segs[1].lower() in ("keep", "archive")
# Roots that must never be moved/previewed as a unit themselves.
BLOCKED_ROOTS = {
    HOME, WS, CACHE_ROOT, BUN_CACHE, NPM_ROOT, TRASH_ROOT, OWN_SPACE,
    os.path.join(WS, "ts-spaces"),
    os.path.join(WS, "space-versions"),
    os.path.join(HOME, ".bun"),
    os.path.join(HOME, ".bun", "install"),
    os.path.join(HOME, ".local"),
    os.path.join(HOME, ".local", "share"),
    os.path.join(HOME, ".local", "share", "kong-jian-qing-li"),
}
PROTECTED_SEGMENTS = {".git", ".ssh", ".config", ".gnupg", ".aws", ".docker", "dist-cvm"}
SPACE_BUILD_SEG = re.compile(r"^\.space-build($|-)", re.IGNORECASE)
# Inside ts-spaces/<slug>/ only these subdirectories may ever be listed.
SPACE_ALLOWED_UNITS = {
    "node_modules", "audits", "__pycache__", ".pytest_cache", ".mypy_cache",
    ".ruff_cache", ".turbo", ".parcel-cache", "coverage",
}
CREDENTIAL_NAME = re.compile(
    r"^(session|owner|auth|credentials?|secrets?|tokens?)\.json$|^\.env(\..*)?$"
    r"|^\.npmrc$|^\.netrc$|^\.git-credentials$|\.(pem|key|p12|pfx|keystore|kdbx|keytab)$"
    r"|^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$|secret|credential|passwd|password"
    r"|api[-_]?key|apikey|access[-_]?token|auth[-_]?token|client[-_]?secret"
    r"|private[-_]?key|^cookies(\.(txt|json|sqlite))?$|^Cookies$|wallet|mnemonic"
    r"|\.(db|sqlite|sqlite3)(-wal|-shm)?$|^(memory|user|identity|soul|agents|goal)\.md$|^space\.json$",
    re.IGNORECASE,
)
# Deep-check set for aggregate directories: files that plausibly hold real
# secrets. Docs/examples inside packages must not block a whole
# node_modules, so .md/.example/.sample/.template are exempt here.
DEEP_EXEMPT = re.compile(r"\.(md|example|sample|template|d\.ts|map)$", re.IGNORECASE)
DEEP_CREDENTIAL = re.compile(
    r"^\.env(\.(?!example|sample|template).*)?$"
    r"|^(session|owner|auth|credentials?|secrets?|tokens?)\.json$"
    r"|\.(pem|key|p12|pfx|keystore|kdbx)$"
    r"|^id_(rsa|ed25519|ecdsa|dsa)$|^\.netrc$|^\.git-credentials$"
    r"|api[-_]?key|apikey|access[-_]?token|client[-_]?secret|private[-_]?key"
    r"|^cookies(\.(txt|json|sqlite))?$|^Cookies$|wallet.*\.(json|dat|txt)$"
    r"|mnemonic.*\.(txt|json)$",
    re.IGNORECASE,
)


def display_path(abs_path):
    if abs_path == HOME:
        return "~"
    if abs_path.startswith(HOME + os.sep):
        return "~" + abs_path[len(HOME):]
    return abs_path


def is_under(abs_path, root):
    return abs_path == root or abs_path.startswith(root + os.sep)


def is_strictly_under(abs_path, root):
    return abs_path.startswith(root + os.sep)


def normalize(p):
    """Absolute, normalized path; rejects NUL and empty input."""
    if not p or "\x00" in p:
        raise ValueError("路径不合法")
    return os.path.normpath(os.path.abspath(p))


def symlink_in_chain(abs_path):
    """True if abs_path or any intermediate component under HOME is a link."""
    if not is_under(abs_path, HOME):
        return True
    rel = os.path.relpath(abs_path, HOME)
    cur = HOME
    if os.path.islink(cur):
        return True
    if rel == ".":
        return False
    for seg in rel.split(os.sep):
        cur = os.path.join(cur, seg)
        if os.path.islink(cur):
            return True
    return False


def actual_size(st):
    """On-disk occupancy estimate (blocks), falling back to logical size."""
    blocks = getattr(st, "st_blocks", 0) or 0
    if blocks > 0:
        return blocks * 512
    return st.st_size


def read_text_safe(p, limit=None):
    try:
        with open(p, encoding="utf-8", errors="ignore") as f:
            return f.read(limit) if limit else f.read()
    except OSError:
        return ""


def collect_referenced():
    files, dirs, asset_names, docs = set(), [], set(), []
    docs.append(read_text_safe(os.path.join(HOME, "MEMORY.md")))
    docs.append(read_text_safe(os.path.join(HOME, "USER.md")))
    docs.append(read_text_safe(os.path.join(HOME, "AGENTS.md")))

    def walk_docs(directory, depth):
        if depth > 3:
            return
        try:
            entries = list(os.scandir(directory))
        except OSError:
            return
        for e in entries:
            if e.is_dir(follow_symlinks=False):
                walk_docs(e.path, depth + 1)
            elif e.name.endswith(".md"):
                docs.append(read_text_safe(e.path))

    walk_docs(os.path.join(HOME, "memory"), 0)
    walk_docs(os.path.join(WS, "memory"), 0)
    # Workspace-root markdown + AGENTS.md / DATA-PLAN.md in spaces and goals:
    # paths mentioned in project docs/code config stay protected.
    try:
        for e in os.scandir(WS):
            if e.is_file(follow_symlinks=False) and e.name.endswith(".md"):
                docs.append(read_text_safe(e.path))
    except OSError:
        pass
    for base in ("ts-spaces", "goals"):
        try:
            for e in os.scandir(os.path.join(WS, base)):
                if e.is_dir(follow_symlinks=False):
                    for doc_name in ("AGENTS.md", "DATA-PLAN.md", "GOAL.md"):
                        docs.append(read_text_safe(os.path.join(e.path, doc_name)))
        except OSError:
            pass
    star_dir = os.path.join(WS, "example-project")
    try:
        for e in os.scandir(star_dir):
            if e.is_file(follow_symlinks=False) and e.name.endswith(".md"):
                docs.append(read_text_safe(e.path))
    except OSError:
        pass
    all_text = "\n".join(docs)
    for m in re.finditer(r"(?:~/|/home/[^/\s\"'`]+/)?(workspace/[^\s\"'`，。、；：（()）】」<>]+)", all_text):
        raw = re.sub(r"[.,;:]+$", "", m.group(1))
        if not raw:
            continue
        abs_path = os.path.join(HOME, raw)
        segs = [s for s in raw.split("/") if s]
        if raw.endswith("/") or not os.path.splitext(raw)[1]:
            if len(segs) >= 4:
                dirs.append(abs_path.rstrip("/"))
        else:
            files.add(abs_path)
    # Home-relative mentions outside workspace, e.g. ~/.cache/foo/bar.png
    for m in re.finditer(r"~/(\.[^\s\"'`，。、；：（()）】」<>]+)", all_text):
        raw = re.sub(r"[.,;:]+$", "", m.group(1))
        if raw and os.path.splitext(raw)[1]:
            files.add(os.path.join(HOME, raw))
    try:
        for e in os.scandir(os.path.join(star_dir, "assets")):
            if e.is_file(follow_symlinks=False) and e.name in all_text:
                asset_names.add(e.name)
    except OSError:
        pass
    return files, dirs, asset_names


def make_is_protected(ref):
    ref_files, ref_dirs, asset_names = ref

    def is_protected(abs_path):
        abs_path = normalize(abs_path)
        if abs_path in BLOCKED_ROOTS:
            return True
        for d in PROTECTED_DIRS:
            if is_under(abs_path, d):
                return True
        segs = abs_path.split(os.sep)
        for seg in segs:
            if seg in PROTECTED_SEGMENTS or SPACE_BUILD_SEG.match(seg):
                return True
        if is_pinned(abs_path):
            return True
        rel = os.path.relpath(abs_path, WS)
        rel_segs = rel.split(os.sep) if not rel.startswith("..") else []
        if rel_segs and rel_segs[0] == "ts-spaces" and len(rel_segs) >= 2:
            # A space root is never a unit; inside a space only explicitly
            # cleanable subdirectories (and their contents) may be listed.
            if len(rel_segs) == 2:
                return True
            rest = rel_segs[2:]
            if not any(seg in SPACE_ALLOWED_UNITS for seg in rest):
                return True
        if rel_segs and rel_segs[0] == "space-versions" and len(rel_segs) > 2:
            return True  # only the per-space version dir itself is a unit
        if rel_segs and rel_segs[0] == "file-versions" and len(rel_segs) > 2:
            return True
        if rel_segs and rel_segs[0] == "goals" and len(rel_segs) >= 2:
            if len(rel_segs) == 2:
                return True
            if rel_segs[2] in ("files", "hidden_files", "GOAL.md", "references", "briefs", "crons"):
                return True
        if rel_segs and rel_segs[0] == "example-project" and len(rel_segs) == 2 and abs_path.endswith(".md"):
            return True
        if (
            len(rel_segs) == 3
            and rel_segs[0] == "example-project"
            and rel_segs[1] == "assets"
            and os.path.basename(abs_path) in asset_names
        ):
            return True
        if "config" in segs and not is_under(abs_path, os.path.join(WS, "ts-spaces")):
            return True
        if CREDENTIAL_NAME.search(os.path.basename(abs_path)):
            return True
        if abs_path in ref_files:
            return True
        return any(is_under(abs_path, d) for d in ref_dirs)

    return is_protected


def make_contains_protected(ref):
    """Referenced/protected paths strictly inside a directory.

    Includes the pinned/archive roots: an ancestor directory (e.g.
    your_files itself) must never ride along as one whole unit.
    """
    ref_files, ref_dirs, _ = ref
    protected_paths = (
        list(ref_files) + list(ref_dirs) + PINNED_ROOTS
        + [os.path.join(WS, "archive")]
    )

    def contains_protected(abs_path):
        # your_files itself is never a whole unit: it may hold a
        # case-variant pinned folder (Keep/Archive) the exact roots miss.
        if abs_path == os.path.join(WS, "your_files"):
            return True
        prefix = abs_path + os.sep
        return any(p.startswith(prefix) for p in protected_paths)

    return contains_protected


def _link_target_protected(link_path):
    """A symlink inside an aggregate is only dangerous if it points into a
    protected area; ordinary package links (.bin, venv python) are fine —
    moving the aggregate moves the link itself, never the target."""
    try:
        target = os.readlink(link_path)
    except OSError:
        return True
    if not os.path.isabs(target):
        target = os.path.normpath(os.path.join(os.path.dirname(link_path), target))
    if not is_under(target, HOME):
        return False
    if any(is_under(target, d) for d in PROTECTED_DIRS):
        return True
    if is_pinned(target):
        return True
    segs = target.split(os.sep)
    if any(seg in PROTECTED_SEGMENTS for seg in segs):
        return True
    if any(SPACE_BUILD_SEG.match(seg) for seg in segs) and "space-versions" not in segs:
        return True
    return bool(CREDENTIAL_NAME.search(os.path.basename(target)))


def deep_check(directory, strict_config):
    """Walk an aggregate directory once: size/count + protected-inside flag.

    Returns (actual_bytes, file_count, protected_reason_or_None, truncated).
    A directory containing credential-like files, .git, cookies, wallets or
    similar must never be moved/listed as one whole unit.
    """
    in_space_versions = "space-versions" in directory.split(os.sep)
    size = count = entries_seen = 0
    protected_reason = None
    truncated = False
    stack = [(directory, 0)]
    while stack:
        current, depth = stack.pop()
        if depth > MAX_DEPTH:
            truncated = True
            continue
        try:
            entries = list(os.scandir(current))
        except OSError:
            continue
        for e in entries:
            entries_seen += 1
            if entries_seen > 200000:
                truncated = True
                stack = []
                break
            name = e.name
            if e.is_symlink():
                count += 1
                if protected_reason is None and _link_target_protected(e.path):
                    protected_reason = f"里面有指向受保护区的符号链接（{name}）"
                continue
            if e.is_dir(follow_symlinks=False):
                if name in PROTECTED_SEGMENTS or (
                    SPACE_BUILD_SEG.match(name) and not in_space_versions
                ):
                    if protected_reason is None:
                        protected_reason = f"里面有受保护目录（{name}）"
                    continue
                if strict_config and name == "config" and protected_reason is None:
                    protected_reason = "里面有 config 配置目录"
                stack.append((e.path, depth + 1))
            elif e.is_file(follow_symlinks=False):
                try:
                    st = e.stat(follow_symlinks=False)
                except OSError:
                    continue
                size += actual_size(st)
                count += 1
                if protected_reason is None and not DEEP_EXEMPT.search(name):
                    if DEEP_CREDENTIAL.search(name):
                        protected_reason = f"里面有疑似凭证文件（{name}）"
                    elif name == ".npmrc":
                        if re.search(r"_authToken|_password", read_text_safe(e.path, 65536)):
                            protected_reason = "里面有带令牌的 .npmrc"
                    elif strict_config and re.match(r"^config\.(json|ya?ml|toml|ini)$", name, re.I):
                        protected_reason = f"里面有配置文件（{name}）"
            else:
                if protected_reason is None:
                    protected_reason = f"里面有特殊文件（{name}）"
    if truncated and protected_reason is None:
        protected_reason = "目录太大，无法确认里面没有受保护文件"
    return size, count, protected_reason, truncated


GREEN_CACHE_DIRS = {
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
    ".turbo", ".parcel-cache", ".eslintcache", "coverage",
}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".heic", ".svg"}
VIDEO_EXT = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac"}
INSTALLER_EXT = {".appimage", ".apk", ".ipa", ".exe", ".dmg", ".msi", ".deb", ".rpm"}
ARCHIVE_EXT = {".zip", ".7z", ".rar", ".tar", ".gz", ".tgz", ".xz", ".bz2"}
TEMP_EXT = {".tmp", ".temp", ".pyc", ".pyo", ".swp", ".part", ".crdownload"}
# ~/.cache direct children: only known rebuildable caches are green;
# session/cookie/settings-like or unknown ones need a look first.
SAFE_CACHE_CHILDREN = {
    "pip", "uv", "yarn", "pnpm", "hatch-thumbnails", "matplotlib",
    "fontconfig", "mesa_shader_cache", "thumbnails", "node-gyp",
    "typescript", "babel", "eslint", "prettier", "swc", "turbo",
    "parcel", "webpack", "vite", "deno", "go-build", "cargo",
    "gstreamer-1.0", "imsettings", "ibus", "tracker3",
}
SENSITIVE_CACHE_CHILD = re.compile(
    r"cookie|session|auth|keyring|gnupg|credential|token|dconf|urlcache|"
    r"webkit|mozilla|chromium|chrome|share-snapshots|keychain",
    re.IGNORECASE,
)
PROJECT_MARKERS = ("package.json", "pyproject.toml", "Cargo.toml", "go.mod",
                   "pom.xml", "build.gradle", "setup.py", "composer.json")


def ext_of(name):
    lower = name.lower()
    if lower.endswith(".tar.gz"):
        return ".tar.gz"
    return os.path.splitext(lower)[1]


def has_project_marker(directory):
    for m in PROJECT_MARKERS:
        p = os.path.join(directory, m)
        if not os.path.islink(p) and os.path.isfile(p):
            return True
    return False


def dir_rule(abs_path, name):
    rel_segs = os.path.relpath(abs_path, WS).split(os.sep)
    parent = os.path.dirname(abs_path)
    if parent == CACHE_ROOT:
        if SENSITIVE_CACHE_CHILD.search(name):
            return ("yellow", "程序缓存（含设置/会话）",
                    "这个缓存里可能有登录会话或程序设置，先看一眼再决定，删了可能要重新登录")
        if name in SAFE_CACHE_CHILDREN:
            return ("green", "缓存", "可重建的缓存，删掉后程序会自动重新生成")
        return ("yellow", "程序缓存", "不确定里面有没有要留的设置，先看一眼再决定")
    if parent == NPM_ROOT:
        if name == "_cacache":
            return ("green", "缓存", "npm 下载缓存，删掉后会自动重新下载")
        if name == "_npx":
            return ("yellow", "npx 缓存", "npx 临时装的工具包，删了下次用会重新下载")
        if name == "_logs":
            return ("yellow", "日志", "npm 运行日志，删掉不影响使用")
        return ("yellow", "npm 数据", "npm 的数据目录，先看一眼再决定")
    if parent == BUN_CACHE:
        return ("green", "缓存", "bun 下载缓存，删掉后会自动重新下载")
    if name in GREEN_CACHE_DIRS or name == ".cache":
        return ("green", "缓存", "可重建的缓存，删掉后程序会自动重新生成")
    if rel_segs[0] == "file-versions" and len(rel_segs) == 2:
        return ("green", "历史版本", "文件的历史版本快照，不影响当前文件")
    if rel_segs[0] == "space-versions" and len(rel_segs) == 2:
        return ("yellow", "空间历史版本",
                "这个空间的历史版本快照，删了就回不到旧版；先看一眼确认不用回滚再勾")
    if rel_segs[0] == "ts-spaces" and len(rel_segs) == 3 and name == "audits":
        return ("green", "审计截图", "空间构建审计的截图记录")
    if name == "node_modules":
        in_use = rel_segs[0] == "ts-spaces" or has_project_marker(parent)
        if in_use:
            return ("yellow", "依赖包（在用）",
                    "这个项目正在用的依赖包，删了项目就跑不起来，要重装才能恢复；不计入能清总量")
        return ("yellow", "依赖包",
                "Node 依赖包，可重新安装恢复；删除后该项目暂时跑不起来")
    if name in (".venv", "venv"):
        return ("yellow", "Python 虚拟环境",
                "Python 虚拟环境，可重新创建恢复；删除后该项目暂时跑不起来")
    if name == "squashfs-root":
        return ("yellow", "解压的程序目录", "AppImage 解压出的程序目录，可从安装包重新解压")
    if name in (".next", ".nuxt", ".svelte-kit"):
        return ("yellow", "构建产物", "前端构建产物，删了下次运行要重新构建")
    if name in ("dist", "build", "out", "target") and has_project_marker(parent):
        return ("yellow", "构建产物", "项目构建产物，可重新构建生成；确认不是要发布的成品再删")
    if name in ("logs", ".logs"):
        return ("yellow", "日志", "运行日志，删掉不影响程序，但排查问题时没得看")
    if name in (".Trash", "Trash"):
        return ("yellow", "回收站遗留", "旧回收站里遗留的内容")
    return None


def file_rule(abs_path, name, size):
    rel_segs = os.path.relpath(abs_path, WS).split(os.sep)
    top = rel_segs[0] if rel_segs else ""
    ext = ext_of(name)
    if ext in TEMP_EXT or name in (".DS_Store", "Thumbs.db") or name.endswith("~"):
        return ("green", "临时文件", "临时文件，删掉无影响")
    if ext in (".bak", ".orig", ".old") or name.endswith(".bak"):
        return ("yellow", "备份文件", "备份/旧版本文件，确认现行文件没问题再删")
    if top == "imagine_media" and ext == ".json":
        return ("green", "生成记录", "AI 生成的记录文件，不影响图片本身")
    if ext == ".log" or re.search(r"\.log\.\d+$", name.lower()):
        return ("yellow", "日志", "运行日志，删掉不影响程序，但排查问题时没得看")
    if ext in INSTALLER_EXT:
        return ("yellow", "安装包", "安装包，确认已装好或不再需要再删")
    if ext in ARCHIVE_EXT and size >= 10 * 1024 * 1024:
        return ("yellow", "压缩包", "较大的压缩包，确认里面内容已解压或不再需要")
    is_media = ext in IMAGE_EXT or ext in VIDEO_EXT or ext in AUDIO_EXT
    if top == "imagine_media" and (is_media or ext == ".b64"):
        return ("yellow", "AI 生成素材", "AI 生成的图片/视频，删了就没了，先预览确认")
    if top == "avatars" and (is_media or ext == ".b64"):
        return ("yellow", "头像素材", "头像生成素材，当前在用的别删，先预览确认")
    if (top == "user" and len(rel_segs) > 1 and rel_segs[1] == "files") or (
        top == "feed" and len(rel_segs) > 1 and rel_segs[1] == "media"
    ):
        if is_media:
            return ("yellow", "媒体库素材", "媒体库里的素材，先预览确认还要不要")
    if top == "example-project" and len(rel_segs) > 1 and rel_segs[1] == "assets" and is_media:
        return ("yellow", "项目素材（未被引用）",
                "项目素材，未被记忆或项目档案引用；被引用的已自动保护")
    if top == "your_files" and is_media:
        return ("yellow", "你的文件", "你文件区里的媒体，先预览确认")
    if top == "example-tool" and len(rel_segs) > 1 and rel_segs[1] == "test-output":
        return ("yellow", "测试输出", "工具测试时产生的输出文件")
    if top in ("voice", "voices") and is_media:
        return ("yellow", "语音素材", "语音素材，先预览确认")
    if is_media and size >= 5 * 1024 * 1024:
        return ("yellow", "大媒体文件", "较大的媒体文件，先预览确认")
    return None


MAX_ITEMS_PER_TIER = 800
INUSE_CATEGORY = "依赖包（在用）"


def keeper_score(display, name):
    """Keeper preference: your_files/ copy wins, feed/ copies demoted.

    Depth and machine-generated names break ties inside the same tier.
    Mirrored in server/src/privileged.ts, server/src/actions.ts and
    client/src/lib.ts.
    """
    score = len(display.split("/"))
    if re.search(r"/workspace/your_files/", display):
        score -= 100
    elif re.search(r"/workspace/feed/", display):
        score += 100
    if re.match(r"^\d{6,}_[0-9a-f]+\.", name, re.I):
        score += 10
    if "data/media/" in display:
        score += 5
    return score


def scan_all():
    ref = collect_referenced()
    is_protected = make_is_protected(ref)
    contains_protected = make_contains_protected(ref)
    items, standalone = [], []
    totals = {"greenBytes": 0, "yellowBytes": 0, "greenCount": 0, "yellowCount": 0}
    inuse_bytes = 0
    skipped_units = {"count": 0, "bytes": 0}
    trend = {"totalBytes": 0}
    top_dir_map = {}
    notes = []

    def attribute(abs_path, size, is_dir_unit):
        trend["totalBytes"] += size
        if is_under(abs_path, WS):
            segs = [x for x in os.path.relpath(abs_path, WS).split(os.sep) if x]
            if len(segs) >= 2 or (is_dir_unit and len(segs) == 1):
                name = segs[0]
                display = f"~/workspace/{name}"
            else:
                name = "（workspace 根目录文件）"
                display = "~/workspace"
        else:
            root = next((r for r in SCAN_ROOTS if r != WS and is_under(abs_path, r)), None)
            display = display_path(root) if root else display_path(os.path.dirname(abs_path))
            name = display
        entry = top_dir_map.setdefault(display, {"name": name, "displayPath": display, "size": 0})
        entry["size"] += size

    def push(item):
        nonlocal inuse_bytes
        items.append(item)
        if item["category"] == INUSE_CATEGORY:
            inuse_bytes += item["size"]
            totals["yellowCount"] += 1
        elif item["tier"] in ("green", "yellow"):
            totals[item["tier"] + "Bytes"] += item["size"]
            totals[item["tier"] + "Count"] += 1

    def walk(directory, depth):
        if depth > MAX_DEPTH:
            if "深度" not in " ".join(notes):
                notes.append(f"有文件夹嵌套超过 {MAX_DEPTH} 层，更深的没扫")
            return
        try:
            entries = list(os.scandir(directory))
        except OSError:
            return
        for e in entries:
            abs_path = e.path
            if e.is_symlink():
                continue
            if is_protected(abs_path):
                # Protected as a unit, but still descend where explicitly
                # cleanable children may live (space roots, version root,
                # goal roots). This space itself is never entered.
                rel_segs = os.path.relpath(abs_path, WS).split(os.sep)
                descendable = not is_under(abs_path, OWN_SPACE) and (
                    abs_path in (os.path.join(WS, "ts-spaces"),
                                 os.path.join(WS, "space-versions"))
                    or (rel_segs[0] == "ts-spaces" and len(rel_segs) <= 3)
                    or (rel_segs[0] == "goals" and len(rel_segs) == 2)
                )
                if descendable and e.is_dir(follow_symlinks=False):
                    walk(abs_path, depth + 1)
                continue
            if e.is_dir(follow_symlinks=False):
                rule = dir_rule(abs_path, e.name)
                if rule:
                    strict_config = os.path.dirname(abs_path) in (CACHE_ROOT, NPM_ROOT, BUN_CACHE) \
                        or e.name in ("logs", ".logs", ".cache")
                    size, count, protected_reason, _ = deep_check(abs_path, strict_config)
                    attribute(abs_path, size, True)
                    if protected_reason or contains_protected(abs_path):
                        # Never offer the whole unit. Descend only for small
                        # generic units; package/env trees would flood the
                        # list, so they are counted but not listed.
                        if e.name in ("node_modules", ".venv", "venv", "squashfs-root") \
                                or os.path.dirname(abs_path) in (CACHE_ROOT, NPM_ROOT, BUN_CACHE) \
                                or "space-versions" in abs_path.split(os.sep):
                            skipped_units["count"] += 1
                            skipped_units["bytes"] += size
                            continue
                        walk(abs_path, depth + 1)
                        continue
                    try:
                        mtime = int(e.stat(follow_symlinks=False).st_mtime * 1000)
                    except OSError:
                        mtime = 0
                    if size > 0:
                        push({
                            "path": abs_path, "name": e.name,
                            "displayPath": display_path(abs_path), "kind": "dir",
                            "tier": rule[0], "category": rule[1], "reason": rule[2],
                            "size": size, "mtimeMs": mtime, "fileCount": count,
                            "groupKey": None,
                        })
                    continue
                walk(abs_path, depth + 1)
            elif e.is_file(follow_symlinks=False):
                try:
                    st = e.stat(follow_symlinks=False)
                except OSError:
                    continue
                size = actual_size(st)
                attribute(abs_path, size, False)
                standalone.append({
                    "path": abs_path, "name": e.name, "size": size,
                    "logicalSize": st.st_size,
                    "mtimeMs": int(st.st_mtime * 1000),
                })
                rule = file_rule(abs_path, e.name, st.st_size)
                if rule and size > 0:
                    push({
                        "path": abs_path, "name": e.name,
                        "displayPath": display_path(abs_path), "kind": "file",
                        "tier": rule[0], "category": rule[1], "reason": rule[2],
                        "size": size, "mtimeMs": int(st.st_mtime * 1000),
                        "fileCount": 1, "groupKey": None,
                    })
            # special files (fifo/socket/device) are never listed

    for root in SCAN_ROOTS:
        if os.path.isdir(root) and not os.path.islink(root):
            walk(root, 0)

    standalone.sort(key=lambda f: -f["size"])
    red = []
    for f in standalone[:40]:
        red.append({
            "path": f["path"], "name": f["name"],
            "displayPath": display_path(f["path"]), "kind": "file",
            "tier": "red", "category": "大文件",
            "reason": "工作区里最大的文件之一，只展示、不默认勾选；预览确认后再决定",
            "size": f["size"], "mtimeMs": f["mtimeMs"], "fileCount": 1,
            "groupKey": None,
        })

    # Duplicate detection: same logical size -> head/tail 64KB pre-hash ->
    # full SHA-256 only for pre-hash collisions. No upper size limit.
    # Bounded concurrency (4) and caps; truncation is reported, not hidden.
    by_size = {}
    for f in standalone:
        if f["logicalSize"] >= 1024 * 1024:
            by_size.setdefault(f["logicalSize"], []).append(f)

    def pre_hash(p, logical):
        h = hashlib.sha256()
        try:
            with open(p, "rb") as fh:
                h.update(fh.read(65536))
                if logical > 131072:
                    fh.seek(-65536, os.SEEK_END)
                    h.update(fh.read(65536))
        except OSError:
            return None
        return h.hexdigest()

    def full_hash(p):
        h = hashlib.sha256()
        try:
            with open(p, "rb") as fh:
                for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                    h.update(chunk)
        except OSError:
            return None
        return h.hexdigest()

    dup_truncated = False
    candidates = [f for lst in by_size.values() if len(lst) >= 2 for f in lst]
    candidates.sort(key=lambda f: -f["logicalSize"])
    if len(candidates) > 2000:
        dup_truncated = True
        candidates = candidates[:2000]
    pre_groups = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        digests = list(pool.map(lambda f: pre_hash(f["path"], f["logicalSize"]), candidates))
    for f, digest in zip(candidates, digests):
        if digest:
            pre_groups.setdefault(f"{f['logicalSize']}:{digest}", []).append(f)
    finalists = [f for lst in pre_groups.values() if len(lst) >= 2 for f in lst]
    hashed_bytes = 0
    capped = []
    for f in sorted(finalists, key=lambda x: -x["logicalSize"]):
        if len(capped) >= 400 or hashed_bytes + f["logicalSize"] > 8 * 1024 ** 3:
            dup_truncated = True
            continue
        capped.append(f)
        hashed_bytes += f["logicalSize"]
    dup_groups = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        digests = list(pool.map(lambda f: full_hash(f["path"]), capped))
    for f, digest in zip(capped, digests):
        if digest:
            dup_groups.setdefault(f"{f['logicalSize']}:{digest}", []).append(f)

    counted_paths = {
        i["path"] for i in items
        if i["tier"] in ("green", "yellow") and i["category"] != INUSE_CATEGORY
    }
    dup_items, dup_wasted, dup_group_count = [], 0, 0
    groups = sorted(
        ((k, lst) for k, lst in dup_groups.items() if len(lst) >= 2),
        key=lambda kv: -sum(x["size"] for x in kv[1][1:]),
    )
    if len(groups) > 50:
        dup_truncated = True
    for key, lst in groups[:50]:
        dup_group_count += 1
        ordered = sorted(
            lst,
            key=lambda x: (keeper_score(display_path(x["path"]), x["name"]), x["mtimeMs"]),
        )
        # Net saving: extras already counted in green/yellow are not
        # counted a second time here.
        dup_wasted += sum(x["size"] for x in ordered[1:] if x["path"] not in counted_paths)
        if len(ordered) > 20:
            dup_truncated = True
        # Size prefix included: a bare hash prefix could merge two
        # groups of different sizes in client/keeper grouping.
        size_part, _, digest_part = key.partition(":")
        group_key = f"{size_part}-{digest_part[:16]}"
        for f in ordered[:20]:
            dup_items.append({
                "path": f["path"], "name": f["name"],
                "displayPath": display_path(f["path"]), "kind": "file",
                "tier": "yellow", "category": "重复副本",
                "reason": f"与另外 {len(lst) - 1} 份内容完全相同（大小+SHA-256 哈希一致），保留一份即可",
                "size": f["size"], "mtimeMs": f["mtimeMs"], "fileCount": 1,
                "groupKey": group_key,
            })

    def by_tier(tier):
        return sorted((i for i in items if i["tier"] == tier), key=lambda i: -i["size"])

    green, yellow = by_tier("green"), by_tier("yellow")
    if len(green) > MAX_ITEMS_PER_TIER:
        notes.append(f"无风险项共 {len(green)} 个，只列最大的 {MAX_ITEMS_PER_TIER} 个")
    if len(yellow) > MAX_ITEMS_PER_TIER:
        notes.append(f"谨慎项共 {len(yellow)} 个，只列最大的 {MAX_ITEMS_PER_TIER} 个")
    if skipped_units["count"]:
        notes.append(
            f"另有 {skipped_units['count']} 个目录（约 {skipped_units['bytes'] // 1048576} MB）"
            "因里面含受保护内容，未列入可清"
        )
    return {
        "scannedAtMs": int(time.time() * 1000),
        **totals,
        "redCount": len(red),
        "truncatedNote": "；".join(notes) if notes else None,
        "totalBytes": trend["totalBytes"],
        "topDirs": sorted(top_dir_map.values(), key=lambda d: -d["size"])[:30],
        "dupWastedBytes": dup_wasted,
        "dupGroupCount": dup_group_count,
        "dupTruncated": dup_truncated,
        "inuseBytes": inuse_bytes,
        "items": green[:MAX_ITEMS_PER_TIER] + yellow[:MAX_ITEMS_PER_TIER] + dup_items + red,
    }


CONTENT_TYPES = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp",
    ".avif": "image/avif", ".svg": "image/svg+xml", ".mp4": "video/mp4",
    ".mov": "video/quicktime", ".webm": "video/webm", ".m4v": "video/x-m4v",
    ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
    ".ogg": "audio/ogg", ".flac": "audio/flac",
}
TEXT_EXT = {
    ".txt", ".md", ".json", ".log", ".csv", ".ts", ".tsx", ".js", ".py",
    ".sh", ".yml", ".yaml", ".toml", ".ini", ".html", ".css", ".xml", ".svg",
}


def validate_operable(abs_path, from_trash=False, ref=None):
    """Shared operation-layer checks. Returns normalized path or raises."""
    normalized = normalize(abs_path)
    if normalized != abs_path.rstrip(os.sep):
        raise ValueError("路径不规范，已拒绝")
    if symlink_in_chain(normalized):
        raise ValueError("路径里有符号链接，已拒绝（防链接绕过保护）")
    if from_trash:
        rel = os.path.relpath(normalized, TRASH_ROOT)
        if rel.startswith("..") or len(rel.split(os.sep)) != 2:
            raise ValueError("不在回收站的严格子目录内，已拒绝")
    else:
        if normalized in BLOCKED_ROOTS:
            raise ValueError("这是根目录/空间根目录，不能动")
        if not any(is_strictly_under(normalized, r) for r in SCAN_ROOTS):
            raise ValueError("不在可清理范围内")
        # Batch callers collect the referenced set once and pass it in;
        # re-reading every memory/project doc per item made batches crawl.
        if ref is None:
            ref = collect_referenced()
        if make_is_protected(ref)(normalized):
            raise ValueError("受保护文件，拒绝操作")
        if make_contains_protected(ref)(normalized):
            raise ValueError("里面有被引用的受保护文件，拒绝整包操作")
    try:
        st = os.lstat(normalized)
    except OSError:
        raise ValueError("文件已不存在，可能已被移动或删除")
    if not (stat_mod.S_ISREG(st.st_mode) or stat_mod.S_ISDIR(st.st_mode)):
        raise ValueError("特殊文件（链接/设备/管道），拒绝操作")
    return normalized, st


def preview(abs_path, from_trash, media_out):
    meta = {
        "kind": "other", "contentType": None, "hasMedia": False, "text": None,
        "entries": [], "entryCount": 0, "note": None, "size": 0, "mtimeMs": 0,
        "ok": False,
    }
    try:
        normalized, st = validate_operable(abs_path, from_trash)
    except ValueError as err:
        meta["note"] = str(err)
        return meta
    meta["mtimeMs"] = int(st.st_mtime * 1000)
    if stat_mod.S_ISDIR(st.st_mode):
        meta["kind"] = "dir"
        meta["size"] = deep_check(normalized, False)[0]
        try:
            entries = list(os.scandir(normalized))
        except OSError:
            entries = []
        listed = []
        # Size-sort across (nearly) all entries, not just the first 300
        # in scandir order — the largest file must not hide past cutoff.
        for e in entries[:5000]:
            is_dir = e.is_dir(follow_symlinks=False) and not e.is_symlink()
            try:
                size = 0 if is_dir else actual_size(e.stat(follow_symlinks=False))
            except OSError:
                size = 0
            listed.append({"name": e.name, "kind": "dir" if is_dir else "file", "size": size})
        listed.sort(key=lambda x: -x["size"])
        meta["entries"] = listed[:50]
        meta["entryCount"] = len(entries)
        if len(entries) > 5000:
            meta["note"] = f"共 {len(entries)} 项，只看了前 5000 项里最大的 50 项"
        elif len(entries) > 50:
            meta["note"] = f"共 {len(entries)} 项，只显示最大的 50 项"
        meta["ok"] = True
        return meta
    meta["size"] = actual_size(st)
    ext = ext_of(os.path.basename(normalized))
    meta["contentType"] = CONTENT_TYPES.get(ext)
    # Too-large media still counts as previewed (path/size/reason shown,
    # like installers): ok=False here made large photos/videos
    # permanently unselectable, since selection requires a preview.
    if ext in IMAGE_EXT and ext != ".heic":
        meta["kind"] = "image"
        if st.st_size > 12 * 1024 * 1024:
            meta["note"] = "图片太大，没法在这里打开，只能看路径和大小；确认是它再勾选"
            meta["ok"] = True
        elif not media_out:
            meta["note"] = "打开失败，请重试"
        else:
            try:
                shutil.copyfile(normalized, media_out)
                meta["hasMedia"] = True
                meta["ok"] = True
            except OSError:
                meta["note"] = "打开失败，请重试"
        return meta
    if ext in VIDEO_EXT or ext in AUDIO_EXT:
        meta["kind"] = "video" if ext in VIDEO_EXT else "audio"
        if st.st_size > 80 * 1024 * 1024:
            meta["note"] = "文件太大，没法在这里播放，只能看路径和大小；确认是它再勾选"
            meta["ok"] = True
        elif not media_out:
            meta["note"] = "打开失败，请重试"
        else:
            try:
                shutil.copyfile(normalized, media_out)
                meta["hasMedia"] = True
                meta["ok"] = True
            except OSError:
                meta["note"] = "打开失败，请重试"
        return meta
    if ext in TEXT_EXT or st.st_size <= 2 * 1024 * 1024:
        try:
            with open(normalized, "rb") as f:
                buf = f.read(min(8192, st.st_size))
        except OSError:
            meta["note"] = "打开失败，请重试"
            return meta
        if b"\x00" not in buf:
            meta["kind"] = "text"
            meta["text"] = buf.decode("utf-8", errors="replace")
            if st.st_size > len(buf):
                meta["note"] = "只显示开头 8KB"
            meta["ok"] = True
            return meta
    meta["note"] = "这种文件无法预览内容，只能看路径和大小"
    meta["ok"] = True  # path/size were shown; failure cases above stay False
    return meta


def path_size(abs_path):
    try:
        st = os.lstat(abs_path)
    except OSError:
        return 0
    if stat_mod.S_ISDIR(st.st_mode):
        return deep_check(abs_path, False)[0]
    return actual_size(st)


def _rand_suffix():
    return "".join(random.choices(string.ascii_lowercase + string.digits, k=8))


def _verify_copy(src, dest):
    """Size/count check after a cross-device copy."""
    src_st, dest_st = os.lstat(src), os.lstat(dest)
    if stat_mod.S_ISDIR(src_st.st_mode):
        s_size, s_count, _, _ = deep_check(src, False)
        d_size, d_count, _, _ = deep_check(dest, False)
        if s_count != d_count or s_size != d_size:
            raise ValueError("复制校验不一致，已回滚")
    elif src_st.st_size != dest_st.st_size:
        raise ValueError("复制校验不一致，已回滚")


def move_path(src, dest):
    """Move with EXDEV rollback: copy to temp, verify, land, remove source.

    On any failure the temp/dest copy is removed and the source is left
    untouched, so no half copies or duplicates remain.
    """
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    if os.path.lexists(dest):
        raise ValueError("目标位置已有同名文件，未覆盖")
    try:
        os.rename(src, dest)
        return
    except OSError as err:
        if err.errno != 18:  # EXDEV
            raise
    if os.path.islink(src):
        # Recreate the link itself; never dereference it.
        os.symlink(os.readlink(src), dest)
        os.remove(src)
        return
    tmp = dest + f".tmp-{_rand_suffix()}"
    try:
        if os.path.isdir(src):
            shutil.copytree(src, tmp, symlinks=True)
        else:
            shutil.copy2(src, tmp)
        _verify_copy(src, tmp)
        os.rename(tmp, dest)  # same device as dest: atomic landing
    except Exception:
        shutil.rmtree(tmp, ignore_errors=True)
        if os.path.lexists(tmp):
            os.remove(tmp)
        raise
    try:
        if os.path.isdir(src):
            shutil.rmtree(src)
        else:
            os.remove(src)
    except Exception:
        # Removing the source failed: roll back the copy, keep one copy.
        if os.path.isdir(dest):
            shutil.rmtree(dest, ignore_errors=True)
        elif os.path.lexists(dest):
            os.remove(dest)
        raise ValueError("源文件删除失败，已回滚，未留双份")


def move_path_exclusive(src, dest):
    """Restore move that can never overwrite an existing destination."""
    parent = os.path.dirname(dest)
    # Check before creating anything: makedirs through a symlinked
    # parent would create directories inside the link target first.
    if symlink_in_chain(parent):
        raise ValueError("原位置路径里有符号链接，已拒绝恢复")
    os.makedirs(parent, exist_ok=True)
    if symlink_in_chain(parent):
        raise ValueError("原位置路径里有符号链接，已拒绝恢复")
    if os.path.lexists(dest):
        raise ValueError("原位置已有同名文件，未覆盖")
    if os.path.isfile(src):
        try:
            os.link(src, dest)  # atomic exclusive create, same device
        except OSError as err:
            if err.errno == 17:
                raise ValueError("原位置已有同名文件，未覆盖")
            if err.errno != 18:
                raise
            tmp = dest + f".tmp-{_rand_suffix()}"
            try:
                shutil.copy2(src, tmp)
                _verify_copy(src, tmp)
                os.link(tmp, dest)
            except Exception:
                if os.path.lexists(tmp):
                    os.remove(tmp)
                raise
            os.remove(tmp)
        try:
            os.remove(src)
        except Exception:
            os.remove(dest)
            raise ValueError("恢复时源文件删除失败，已回滚")
        return
    # Directory: exclusive mkdir, then move children in; rollback on error.
    os.mkdir(dest)
    moved = []
    try:
        for entry in list(os.scandir(src)):
            target = os.path.join(dest, entry.name)
            move_path(entry.path, target)
            moved.append(entry.name)
        os.rmdir(src)
    except Exception:
        for name in moved:
            try:
                move_path(os.path.join(dest, name), os.path.join(src, name))
            except Exception:
                pass
        try:
            os.rmdir(dest)
        except OSError:
            pass
        raise


def op_move(items):
    results = []
    ref = collect_referenced()
    for item in items:
        p = item.get("path", "")
        stamp_dir = None
        try:
            normalized, st = validate_operable(p, ref=ref)
            if stat_mod.S_ISDIR(st.st_mode):
                strict_config = os.path.dirname(normalized) in (CACHE_ROOT, NPM_ROOT, BUN_CACHE) \
                    or os.path.basename(normalized) in ("logs", ".logs", ".cache")
                _, _, protected_reason, _ = deep_check(normalized, strict_config)
                if protected_reason:
                    raise ValueError(f"整包里有受保护内容（{protected_reason}），拒绝整目录移动")
            size = path_size(normalized)
            stamp = f"{int(time.time() * 1000)}-{_rand_suffix()[:6]}"
            stamp_dir = os.path.join(TRASH_ROOT, stamp)
            os.makedirs(TRASH_ROOT, exist_ok=True)
            os.mkdir(stamp_dir)  # exclusive
            dest = os.path.join(stamp_dir, os.path.basename(normalized))
            move_path(normalized, dest)
            results.append({"path": p, "ok": True, "trashPath": dest, "size": size, "error": None})
        except Exception as err:  # noqa: BLE001 - reported per item
            # A failed move must not leave an empty stamp dir behind.
            if stamp_dir:
                try:
                    os.rmdir(stamp_dir)
                except OSError:
                    pass
            results.append({"path": p, "ok": False, "trashPath": None, "size": 0, "error": str(err)})
    return {"results": results}


def op_restore(items):
    results = []
    ref = collect_referenced()
    for item in items:
        tp, op = item.get("trashPath", ""), item.get("originalPath", "")
        try:
            normalized_trash, _ = validate_operable(tp, from_trash=True)
            dest = normalize(op)
            if dest != op.rstrip(os.sep):
                raise ValueError("原位置路径不规范，已拒绝恢复")
            if dest in BLOCKED_ROOTS or not any(
                is_strictly_under(dest, r) for r in SCAN_ROOTS
            ):
                raise ValueError("原位置不在可恢复范围内，已拒绝")
            if make_is_protected(ref)(dest):
                raise ValueError("原位置现在是受保护位置，已拒绝恢复")
            if CREDENTIAL_NAME.search(os.path.basename(dest)):
                raise ValueError("原位置是凭证类文件名，已拒绝恢复")
            move_path_exclusive(normalized_trash, dest)
            try:
                os.rmdir(os.path.dirname(normalized_trash))
            except OSError:
                pass
            results.append({"trashPath": tp, "ok": True, "error": None})
        except Exception as err:  # noqa: BLE001
            results.append({"trashPath": tp, "ok": False, "error": str(err)})
    return {"results": results}


def op_purge(items):
    results = []
    for item in items:
        tp = item.get("trashPath", "")
        try:
            normalized, st = validate_operable(tp, from_trash=True)
            freed = path_size(normalized)
            if stat_mod.S_ISDIR(st.st_mode):
                shutil.rmtree(normalized)
            else:
                os.remove(normalized)
            if os.path.lexists(normalized):
                raise ValueError("彻底删除未完成，文件还在回收站")
            try:
                os.rmdir(os.path.dirname(normalized))
            except OSError:
                pass
            results.append({"trashPath": tp, "ok": True, "freedBytes": freed, "error": None})
        except Exception as err:  # noqa: BLE001
            results.append({"trashPath": tp, "ok": False, "freedBytes": 0, "error": str(err)})
    return {"results": results}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["scan", "preview", "move", "restore", "purge"])
    parser.add_argument("--out", required=True)
    parser.add_argument("--path")
    parser.add_argument("--from-trash", type=int, default=0)
    parser.add_argument("--media-out")
    parser.add_argument("--request")
    args = parser.parse_args()

    if args.command == "scan":
        result = scan_all()
    elif args.command == "preview":
        if args.request:
            with open(args.request, encoding="utf-8") as f:
                request = json.load(f)
            result = preview(request["path"], bool(request.get("fromTrash")), args.media_out)
        else:
            result = preview(args.path, bool(args.from_trash), args.media_out)
    else:
        with open(args.request, encoding="utf-8") as f:
            request = json.load(f)
        fn = {"move": op_move, "restore": op_restore, "purge": op_purge}[args.command]
        result = fn(request["items"])
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    print(f"ok {args.command} -> {args.out}")


if __name__ == "__main__":
    main()
