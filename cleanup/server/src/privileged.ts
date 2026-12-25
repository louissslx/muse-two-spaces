// Host-capable filesystem work for 空间清理. Contracts are extracted at
// build time into @space/privileged; the spec below must stay self-contained
// (only `z` is available in the generated contract module).
//
// Safety model (2026-12-25 hardening, mirrored in tools/cleanup_tool.py):
// normalized-path exact match, symlink-chain rejection, .space-build*
// hard protection, space-root/workspace-root/trash-root blocking, deep
// check of aggregate directories, restore destination re-check with
// exclusive create, EXDEV copy-verify-land with rollback, preview ok flag.
// Pinning convention (2026-12-25): workspace/archive/ and
// your_files/keep|archive/ are hard-protected whole subtrees — the user
// pins deliverables by moving them there; duplicate keeper prefers
// your_files/ and demotes feed/.
import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  cp, link, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, symlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import rules from "./rules.json";
import { keeperScore } from "./shared";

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
      dupTruncated: z.boolean(),
      inuseBytes: z.number(),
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
      ok: z.boolean(),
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
        z.object({
          trashPath: z.string(),
          ok: z.boolean(),
          error: z.string().nullable(),
          restoredPath: z.string().nullable().default(null),
        }),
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
  listTrash: {
    request: z.object({}),
    response: z.object({
      restricted: z.boolean(),
      entries: z.array(
        z.object({
          trashPath: z.string(),
          name: z.string(),
          kind: z.enum(["file", "dir"]),
          size: z.number(),
          mtimeMs: z.number(),
        }),
      ),
    }),
    timeoutMs: 60000,
  },
});

const HOME = homedir();
const WS = path.join(HOME, "workspace");
const TRASH_ROOT = path.join(HOME, ".local", "share", "kong-jian-qing-li", "trash");
const OWN_SPACE = path.join(WS, "ts-spaces", "kong-jian-qing-li");
const CACHE_ROOT = path.join(HOME, ".cache");
const BUN_CACHE = path.join(HOME, ".bun", "install", "cache");
const NPM_ROOT = path.join(HOME, ".npm");
const SCAN_ROOTS = [WS, CACHE_ROOT, BUN_CACHE, NPM_ROOT];
const MAX_DEPTH = rules.maxDepth;

function displayPath(abs: string): string {
  if (abs === HOME) return "~";
  if (abs.startsWith(HOME + path.sep)) return "~" + abs.slice(HOME.length);
  return abs;
}

function isUnder(abs: string, root: string): boolean {
  return abs === root || abs.startsWith(root + path.sep);
}
function isStrictlyUnder(abs: string, root: string): boolean {
  return abs.startsWith(root + path.sep);
}

function normalize(p: string): string {
  if (!p || p.includes("\0")) throw new Error("路径不合法");
  return path.normalize(path.resolve(p));
}

async function symlinkInChain(abs: string): Promise<boolean> {
  if (!isUnder(abs, HOME)) return true;
  const rel = path.relative(HOME, abs);
  let cur = HOME;
  const homeStat = await lstat(cur).catch(() => null);
  if (homeStat?.isSymbolicLink()) return true;
  if (!rel) return false;
  for (const seg of rel.split(path.sep)) {
    cur = path.join(cur, seg);
    const st = await lstat(cur).catch(() => null);
    if (st?.isSymbolicLink()) return true;
    if (!st) return false; // missing tail: existence checked separately
  }
  return false;
}

function actualSize(st: { size: number; blocks?: number }): number {
  return st.blocks && st.blocks > 0 ? st.blocks * 512 : st.size;
}

