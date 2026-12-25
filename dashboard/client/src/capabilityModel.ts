import { daysSince, fmtDay, type CapabilityUpdateRequest, type Dashboard, type PinKind, type Snapshot } from "./shared";

export type CapabilityEntry = Dashboard["capabilityEntries"][number];
export type CapabilityCategory = NonNullable<CapabilityEntry["category"]>;
export type CapabilityOrigin = NonNullable<CapabilityEntry["origin"]>;
export type CapabilityStatus = NonNullable<CapabilityEntry["status"]>;

export const CAPABILITY_CATEGORIES: CapabilityCategory[] = [
  "视频与媒体",
  "文档与办公",
  "项目与运营",
  "生活服务",
  "财务",
  "健康",
  "沟通与社交",
  "系统与工具",
];
export const CAPABILITY_ORIGINS: CapabilityOrigin[] = [
  "系统自带",
  "自定义技能",
  "GitHub外装",
  "已连接服务",
  "我们建的空间",
];
export const CAPABILITY_STATUSES: CapabilityStatus[] = ["常用", "偶尔", "没用过", "待更新"];

// System skill name -> [Chinese display name, category].
export const SKILL_META: Record<string, [string, CapabilityCategory]> = {
  "advertising-campaigns": ["广告投放", "项目与运营"],
  "business-brief": ["生意简报", "项目与运营"],
  "business-finance": ["小生意财务", "财务"],
  "custom-connector-setup": ["自定义连接器", "系统与工具"],
  "customer-outreach": ["客户外联", "项目与运营"],
  "device-data": ["设备数据", "系统与工具"],
  documents: ["文档处理", "文档与办公"],
  "email-management": ["邮件管理", "文档与办公"],
  "event-tickets": ["活动票务", "生活服务"],
  "experience-booking": ["体验活动预订", "生活服务"],
  "file-hosting": ["文件托管", "系统与工具"],
  "financial-planning": ["财务规划", "财务"],
  "fitness-tracking": ["运动健康追踪", "健康"],
  "flight-booking": ["机票预订", "生活服务"],
  "flight-tracking": ["航班追踪", "生活服务"],
  "food-ordering": ["外卖点餐", "生活服务"],
  forget: ["遗忘记忆", "系统与工具"],
  "form-design": ["表单设计", "文档与办公"],
  generate_podcast: ["播客制作", "视频与媒体"],
  goals: ["目标管理", "项目与运营"],
  groceries: ["买菜购物", "生活服务"],
  "health-review": ["健康档案", "健康"],
  "home-control": ["智能家居", "系统与工具"],
  "home-search": ["找房", "生活服务"],
  "hotel-booking": ["酒店预订", "生活服务"],
  "image-search": ["图片搜索", "视频与媒体"],
  "knowledge-organization": ["知识整理", "文档与办公"],
  "live-page-checks": ["实时页面核查", "生活服务"],
  marketplaces: ["二手交易", "生活服务"],
  "media-library": ["照片库", "视频与媒体"],
  "meeting-follow-up": ["会议跟进", "文档与办公"],
  messaging: ["代发消息", "沟通与社交"],
  "mortgage-comparison": ["房贷比较", "财务"],
  "muse-early-access": ["抢先体验", "系统与工具"],
  "muse-feedback": ["反馈提交", "系统与工具"],
  muse_db: ["内部数据查询", "系统与工具"],
  "music-discovery": ["音乐发现", "沟通与社交"],
  "place-discovery": ["找地点", "生活服务"],
  "proactive-work": ["主动跟进", "项目与运营"],
  "remember-products": ["记住商品", "生活服务"],
  "restaurant-reservations": ["餐厅订位", "生活服务"],
  scheduling: ["日程协调", "文档与办公"],
  "self-awareness": ["自我认知", "系统与工具"],
  "share-ideas": ["分享想法", "沟通与社交"],
  shopping: ["购物", "生活服务"],
  "smb-product-shots": ["商品图优化", "视频与媒体"],
  "social-content-performance": ["社交内容分析", "项目与运营"],
  "social-publishing": ["社交发布", "沟通与社交"],
  "spoken-audio": ["语音朗读", "视频与媒体"],
  "store-operations": ["店铺运营", "项目与运营"],
  "subscription-status": ["订阅状态", "财务"],
  "task-management": ["待办管理", "项目与运营"],
  "transcribe-recordings": ["录音转文字", "视频与媒体"],
  translation: ["翻译", "文档与办公"],
  "trip-planning": ["行程规划", "生活服务"],
  "trip-transport": ["旅行交通", "生活服务"],
  "wearables-comms": ["智能眼镜通讯", "沟通与社交"],
  "wide-research": ["深度调研", "文档与办公"],
  "workout-planning": ["健身计划", "健康"],
  "example-video-skill": ["示例视频剪辑技能", "视频与媒体"],
  archive_export_reconciliation: ["导出档案对账", "文档与办公"],
  "completion-gate": ["完成门禁", "系统与工具"],
  "context-memory": ["上下文记忆", "系统与工具"],
  "openwrt-package-build": ["OpenWrt 包构建", "系统与工具"],
  paired_pc_second_agent: ["电脑第二 AI 协作", "系统与工具"],
  proxy_routing_rule_change: ["代理路由修复", "系统与工具"],
  safe_cleanup_deletion: ["安全清理", "系统与工具"],
  "shared-link-viewing": ["分享链接查看", "文档与办公"],
  verified_app_build_release: ["应用构建发布", "系统与工具"],
  video_generation_planning: ["视频生成规划", "视频与媒体"],
  "muse-video-prompt-skill": ["长视频技能", "视频与媒体"],
  "example-design-skill": ["UI/UX 审美库", "系统与工具"],
};

