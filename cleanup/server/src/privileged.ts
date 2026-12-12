// Host-capable filesystem work for 空间清理. Contracts are extracted at
// build time into @space/privileged; the spec below must stay self-contained
// (only `z` is available in the generated contract module).
import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export const Contracts = definePrivilegedContracts({
  scan: {
    request: z.object({}),
    response: z.object({
      scannedAtMs: z.number(),
      greenBytes: z.number(),
      yellowBytes: z.number(),
      greenCount: z.number(),
      yellowCount: z.number(),
      redCount: z.number(),
      truncatedNote: z.string().nullable(),
      totalBytes: z.number(),
      topDirs: z.array(
        z.object({ name: z.string(), displayPath: z.string(), size: z.number() }),
      ),
      dupWastedBytes: z.number(),
      dupGroupCount: z.number(),
      homeDir: z.string(),
      rootStatus: z.array(
        z.object({
          root: z.string(),
          exists: z.boolean(),
          entries: z.number(),
          names: z.array(z.string()),
        }),
      ),
      items: z.array(
        z.object({
          path: z.string(),
          name: z.string(),
          displayPath: z.string(),
          kind: z.enum(["file", "dir"]),
          tier: z.enum(["green", "yellow", "red"]),
          category: z.string(),
          reason: z.string(),
          size: z.number(),
          mtimeMs: z.number(),
          fileCount: z.number(),
          groupKey: z.string().nullable(),
        }),
      ),
    }),
    timeoutMs: 180000,
  },
  preview: {
    request: z.object({ path: z.string(), fromTrash: z.boolean() }),
    response: z.object({
      kind: z.enum(["image", "video", "audio", "text", "dir", "other"]),
      contentType: z.string().nullable(),
      dataBase64: z.string().nullable(),
      text: z.string().nullable(),
      entries: z.array(
        z.object({ name: z.string(), kind: z.enum(["file", "dir"]), size: z.number() }),
      ),
      entryCount: z.number(),
      note: z.string().nullable(),
      size: z.number(),
      mtimeMs: z.number(),
    }),
    timeoutMs: 120000,
  },
  moveToTrash: {
    request: z.object({
      items: z.array(z.object({ path: z.string(), kind: z.enum(["file", "dir"]) })).max(2000),
    }),
    response: z.object({
      results: z.array(
        z.object({
          path: z.string(),
          ok: z.boolean(),
          trashPath: z.string().nullable(),
          size: z.number(),
          error: z.string().nullable(),
        }),
      ),
    }),
    timeoutMs: 180000,
  },
  restoreTrash: {
    request: z.object({
      items: z.array(z.object({ trashPath: z.string(), originalPath: z.string() })).max(2000),
    }),
    response: z.object({
      results: z.array(
        z.object({ trashPath: z.string(), ok: z.boolean(), error: z.string().nullable() }),
      ),
    }),
    timeoutMs: 180000,
  },
  purgeTrash: {
    request: z.object({ items: z.array(z.object({ trashPath: z.string() })).max(2000) }),
    response: z.object({
      results: z.array(
        z.object({
          trashPath: z.string(),
          ok: z.boolean(),
          freedBytes: z.number(),
          error: z.string().nullable(),
        }),
      ),
    }),
    timeoutMs: 180000,
  },
});

const HOME = homedir();
const WS = path.join(HOME, "workspace");
const TRASH_ROOT = path.join(HOME, ".local", "share", "kong-jian-qing-li", "trash");
const OWN_SPACE = path.join(WS, "ts-spaces", "kong-jian-qing-li");
const SCAN_ROOTS = [
  WS,
  path.join(HOME, ".cache"),
  path.join(HOME, ".bun", "install", "cache"),
  path.join(HOME, ".npm"),
];

function displayPath(abs: string): string {
  if (abs === HOME) return "~";
  if (abs.startsWith(HOME + path.sep)) return "~" + abs.slice(HOME.length);
  return abs;
}

function isUnder(abs: string, root: string): boolean {
  return abs === root || abs.startsWith(root + path.sep);
}

