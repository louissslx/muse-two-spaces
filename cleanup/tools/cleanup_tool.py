#!/usr/bin/env python3
"""Deterministic filesystem tool for the 空间清理 space.

The user's agent runs this script verbatim and relays the JSON output back
through the space's save actions. All classification and protection rules
live here (mirrored in server/src/privileged.ts for the direct path); the
agent makes no judgement calls.

Commands:
  scan    --out FILE
  preview --path P --from-trash 0|1 --out META.json --media-out FILE
  move    --request REQ.json --out FILE   (REQ: {"items":[{"path","kind"}]})
  restore --request REQ.json --out FILE   (REQ: {"items":[{"trashPath","originalPath"}]})
  purge   --request REQ.json --out FILE   (REQ: {"items":[{"trashPath"}]})
"""
import argparse
import hashlib
import json
import os
import random
import re
import shutil
import string
import sys
import time

HOME = os.path.expanduser("~")
WS = os.path.join(HOME, "workspace")
TRASH_ROOT = os.path.join(HOME, ".local", "share", "kong-jian-qing-li", "trash")
OWN_SPACE = os.path.join(WS, "ts-spaces", "kong-jian-qing-li")
SCAN_ROOTS = [
    WS,
    os.path.join(HOME, ".cache"),
    os.path.join(HOME, ".bun", "install", "cache"),
    os.path.join(HOME, ".npm"),
]