export const SERVICE_CATEGORY: Record<string, CapabilityCategory> = {
  消息桥: "沟通与社交",
  "示例设计服务": "视频与媒体",
  Facebook: "沟通与社交",
  Instagram: "沟通与社交",
  Threads: "沟通与社交",
  GitHub: "系统与工具",
  "Gmail 邮件": "文档与办公",
  "Google 日历": "文档与办公",
};

export const SPACE_CATEGORY: Record<string, CapabilityCategory> = {
  "example-project-space": "项目与运营",
};

// One registry row behind a card. A card normally has 0 or 1; more
// than 1 means duplicate registrations silently merged into the same
// card, which the dedupe preview offers to clean up for real.
export interface CapabilityRegistryRow {
  refKey: string;
  name: string | null;
  useCount: number;
  disabled: boolean;
  disableExecutedAt: string | null;
  updatedAt: string;
  sourceUrl: string | null;
  origin: CapabilityOrigin | null;
  updateStatus: CapabilityEntry["updateStatus"];
}

export interface CapabilityItem {
  refKey: string;
  registryRefKey: string | null;
  registryRows: CapabilityRegistryRow[];
  standalone: boolean;
  name: string;
  subName: string | null;
  category: CapabilityCategory;
  origin: CapabilityOrigin;
  description: string;
  sourceUrl: string | null;
  installedAt: string | null;
  version: string | null;
  status: CapabilityStatus;
  // True when status is the registered estimate (no real usage record
  // yet); with records, status is derived from lastUsedAt/useCount.
  statusEstimated: boolean;
  note: string | null;
  disabled: boolean;
  categoryDisabled: boolean;
  connection: "connected" | "not_connected" | "unknown" | null;
  lastUsedAt: string | null;
  useCount: number;
  latestUpstreamAt: string | null;
  updateCheckedAt: string | null;
  updateStatus: CapabilityEntry["updateStatus"];
  disableExecutedAt: string | null;
  // Latest update/rollback queue request for this card (from
  // getDashboard; the capability section overlays fresher poll data).
  updateRequest: CapabilityUpdateRequest | null;
  // A done update left a backup and no rollback consumed it yet.
  rollbackAvailable: boolean;
  // Days since last use (or install, if never used) when >90 and not a
  // system built-in; null otherwise. Drives the 建议停用 health alert.
  staleDays: number | null;
  pin: { kind: PinKind; refKey: string; label: string } | null;
  // Snapshot-derived defaults for non-standalone items, so the edit
  // form can tell "user changed this" from "still the derived value"
  // and avoid freezing derived values into the registry on save.
  derived: {
    name: string;
    category: CapabilityCategory;
    origin: CapabilityOrigin;
    description: string;
  } | null;
}