// ---------- hard protection ----------
const PROTECTED_DIRS = [
  path.join(HOME, "memory"),
  path.join(HOME, ".ssh"),
  path.join(HOME, "config"),
  path.join(HOME, ".config"),
  path.join(WS, "memory"),
  path.join(WS, "profile-images"),
  path.join(WS, ".hatch-browser"),
  path.join(WS, ".content-migrations"),
  path.join(WS, "agents"),
  path.join(WS, "system"),
  path.join(WS, "cron.d"),
  path.join(WS, "scheduler"),
  path.join(WS, "proactivity"),
  path.join(WS, "custom-skills"),
  path.join(WS, "custom-connectors"),
  path.join(WS, "onboarding_tour"),
  OWN_SPACE,
  TRASH_ROOT,
];
const CREDENTIAL_NAME =
  /^(session|owner|auth|credentials?|secrets?|tokens?)\.json$|^\.env(\..*)?$|^\.npmrc$|^\.netrc$|\.(pem|key|p12|pfx|keystore)$|^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$|secret|credential|passwd|password/i;

interface Referenced {
  files: Set<string>;
  dirs: string[];
  assetNames: Set<string>;
}

async function readTextSafe(p: string): Promise<string> {
  try {
    return await readFile(p, "utf8");
  } catch {
    return "";
  }
}

async function collectReferenced(): Promise<Referenced> {
  const files = new Set<string>();
  const dirs: string[] = [];
  const assetNames = new Set<string>();
  const docs: string[] = [];
  docs.push(await readTextSafe(path.join(HOME, "MEMORY.md")));
  docs.push(await readTextSafe(path.join(HOME, "USER.md")));
  // ~/memory/**/*.md (bounded depth)
  const walkDocs = async (dir: string, depth: number): Promise<void> => {
    if (depth > 3) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walkDocs(p, depth + 1);
      else if (e.name.endsWith(".md")) docs.push(await readTextSafe(p));
    }
  };
  await walkDocs(path.join(HOME, "memory"), 0);
  await walkDocs(path.join(WS, "memory"), 0);
  // your-project project docs + goal docs
  const projectDir = path.join(WS, "your-project");
  for (const e of await readdir(projectDir, { withFileTypes: true }).catch(() => [])) {
    if (e.isFile() && e.name.endsWith(".md")) docs.push(await readTextSafe(path.join(projectDir, e.name)));
  }
  const goalsDir = path.join(WS, "goals");
  for (const e of await readdir(goalsDir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) docs.push(await readTextSafe(path.join(goalsDir, e.name, "GOAL.md")));
  }
  const all = docs.join("\n");
  // Path mentions like ~/workspace/a/b/c.pdf or workspace/a/b/
  const re = /(?:~\/|\/home\/[^/\s"'`]+\/)?(workspace\/[^\s"'`，。、；：（()）】」<>]+)/g;
  for (const m of all.matchAll(re)) {
    const raw = (m[1] ?? "").replace(/[.,;:]+$/, "");
    if (!raw) continue;
    const abs = path.join(HOME, raw);
    const segs = raw.split("/").filter(Boolean);
    if (raw.endsWith("/") || !path.extname(raw)) {
      // Directory mention: protect subtree only when specific enough
      // (>=3 segments below workspace), so mentions of your-project/assets/
      // or a project's .venv do not lock cleanable content.
      if (segs.length >= 4) dirs.push(abs.replace(/\/+$/, ""));
    } else {
      files.add(abs);
    }
  }
  // your-project assets mentioned by basename in any doc
  const assetsDir = path.join(projectDir, "assets");
  for (const e of await readdir(assetsDir, { withFileTypes: true }).catch(() => [])) {
    if (e.isFile() && all.includes(e.name)) assetNames.add(e.name);
  }
  return { files, dirs, assetNames };
}

function makeContainsProtected(ref: Referenced): (abs: string) => boolean {
  const protectedPaths = [...ref.files, ...ref.dirs];
  return (abs: string): boolean =>
    protectedPaths.some((p) => p.startsWith(abs + path.sep));
}

function makeIsProtected(ref: Referenced): (abs: string) => boolean {
  return (abs: string): boolean => {
    for (const d of PROTECTED_DIRS) if (isUnder(abs, d)) return true;
    const segs = abs.split(path.sep);
    if (segs.includes(".git") || segs.includes(".ssh") || segs.includes(".config")) return true;
    // goals/<goal>/GOAL.md and goals/<goal>/files/**
    const rel = path.relative(WS, abs);
    const relSegs = rel.split(path.sep);
    if (relSegs[0] === "goals" && relSegs.length >= 3) {
      if (relSegs[2] === "files" || relSegs[2] === "GOAL.md") return true;
    }
    // your-project project docs (direct-child markdown)
    if (relSegs[0] === "your-project" && relSegs.length === 2 && abs.endsWith(".md")) return true;
    if (
      relSegs[0] === "your-project" &&
      relSegs[1] === "assets" &&
      relSegs.length === 3 &&
      ref.assetNames.has(path.basename(abs))
    )
      return true;
    // config directories inside projects (e.g. bridge config) stay protected
    if (segs.includes("config") && !isUnder(abs, path.join(WS, "ts-spaces"))) return true;
    if (CREDENTIAL_NAME.test(path.basename(abs))) return true;
    if (ref.files.has(abs)) return true;
    for (const d of ref.dirs) if (isUnder(abs, d)) return true;
    return false;
  };
}

// ---------- scanning ----------
interface ScanItem {
  path: string;
  name: string;
  displayPath: string;
  kind: "file" | "dir";
  tier: "green" | "yellow" | "red";
  category: string;
  reason: string;
  size: number;
  mtimeMs: number;
  fileCount: number;
  groupKey: string | null;
}

async function dirSize(dir: string): Promise<{ size: number; count: number }> {
  let size = 0;
  let count = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries.map(async (e) => {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) return;
      if (e.isDirectory()) {
        const sub = await dirSize(p);
        size += sub.size;
        count += sub.count;
      } else if (e.isFile()) {
        const st = await lstat(p).catch(() => null);
        if (st) {
          size += st.size;
          count += 1;
        }
      }
    }),
  );
  return { size, count };
}