PROTECTED_DIRS = [
    os.path.join(HOME, "memory"),
    os.path.join(HOME, ".ssh"),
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
    OWN_SPACE,
    TRASH_ROOT,
]
CREDENTIAL_NAME = re.compile(
    r"^(session|owner|auth|credentials?|secrets?|tokens?)\.json$|^\.env(\..*)?$"
    r"|^\.npmrc$|^\.netrc$|\.(pem|key|p12|pfx|keystore)$"
    r"|^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$|secret|credential|passwd|password",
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


def read_text_safe(p):
    try:
        with open(p, encoding="utf-8", errors="ignore") as f:
            return f.read()
    except OSError:
        return ""


def collect_referenced():
    files, dirs, asset_names, docs = set(), [], set(), []
    docs.append(read_text_safe(os.path.join(HOME, "MEMORY.md")))
    docs.append(read_text_safe(os.path.join(HOME, "USER.md")))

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
    project_dir = os.path.join(WS, "your-project")
    try:
        for e in os.scandir(project_dir):
            if e.is_file(follow_symlinks=False) and e.name.endswith(".md"):
                docs.append(read_text_safe(e.path))
    except OSError:
        pass
    goals_dir = os.path.join(WS, "goals")
    try:
        for e in os.scandir(goals_dir):
            if e.is_dir(follow_symlinks=False):
                docs.append(read_text_safe(os.path.join(e.path, "GOAL.md")))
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
            # Only specific directory mentions (>=3 segments below workspace)
            # protect a subtree; a mention of e.g. your-project/assets/ or a
            # project's .venv must not lock cleanable content.
            if len(segs) >= 4:
                dirs.append(abs_path.rstrip("/"))
        else:
            files.add(abs_path)
    try:
        for e in os.scandir(os.path.join(project_dir, "assets")):
            if e.is_file(follow_symlinks=False) and e.name in all_text:
                asset_names.add(e.name)
    except OSError:
        pass
    return files, dirs, asset_names


def make_contains_protected(ref):
    ref_files, ref_dirs, _ = ref
    protected_paths = list(ref_files) + list(ref_dirs)

    def contains_protected(abs_path):
        prefix = abs_path + os.sep
        return any(p.startswith(prefix) for p in protected_paths)

    return contains_protected


def make_is_protected(ref):
    ref_files, ref_dirs, asset_names = ref

    def is_protected(abs_path):
        for d in PROTECTED_DIRS:
            if is_under(abs_path, d):
                return True
        segs = abs_path.split(os.sep)
        if ".git" in segs or ".ssh" in segs or ".config" in segs:
            return True
        rel = os.path.relpath(abs_path, WS)
        rel_segs = rel.split(os.sep)
        if rel_segs[0] == "goals" and len(rel_segs) >= 3:
            if rel_segs[2] in ("files", "GOAL.md"):
                return True
        if rel_segs[0] == "your-project" and len(rel_segs) == 2 and abs_path.endswith(".md"):
            return True
        if (
            len(rel_segs) == 3
            and rel_segs[0] == "your-project"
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


GREEN_CACHE_DIRS = {
    "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
    ".turbo", ".parcel-cache", ".eslintcache",
}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".heic", ".svg"}
VIDEO_EXT = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac"}
INSTALLER_EXT = {".appimage", ".apk", ".ipa", ".exe", ".dmg", ".msi", ".deb", ".rpm"}
ARCHIVE_EXT = {".zip", ".7z", ".rar", ".tar", ".gz", ".tgz", ".xz", ".bz2"}
TEMP_EXT = {".tmp", ".temp", ".pyc", ".pyo", ".swp", ".part", ".crdownload"}


def ext_of(name):
    lower = name.lower()
    if lower.endswith(".tar.gz"):
        return ".tar.gz"
    return os.path.splitext(lower)[1]


def dir_size(directory):
    size = count = 0
    try:
        entries = list(os.scandir(directory))
    except OSError:
        return 0, 0
    for e in entries:
        if e.is_symlink():
            continue
        if e.is_dir(follow_symlinks=False):
            s, c = dir_size(e.path)
            size += s
            count += c
        elif e.is_file(follow_symlinks=False):
            try:
                size += e.stat(follow_symlinks=False).st_size
                count += 1
            except OSError:
                pass
    return size, count


def dir_rule(abs_path, name):
    rel_segs = os.path.relpath(abs_path, WS).split(os.sep)
    if name in GREEN_CACHE_DIRS or name == ".cache":
        return ("green", "缓存", "可重建的缓存，删掉后程序会自动重新生成")
    if rel_segs[0] == "file-versions" and len(rel_segs) == 2:
        return ("green", "历史版本", "文件的历史版本快照，不影响当前文件")
    if rel_segs[0] == "ts-spaces" and len(rel_segs) == 3 and name == "audits":
        return ("green", "审计截图", "空间构建审计的截图记录")
    if rel_segs[0] == "ts-spaces" and len(rel_segs) == 3 and name == ".space-build":
        return ("green", "构建产物", "空间的历史构建产物，可重新构建")
    if name == "node_modules":
        return ("yellow", "依赖包", "Node 依赖包，可重新安装恢复；删除后该项目暂时跑不起来")
    if name in (".venv", "venv"):
        return ("yellow", "Python 虚拟环境", "Python 虚拟环境，可重新创建恢复；删除后该项目暂时跑不起来")
    if name == "squashfs-root":
        return ("yellow", "解压的程序目录", "AppImage 解压出的程序目录，可从安装包重新解压")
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
    if top == "your-project" and len(rel_segs) > 1 and rel_segs[1] == "assets" and is_media:
        return ("yellow", "项目素材（未被引用）", "项目素材，未被记忆或项目档案引用；被引用的已自动保护")
    if top == "your_files" and is_media:
        return ("yellow", "你的文件", "你文件区里的媒体，先预览确认")
    if top == "your-tool" and len(rel_segs) > 1 and rel_segs[1] == "test-output":
        return ("yellow", "测试输出", "工具测试时产生的输出文件")
    if top in ("voice", "voices") and is_media:
        return ("yellow", "语音素材", "语音素材，先预览确认")
    if is_media and size >= 5 * 1024 * 1024:
        return ("yellow", "大媒体文件", "较大的媒体文件，先预览确认")
    return None


MAX_ITEMS_PER_TIER = 800


def scan_all():
    ref = collect_referenced()
    is_protected = make_is_protected(ref)
    contains_protected = make_contains_protected(ref)
    items, standalone = [], []
    totals = {"greenBytes": 0, "yellowBytes": 0, "greenCount": 0, "yellowCount": 0}
    # Trend snapshot: total scanned occupancy + per-top-directory sizes.
    # Protected subtrees are pruned before counting.
    trend = {"totalBytes": 0}
    top_dir_map = {}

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
        items.append(item)
        if item["tier"] in ("green", "yellow"):
            totals[item["tier"] + "Bytes"] += item["size"]
            totals[item["tier"] + "Count"] += 1

    cache_root = os.path.join(HOME, ".cache")

    def walk(directory):
        try:
            entries = list(os.scandir(directory))
        except OSError:
            return
        for e in entries:
            abs_path = e.path
            if e.is_symlink() or is_protected(abs_path):
                continue
            if e.is_dir(follow_symlinks=False):
                if directory == cache_root:
                    rule = ("green", "缓存", "系统/程序缓存，删掉后会自动重新生成")
                else:
                    rule = dir_rule(abs_path, e.name)
                if rule and contains_protected(abs_path):
                    # Aggregate unit contains a referenced/protected file:
                    # never offer the whole directory; descend and list
                    # unprotected children individually instead.
                    walk(abs_path)
                    continue
                if rule:
                    size, count = dir_size(abs_path)
                    attribute(abs_path, size, True)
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
                walk(abs_path)
            elif e.is_file(follow_symlinks=False):
                try:
                    st = e.stat(follow_symlinks=False)
                except OSError:
                    continue
                attribute(abs_path, st.st_size, False)
                standalone.append({
                    "path": abs_path, "name": e.name, "size": st.st_size,
                    "mtimeMs": int(st.st_mtime * 1000),
                })
                rule = file_rule(abs_path, e.name, st.st_size)
                if rule and st.st_size > 0:
                    push({
                        "path": abs_path, "name": e.name,
                        "displayPath": display_path(abs_path), "kind": "file",
                        "tier": rule[0], "category": rule[1], "reason": rule[2],
                        "size": st.st_size, "mtimeMs": int(st.st_mtime * 1000),
                        "fileCount": 1, "groupKey": None,
                    })

    for root in SCAN_ROOTS:
        if os.path.isdir(root):
            walk(root)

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

    # Duplicate detection: standalone files 1MB-100MB, grouped by size
    # first so only same-size candidates get SHA-256 hashed. Protected
    # files never reach `standalone`; aggregate-unit internals excluded.
    by_size = {}
    for f in standalone:
        if 1024 * 1024 <= f["size"] <= 100 * 1024 * 1024:
            by_size.setdefault(f["size"], []).append(f)

    def hash_file(p):
        h = hashlib.sha256()
        try:
            with open(p, "rb") as fh:
                for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                    h.update(chunk)
        except OSError:
            return None
        return h.hexdigest()

    dup_groups = {}
    hashed_bytes = hashed_count = 0
    size_groups = sorted(
        (lst for lst in by_size.values() if len(lst) >= 2),
        key=lambda lst: -lst[0]["size"],
    )
    for lst in size_groups:
        for f in lst:
            if hashed_count >= 400 or hashed_bytes + f["size"] > 3 * 1024 * 1024 * 1024:
                break
            hashed_count += 1
            hashed_bytes += f["size"]
            digest = hash_file(f["path"])
            if digest:
                dup_groups.setdefault(f"{f['size']}:{digest}", []).append(f)
    dup_items, dup_wasted, dup_group_count = [], 0, 0
    groups = sorted(
        ((k, lst) for k, lst in dup_groups.items() if len(lst) >= 2),
        key=lambda kv: -(len(kv[1]) - 1) * kv[1][0]["size"],
    )[:50]
    for key, lst in groups:
        dup_group_count += 1
        dup_wasted += (len(lst) - 1) * lst[0]["size"]
        group_key = key.split(":")[1][:16]
        for f in sorted(lst, key=lambda x: x["mtimeMs"])[:20]:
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
    truncated = []
    if len(green) > MAX_ITEMS_PER_TIER:
        truncated.append(f"无风险项共 {len(green)} 个，只列最大的 {MAX_ITEMS_PER_TIER} 个")
    if len(yellow) > MAX_ITEMS_PER_TIER:
        truncated.append(f"谨慎项共 {len(yellow)} 个，只列最大的 {MAX_ITEMS_PER_TIER} 个")
    return {
        "scannedAtMs": int(time.time() * 1000),
        **totals,
        "redCount": len(red),
        "truncatedNote": "；".join(truncated) if truncated else None,
        "totalBytes": trend["totalBytes"],
        "topDirs": sorted(top_dir_map.values(), key=lambda d: -d["size"])[:15],
        "dupWastedBytes": dup_wasted,
        "dupGroupCount": dup_group_count,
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


def preview(abs_path, from_trash, media_out):
    meta = {
        "kind": "other", "contentType": None, "hasMedia": False, "text": None,
        "entries": [], "entryCount": 0, "note": None, "size": 0, "mtimeMs": 0,
    }
    if from_trash:
        if not is_under(abs_path, TRASH_ROOT):
            meta["note"] = "不在回收站目录内"
            return meta
    else:
        if make_is_protected(collect_referenced())(abs_path):
            meta["note"] = "该文件受保护，不能预览清理"
            return meta
        if not any(is_under(abs_path, r) for r in SCAN_ROOTS):
            meta["note"] = "不在可扫描范围内"
            return meta
    try:
        st = os.lstat(abs_path)
    except OSError:
        meta["note"] = "文件已不存在，可能已被移动或删除"
        return meta
    meta["mtimeMs"] = int(st.st_mtime * 1000)
    if os.path.isdir(abs_path) and not os.path.islink(abs_path):
        meta["kind"] = "dir"
        meta["size"] = dir_size(abs_path)[0]
        try:
            entries = list(os.scandir(abs_path))
        except OSError:
            entries = []
        listed = []
        for e in entries[:300]:
            is_dir = e.is_dir(follow_symlinks=False)
            try:
                size = 0 if is_dir else e.stat(follow_symlinks=False).st_size
            except OSError:
                size = 0
            listed.append({"name": e.name, "kind": "dir" if is_dir else "file", "size": size})
        listed.sort(key=lambda x: -x["size"])
        meta["entries"] = listed[:50]
        meta["entryCount"] = len(entries)
        if len(entries) > 50:
            meta["note"] = f"共 {len(entries)} 项，只显示前 50 项"
        return meta
    meta["size"] = st.st_size
    ext = ext_of(os.path.basename(abs_path))
    meta["contentType"] = CONTENT_TYPES.get(ext)
    if ext in IMAGE_EXT and ext != ".heic":
        meta["kind"] = "image"
        if st.st_size > 12 * 1024 * 1024:
            meta["note"] = "图片太大，无法直接预览"
        else:
            shutil.copyfile(abs_path, media_out)
            meta["hasMedia"] = True
        return meta
    if ext in VIDEO_EXT or ext in AUDIO_EXT:
        meta["kind"] = "video" if ext in VIDEO_EXT else "audio"
        if st.st_size > 80 * 1024 * 1024:
            meta["note"] = "文件太大，无法直接预览播放"
        else:
            shutil.copyfile(abs_path, media_out)
            meta["hasMedia"] = True
        return meta
    if ext in TEXT_EXT or st.st_size <= 2 * 1024 * 1024:
        with open(abs_path, "rb") as f:
            buf = f.read(min(20 * 1024, st.st_size))
        if b"\x00" not in buf:
            meta["kind"] = "text"
            meta["text"] = buf.decode("utf-8", errors="replace")
            if st.st_size > len(buf):
                meta["note"] = "只显示开头 20KB"
            return meta
    meta["note"] = "这种文件无法预览内容，只能看路径和大小"
    return meta


def path_size(abs_path):
    try:
        st = os.lstat(abs_path)
    except OSError:
        return 0
    if os.path.isdir(abs_path) and not os.path.islink(abs_path):
        return dir_size(abs_path)[0]
    return st.st_size


def move_path(src, dest):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.move(src, dest)


def op_move(items):
    ref = collect_referenced()
    is_protected = make_is_protected(ref)
    contains_protected = make_contains_protected(ref)
    results = []
    for item in items:
        p = item["path"]
        try:
            if not any(is_under(p, r) for r in SCAN_ROOTS):
                raise ValueError("不在可清理范围内")
            if is_protected(p) or contains_protected(p):
                raise ValueError("受保护文件，拒绝移动")
            if not os.path.lexists(p):
                raise ValueError("文件已不存在")
            size = path_size(p)
            stamp = f"{int(time.time() * 1000)}-" + "".join(
                random.choices(string.ascii_lowercase + string.digits, k=6)
            )
            dest = os.path.join(TRASH_ROOT, stamp, os.path.basename(p))
            move_path(p, dest)
            results.append({"path": p, "ok": True, "trashPath": dest, "size": size, "error": None})
        except Exception as err:  # noqa: BLE001 - reported per item
            results.append({"path": p, "ok": False, "trashPath": None, "size": 0, "error": str(err)})
    return {"results": results}


def op_restore(items):
    results = []
    for item in items:
        tp, op = item["trashPath"], item["originalPath"]
        try:
            if not is_under(tp, TRASH_ROOT):
                raise ValueError("不在回收站目录内")
            if os.path.lexists(op):
                raise ValueError("原位置已有同名文件，未覆盖")
            if not os.path.lexists(tp):
                raise ValueError("回收站里找不到该文件")
            move_path(tp, op)
            results.append({"trashPath": tp, "ok": True, "error": None})
        except Exception as err:  # noqa: BLE001
            results.append({"trashPath": tp, "ok": False, "error": str(err)})
    return {"results": results}


def op_purge(items):
    results = []
    for item in items:
        tp = item["trashPath"]
        try:
            if not is_under(tp, TRASH_ROOT):
                raise ValueError("不在回收站目录内")
            if not os.path.lexists(tp):
                raise ValueError("回收站里找不到该文件")
            freed = path_size(tp)
            if os.path.isdir(tp) and not os.path.islink(tp):
                shutil.rmtree(tp)
            elif os.path.lexists(tp):
                os.remove(tp)
            try:
                os.rmdir(os.path.dirname(tp))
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