export const CAPABILITY_DEFAULTS = {
  statusEstimated: true,
  lastUsedAt: null,
  useCount: 0,
  latestUpstreamAt: null,
  updateCheckedAt: null,
  updateStatus: null,
  disableExecutedAt: null,
  updateRequest: null,
  rollbackAvailable: false,
  staleDays: null,
} as const;

// Latest request per refKey + whether a rollback backup is available,
// from a newest-first request list. Shared by buildCapabilities
// (dashboard data) and the capability section's lightweight poll.
export function latestRequestByRefKey(
  requests: CapabilityUpdateRequest[],
): Map<string, CapabilityUpdateRequest> {
  const map = new Map<string, CapabilityUpdateRequest>();
  for (const req of requests) {
    if (!map.has(req.refKey)) map.set(req.refKey, req);
  }
  return map;
}
export function rollbackAvailableFor(
  requests: CapabilityUpdateRequest[],
  refKeys: string[],
): boolean {
  const mine = requests.filter((r) => refKeys.includes(r.refKey));
  const lastDoneUpdate = mine.find(
    (r) => r.type === "update" && r.status === "done" && r.backupPath,
  );
  if (!lastDoneUpdate) return false;
  return !mine.some(
    (r) => r.type === "rollback" && r.status === "done" && r.id > lastDoneUpdate.id,
  );
}