const GREEN_CACHE_DIRS = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".turbo",
  ".parcel-cache",
  ".eslintcache",
]);
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".heic", ".svg"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);
const AUDIO_EXT = new Set([".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac"]);
const INSTALLER_EXT = new Set([".appimage", ".apk", ".ipa", ".exe", ".dmg", ".msi", ".deb", ".rpm"]);
const ARCHIVE_EXT = new Set([".zip", ".7z", ".rar", ".tar", ".gz", ".tgz", ".xz", ".bz2"]);
const TEMP_EXT = new Set([".tmp", ".temp", ".pyc", ".pyo", ".swp", ".part", ".crdownload"]);

function extOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".tar.gz")) return ".tar.gz";
  return path.extname(lower);
}

interface DirRule {
  tier: "green" | "yellow";
  category: string;
  reason: string;
}

function dirRule(abs: string, name: string): DirRule | null {
  const rel = path.relative(WS, abs);
  const segs = rel.split(path.sep);
  if (GREEN_CACHE_DIRS.has(name) || name === ".cache")
    return { tier: "green", category: "缓存", reason: "可重建的缓存，删掉后程序会自动重新生成" };
  if (segs[0] === "file-versions" && segs.length === 2)
    return { tier: "green", category: "历史版本", reason: "文件的历史版本快照，不影响当前文件" };
  if (segs[0] === "ts-spaces" && segs.length === 3 && name === "audits")
    return { tier: "green", category: "审计截图", reason: "空间构建审计的截图记录" };
  if (segs[0] === "ts-spaces" && segs.length === 3 && name === ".space-build")
    return { tier: "green", category: "构建产物", reason: "空间的历史构建产物，可重新构建" };
  if (name === "node_modules")
    return {
      tier: "yellow",
      category: "依赖包",
      reason: "Node 依赖包，可重新安装恢复；删除后该项目暂时跑不起来",
    };
  if (name === ".venv" || name === "venv")
    return {
      tier: "yellow",
      category: "Python 虚拟环境",
      reason: "Python 虚拟环境，可重新创建恢复；删除后该项目暂时跑不起来",
    };
  if (name === "squashfs-root")
    return {
      tier: "yellow",
      category: "解压的程序目录",
      reason: "AppImage 解压出的程序目录，可从安装包重新解压",
    };
  if (name === "logs" || name === ".logs")
    return { tier: "yellow", category: "日志", reason: "运行日志，删掉不影响程序，但排查问题时没得看" };
  if (name === ".Trash" || name === "Trash")
    return { tier: "yellow", category: "回收站遗留", reason: "旧回收站里遗留的内容" };
  return null;
}