// Bounded-concurrency map: scanning never fans out unbounded Promise.all.
async function mapLimit<T, R>(
  list: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(list.length) as R[];
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const idx = next;
      next += 1;
      const item = list[idx] as T;
      results[idx] = await fn(item);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------- hard protection ----------
const PROTECTED_DIRS = [
  ...rules.protectedHomeDirs.map((d) => path.join(HOME, d)),
  ...rules.protectedWsDirs.map((d) => path.join(WS, d)),
  OWN_SPACE,
  TRASH_ROOT,
];
// Pinned deliverables: anything under your_files/keep/ or
// your_files/archive/ (subdirectory name matched case-insensitively) is
// hard-protected. The user unpins by moving the file out themselves.
const PINNED_SUBS = new Set(rules.pinnedYourFilesSubs);
const PINNED_ROOTS = rules.pinnedYourFilesSubs.map((d) => path.join(WS, "your_files", d));
function isPinned(abs: string): boolean {
  const relSegs = path.relative(WS, abs).split(path.sep);
  if (relSegs[0] !== "your_files" || relSegs.length < 2) return false;
  const sub = (relSegs[1] ?? "").toLowerCase();
  return PINNED_SUBS.has(sub);
}
const BLOCKED_ROOTS = new Set([
  HOME, WS, CACHE_ROOT, BUN_CACHE, NPM_ROOT, TRASH_ROOT, OWN_SPACE,
  ...rules.blockedWsPaths.map((segs) => path.join(WS, ...segs)),
  ...rules.blockedHomePaths.map((segs) => path.join(HOME, ...segs)),
]);
const PROTECTED_SEGMENTS = new Set(rules.protectedSegments);
const SPACE_BUILD_SEG = new RegExp(rules.spaceBuildSegPattern, "i");
const SPACE_ALLOWED_UNITS = new Set(rules.spaceAllowedUnits);
const PROTECTED_PROJECTS = new Set(rules.protectedProjects);
const CAUTION_TOOL_DIRS = rules.cautionToolDirs;
const CREDENTIAL_NAME = new RegExp(rules.credentialNamePattern, "i");
const DEEP_EXEMPT = new RegExp(rules.deepExemptPattern, "i");
const DEEP_CREDENTIAL = new RegExp(rules.deepCredentialPattern, "i");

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
  docs.push(await readTextSafe(path.join(HOME, "AGENTS.md")));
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
  for (const e of await readdir(WS, { withFileTypes: true }).catch(() => [])) {
    if (e.isFile() && e.name.endsWith(".md"))
      docs.push(await readTextSafe(path.join(WS, e.name)));
  }
  for (const base of ["ts-spaces", "goals"]) {
    const baseDir = path.join(WS, base);
    for (const e of await readdir(baseDir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory()) continue;
      for (const docName of ["AGENTS.md", "DATA-PLAN.md", "GOAL.md"])
        docs.push(await readTextSafe(path.join(baseDir, e.name, docName)));
    }
  }
  for (const project of rules.protectedProjects) {
    const projectDir = path.join(WS, project);
    for (const e of await readdir(projectDir, { withFileTypes: true }).catch(() => [])) {
      if (e.isFile() && e.name.endsWith(".md"))
        docs.push(await readTextSafe(path.join(projectDir, e.name)));
    }
  }
  const all = docs.join("\n");
  const re = /(?:~\/|\/home\/[^/\s"'`]+\/)?(workspace\/[^\s"'`，。、；：（()）】」<>]+)/g;
  for (const m of all.matchAll(re)) {
    const raw = (m[1] ?? "").replace(/[.,;:]+$/, "");
    if (!raw) continue;
    const abs = path.join(HOME, raw);
    const segs = raw.split("/").filter(Boolean);
    if (raw.endsWith("/") || !path.extname(raw)) {
      if (segs.length >= 4) dirs.push(abs.replace(/\/+$/, ""));
    } else {
      files.add(abs);
    }
  }
  for (const m of all.matchAll(/~\/(\.[^\s"'`，。、；：（()）】」<>]+)/g)) {
    const raw = (m[1] ?? "").replace(/[.,;:]+$/, "");
    if (raw && path.extname(raw)) files.add(path.join(HOME, raw));
  }
  for (const project of rules.protectedProjects) {
    const assetsDir = path.join(WS, project, "assets");
    for (const e of await readdir(assetsDir, { withFileTypes: true }).catch(() => [])) {
      if (e.isFile() && all.includes(e.name)) assetNames.add(e.name);
    }
  }
  return { files, dirs, assetNames };
}

function makeContainsProtected(ref: Referenced): (abs: string) => boolean {
  // Referenced files plus the pinned/archive roots: an ancestor directory
  // (e.g. your_files itself) must never ride along as one whole unit.
  const protectedPaths = [
    ...ref.files,
    ...ref.dirs,
    ...PINNED_ROOTS,
    path.join(WS, "archive"),
  ];
  return (abs: string): boolean =>
    // your_files itself is never a whole unit: it may hold a case-variant
    // pinned folder (Keep/Archive) the exact roots above would miss.
    abs === path.join(WS, "your_files") ||
    protectedPaths.some((p) => p.startsWith(abs + path.sep));
}

function makeIsProtected(ref: Referenced): (abs: string) => boolean {
  return (input: string): boolean => {
    const abs = normalize(input);
    if (BLOCKED_ROOTS.has(abs)) return true;
    for (const d of PROTECTED_DIRS) if (isUnder(abs, d)) return true;
    const segs = abs.split(path.sep);
    for (const seg of segs) {
      if (PROTECTED_SEGMENTS.has(seg) || SPACE_BUILD_SEG.test(seg)) return true;
    }
    if (isPinned(abs)) return true;
    const rel = path.relative(WS, abs);
    const relSegs = rel.startsWith("..") ? [] : rel.split(path.sep);
    if (relSegs[0] === "ts-spaces" && relSegs.length >= 2) {
      if (relSegs.length === 2) return true;
      const rest = relSegs.slice(2);
      if (!rest.some((seg) => SPACE_ALLOWED_UNITS.has(seg))) return true;
    }
    if (relSegs[0] === "space-versions" && relSegs.length > 2) return true;
    if (relSegs[0] === "file-versions" && relSegs.length > 2) return true;
    if (relSegs[0] === "goals" && relSegs.length >= 2) {
      if (relSegs.length === 2) return true;
      if (["files", "hidden_files", "GOAL.md", "references", "briefs", "crons"].includes(relSegs[2] ?? ""))
        return true;
    }
    if (PROTECTED_PROJECTS.has(relSegs[0] ?? "") && relSegs.length === 2 && abs.endsWith(".md")) return true;
    if (
      PROTECTED_PROJECTS.has(relSegs[0] ?? "") &&
      relSegs[1] === "assets" &&
      relSegs.length === 3 &&
      ref.assetNames.has(path.basename(abs))
    )
      return true;
    if (segs.includes("config") && !isUnder(abs, path.join(WS, "ts-spaces"))) return true;
    if (CREDENTIAL_NAME.test(path.basename(abs))) return true;
    if (ref.files.has(abs)) return true;
    for (const d of ref.dirs) if (isUnder(abs, d)) return true;
    return false;
  };
}

async function linkTargetProtected(linkPath: string): Promise<boolean> {
  let target: string;
  try {
    target = await readlink(linkPath);
  } catch {
    return true;
  }
  if (!path.isAbsolute(target))
    target = path.normalize(path.join(path.dirname(linkPath), target));
  if (!isUnder(target, HOME)) return false;
  if (PROTECTED_DIRS.some((d) => isUnder(target, d))) return true;
  if (isPinned(target)) return true;
  const segs = target.split(path.sep);
  if (segs.some((seg) => PROTECTED_SEGMENTS.has(seg))) return true;
  if (
    segs.some((seg) => SPACE_BUILD_SEG.test(seg)) &&
    !segs.includes("space-versions")
  ) {
    return true;
  }
  return CREDENTIAL_NAME.test(path.basename(target));
}

interface DeepResult {
  size: number;
  count: number;
  protectedReason: string | null;
  truncated: boolean;
}

// One walk over an aggregate directory: actual size, file count, and
// whether it contains anything that must never ride along in a whole-unit
// move (credentials, .git, cookies, wallets, protected-pointing links).
async function deepCheck(directory: string, strictConfig: boolean): Promise<DeepResult> {
  const inSpaceVersions = directory.split(path.sep).includes("space-versions");
  let size = 0;
  let count = 0;
  let seen = 0;
  let protectedReason: string | null = null;
  let truncated = false;
  const stack: { dir: string; depth: number }[] = [{ dir: directory, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop() as { dir: string; depth: number };
    if (current.depth > MAX_DEPTH) {
      truncated = true;
      continue;
    }
    const entries = await readdir(current.dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      seen += 1;
      if (seen > 200000) {
        truncated = true;
        stack.length = 0;
        break;
      }
      const p = path.join(current.dir, e.name);
      if (e.isSymbolicLink()) {
        count += 1;
        if (!protectedReason && (await linkTargetProtected(p)))
          protectedReason = `里面有指向受保护区的符号链接（${e.name}）`;
        continue;
      }
      if (e.isDirectory()) {
        if (
          PROTECTED_SEGMENTS.has(e.name) ||
          (SPACE_BUILD_SEG.test(e.name) && !inSpaceVersions)
        ) {
          if (!protectedReason) protectedReason = `里面有受保护目录（${e.name}）`;
          continue;
        }
        if (strictConfig && e.name === "config" && !protectedReason)
          protectedReason = "里面有 config 配置目录";
        stack.push({ dir: p, depth: current.depth + 1 });
      } else if (e.isFile()) {
        const st = await lstat(p).catch(() => null);
        if (!st) continue;
        size += actualSize(st);
        count += 1;
        if (!protectedReason && !DEEP_EXEMPT.test(e.name)) {
          if (DEEP_CREDENTIAL.test(e.name)) {
            protectedReason = `里面有疑似凭证文件（${e.name}）`;
          } else if (e.name === ".npmrc") {
            const text = await readTextSafe(p);
            if (/_authToken|_password/.test(text.slice(0, 65536)))
              protectedReason = "里面有带令牌的 .npmrc";
          } else if (strictConfig && /^config\.(json|ya?ml|toml|ini)$/i.test(e.name)) {
            protectedReason = `里面有配置文件（${e.name}）`;
          }
        }
      } else if (!protectedReason) {
        protectedReason = `里面有特殊文件（${e.name}）`;
      }
    }
  }
  if (truncated && !protectedReason)
    protectedReason = "目录太大，无法确认里面没有受保护文件";
  return { size, count, protectedReason, truncated };
}

function strictConfigFor(abs: string, name: string): boolean {
  const parent = path.dirname(abs);
  return (
    parent === CACHE_ROOT || parent === NPM_ROOT || parent === BUN_CACHE ||
    name === "logs" || name === ".logs" || name === ".cache"
  );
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

const GREEN_CACHE_DIRS = new Set(rules.greenCacheDirs);
const IMAGE_EXT = new Set(rules.imageExt);
const VIDEO_EXT = new Set(rules.videoExt);
const AUDIO_EXT = new Set(rules.audioExt);
const INSTALLER_EXT = new Set(rules.installerExt);
const ARCHIVE_EXT = new Set(rules.archiveExt);
const TEMP_EXT = new Set(rules.tempExt);
const SAFE_CACHE_CHILDREN = new Set(rules.safeCacheChildren);
const SENSITIVE_CACHE_CHILD = new RegExp(rules.sensitiveCacheChildPattern, "i");
const PROJECT_MARKERS = rules.projectMarkers;
const INUSE_CATEGORY = rules.inuseCategory;

function extOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".tar.gz")) return ".tar.gz";
  return path.extname(lower);
}

async function hasProjectMarker(dir: string): Promise<boolean> {
  for (const marker of PROJECT_MARKERS) {
    const st = await lstat(path.join(dir, marker)).catch(() => null);
    if (st?.isFile()) return true;
  }
  return false;
}

interface DirRule {
  tier: "green" | "yellow";
  category: string;
  reason: string;
}

async function dirRule(abs: string, name: string): Promise<DirRule | null> {
  const relSegs = path.relative(WS, abs).split(path.sep);
  const parent = path.dirname(abs);
  if (parent === CACHE_ROOT) {
    if (SENSITIVE_CACHE_CHILD.test(name))
      return {
        tier: "yellow",
        category: "程序缓存（含设置/会话）",
        reason: "这个缓存里可能有登录会话或程序设置，先看一眼再决定，删了可能要重新登录",
      };
    if (SAFE_CACHE_CHILDREN.has(name))
      return { tier: "green", category: "缓存", reason: "可重建的缓存，删掉后程序会自动重新生成" };
    return { tier: "yellow", category: "程序缓存", reason: "不确定里面有没有要留的设置，先看一眼再决定" };
  }
  if (parent === NPM_ROOT) {
    if (name === "_cacache")
      return { tier: "green", category: "缓存", reason: "npm 下载缓存，删掉后会自动重新下载" };
    if (name === "_npx")
      return { tier: "yellow", category: "npx 缓存", reason: "npx 临时装的工具包，删了下次用会重新下载" };
    if (name === "_logs")
      return { tier: "yellow", category: "日志", reason: "npm 运行日志，删掉不影响使用" };
    return { tier: "yellow", category: "npm 数据", reason: "npm 的数据目录，先看一眼再决定" };
  }
  if (parent === BUN_CACHE)
    return { tier: "green", category: "缓存", reason: "bun 下载缓存，删掉后会自动重新下载" };
  if (GREEN_CACHE_DIRS.has(name) || name === ".cache")
    return { tier: "green", category: "缓存", reason: "可重建的缓存，删掉后程序会自动重新生成" };
  if (relSegs[0] === "file-versions" && relSegs.length === 2)
    return { tier: "green", category: "历史版本", reason: "文件的历史版本快照，不影响当前文件" };
  if (relSegs[0] === "space-versions" && relSegs.length === 2)
    return {
      tier: "yellow",
      category: "空间历史版本",
      reason: "这个空间的历史版本快照，删了就回不到旧版；先看一眼确认不用回滚再勾",
    };
  if (relSegs[0] === "ts-spaces" && relSegs.length === 3 && name === "audits")
    return { tier: "green", category: "审计截图", reason: "空间构建审计的截图记录" };
  if (name === "node_modules") {
    const inUse = relSegs[0] === "ts-spaces" || (await hasProjectMarker(parent));
    return inUse
      ? {
          tier: "yellow",
          category: INUSE_CATEGORY,
          reason: "这个项目正在用的依赖包，删了项目就跑不起来，要重装才能恢复；不计入能清总量",
        }
      : {
          tier: "yellow",
          category: "依赖包",
          reason: "Node 依赖包，可重新安装恢复；删除后该项目暂时跑不起来",
        };
  }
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
  if (name === ".next" || name === ".nuxt" || name === ".svelte-kit")
    return { tier: "yellow", category: "构建产物", reason: "前端构建产物，删了下次运行要重新构建" };
  if (
    (name === "dist" || name === "build" || name === "out" || name === "target") &&
    (await hasProjectMarker(parent))
  )
    return {
      tier: "yellow",
      category: "构建产物",
      reason: "项目构建产物，可重新构建生成；确认不是要发布的成品再删",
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
  const segs = path.relative(WS, abs).split(path.sep);
  const top = segs[0] ?? "";
  const ext = extOf(name);
  if (TEMP_EXT.has(ext) || name === ".DS_Store" || name === "Thumbs.db" || name.endsWith("~"))
    return { tier: "green", category: "临时文件", reason: "临时文件，删掉无影响" };
  if (ext === ".bak" || ext === ".orig" || ext === ".old")
    return { tier: "yellow", category: "备份文件", reason: "备份/旧版本文件，确认现行文件没问题再删" };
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
  if ((top === "user" && segs[1] === "files") || (top === "feed" && segs[1] === "media")) {
    if (isMedia)
      return { tier: "yellow", category: "媒体库素材", reason: "媒体库里的素材，先预览确认还要不要" };
  }
  if (PROTECTED_PROJECTS.has(top) && segs[1] === "assets" && isMedia)
    return {
      tier: "yellow",
      category: "项目素材（未被引用）",
      reason: "项目素材，未被记忆或项目档案引用；被引用的已自动保护",
    };
  if (top === "your_files" && isMedia)
    return { tier: "yellow", category: "你的文件", reason: "你文件区里的媒体，先预览确认" };
  if (CAUTION_TOOL_DIRS.some((t) => top === t.dir && segs[1] === t.subdir))
    return { tier: "yellow", category: "测试输出", reason: "工具测试时产生的输出文件" };
  if ((top === "voice" || top === "voices") && isMedia)
    return { tier: "yellow", category: "语音素材", reason: "语音素材，先预览确认" };
  if (isMedia && size >= 5 * 1024 * 1024)
    return { tier: "yellow", category: "大媒体文件", reason: "较大的媒体文件，先预览确认" };
  return null;
}

const MAX_ITEMS_PER_TIER = rules.maxItemsPerTier;

interface Standalone {
  path: string;
  name: string;
  size: number;
  logicalSize: number;
  mtimeMs: number;
}

async function scanAll() {
  const ref = await collectReferenced();
  const isProtected = makeIsProtected(ref);
  const containsProtected = makeContainsProtected(ref);
  const items: ScanItem[] = [];
  const standalone: Standalone[] = [];
  let greenBytes = 0;
  let yellowBytes = 0;
  let greenCount = 0;
  let yellowCount = 0;
  let inuseBytes = 0;
  let totalBytes = 0;
  const skipped = { count: 0, bytes: 0 };
  const notes: string[] = [];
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
    if (item.category === INUSE_CATEGORY) {
      inuseBytes += item.size;
      yellowCount += 1;
    } else if (item.tier === "green") {
      greenBytes += item.size;
      greenCount += 1;
    } else if (item.tier === "yellow") {
      yellowBytes += item.size;
      yellowCount += 1;
    }
  };

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) {
      if (!notes.some((n) => n.includes("深度")))
        notes.push(`有文件夹嵌套超过 ${MAX_DEPTH} 层，更深的没扫`);
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    await mapLimit(entries, 8, async (e) => {
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) return;
      if (isProtected(abs)) {
        const relSegs = path.relative(WS, abs).split(path.sep);
        const descendable =
          !isUnder(abs, OWN_SPACE) &&
          (abs === path.join(WS, "ts-spaces") ||
            abs === path.join(WS, "space-versions") ||
            (relSegs[0] === "ts-spaces" && relSegs.length <= 3) ||
            (relSegs[0] === "goals" && relSegs.length === 2));
        if (descendable && e.isDirectory()) await walk(abs, depth + 1);
        return;
      }
      if (e.isDirectory()) {
        const rule = await dirRule(abs, e.name);
        if (rule) {
          const deep = await deepCheck(abs, strictConfigFor(abs, e.name));
          attribute(abs, deep.size, true);
          if (deep.protectedReason || containsProtected(abs)) {
            const parent = path.dirname(abs);
            if (
              ["node_modules", ".venv", "venv", "squashfs-root"].includes(e.name) ||
              parent === CACHE_ROOT || parent === NPM_ROOT || parent === BUN_CACHE ||
              abs.split(path.sep).includes("space-versions")
            ) {
              skipped.count += 1;
              skipped.bytes += deep.size;
              return;
            }
            await walk(abs, depth + 1);
            return;
          }
          const st = await lstat(abs).catch(() => null);
          if (deep.size > 0)
            push({
              path: abs,
              name: e.name,
              displayPath: displayPath(abs),
              kind: "dir",
              tier: rule.tier,
              category: rule.category,
              reason: rule.reason,
              size: deep.size,
              mtimeMs: st ? Math.round(st.mtimeMs) : 0,
              fileCount: deep.count,
              groupKey: null,
            });
          return;
        }
        await walk(abs, depth + 1);
      } else if (e.isFile()) {
        const st = await lstat(abs).catch(() => null);
        if (!st) return;
        const size = actualSize(st);
        attribute(abs, size, false);
        standalone.push({
          path: abs, name: e.name, size, logicalSize: st.size,
          mtimeMs: Math.round(st.mtimeMs),
        });
        const rule = fileRule(abs, e.name, st.size);
        if (rule && size > 0)
          push({
            path: abs,
            name: e.name,
            displayPath: displayPath(abs),
            kind: "file",
            tier: rule.tier,
            category: rule.category,
            reason: rule.reason,
            size,
            mtimeMs: Math.round(st.mtimeMs),
            fileCount: 1,
            groupKey: null,
          });
      }
      // special files are never listed
    });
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
    if (root !== HOME && st?.isDirectory() && !st.isSymbolicLink()) await walk(root, 0);
  }

  standalone.sort((a, b) => b.size - a.size);
  const red: ScanItem[] = standalone.slice(0, 40).map((f) => ({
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
  }));

  // Duplicates: same logical size -> head/tail 64KB pre-hash -> full hash
  // only for collisions. No upper size limit; bounded concurrency + caps,
  // truncation reported to the UI instead of hidden.
  const bySize = new Map<number, Standalone[]>();
  for (const f of standalone) {
    if (f.logicalSize < 1024 * 1024) continue;
    const list = bySize.get(f.logicalSize) ?? [];
    list.push(f);
    bySize.set(f.logicalSize, list);
  }
  const preHash = async (f: Standalone): Promise<string | null> => {
    try {
      const fh = await open(f.path, "r");
      try {
        const hash = createHash("sha256");
        const head = Buffer.alloc(Math.min(65536, f.logicalSize));
        await fh.read(head, 0, head.length, 0);
        hash.update(head);
        if (f.logicalSize > 131072) {
          const tail = Buffer.alloc(65536);
          await fh.read(tail, 0, tail.length, f.logicalSize - 65536);
          hash.update(tail);
        }
        return hash.digest("hex");
      } finally {
        await fh.close();
      }
    } catch {
      return null;
    }
  };
  const fullHash = (p: string): Promise<string | null> =>
    new Promise((resolve) => {
      const hash = createHash("sha256");
      const stream = createReadStream(p);
      stream.on("data", (chunk) => hash.update(chunk));
      stream.on("end", () => resolve(hash.digest("hex")));
      stream.on("error", () => resolve(null));
    });
  let dupTruncated = false;
  let candidates = [...bySize.values()].filter((l) => l.length >= 2).flat();
  candidates.sort((a, b) => b.logicalSize - a.logicalSize);
  if (candidates.length > 2000) {
    dupTruncated = true;
    candidates = candidates.slice(0, 2000);
  }
  const preGroups = new Map<string, Standalone[]>();
  const preDigests = await mapLimit(candidates, 4, preHash);
  candidates.forEach((f, i) => {
    const digest = preDigests[i];
    if (!digest) return;
    const key = `${f.logicalSize}:${digest}`;
    const list = preGroups.get(key) ?? [];
    list.push(f);
    preGroups.set(key, list);
  });
  const finalists = [...preGroups.values()]
    .filter((l) => l.length >= 2)
    .flat()
    .sort((a, b) => b.logicalSize - a.logicalSize);
  const capped: Standalone[] = [];
  let hashedBytes = 0;
  for (const f of finalists) {
    if (capped.length >= 400 || hashedBytes + f.logicalSize > 8 * 1024 ** 3) {
      dupTruncated = true;
      continue;
    }
    capped.push(f);
    hashedBytes += f.logicalSize;
  }
  const dupGroups = new Map<string, Standalone[]>();
  const fullDigests = await mapLimit(capped, 4, (f) => fullHash(f.path));
  capped.forEach((f, i) => {
    const digest = fullDigests[i];
    if (!digest) return;
    const key = `${f.logicalSize}:${digest}`;
    const list = dupGroups.get(key) ?? [];
    list.push(f);
    dupGroups.set(key, list);
  });
  const countedPaths = new Set(
    items
      .filter((i) => i.tier !== "red" && i.category !== INUSE_CATEGORY)
      .map((i) => i.path),
  );
  const dupItems: ScanItem[] = [];
  let dupWastedBytes = 0;
  let dupGroupCount = 0;
  const groups = [...dupGroups.entries()]
    .filter(([, list]) => list.length >= 2)
    .sort(
      (a, b) =>
        b[1].slice(1).reduce((s, x) => s + x.size, 0) -
        a[1].slice(1).reduce((s, x) => s + x.size, 0),
    );
  if (groups.length > 50) dupTruncated = true;
  for (const [key, list] of groups.slice(0, 50)) {
    dupGroupCount += 1;
    const ordered = [...list].sort(
      (a, b) =>
        keeperScore(displayPath(a.path), a.name) - keeperScore(displayPath(b.path), b.name) ||
        a.mtimeMs - b.mtimeMs,
    );
    dupWastedBytes += ordered
      .slice(1)
      .filter((x) => !countedPaths.has(x.path))
      .reduce((s, x) => s + x.size, 0);
    if (ordered.length > 20) dupTruncated = true;
    // Size prefix included: a bare hash prefix could merge two groups of
    // different sizes in the client/keeper grouping.
    const groupKey = `${key.split(":")[0] ?? "0"}-${key.split(":")[1]?.slice(0, 16) ?? key}`;
    for (const f of ordered.slice(0, 20)) {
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

  const byTier = (tier: ScanItem["tier"]) =>
    items.filter((i) => i.tier === tier).sort((a, b) => b.size - a.size);
  const green = byTier("green");
  const yellow = byTier("yellow");
  if (green.length > MAX_ITEMS_PER_TIER)
    notes.push(`无风险项共 ${green.length} 个，只列最大的 ${MAX_ITEMS_PER_TIER} 个`);
  if (yellow.length > MAX_ITEMS_PER_TIER)
    notes.push(`谨慎项共 ${yellow.length} 个，只列最大的 ${MAX_ITEMS_PER_TIER} 个`);
  if (skipped.count > 0)
    notes.push(
      `另有 ${skipped.count} 个目录（约 ${Math.round(skipped.bytes / 1048576)} MB）因里面含受保护内容，未列入可清`,
    );
  return {
    scannedAtMs: Date.now(),
    greenBytes,
    yellowBytes,
    greenCount,
    yellowCount,
    redCount: red.length,
    truncatedNote: notes.length ? notes.join("；") : null,
    totalBytes,
    topDirs: [...topDirMap.values()].sort((a, b) => b.size - a.size).slice(0, 30),
    dupWastedBytes,
    dupGroupCount,
    dupTruncated,
    inuseBytes,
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

// ---------- operation-layer validation ----------
async function validateOperable(
  input: string,
  fromTrash: boolean,
  // Batch callers collect the referenced set once and pass it in;
  // re-reading every memory/project doc per item made big batches crawl.
  ref?: Referenced,
): Promise<{ normalized: string; isDir: boolean; size: number; mtimeMs: number }> {
  const normalized = normalize(input);
  if (normalized !== input.replace(/\/+$/, ""))
    throw new Error("路径不规范，已拒绝");
  if (await symlinkInChain(normalized))
    throw new Error("路径里有符号链接，已拒绝（防链接绕过保护）");
  if (fromTrash) {
    const rel = path.relative(TRASH_ROOT, normalized);
    if (rel.startsWith("..") || rel.split(path.sep).length !== 2)
      throw new Error("不在回收站的严格子目录内，已拒绝");
  } else {
    if (BLOCKED_ROOTS.has(normalized)) throw new Error("这是根目录/空间根目录，不能动");
    if (!SCAN_ROOTS.some((r) => isStrictlyUnder(normalized, r)))
      throw new Error("不在可清理范围内");
    const referenced = ref ?? (await collectReferenced());
    if (makeIsProtected(referenced)(normalized)) throw new Error("受保护文件，拒绝操作");
    if (makeContainsProtected(referenced)(normalized))
      throw new Error("里面有被引用的受保护文件，拒绝整包操作");
  }
  const st = await lstat(normalized).catch(() => null);
  if (!st) throw new Error("文件已不存在，可能已被移动或删除");
  if (!st.isFile() && !st.isDirectory())
    throw new Error("特殊文件（链接/设备/管道），拒绝操作");
  return {
    normalized,
    isDir: st.isDirectory(),
    size: actualSize(st),
    mtimeMs: Math.round(st.mtimeMs),
  };
}

// ---------- preview ----------
const CONTENT_TYPES: Record<string, string> = rules.contentTypes;
const TEXT_EXT = new Set(rules.textExt);

async function previewPath(input: string, fromTrash: boolean) {
  const empty = {
    contentType: null as string | null,
    dataBase64: null as string | null,
    text: null as string | null,
    entries: [] as { name: string; kind: "file" | "dir"; size: number }[],
    entryCount: 0,
    note: null as string | null,
  };
  let normalized: string;
  let isDir: boolean;
  let size: number;
  let mtimeMs: number;
  try {
    ({ normalized, isDir, size, mtimeMs } = await validateOperable(input, fromTrash));
  } catch (err) {
    return {
      ...empty,
      kind: "other" as const,
      size: 0,
      mtimeMs: 0,
      ok: false,
      note: err instanceof Error ? err.message : "没能打开预览",
    };
  }
  const base = { ...empty, mtimeMs };
  if (isDir) {
    const deep = await deepCheck(normalized, false);
    const entries = await readdir(normalized, { withFileTypes: true }).catch(() => []);
    // Size-sort across (nearly) all entries, not just the first 300 in
    // readdir order — the largest file must not hide past the cutoff.
    const listed = await mapLimit(entries.slice(0, 5000), 8, async (e) => {
      const s = await lstat(path.join(normalized, e.name)).catch(() => null);
      const dir = e.isDirectory() && !e.isSymbolicLink();
      return {
        name: e.name,
        kind: dir ? ("dir" as const) : ("file" as const),
        size: dir || !s ? 0 : actualSize(s),
      };
    });
    listed.sort((a, b) => b.size - a.size);
    return {
      ...base,
      kind: "dir" as const,
      size: deep.size,
      entries: listed.slice(0, 50),
      entryCount: entries.length,
      note:
        entries.length > 5000
          ? `共 ${entries.length} 项，只看了前 5000 项里最大的 50 项`
          : entries.length > 50
            ? `共 ${entries.length} 项，只显示最大的 50 项`
            : null,
      ok: true,
    };
  }
  const st = await lstat(normalized).catch(() => null);
  if (!st)
    return {
      ...base,
      kind: "other" as const,
      size: 0,
      note: "文件已不存在，可能刚被移动或删除",
      ok: false,
    };
  const ext = extOf(path.basename(normalized));
  const contentType = CONTENT_TYPES[ext] ?? null;
  const fileBase = { ...base, size, contentType };
  // Too-large media still counts as previewed (path/size/reason shown,
  // like installers): ok=false here made large photos/videos permanently
  // unselectable, since selection requires a successful preview.
  if (IMAGE_EXT.has(ext) && ext !== ".heic") {
    if (st.size > 12 * 1024 * 1024)
      return {
        ...fileBase,
        kind: "image" as const,
        note: "图片太大，没法在这里打开，只能看路径和大小；确认是它再勾选",
        ok: true,
      };
    const buf = await readFile(normalized).catch(() => null);
    if (!buf)
      return { ...fileBase, kind: "image" as const, note: "打开失败，请重试", ok: false };
    return { ...fileBase, kind: "image" as const, dataBase64: buf.toString("base64"), ok: true };
  }
  if (VIDEO_EXT.has(ext) || AUDIO_EXT.has(ext)) {
    const kind = VIDEO_EXT.has(ext) ? ("video" as const) : ("audio" as const);
    if (st.size > 80 * 1024 * 1024)
      return {
        ...fileBase,
        kind,
        note: "文件太大，没法在这里播放，只能看路径和大小；确认是它再勾选",
        ok: true,
      };
    const buf = await readFile(normalized).catch(() => null);
    if (!buf)
      return { ...fileBase, kind, note: "打开失败，请重试", ok: false };
    return { ...fileBase, kind, dataBase64: buf.toString("base64"), ok: true };
  }
  if (TEXT_EXT.has(ext) || st.size <= 2 * 1024 * 1024) {
    const fh = await open(normalized, "r").catch(() => null);
    if (!fh)
      return { ...fileBase, kind: "other" as const, note: "打开失败，请重试", ok: false };
    try {
      const buf = Buffer.alloc(Math.min(8192, st.size));
      await fh.read(buf, 0, buf.length, 0);
      if (!buf.includes(0))
        return {
          ...fileBase,
          kind: "text" as const,
          text: buf.toString("utf8"),
          note: st.size > buf.length ? "只显示开头 8KB" : null,
          ok: true,
        };
    } catch {
      return { ...fileBase, kind: "other" as const, note: "打开失败，请重试", ok: false };
    } finally {
      await fh.close();
    }
  }
  return {
    ...fileBase,
    kind: "other" as const,
    note: "这种文件无法预览内容，只能看路径和大小",
    ok: true,
  };
}

// ---------- trash operations ----------
async function pathSize(abs: string): Promise<number> {
  const st = await lstat(abs).catch(() => null);
  if (!st) return 0;
  return st.isDirectory() ? (await deepCheck(abs, false)).size : actualSize(st);
}

function randSuffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

// Logical tree stats for EXDEV copy verification: physical block counts
// (st.blocks * 512) legitimately differ across filesystems or mount options,
// so compare directory count, non-directory count and logical st.size sum.
// Read/stat errors throw instead of being skipped: a tree that cannot be
// fully inspected must fail verification and roll back, never pass by
// omission. Symlinks are counted by their own lstat size, never followed.
async function logicalTreeStats(
  root: string,
): Promise<{ dirs: number; count: number; bytes: number }> {
  let dirs = 0;
  let count = 0;
  let bytes = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const st = await lstat(full);
      if (st.isDirectory()) {
        dirs += 1;
        stack.push(full);
      } else {
        count += 1;
        bytes += st.size;
      }
    }
  }
  return { dirs, count, bytes };
}

async function verifyCopy(src: string, dest: string): Promise<void> {
  const srcSt = await lstat(src);
  const destSt = await lstat(dest);
  if (srcSt.isDirectory()) {
    const s = await logicalTreeStats(src);
    const d = await logicalTreeStats(dest);
    if (s.dirs !== d.dirs || s.count !== d.count || s.bytes !== d.bytes)
      throw new Error("复制校验不一致，已回滚");
  } else if (srcSt.size !== destSt.size) {
    throw new Error("复制校验不一致，已回滚");
  }
}

// Move with EXDEV rollback: copy to temp beside dest, verify, land
// atomically, then remove source. Any failure removes the copy and leaves
// the source untouched — no half copies, no duplicates.
async function movePath(src: string, dest: string): Promise<void> {
  await mkdir(path.dirname(dest), { recursive: true });
  if (await lstat(dest).catch(() => null))
    throw new Error("目标位置已有同名文件，未覆盖");
  try {
    await rename(src, dest);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
  }
  const srcSt = await lstat(src);
  if (srcSt.isSymbolicLink()) {
    await symlink(await readlink(src), dest);
    await rm(src);
    return;
  }
  const tmp = `${dest}.tmp-${randSuffix()}`;
  try {
    // verbatimSymlinks: without it cp rewrites relative links to absolute
    // targets under the old source path, which breaks once the source is
    // removed (and makes logical-size verification fail on link length).
    await cp(src, tmp, { recursive: true, dereference: false, verbatimSymlinks: true });
    await verifyCopy(src, tmp);
    await rename(tmp, dest);
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  try {
    await rm(src, { recursive: true });
  } catch {
    await rm(dest, { recursive: true, force: true }).catch(() => {});
    throw new Error("源文件删除失败，已回滚，未留双份");
  }
}

// Restore move that can never overwrite: files land via atomic exclusive
// link; directories via exclusive mkdir + child moves with rollback.
async function movePathExclusive(src: string, dest: string): Promise<void> {
  const parent = path.dirname(dest);
  // Check before creating anything: mkdir through a symlinked parent
  // would create directories inside the link target before we refuse.
  if (await symlinkInChain(parent))
    throw new Error("原位置路径里有符号链接，已拒绝恢复");
  await mkdir(parent, { recursive: true });
  if (await symlinkInChain(parent))
    throw new Error("原位置路径里有符号链接，已拒绝恢复");
  if (await lstat(dest).catch(() => null))
    throw new Error("原位置已有同名文件，未覆盖");
  const srcSt = await lstat(src);
  if (srcSt.isFile()) {
    try {
      await link(src, dest);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new Error("原位置已有同名文件，未覆盖");
      if (code !== "EXDEV") throw err;
      const tmp = `${dest}.tmp-${randSuffix()}`;
      try {
        await cp(src, tmp);
        await verifyCopy(src, tmp);
        await link(tmp, dest);
      } catch (linkErr) {
        await rm(tmp, { force: true }).catch(() => {});
        if ((linkErr as NodeJS.ErrnoException).code === "EEXIST") {
          throw new Error("原位置已有同名文件，未覆盖");
        }
        throw linkErr;
      }
      await rm(tmp, { force: true });
    }
    try {
      await rm(src);
    } catch {
      await rm(dest, { force: true }).catch(() => {});
      throw new Error("恢复时源文件删除失败，已回滚");
    }
    return;
  }
  await mkdir(dest); // exclusive: throws if it appeared meanwhile
  const moved: string[] = [];
  try {
    const entries = await readdir(src);
    for (const name of entries) {
      await movePath(path.join(src, name), path.join(dest, name));
      moved.push(name);
    }
    await rm(src, { recursive: false });
  } catch (err) {
    for (const name of moved) {
      await movePath(path.join(dest, name), path.join(src, name)).catch(() => {});
    }
    await rm(dest, { recursive: false }).catch(() => {});
    throw err;
  }
}

export const handlers = definePrivilegedHandlers(Contracts, {
  scan: async () => scanAll(),
  preview: async (args) => previewPath(args.path, args.fromTrash),
  moveToTrash: async (args) => {
    const results = [];
    const ref = await collectReferenced();
    for (const item of args.items) {
      let stampDir: string | null = null;
      try {
        const { normalized, isDir } = await validateOperable(item.path, false, ref);
        if (isDir) {
          const deep = await deepCheck(
            normalized,
            strictConfigFor(normalized, path.basename(normalized)),
          );
          if (deep.protectedReason)
            throw new Error(`整包里有受保护内容（${deep.protectedReason}），拒绝整目录移动`);
        }
        const size = await pathSize(normalized);
        const stamp = `${Date.now()}-${randSuffix().slice(0, 6)}`;
        stampDir = path.join(TRASH_ROOT, stamp);
        await mkdir(TRASH_ROOT, { recursive: true });
        await mkdir(stampDir);
        const dest = path.join(stampDir, path.basename(normalized));
        await movePath(normalized, dest);
        results.push({ path: item.path, ok: true, trashPath: dest, size, error: null });
      } catch (err) {
        // A failed move must not leave an empty stamp dir in the trash.
        if (stampDir) await rm(stampDir, { recursive: false }).catch(() => {});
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
    const ref = await collectReferenced();
    for (const item of args.items) {
      try {
        const { normalized: trashPath } = await validateOperable(item.trashPath, true);
        const dest = normalize(item.originalPath);
        if (dest !== item.originalPath.replace(/\/+$/, ""))
          throw new Error("原位置路径不规范，已拒绝恢复");
        // Reconcile-registered orphans have originalPath === trashPath;
        // TRASH_ROOT is outside SCAN_ROOTS, so route them straight to
        // ~/workspace/restored/<basename> instead of rejecting.
        const isOrphan = dest === trashPath;
        if (!isOrphan) {
          if (BLOCKED_ROOTS.has(dest) || !SCAN_ROOTS.some((r) => isStrictlyUnder(dest, r)))
            throw new Error("原位置不在可恢复范围内，已拒绝");
          if (makeIsProtected(ref)(dest))
            throw new Error("原位置现在是受保护位置，已拒绝恢复");
        }
        if (CREDENTIAL_NAME.test(path.basename(dest)))
          throw new Error("原位置是凭证类文件名，已拒绝恢复");
        let finalDest = dest;
        if (isOrphan) {
          finalDest = path.join(WS, "restored", path.basename(dest));
          if (await lstat(finalDest).catch(() => null)) {
            const ext = path.extname(finalDest);
            const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
            finalDest = ext
              ? finalDest.slice(0, -ext.length) + `-${stamp}` + ext
              : `${finalDest}-${stamp}`;
          }
        } else if (await lstat(dest).catch(() => null)) {
          // Conflict isolation: never overwrite; restore under
          // ~/workspace/restored/<relative path>, timestamp on clash.
          const rel = isUnder(dest, WS)
            ? path.relative(WS, dest)
            : path.relative(HOME, dest).replace(/^\.\.(\/|$)/, "");
          finalDest = path.join(WS, "restored", rel);
          if (await lstat(finalDest).catch(() => null)) {
            const ext = path.extname(finalDest);
            const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
            finalDest = ext
              ? finalDest.slice(0, -ext.length) + `-${stamp}` + ext
              : `${finalDest}-${stamp}`;
          }
        }
        await movePathExclusive(trashPath, finalDest);
        await rm(path.dirname(trashPath), { recursive: false }).catch(() => {});
        results.push({ trashPath: item.trashPath, ok: true, error: null, restoredPath: finalDest });
      } catch (err) {
        results.push({
          trashPath: item.trashPath,
          ok: false,
          error: err instanceof Error ? err.message : "恢复失败",
          restoredPath: null,
        });
      }
    }
    return { results };
  },
  purgeTrash: async (args) => {
    const results = [];
    for (const item of args.items) {
      try {
        const { normalized } = await validateOperable(item.trashPath, true);
        const freedBytes = await pathSize(normalized);
        await rm(normalized, { recursive: true });
        if (await lstat(normalized).catch(() => null))
          throw new Error("彻底删除未完成，文件还在回收站");
        await rm(path.dirname(normalized), { recursive: false }).catch(() => {});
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
  listTrash: async () => {
    const entries: { trashPath: string; name: string; kind: "file" | "dir"; size: number; mtimeMs: number }[] = [];
    let stamps;
    try {
      stamps = await readdir(TRASH_ROOT, { withFileTypes: true });
    } catch {
      // Parent visible but trash dir absent = genuinely empty; parent
      // invisible = restricted sandbox, caller must not reconcile ghosts.
      const parentOk = await lstat(path.dirname(TRASH_ROOT)).catch(() => null);
      return { restricted: !parentOk, entries };
    }
    for (const stamp of stamps) {
      if (!stamp.isDirectory()) continue;
      const dir = path.join(TRASH_ROOT, stamp.name);
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const full = path.join(dir, e.name);
        const st = await lstat(full).catch(() => null);
        if (!st) continue;
        entries.push({
          trashPath: full,
          name: e.name,
          kind: e.isDirectory() ? "dir" : "file",
          size: await pathSize(full).catch(() => st.size),
          mtimeMs: st.mtimeMs,
        });
      }
    }
    return { restricted: false, entries };
  },
});