// Duplicate detection compares names ignoring case/spaces/punctuation,
// and source links ignoring trailing slash/.git and host case.
export function normalizeCapName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s·・\-_/\\()（）【】[\]{}'"“”‘’.,，。:：;；!！?？]+/g, "");
}
export function normalizeSourceUrl(url: string | null): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "")
      .toLowerCase()}`;
  } catch {
    return url.trim().toLowerCase().replace(/\/+$/, "");
  }
}

export function buildCapabilities(
  snapshot: Snapshot,
  entries: CapabilityEntry[],
  categoryStates: Dashboard["capabilityCategoryStates"],
  updateRequests: CapabilityUpdateRequest[],
): CapabilityItem[] {
  const disabledCategories = new Set(
    categoryStates.filter((s) => s.disabled).map((s) => s.category),
  );
  const items: CapabilityItem[] = [];
  // 快照里同一技能/服务/空间出现两次时只留一张卡，不重复计数。
  const seenDerived = new Set<string>();
  const pushDerived = (item: CapabilityItem) => {
    if (seenDerived.has(item.refKey)) return;
    seenDerived.add(item.refKey);
    items.push(item);
  };
  for (const s of snapshot.skills) {
    const meta = SKILL_META[s.name];
    pushDerived({
      refKey: `skill:${s.name}`,
      registryRefKey: null,
      registryRows: [],
      standalone: false,
      name: meta?.[0] ?? s.name,
      subName: meta && meta[0] !== s.name ? s.name : null,
      category: meta?.[1] ?? "系统与工具",
      origin: s.custom ? "自定义技能" : "系统自带",
      description: s.description,
      sourceUrl: null,
      installedAt: null,
      version: null,
      status: "没用过",
      note: null,
      disabled: false,
      categoryDisabled: false,
      connection: null,
      ...CAPABILITY_DEFAULTS,
      pin: { kind: "skill", refKey: s.name, label: meta?.[0] ?? s.name },
      derived: null,
    });
  }
  for (const s of snapshot.services) {
    pushDerived({
      refKey: `service:${s.name}`,
      registryRefKey: null,
      registryRows: [],
      standalone: false,
      name: s.name,
      subName: null,
      category: SERVICE_CATEGORY[s.name] ?? "系统与工具",
      origin: "已连接服务",
      description: s.note,
      sourceUrl: null,
      installedAt: null,
      version: null,
      status: "没用过",
      note: null,
      disabled: false,
      categoryDisabled: false,
      connection: s.status,
      ...CAPABILITY_DEFAULTS,
      pin: { kind: "service", refKey: s.name, label: s.name },
      derived: null,
    });
  }
  for (const s of snapshot.spaces) {
    pushDerived({
      refKey: `space:${s.slug}`,
      registryRefKey: null,
      registryRows: [],
      standalone: false,
      name: s.name,
      subName: s.slug,
      category: SPACE_CATEGORY[s.slug] ?? "系统与工具",
      origin: "我们建的空间",
      description: "",
      sourceUrl: null,
      installedAt: null,
      version: null,
      status: "没用过",
      note: null,
      disabled: false,
      categoryDisabled: false,
      connection: null,
      ...CAPABILITY_DEFAULTS,
      pin: { kind: "space", refKey: s.slug, label: s.name },
      derived: null,
    });
  }

  for (const item of items) {
    item.derived = {
      name: item.name,
      category: item.category,
      origin: item.origin,
      description: item.description,
    };
  }
  const byRefKey = new Map(items.map((i) => [i.refKey, i]));
  // Name lookup keeps every candidate: a registration whose name
  // matches two different derived items is ambiguous and must NOT be
  // silently merged into the first one （防误合并） — it stays a
  // standalone card and the dedupe preview lets the user choose.
  const byName = new Map<string, CapabilityItem[]>();
  const addNameCandidate = (name: string, item: CapabilityItem) => {
    const list = byName.get(name) ?? [];
    if (!list.includes(item)) list.push(item);
    byName.set(name, list);
  };
  for (const item of items) {
    addNameCandidate(item.name, item);
    if (item.subName) addNameCandidate(item.subName, item);
  }
  const uniqueNameTarget = (name: string): CapabilityItem | undefined => {
    const candidates = byName.get(name) ?? [];
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const slugTarget = (name: string): CapabilityItem | undefined => {
    // Registrations named like "muse-video-prompt-skill 长视频技能"
    // merge into the skill whose slug they contain as a whole token;
    // ambiguous or very short slugs never auto-merge.
    const candidates = items.filter((i) => {
      if (!i.subName || i.subName.length < 4) return false;
      const escaped = i.subName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(^|[^a-z0-9-])${escaped}([^a-z0-9-]|$)`, "i").test(name);
    });
    return candidates.length === 1 ? candidates[0] : undefined;
  };

  // Which display fields a registry row has already supplied, per
  // card: the first row carrying a field wins. (Keying this off
  // registryRows.length broke when the first row was a toggle-only
  // row with no name/category — later rows' fields were ignored.)
  const appliedFields = new Map<CapabilityItem, Set<string>>();
  const claimField = (item: CapabilityItem, field: string): boolean => {
    const applied = appliedFields.get(item) ?? new Set<string>();
    if (applied.has(field)) return false;
    applied.add(field);
    appliedFields.set(item, applied);
    return true;
  };
  for (const entry of entries) {
    const target =
      byRefKey.get(entry.refKey) ??
      (entry.name ? uniqueNameTarget(entry.name) : undefined) ??
      (entry.name ? slugTarget(entry.name) : undefined);
    if (target) {
      target.registryRows.push({
        refKey: entry.refKey,
        name: entry.name,
        useCount: entry.useCount,
        disabled: entry.disabled ?? false,
        disableExecutedAt: entry.disableExecutedAt,
        updatedAt: entry.updatedAt,
        sourceUrl: entry.sourceUrl,
        origin: entry.origin,
        updateStatus: entry.updateStatus,
      });
      // 多条登记并到同一张卡时字段合并而不是后写覆盖先写：使用
      // 次数相加、最近使用取最新、任一停用即停用且待执行不丢、
      // 备注拼接。真清理走去重合并预览。
      if (entry.name && claimField(target, "name")) target.name = entry.name;
      if (entry.category && claimField(target, "category")) {
        target.category = entry.category;
      }
      if (entry.origin && claimField(target, "origin")) {
        target.origin = entry.origin;
      }
      if (entry.description && claimField(target, "description")) {
        target.description = entry.description;
      }
      if (entry.sourceUrl && !target.sourceUrl) target.sourceUrl = entry.sourceUrl;
      if (
        entry.installedAt &&
        (!target.installedAt || entry.installedAt < target.installedAt)
      ) {
        target.installedAt = entry.installedAt;
      }
      if (entry.version && !target.version) target.version = entry.version;
      if (entry.status && claimField(target, "status")) {
        target.status = entry.status;
      }
      if (entry.note && !(target.note ?? "").includes(entry.note)) {
        target.note = target.note ? `${target.note}；${entry.note}` : entry.note;
      }
      if (entry.disabled) target.disabled = true;
      if (
        entry.lastUsedAt &&
        (!target.lastUsedAt || entry.lastUsedAt > target.lastUsedAt)
      ) {
        target.lastUsedAt = entry.lastUsedAt;
      }
      target.useCount += entry.useCount;
      if (
        entry.updateCheckedAt &&
        (!target.updateCheckedAt || entry.updateCheckedAt > target.updateCheckedAt)
      ) {
        target.latestUpstreamAt = entry.latestUpstreamAt;
        target.updateCheckedAt = entry.updateCheckedAt;
        target.updateStatus = entry.updateStatus;
      }
      // 待真停用不被已执行的另一条盖掉：全部关着的行都执行完才算完成。
      const disabledRows = target.registryRows.filter((r) => r.disabled);
      target.disableExecutedAt =
        target.disabled &&
        disabledRows.length > 0 &&
        disabledRows.every((r) => r.disableExecutedAt)
          ? disabledRows
              .map((r) => r.disableExecutedAt as string)
              .sort()
              .at(-1) ?? null
          : null;
    } else if (entry.name) {
      // A registration missing category/origin (e.g. a name-only row
      // from the old log-by-name fallback) still gets a card with
      // placeholder classification, so it can be seen, edited or
      // deleted instead of silently invisible. New registrations
      // always carry both (enforced server-side).
      const text = `${entry.description ?? ""} ${entry.note ?? ""}`;
      items.push({
        refKey: entry.refKey,
        registryRefKey: entry.refKey,
        registryRows: [
          {
            refKey: entry.refKey,
            name: entry.name,
            useCount: entry.useCount,
            disabled: entry.disabled ?? false,
            disableExecutedAt: entry.disableExecutedAt,
            updatedAt: entry.updatedAt,
            sourceUrl: entry.sourceUrl,
            origin: entry.origin,
            updateStatus: entry.updateStatus,
          },
        ],
        standalone: true,
        name: entry.name,
        subName: null,
        category: entry.category ?? "系统与工具",
        origin: entry.origin ?? "自定义技能",
        description: entry.description ?? "",
        sourceUrl: entry.sourceUrl,
        installedAt: entry.installedAt,
        version: entry.version,
        status: entry.status ?? "没用过",
        statusEstimated: true,
        note: entry.note,
        disabled: entry.disabled ?? false,
        categoryDisabled: false,
        connection:
          entry.origin === "已连接服务"
            ? text.includes("未连接") || text.includes("尚未连接")
              ? "not_connected"
              : "connected"
            : null,
        lastUsedAt: entry.lastUsedAt,
        useCount: entry.useCount,
        latestUpstreamAt: entry.latestUpstreamAt,
        updateCheckedAt: entry.updateCheckedAt,
        updateStatus: entry.updateStatus,
        disableExecutedAt: entry.disableExecutedAt,
        updateRequest: null,
        rollbackAvailable: false,
        staleDays: null,
        pin: null,
        derived: null,
      });
    }
  }
  const latestRequests = latestRequestByRefKey(updateRequests);
  for (const item of items) {
    // 开关/编辑写到与卡片同名的登记行（没有就第一条），稳定不漂移。
    item.registryRefKey =
      item.registryRows.find((r) => r.refKey === item.refKey)?.refKey ??
      item.registryRows[0]?.refKey ??
      null;
    const rowRefKeys = item.registryRows.map((r) => r.refKey);
    item.updateRequest =
      rowRefKeys
        .map((key) => latestRequests.get(key))
        .filter((r): r is CapabilityUpdateRequest => Boolean(r))
        .sort((a, b) => b.id - a.id)[0] ?? null;
    item.rollbackAvailable = rollbackAvailableFor(updateRequests, rowRefKeys);
  }
  const now = Date.now();
  for (const item of items) {
    item.categoryDisabled = disabledCategories.has(item.category);
    // Status from real usage records when they exist; otherwise keep the
    // registered estimate and mark it as such on the card.
    const usedDays = daysSince(item.lastUsedAt, now);
    if (item.useCount > 0 && usedDays !== null) {
      item.statusEstimated = false;
      item.status =
        usedDays > 90
          ? "没用过"
          : item.useCount >= 5 && usedDays <= 30
            ? "常用"
            : "偶尔";
    }
    if (item.origin !== "系统自带") {
      const idleDays = usedDays ?? daysSince(item.installedAt, now);
      if (idleDays !== null && idleDays > 90) item.staleDays = idleDays;
    }
  }
  return items;
}