function fileRule(
  abs: string,
  name: string,
  size: number,
): { tier: "green" | "yellow"; category: string; reason: string } | null {
  const rel = path.relative(WS, abs);
  const segs = rel.split(path.sep);
  const top = segs[0] ?? "";
  const ext = extOf(name);
  if (TEMP_EXT.has(ext) || name === ".DS_Store" || name === "Thumbs.db" || name.endsWith("~"))
    return { tier: "green", category: "临时文件", reason: "临时文件，删掉无影响" };
  if (top === "imagine_media" && ext === ".json")
    return { tier: "green", category: "生成记录", reason: "AI 生成的记录文件，不影响图片本身" };
  if (ext === ".log" || /\.log\.\d+$/.test(name.toLowerCase()))
    return { tier: "yellow", category: "日志", reason: "运行日志，删掉不影响程序，但排查问题时没得看" };
  if (INSTALLER_EXT.has(ext))
    return { tier: "yellow", category: "安装包", reason: "安装包，确认已装好或不再需要再删" };
  if (ARCHIVE_EXT.has(ext) && size >= 10 * 1024 * 1024)
    return { tier: "yellow", category: "压缩包", reason: "较大的压缩包，确认里面内容已解压或不再需要" };
  const isMedia = IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext) || AUDIO_EXT.has(ext);
  if (top === "imagine_media" && (isMedia || ext === ".b64"))
    return { tier: "yellow", category: "AI 生成素材", reason: "AI 生成的图片/视频，删了就没了，先预览确认" };
  if (top === "avatars" && (isMedia || ext === ".b64"))
    return { tier: "yellow", category: "头像素材", reason: "头像生成素材，当前在用的别删，先预览确认" };
  if ((top === "user" && segs[1] === "files") || (top === "feed" && segs[1] === "media"))
    if (isMedia)
      return { tier: "yellow", category: "媒体库素材", reason: "媒体库里的素材，先预览确认还要不要" };
  if (top === "your-project" && segs[1] === "assets" && isMedia)
    return {
      tier: "yellow",
      category: "项目素材（未被引用）",
      reason: "项目素材，未被记忆或项目档案引用；被引用的已自动保护",
    };
  if (top === "your_files" && isMedia)
    return { tier: "yellow", category: "你的文件", reason: "你文件区里的媒体，先预览确认" };
  if (top === "your-tool" && segs[1] === "test-output")
    return { tier: "yellow", category: "测试输出", reason: "工具测试时产生的输出文件" };
  if ((top === "voice" || top === "voices") && isMedia)
    return { tier: "yellow", category: "语音素材", reason: "语音素材，先预览确认" };
  if (isMedia && size >= 5 * 1024 * 1024)
    return { tier: "yellow", category: "大媒体文件", reason: "较大的媒体文件，先预览确认" };
  return null;
}

const MAX_ITEMS_PER_TIER = 800;

async function scanAll() {
  const ref = await collectReferenced();
  const isProtected = makeIsProtected(ref);
  const containsProtected = makeContainsProtected(ref);
  const items: ScanItem[] = [];
  const standalone: { path: string; name: string; size: number; mtimeMs: number }[] = [];
  let greenBytes = 0;
  let yellowBytes = 0;
  let greenCount = 0;
  let yellowCount = 0;
  // Trend snapshot: total scanned occupancy + per-top-directory sizes.
  // Protected subtrees are pruned before counting, so this is the visible
  // workspace total, consistent across scans.
  let totalBytes = 0;
  const topDirMap = new Map<string, { name: string; displayPath: string; size: number }>();
  const attribute = (abs: string, size: number, isDirUnit: boolean) => {
    totalBytes += size;
    let name: string;
    let display: string;
    if (isUnder(abs, WS)) {
      const segs = path.relative(WS, abs).split(path.sep).filter(Boolean);
      if (segs.length >= 2 || (isDirUnit && segs.length === 1)) {
        name = segs[0] ?? "workspace";
        display = `~/workspace/${name}`;
      } else {
        name = "（workspace 根目录文件）";
        display = "~/workspace";
      }
    } else {
      const root = SCAN_ROOTS.find((r) => r !== WS && isUnder(abs, r));
      display = root ? displayPath(root) : displayPath(path.dirname(abs));
      name = display;
    }
    const entry = topDirMap.get(display) ?? { name, displayPath: display, size: 0 };
    entry.size += size;
    topDirMap.set(display, entry);
  };

  const push = (item: ScanItem) => {
    items.push(item);
    if (item.tier === "green") {
      greenBytes += item.size;
      greenCount += 1;
    } else if (item.tier === "yellow") {
      yellowBytes += item.size;
      yellowCount += 1;
    }
  };

  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      entries.map(async (e) => {
        const abs = path.join(dir, e.name);
        if (e.isSymbolicLink()) return;
        if (isProtected(abs)) return;
        if (e.isDirectory()) {
          // ~/.cache direct children are cache units
          const cacheRoot = path.join(HOME, ".cache");
          const rule =
            dir === cacheRoot
              ? {
                  tier: "green" as const,
                  category: "缓存",
                  reason: "系统/程序缓存，删掉后会自动重新生成",
                }
              : dirRule(abs, e.name);
          if (rule && containsProtected(abs)) {
            // Aggregate unit contains a referenced/protected file: never
            // offer the whole directory; descend and list children instead.
            await walk(abs);
            return;
          }
          if (rule) {
            const { size, count } = await dirSize(abs);
            attribute(abs, size, true);
            const st = await lstat(abs).catch(() => null);
            if (size > 0)
              push({
                path: abs,
                name: e.name,
                displayPath: displayPath(abs),
                kind: "dir",
                tier: rule.tier,
                category: rule.category,
                reason: rule.reason,
                size,
                mtimeMs: st ? Math.round(st.mtimeMs) : 0,
                fileCount: count,
                groupKey: null,
              });
            return;
          }
          await walk(abs);
        } else if (e.isFile()) {
          const st = await lstat(abs).catch(() => null);
          if (!st) return;
          attribute(abs, st.size, false);
          standalone.push({ path: abs, name: e.name, size: st.size, mtimeMs: Math.round(st.mtimeMs) });
          const rule = fileRule(abs, e.name, st.size);
          if (rule && st.size > 0)
            push({
              path: abs,
              name: e.name,
              displayPath: displayPath(abs),
              kind: "file",
              tier: rule.tier,
              category: rule.category,
              reason: rule.reason,
              size: st.size,
              mtimeMs: Math.round(st.mtimeMs),
              fileCount: 1,
              groupKey: null,
            });
        }
      }),
    );
  };

  const rootStatus: { root: string; exists: boolean; entries: number; names: string[] }[] = [];
  for (const root of [HOME, ...SCAN_ROOTS]) {
    const st = await lstat(root).catch(() => null);
    const names = st?.isDirectory() ? await readdir(root).catch(() => []) : [];
    rootStatus.push({
      root,
      exists: Boolean(st?.isDirectory()),
      entries: names.length,
      names: names.slice(0, 40),
    });
    if (root !== HOME && st?.isDirectory()) await walk(root);
  }

  // Top 40 standalone files (red tier; overlaps green/yellow by path)
  standalone.sort((a, b) => b.size - a.size);
  const top = standalone.slice(0, 40);
  for (const f of top) {
    items.push({
      path: f.path,
      name: f.name,
      displayPath: displayPath(f.path),
      kind: "file",
      tier: "red",
      category: "大文件",
      reason: "工作区里最大的文件之一，只展示、不默认勾选；预览确认后再决定",
      size: f.size,
      mtimeMs: f.mtimeMs,
      fileCount: 1,
      groupKey: null,
    });
  }

  // Duplicate detection: standalone files 1MB-100MB, grouped by size first
  // so only same-size candidates get SHA-256 hashed. Protected files never
  // reach `standalone`; files inside aggregate units (node_modules etc.)
  // are not candidates. Hashing is capped to keep scans fast.
  const DUP_MIN = 1024 * 1024;
  const DUP_MAX = 100 * 1024 * 1024;
  const bySize = new Map<number, typeof standalone>();
  for (const f of standalone) {
    if (f.size < DUP_MIN || f.size > DUP_MAX) continue;
    const list = bySize.get(f.size) ?? [];
    list.push(f);
    bySize.set(f.size, list);
  }
  const hashFile = (p: string): Promise<string | null> =>
    new Promise((resolve) => {
      const hash = createHash("sha256");
      const stream = createReadStream(p);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("end", () => resolve(hash.digest("hex")));
      stream.on("error", () => resolve(null));
    });
  const dupGroups = new Map<string, typeof standalone>();
  let hashedBytes = 0;
  let hashedCount = 0;
  const sizeGroups = [...bySize.values()]
    .filter((list) => list.length >= 2)
    .sort((a, b) => (b[0]?.size ?? 0) - (a[0]?.size ?? 0));
  for (const list of sizeGroups) {
    for (const f of list) {
      if (hashedCount >= 400 || hashedBytes + f.size > 3 * 1024 * 1024 * 1024) break;
      hashedCount += 1;
      hashedBytes += f.size;
      const digest = await hashFile(f.path);
      if (!digest) continue;
      const key = `${f.size}:${digest}`;
      const group = dupGroups.get(key) ?? [];
      group.push(f);
      dupGroups.set(key, group);
    }
  }
  const dupItems: ScanItem[] = [];
  let dupWastedBytes = 0;
  let dupGroupCount = 0;
  const groups = [...dupGroups.entries()]
    .filter(([, list]) => list.length >= 2)
    .sort(
      (a, b) =>
        (b[1].length - 1) * (b[1][0]?.size ?? 0) - (a[1].length - 1) * (a[1][0]?.size ?? 0),
    )
    .slice(0, 50);
  for (const [key, list] of groups) {
    dupGroupCount += 1;
    dupWastedBytes += (list.length - 1) * (list[0]?.size ?? 0);
    const groupKey = key.split(":")[1]?.slice(0, 16) ?? key;
    for (const f of [...list].sort((a, b) => a.mtimeMs - b.mtimeMs).slice(0, 20)) {
      dupItems.push({
        path: f.path,
        name: f.name,
        displayPath: displayPath(f.path),
        kind: "file",
        tier: "yellow",
        category: "重复副本",
        reason: `与另外 ${list.length - 1} 份内容完全相同（大小+SHA-256 哈希一致），保留一份即可`,
        size: f.size,
        mtimeMs: f.mtimeMs,
        fileCount: 1,
        groupKey,
      });
    }
  }

  // Cap per-tier lists for the UI; totals above already count everything.
  // Duplicate copies are listed separately and not counted in yellow totals.
  const byTier = (tier: ScanItem["tier"]) =>
    items.filter((i) => i.tier === tier).sort((a, b) => b.size - a.size);
  const green = byTier("green");
  const yellow = byTier("yellow");
  const red = byTier("red");
  const truncated: string[] = [];
  if (green.length > MAX_ITEMS_PER_TIER)
    truncated.push(`无风险项共 ${green.length} 个，只列最大的 ${MAX_ITEMS_PER_TIER} 个`);
  if (yellow.length > MAX_ITEMS_PER_TIER)
    truncated.push(`谨慎项共 ${yellow.length} 个，只列最大的 ${MAX_ITEMS_PER_TIER} 个`);
  return {
    scannedAtMs: Date.now(),
    greenBytes,
    yellowBytes,
    greenCount,
    yellowCount,
    redCount: red.length,
    truncatedNote: truncated.length ? truncated.join("；") : null,
    totalBytes,
    topDirs: [...topDirMap.values()].sort((a, b) => b.size - a.size).slice(0, 15),
    dupWastedBytes,
    dupGroupCount,
    homeDir: HOME,
    rootStatus,
    items: [
      ...green.slice(0, MAX_ITEMS_PER_TIER),
      ...yellow.slice(0, MAX_ITEMS_PER_TIER),
      ...dupItems,
      ...red,
    ],
  };
}