export const ORIGIN_ORDER: Record<CapabilityOrigin, number> = {
  GitHub外装: 0,
  自定义技能: 1,
  已连接服务: 2,
  我们建的空间: 3,
  系统自带: 4,
};
export const STATUS_ORDER: Record<CapabilityStatus, number> = {
  常用: 0,
  偶尔: 1,
  待更新: 2,
  没用过: 3,
};


export function disabledHint(item: CapabilityItem): string {
  switch (item.origin) {
    case "系统自带":
      return "软开关：Muse不再主动使用它，相关请求会先提醒你已停用；系统技能本身卸载不了。";
    case "自定义技能":
      return item.disableExecutedAt
        ? `已停用 · Muse已真正移走（${fmtDay(item.disableExecutedAt)}回写）`
        : "已停用，待Muse在聊天中真正移走（移出 custom-skills 后回写完成）";
    case "GitHub外装":
      return item.disableExecutedAt
        ? `已停用 · Muse已真正停服务（${fmtDay(item.disableExecutedAt)}回写）`
        : "已停用，待Muse在聊天中真正停服务（停掉后回写完成）";
    case "已连接服务":
      return "卡片开关只是标记；真正断开请到 Muse 设置的已连接服务里操作。";
    case "我们建的空间":
      return "已标记停用；空间本身还在，需要删除在聊天里跟Muse说。";
  }
}