// ---------- preview ----------
const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
};
const TEXT_EXT = new Set([
  ".txt", ".md", ".json", ".log", ".csv", ".ts", ".tsx", ".js", ".py", ".sh",
  ".yml", ".yaml", ".toml", ".ini", ".html", ".css", ".xml", ".svg",
]);

async function previewPath(abs: string, fromTrash: boolean) {
  const empty = {
    contentType: null,
    dataBase64: null,
    text: null,
    entries: [] as { name: string; kind: "file" | "dir"; size: number }[],
    entryCount: 0,
    note: null as string | null,
  };
  if (fromTrash) {
    if (!isUnder(abs, TRASH_ROOT)) throw new Error("不在回收站目录内");
  } else {
    const ref = await collectReferenced();
    if (makeIsProtected(ref)(abs)) throw new Error("该文件受保护，不能预览清理");
    if (!SCAN_ROOTS.some((r) => isUnder(abs, r))) throw new Error("不在可扫描范围内");
  }
  const st = await lstat(abs).catch(() => null);
  if (!st) throw new Error("文件已不存在，可能已被移动或删除");
  const size = st.isDirectory() ? (await dirSize(abs)).size : st.size;
  const base = { ...empty, size, mtimeMs: Math.round(st.mtimeMs) };
  if (st.isDirectory()) {
    const entries = await readdir(abs, { withFileTypes: true }).catch(() => []);
    const listed = await Promise.all(
      entries.slice(0, 300).map(async (e) => {
        const s = await lstat(path.join(abs, e.name)).catch(() => null);
        return {
          name: e.name,
          kind: e.isDirectory() ? ("dir" as const) : ("file" as const),
          size: e.isDirectory() ? 0 : (s?.size ?? 0),
        };
      }),
    );
    listed.sort((a, b) => b.size - a.size);
    return {
      ...base,
      kind: "dir" as const,
      entries: listed.slice(0, 50),
      entryCount: entries.length,
      note: entries.length > 50 ? `共 ${entries.length} 项，只显示前 50 项` : null,
    };
  }
  const ext = extOf(path.basename(abs));
  const contentType = CONTENT_TYPES[ext] ?? null;
  if (IMAGE_EXT.has(ext) && ext !== ".heic") {
    if (st.size > 12 * 1024 * 1024)
      return { ...base, kind: "image" as const, contentType, note: "图片太大，无法直接预览" };
    const buf = await readFile(abs);
    return { ...base, kind: "image" as const, contentType, dataBase64: buf.toString("base64") };
  }
  if (VIDEO_EXT.has(ext) || AUDIO_EXT.has(ext)) {
    const kind = VIDEO_EXT.has(ext) ? ("video" as const) : ("audio" as const);
    if (st.size > 80 * 1024 * 1024)
      return { ...base, kind, contentType, note: "文件太大，无法直接预览播放" };
    const buf = await readFile(abs);
    return { ...base, kind, contentType, dataBase64: buf.toString("base64") };
  }
  if (TEXT_EXT.has(ext) || st.size <= 2 * 1024 * 1024) {
    const fh = await open(abs, "r");
    try {
      const buf = Buffer.alloc(Math.min(20 * 1024, st.size));
      await fh.read(buf, 0, buf.length, 0);
      if (!buf.includes(0))
        return {
          ...base,
          kind: "text" as const,
          text: buf.toString("utf8"),
          note: st.size > buf.length ? "只显示开头 20KB" : null,
        };
    } finally {
      await fh.close();
    }
  }
  return { ...base, kind: "other" as const, note: "这种文件无法预览内容，只能看路径和大小" };
}

// ---------- trash operations ----------
async function movePath(src: string, dest: string): Promise<void> {
  await mkdir(path.dirname(dest), { recursive: true });
  try {
    await rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    await cp(src, dest, { recursive: true });
    await rm(src, { recursive: true, force: true });
  }
}

async function pathSize(abs: string): Promise<number> {
  const st = await lstat(abs).catch(() => null);
  if (!st) return 0;
  return st.isDirectory() ? (await dirSize(abs)).size : st.size;
}

export const handlers = definePrivilegedHandlers(Contracts, {
  scan: async () => scanAll(),
  preview: async (args) => previewPath(args.path, args.fromTrash),
  moveToTrash: async (args) => {
    const ref = await collectReferenced();
    const isProtected = makeIsProtected(ref);
    const containsProtected = makeContainsProtected(ref);
    const results = [];
    for (const item of args.items) {
      try {
        if (!SCAN_ROOTS.some((r) => isUnder(item.path, r)))
          throw new Error("不在可清理范围内");
        if (isProtected(item.path) || containsProtected(item.path))
          throw new Error("受保护文件，拒绝移动");
        const st = await lstat(item.path).catch(() => null);
        if (!st) throw new Error("文件已不存在");
        const size = await pathSize(item.path);
        const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const dest = path.join(TRASH_ROOT, stamp, path.basename(item.path));
        await movePath(item.path, dest);
        results.push({ path: item.path, ok: true, trashPath: dest, size, error: null });
      } catch (err) {
        results.push({
          path: item.path,
          ok: false,
          trashPath: null,
          size: 0,
          error: err instanceof Error ? err.message : "移动失败",
        });
      }
    }
    return { results };
  },
  restoreTrash: async (args) => {
    const results = [];
    for (const item of args.items) {
      try {
        if (!isUnder(item.trashPath, TRASH_ROOT)) throw new Error("不在回收站目录内");
        const existing = await lstat(item.originalPath).catch(() => null);
        if (existing) throw new Error("原位置已有同名文件，未覆盖");
        const st = await lstat(item.trashPath).catch(() => null);
        if (!st) throw new Error("回收站里找不到该文件");
        await movePath(item.trashPath, item.originalPath);
        results.push({ trashPath: item.trashPath, ok: true, error: null });
      } catch (err) {
        results.push({
          trashPath: item.trashPath,
          ok: false,
          error: err instanceof Error ? err.message : "恢复失败",
        });
      }
    }
    return { results };
  },
  purgeTrash: async (args) => {
    const results = [];
    for (const item of args.items) {
      try {
        if (!isUnder(item.trashPath, TRASH_ROOT)) throw new Error("不在回收站目录内");
        const existing = await lstat(item.trashPath).catch(() => null);
        if (!existing) throw new Error("回收站里找不到该文件");
        const freedBytes = await pathSize(item.trashPath);
        await rm(item.trashPath, { recursive: true, force: true });
        // Best-effort: remove the now-empty stamp directory.
        await rm(path.dirname(item.trashPath), { recursive: false }).catch(() => {});
        results.push({ trashPath: item.trashPath, ok: true, freedBytes, error: null });
      } catch (err) {
        results.push({
          trashPath: item.trashPath,
          ok: false,
          freedBytes: 0,
          error: err instanceof Error ? err.message : "彻底删除失败",
        });
      }
    }
    return { results };
  },
});