// ---- 能力库去重合并（预览确认，防误合并） ----
// 只把证据硬的判为疑似重复：同名（忽略大小写/空格/标点）、名称含
// 对方技能名、来源链接相同、或同一张卡并了多条登记。名字相近但
// 不完全相同的不自动凑组，免得把两个不同能力误合并。合并前必须
// 预览：选保留项、勾要合并掉的、看合并后结果、勾确认，服务端再
// 核对预览指纹，数据变了就拒绝执行。
export interface DuplicateGroup {
  key: string;
  items: CapabilityItem[];
  reasons: string[];
}

export function findDuplicateGroups(items: CapabilityItem[]): DuplicateGroup[] {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] as number;
    return root;
  };
  const reasonsByRoot = new Map<number, Set<string>>();
  const union = (a: number, b: number, reason: string) => {
    const ra = find(a);
    const rb = find(b);
    const root = Math.min(ra, rb);
    parent[ra] = root;
    parent[rb] = root;
    const reasons = reasonsByRoot.get(root) ?? new Set<string>();
    for (const other of [ra, rb]) {
      for (const r of reasonsByRoot.get(other) ?? []) reasons.add(r);
    }
    reasons.add(reason);
    reasonsByRoot.set(root, reasons);
  };
  const nameKeys = items.map((i) => normalizeCapName(i.name));
  const subKeys = items.map((i) => (i.subName ? normalizeCapName(i.subName) : ""));
  const urlKeys = items.map((i) => normalizeSourceUrl(i.sourceUrl));
  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) {
      const itemA = items[a] as CapabilityItem;
      const itemB = items[b] as CapabilityItem;
      if (nameKeys[a] && nameKeys[a] === nameKeys[b]) {
        union(a, b, "名称相同");
      } else if (
        (subKeys[a] && subKeys[a] === nameKeys[b]) ||
        (subKeys[b] && subKeys[b] === nameKeys[a])
      ) {
        union(a, b, "名称与对方技能名相同");
      } else if (urlKeys[a] && urlKeys[a] === urlKeys[b]) {
        union(a, b, "来源链接相同");
      } else if (
        (itemA.subName &&
          itemA.subName.length >= 4 &&
          itemB.name.toLowerCase().includes(itemA.subName.toLowerCase())) ||
        (itemB.subName &&
          itemB.subName.length >= 4 &&
          itemA.name.toLowerCase().includes(itemB.subName.toLowerCase()))
      ) {
        union(a, b, "名称里含对方技能名");
      }
    }
  }
  const groups = new Map<number, CapabilityItem[]>();
  items.forEach((item, i) => {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(item);
    groups.set(root, list);
  });
  const result: DuplicateGroup[] = [];
  for (const [root, groupItems] of groups) {
    const multiRow = groupItems.filter((i) => i.registryRows.length > 1);
    if (groupItems.length < 2 && multiRow.length === 0) continue;
    const reasons = new Set(reasonsByRoot.get(root) ?? []);
    if (multiRow.length > 0) {
      reasons.add(
        `同一张卡并了 ${Math.max(...multiRow.map((i) => i.registryRows.length))} 条登记`,
      );
    }
    result.push({
      key: groupItems
        .map((i) => `${i.refKey}#${i.registryRows.map((r) => r.refKey).join(",")}`)
        .sort()
        .join("|"),
      items: groupItems,
      reasons: [...reasons],
    });
  }
  return result;
}


export function isApprovedRepeatBlock(req: CapabilityUpdateRequest | null): boolean {
  return (
    req !== null &&
    // 只有停下的请求才算被拦住：已拍板后实际更新完成（done）的
    // 不能再显示「不用再点」的停下状态，要显示已更新完成。
    (req.status === "failed" || req.status === "needs_decision") &&
    req.decisionApprovedAt !== null &&
    req.decisionReason !== null &&
    req.decisionReason === req.approvedDecisionReason
  );
}

// 待拍板说明说人话：拦了什么、旧版什么状态、点继续会做什么、
// 风险在哪、不想更新怎么办。后台 summary 只给了笼统原因时
// （如「触发系统执行风险检查拦截」），如实说记录里没写明具体
// 文件/命令，不编、不替新版打包票；summary 写明了具体步骤时
// 原样给你看。已拍板过又停下的只会是新问题，明说不是上次
// 那个，不让你以为又要重点同一个。
export function decisionExplanation(req: CapabilityUpdateRequest): string[] {
  const summary = req.resultSummary ?? "";
  const systemBlocked = /执行风险|系统.*拦截|安全检查.*拦|风险检查/.test(summary);
  const summaryIsSpecific = /拦在|这一步|git clone|tarball|具体/.test(summary);
  const lines: string[] = [];
  if (req.decisionApprovedAt) {
    lines.push(
      "这次是新问题：上次你已拍板的那个问题没有再拿回来让你重点；这次停下是因为出现了不同的问题，需要你再看一眼。",
    );
  }
  if (systemBlocked && !summaryIsSpecific) {
    lines.push(
      "拦了什么：新版已经拉到临时目录，但在复制/安装之前触发了系统执行风险检查，后台按安全规则停下了。后台记录里没写明具体是哪一个文件或哪一步触发的，所以现在不能断定新版有问题，也不能断定它安全。",
    );
  } else if (summary) {
    lines.push(`停下的原因：${summary}`);
  } else {
    lines.push("停下的原因：Muse审新版时停下了，后台没留下具体原因。");
  }
  lines.push(
    "现在的状态：新版没有运行、没有安装、没有复制进来；旧版原样没动，还能照常用。",
    "点「继续更新」会做什么：重新排队让Muse再处理一次，拍板会被记下来。你批准的是在安全边界内继续，不是绕过系统拦截——Muse会用 GitHub API tarball 只读获取新版（不用 git clone），先列清单、逐项审改动，只复制 SKILL.md、references、data 和审过的已有本地搜索脚本，先备份旧版再替换；不运行 setup/install 脚本、workflow、MCP 配置，不装二进制或新增可执行文件。更新做完会原地显示已更新完成，不用再点。",
    "风险在哪：如果新版的文字或脚本里藏了恶意指令，装进来可能影响Muse以后做事，所以必须审清才装。点继续后如果还是同一个问题拦住，不会再变回待拍板让你重点，会直接停下写清原因、旧版继续用；只有出现新的不同问题，才会再请你看。",
    "不想更新：什么都不用点，先放着就行，旧版继续用；顶部的一键更新也不会顺手把这项批准掉。",
  );
  return lines;
}


export function capabilityDomId(item: CapabilityItem): string {
  return item.pin ? `item-${item.pin.kind}-${item.pin.refKey}` : `item-cap-${item.refKey}`;
}

// 胶囊单选组：代替原生下拉（手机上原生弹窗又丑又难选）。用真
// radio 保证键盘方向键、读屏和表单语义都正常，只把外观做成胶囊。
