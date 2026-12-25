import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  fmtDate,
  fmtDateTime,
  fmtSize,
  INUSE_CATEGORY,
  keeperScore,
  parentDir,
  TIER_META,
  type Item,
  type State,
  type Tier,
  type TrashItem,
} from "./lib";

// ---------- small SVG icons (no emoji) ----------
export function FolderIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="mr-1 inline h-4 w-4 align-[-2px]" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}
export function AlertIcon({ warn }: { warn: boolean }) {
  return warn ? (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="mr-1 inline h-4 w-4 align-[-2px]" fill="none" stroke="var(--amber)" strokeWidth="2">
      <path d="M12 3 2.5 20h19z" strokeLinejoin="round" />
      <path d="M12 10v4M12 17.5v.5" strokeLinecap="round" />
    </svg>
  ) : (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="mr-1 inline h-4 w-4 align-[-2px]" fill="none" stroke="var(--accent)" strokeWidth="2">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.5V8" strokeLinecap="round" />
    </svg>
  );
}
export function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="inline h-3.5 w-3.5 align-[-2px] transition-transform"
      style={{ transform: open ? "rotate(90deg)" : undefined }}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
    >
      <path d="m9 5 7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
export function ThemeIcon({ dark }: { dark: boolean }) {
  return dark ? (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" strokeLinecap="round" />
    </svg>
  ) : (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M20 13.5A8.5 8.5 0 1 1 10.5 4a7 7 0 0 0 9.5 9.5z" strokeLinejoin="round" />
    </svg>
  );
}

// Capsule with contrast-safe colors in both schemes (tokens in theme.css).
export function Capsule({
  tone,
  children,
}: {
  tone: "green" | "amber" | "red";
  children: ReactNode;
}) {
  return (
    <span
      className="rounded-full px-2 py-0.5 text-xs font-semibold"
      style={{ background: `var(--${tone}-capsule)`, color: `var(--on-${tone}-capsule)` }}
    >
      {children}
    </span>
  );
}

// ---------- modal with Esc + focus trap ----------
// Mount-only focus handling: callers pass inline onClose arrows, so depending
// on onClose would re-run this effect on every parent re-render (preview
// timer ticks, 3s state polling). Each re-run bounced focus between the
// opener button in the list and the sheet's first button; focusing a
// fixed-position sheet scrolls the page behind it back to the top on iOS,
// which read as "几秒后闪回到页面开始". Focus once, never scroll for focus,
// and lock background scrolling while open.
export function Modal({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const box = boxRef.current;
    const focusables = () =>
      box
        ? Array.from(box.querySelectorAll<HTMLElement>(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
          )).filter((el) => !el.hasAttribute("disabled"))
        : [];
    focusables()[0]?.focus({ preventScroll: true });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === "Tab") {
        const list = focusables();
        if (list.length === 0) return;
        const first = list[0] as HTMLElement;
        const last = list[list.length - 1] as HTMLElement;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      previouslyFocused?.focus?.({ preventScroll: true });
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-30 flex items-end justify-center overscroll-contain bg-black/55 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClick={onClose}
    >
      <div
        ref={boxRef}
        className="max-h-[88vh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-3xl bg-[var(--surface)] p-4 pb-safe sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

// Preview waiting state with its own 1s ticker, so waiting for a background
// preview re-renders only this block instead of the whole page every second.
export function PreviewWaiting({
  openedAt,
  opId,
  onClose,
}: {
  openedAt: number;
  opId: number | null;
  onClose: () => void;
}) {
  const [waited, setWaited] = useState(() =>
    Math.floor((Date.now() - openedAt) / 1000),
  );
  useEffect(() => {
    const timer = setInterval(
      () => setWaited(Math.floor((Date.now() - openedAt) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [openedAt]);
  return (
    <div className="flex min-h-[240px] flex-col items-center justify-center gap-3">
      <p className="text-center text-sm text-[var(--dim)]">
        {opId !== null
          ? `正在后台打开，已等 ${waited} 秒，打开后会自动显示…`
          : waited > 20
            ? "打开得有点久，可能是后台忙。可以先关掉，稍后再点一次。"
            : "正在打开…"}
      </p>
      {waited > 20 && (
        <button
          type="button"
          onClick={onClose}
          className="rounded-full bg-[var(--surface-alt)] px-4 py-2 text-sm font-medium"
        >
          先关掉
        </button>
      )}
    </div>
  );
}

export function ConfirmList({
  rows,
}: {
  rows: { name: string; path: string; size: number }[];
}) {
  const [copyState, setCopyState] = useState<"idle" | "ok" | "fail">("idle");
  const copyAll = async () => {
    const text = rows.map((r) => r.path).join("\n");
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      ta.remove();
    }
    setCopyState(ok ? "ok" : "fail");
    setTimeout(() => setCopyState("idle"), 2500);
  };
  return (
    <div>
      <ul className="mt-3 max-h-56 divide-y divide-[var(--border)] overflow-y-auto rounded-[var(--radius)] bg-[var(--surface-alt)] px-3">
        {rows.slice(0, 50).map((row, idx) => (
          <li key={`${row.path}-${idx}`} className="py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 break-all text-sm font-medium">{row.name}</span>
              <span className="shrink-0 font-mono text-sm">{fmtSize(row.size)}</span>
            </div>
            <p className="select-text break-all font-mono text-xs text-[var(--dim)]">
              {row.path}
            </p>
          </li>
        ))}
        {rows.length > 50 && (
          <li className="py-2 text-sm text-[var(--dim)]">…还有 {rows.length - 50} 项</li>
        )}
      </ul>
      <button
        type="button"
        onClick={copyAll}
        className="mt-2 rounded-full bg-[var(--surface-alt)] px-3.5 py-1.5 text-sm font-medium"
      >
        {copyState === "ok"
          ? "已复制全部路径"
          : copyState === "fail"
            ? "复制失败，长按上面的路径手动复制"
            : "复制全部路径"}
      </button>
    </div>
  );
}

export function ConfirmModal({
  title,
  children,
  onCancel,
  onConfirm,
  confirmLabel,
  confirmColor,
  confirmTextColor,
  busy,
  confirmDisabled,
}: {
  title: string;
  children: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  confirmColor: string;
  confirmTextColor: string;
  busy: boolean;
  confirmDisabled?: boolean;
}) {
  return (
    // While busy, Esc/backdrop must not dismiss: the cancel button is
    // disabled for the same reason, and closing mid-move invites a
    // second operation on the same selection.
    <Modal label={title} onClose={() => { if (!busy) onCancel(); }}>
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-2">{children}</div>
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="flex-1 rounded-full bg-[var(--surface-alt)] py-2.5 font-medium disabled:opacity-50"
        >
          取消
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || confirmDisabled}
          className="flex-[2] rounded-full py-2.5 font-semibold disabled:opacity-40"
          style={{ background: confirmColor, color: confirmTextColor }}
        >
          {busy ? "处理中…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

// ---------- item rows (memoized: checking one row does not re-render all) ----------
// Custom compare: every state refetch creates fresh item objects, so the
// default shallow memo never hits and the whole list re-renders. Compare
// the rendered fields instead; callbacks are functionally stable
// (setState + mutation mutate), so ignoring their identity is safe.
export const ItemRow = memo(function ItemRow({
  item,
  checked,
  onToggleSelect,
  onPreview,
}: {
  item: Item;
  checked: boolean;
  onToggleSelect: (item: Item) => void;
  onPreview: (item: Item) => void;
}) {
  const needsPreview = item.tier !== "green" && !item.previewed;
  return (
    <li className="flex items-start gap-2 px-3 py-3">
      <label className="flex min-h-9 items-center pr-1">
        <input
          type="checkbox"
          aria-label={`勾选 ${item.name}`}
          checked={checked}
          disabled={needsPreview}
          title={needsPreview ? "先点右边「看一眼」预览后再勾选" : undefined}
          onChange={() => onToggleSelect(item)}
          className="h-5 w-5 accent-[var(--accent)] disabled:opacity-30"
        />
      </label>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">
          {item.kind === "dir" && <FolderIcon />}
          {item.name}
          {item.kind === "dir" && (
            <span className="ml-1.5 text-xs font-normal text-[var(--dim)]">
              {item.fileCount} 个文件
            </span>
          )}
        </p>
        <p className="truncate font-mono text-xs text-[var(--dim)]">{item.displayPath}</p>
        <p className="mt-0.5 text-xs text-[var(--dim)]">
          {fmtDate(item.mtimeMs)}
          {needsPreview ? " · 先看一眼才能勾" : ""}
          {item.tier !== "green" && item.previewed ? " · 已看过" : ""}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="font-mono font-semibold">{fmtSize(item.size)}</p>
        <button
          type="button"
          aria-label={`看一眼 ${item.name}`}
          onClick={() => onPreview(item)}
          className="mt-0.5 px-1 text-sm font-medium text-[var(--accent)]"
        >
          看一眼
        </button>
      </div>
    </li>
  );
}, (prev, next) =>
  prev.checked === next.checked &&
  prev.item.id === next.item.id &&
  prev.item.name === next.item.name &&
  prev.item.displayPath === next.item.displayPath &&
  prev.item.kind === next.item.kind &&
  prev.item.tier === next.item.tier &&
  prev.item.size === next.item.size &&
  prev.item.mtimeMs === next.item.mtimeMs &&
  prev.item.fileCount === next.item.fileCount &&
  prev.item.previewed === next.item.previewed,
);

const PAGE = 50;

export function TierSection({
  tier,
  items,
  selected,
  tierExpanded,
  collapsedCats,
  expandedCats,
  sortAsc,
  onToggleTier,
  onToggleCategory,
  onToggleSelect,
  onPreview,
  onSelectAllGreen,
}: {
  tier: Tier;
  items: Item[];
  selected: Set<number>;
  tierExpanded: boolean;
  collapsedCats: Set<string>;
  expandedCats: Set<string>;
  sortAsc: boolean;
  onToggleTier: (tier: Tier) => void;
  onToggleCategory: (key: string, currentlyOpen: boolean) => void;
  onToggleSelect: (item: Item) => void;
  onPreview: (item: Item) => void;
  onSelectAllGreen: () => void;
}) {
  const meta = TIER_META[tier];
  const [shownCounts, setShownCounts] = useState<Record<string, number>>({});
  const categories = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const item of items) {
      const list = map.get(item.category) ?? [];
      list.push(item);
      map.set(item.category, list);
    }
    return [...map.entries()]
      .map(([category, list]) => ({
        category,
        list: [...list].sort((a, b) => (sortAsc ? a.size - b.size : b.size - a.size)),
        bytes: list.reduce((s, i) => s + i.size, 0),
      }))
      .sort((a, b) => b.bytes - a.bytes);
  }, [items, sortAsc]);
  // In-use dependency packages are listed here but never counted in the
  // cleanable total (hero), so the section header must exclude them too.
  const tierBytes = useMemo(
    () =>
      items
        .filter((i) => i.category !== INUSE_CATEGORY)
        .reduce((s, i) => s + i.size, 0),
    [items],
  );
  const inuseItems = useMemo(
    () => items.filter((i) => i.category === INUSE_CATEGORY),
    [items],
  );

  return (
    <section id={`tier-${tier}`} className="mt-6 scroll-mt-20">
      <button
        type="button"
        aria-expanded={tierExpanded}
        onClick={() => onToggleTier(tier)}
        className="flex w-full items-center gap-2.5 text-left"
      >
        <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: meta.color }} />
        <span className="flex-1">
          <span className="block text-lg font-semibold">{meta.label}</span>
          <span className="block text-xs text-[var(--dim)]">{meta.desc}</span>
        </span>
        <span className="text-right">
          <span className="block font-mono font-semibold">{fmtSize(tierBytes)}</span>
          <span className="block text-xs text-[var(--dim)]">
            {items.length} 项 <Chevron open={tierExpanded} />
          </span>
        </span>
      </button>
      {tierExpanded && (
        <div className="mt-2">
          {inuseItems.length > 0 && (
            <p className="mb-2 text-xs leading-relaxed text-[var(--dim)]">
              下面还单独列了 {inuseItems.length} 个在用的依赖包（共{" "}
              {fmtSize(inuseItems.reduce((s, i) => s + i.size, 0))}
              ），没算进这一类的数字和顶部能清总量，删了项目跑不起来。
            </p>
          )}
          {tier === "green" && items.length > 0 && (
            <button
              type="button"
              onClick={onSelectAllGreen}
              className="mb-2 rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-medium text-[var(--green)]"
            >
              这一类全选（{fmtSize(tierBytes)}）
            </button>
          )}
          {items.length === 0 && (
            <p className="rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-4 text-sm text-[var(--dim)]">
              这一类没有符合的。
            </p>
          )}
          {categories.map(({ category, list, bytes }) => {
            const key = `${tier}:${category}`;
            // Green categories start open, yellow start closed; both are
            // real collapsible buttons either way.
            const catExpanded =
              tier === "green" ? !collapsedCats.has(key) : expandedCats.has(key);
            const shown = shownCounts[key] ?? PAGE;
            return (
              <div key={key} className="mb-2 rounded-[var(--radius)] bg-[var(--surface)]">
                <button
                  type="button"
                  aria-expanded={catExpanded}
                  onClick={() => onToggleCategory(key, catExpanded)}
                  className="flex w-full items-center gap-2 px-3.5 py-3 text-left"
                >
                  <span className="flex-1 font-medium">{category}</span>
                  <span className="font-mono text-sm">{fmtSize(bytes)}</span>
                  <span className="text-xs text-[var(--dim)]">
                    {list.length} 项 <Chevron open={catExpanded} />
                  </span>
                </button>
                {catExpanded && (
                  <>
                    <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
                      {list.slice(0, shown).map((item) => (
                        <ItemRow
                          key={item.id}
                          item={item}
                          checked={selected.has(item.id)}
                          onToggleSelect={onToggleSelect}
                          onPreview={onPreview}
                        />
                      ))}
                    </ul>
                    {list.length > shown && (
                      <button
                        type="button"
                        onClick={() =>
                          setShownCounts((prev) => ({ ...prev, [key]: shown + PAGE }))
                        }
                        className="w-full py-2.5 text-sm font-medium text-[var(--accent)]"
                      >
                        显示更多（还剩 {list.length - shown} 项）
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function BigFilesSection({
  items,
  totalBytes,
  selected,
  showAll,
  onToggleShowAll,
  onToggleSelect,
  onPreview,
}: {
  items: Item[];
  totalBytes: number;
  selected: Set<number>;
  showAll: boolean;
  onToggleShowAll: () => void;
  onToggleSelect: (item: Item) => void;
  onPreview: (item: Item) => void;
}) {
  const shown = showAll ? items : items.slice(0, 10);
  const chartBytes = items.reduce((sum, i) => sum + i.size, 0);
  return (
    <section id="tier-red" className="mt-4 scroll-mt-20 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h2 className="text-lg font-semibold">最大的文件榜</h2>
        {items.length > 0 && (
          <p className="text-sm text-[var(--dim)]">
            前 {items.length} 个一共{" "}
            <span className="font-mono font-semibold tabular-nums text-[var(--text)]">
              {fmtSize(chartBytes)}
            </span>
          </p>
        )}
      </div>
      <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">
        谁最占地方，一眼看清。想清哪个，先点「看一眼」确认是它，
        看过之后才能勾选；勾好后走下面的「移入回收站」，还能反悔。
      </p>
      {items.length === 0 ? (
        <p className="py-6 text-center text-sm text-[var(--dim)]">这次扫描没找到特别大的文件。</p>
      ) : (
        <>
          <ol className="mt-2 divide-y divide-[var(--border)]">
            {shown.map((item, idx) => {
              const needsPreview = !item.previewed;
              const share =
                totalBytes > 0 ? Math.round((item.size / totalBytes) * 1000) / 10 : null;
              return (
                <li key={item.id} className="flex items-start gap-2 py-2.5">
                  <span
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs font-bold tabular-nums"
                    style={
                      idx < 3
                        ? { background: "var(--red-capsule)", color: "var(--on-red-capsule)" }
                        : { background: "var(--surface-alt)", color: "var(--dim)" }
                    }
                  >
                    {idx + 1}
                  </span>
                  <label className="flex min-h-9 items-center">
                    <input
                      type="checkbox"
                      aria-label={`勾选大文件 ${item.name}`}
                      checked={selected.has(item.id)}
                      disabled={needsPreview}
                      title={needsPreview ? "先点右边「看一眼」预览后再勾选" : undefined}
                      onChange={() => onToggleSelect(item)}
                      className="h-5 w-5 accent-[var(--accent)] disabled:opacity-30"
                    />
                  </label>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{item.name}</p>
                    <p className="truncate font-mono text-xs text-[var(--dim)]">
                      在 {parentDir(item.displayPath)} 里
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--dim)]">
                      {item.category} · {fmtDate(item.mtimeMs)} 改过
                      {share !== null && share >= 0.1 ? ` · 占可见总量 ${share}%` : ""}
                      {needsPreview ? " · 先看一眼才能勾" : " · 已看过"}
                    </p>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                      <div
                        className="h-full rounded-full bg-[var(--red)]"
                        style={{
                          width: `${Math.max(2, (item.size / Math.max(1, items[0]?.size ?? 1)) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-mono font-semibold tabular-nums">{fmtSize(item.size)}</p>
                    <button
                      type="button"
                      aria-label={`看一眼 ${item.name}`}
                      onClick={() => onPreview(item)}
                      className="mt-0.5 px-1 text-sm font-medium text-[var(--accent)]"
                    >
                      看一眼
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
          {items.length > 10 && (
            <button
              type="button"
              onClick={onToggleShowAll}
              className="mt-1 w-full rounded-full bg-[var(--surface-alt)] py-2 text-sm font-medium"
            >
              {showAll ? "收起，只看前 10 个" : `看全部 ${items.length} 个`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function DupSection({
  items,
  scannedWithDupCheck,
  dupTruncated,
  selected,
  onToggleSelect,
  onPreview,
  onSelectExtras,
}: {
  items: Item[];
  scannedWithDupCheck: boolean;
  dupTruncated: boolean;
  selected: Set<number>;
  onToggleSelect: (item: Item) => void;
  onPreview: (item: Item) => void;
  onSelectExtras: (ids: number[]) => void;
}) {
  const groups = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const item of items) {
      const key = item.groupKey ?? item.path;
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()]
      .map(([key, list]) => {
        const sorted = [...list].sort(
          (a, b) => keeperScore(a) - keeperScore(b) || a.mtimeMs - b.mtimeMs,
        );
        return {
          key,
          copies: sorted,
          sizeEach: sorted[0]?.size ?? 0,
          wasted: Math.max(0, sorted.length - 1) * (sorted[0]?.size ?? 0),
        };
      })
      .filter((g) => g.copies.length >= 2)
      .sort((a, b) => b.wasted - a.wasted);
  }, [items]);
  const totalWasted = groups.reduce((sum, g) => sum + g.wasted, 0);
  const extraIds = groups.flatMap((g) => g.copies.slice(1).map((c) => c.id));

  return (
    <section className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="font-semibold">一模一样的重复文件</h2>
        {groups.length > 0 && (
          <p className="text-sm text-[var(--dim)]">
            {groups.length} 组 · 删掉多余的能省{" "}
            <span className="font-mono font-semibold text-[var(--text)]">
              {fmtSize(totalWasted)}
            </span>
          </p>
        )}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        这里找的是内容一模一样、存了好几份的文件（1MB 以上的普通文件，
        受保护的和软件包内部的不查；已经算进「能清总量」的副本不会重复计算）。
        每组留一份就够了——标「建议保留」的那份勾不了，服务端也会强制保留一份，
        其余勾好后一样先移进回收站，能反悔。建议保留优先留 your_files/ 里的那份，
        feed/ 里的副本优先清。
      </p>
      {dupTruncated && (
        <p className="mt-1.5 text-xs font-medium text-[var(--amber)]">
          重复文件太多，这次只查了其中一部分，下面列的不是全部；清掉一批后重新扫描能看到更多。
        </p>
      )}
      {!scannedWithDupCheck ? (
        <p className="mt-2 text-sm text-[var(--dim)]">重新扫描一次后，这里会列出存了好几份的相同文件。</p>
      ) : groups.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">这次没发现重复文件，挺干净。</p>
      ) : (
        <>
          <button
            type="button"
            onClick={() => onSelectExtras(extraIds)}
            className="mt-2.5 rounded-full bg-[var(--surface-alt)] px-4 py-2 text-sm font-medium"
          >
            一键勾选所有多余的（{extraIds.length} 份 · {fmtSize(totalWasted)}）
          </button>
          <div className="mt-3 space-y-3">
            {groups.slice(0, 20).map((group) => (
              <div key={group.key} className="rounded-[var(--radius)] bg-[var(--surface-alt)] px-3 py-2.5">
                <p className="text-sm font-medium">
                  同一份东西存了 {group.copies.length} 份 · 每份{" "}
                  <span className="font-mono">{fmtSize(group.sizeEach)}</span> · 可省{" "}
                  <span className="font-mono">{fmtSize(group.wasted)}</span>
                </p>
                <ul className="mt-1.5 divide-y divide-[var(--border)]">
                  {group.copies.map((copy, idx) => {
                    const isKeeper = idx === 0;
                    return (
                      <li key={copy.id} className="flex items-start gap-2 py-2">
                        <label className="flex min-h-9 items-center pr-1">
                          <input
                            type="checkbox"
                            aria-label={
                              isKeeper ? `建议保留 ${copy.name}` : `勾选重复副本 ${copy.name}`
                            }
                            checked={!isKeeper && selected.has(copy.id)}
                            disabled={isKeeper}
                            onChange={() => onToggleSelect(copy)}
                            className="h-5 w-5 accent-[var(--accent)] disabled:opacity-30"
                          />
                        </label>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {copy.name}
                            {isKeeper && (
                              <span className="ml-1.5">
                                <Capsule tone="green">建议保留</Capsule>
                              </span>
                            )}
                          </p>
                          <p className="truncate font-mono text-xs text-[var(--dim)]">
                            {copy.displayPath}
                          </p>
                          <p className="mt-0.5 text-xs text-[var(--dim)]">
                            {fmtSize(copy.size)} · 修改于 {fmtDate(copy.mtimeMs)}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={`看一眼 ${copy.name}`}
                          onClick={() => onPreview(copy)}
                          className="shrink-0 px-1 py-1 text-sm font-medium text-[var(--accent)]"
                        >
                          看一眼
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {groups.length > 20 && (
              <p className="text-xs text-[var(--dim)]">
                只显示最占地方的 20 组，一共 {groups.length} 组。
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function fmtDelta(bytes: number): string {
  if (bytes === 0) return "无变化";
  return `${bytes > 0 ? "+" : "−"}${fmtSize(Math.abs(bytes))}`;
}

export function TrendSection({
  trend,
  scanData,
}: {
  trend: State["trend"];
  scanData: NonNullable<State["scan"]>;
}) {
  const snapshots = trend.slice(-12);
  const latest = snapshots[snapshots.length - 1];
  const previous = snapshots[snapshots.length - 2];
  const maxTotal = Math.max(1, ...snapshots.map((t) => t.totalBytes));
  const growers = useMemo(() => {
    if (!latest || !previous) return [];
    const before = new Map(previous.topDirs.map((d) => [d.displayPath, d.size]));
    // Only folders present in both snapshots: a folder newly entering the
    // top list did not necessarily grow by its whole size.
    return latest.topDirs
      .filter((d) => before.has(d.displayPath))
      .map((d) => ({ ...d, delta: d.size - (before.get(d.displayPath) ?? 0) }))
      .filter((d) => d.delta > 1024 * 1024)
      .sort((a, b) => b.delta - a.delta)
      .slice(0, 3);
  }, [latest, previous]);
  const topDirs = latest?.topDirs ?? scanData.topDirs;

  return (
    <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-semibold">占用在怎么变</h2>
        {latest && (
          <p className="text-xs text-[var(--dim)]">
            可见总量 <span className="font-mono">{fmtSize(latest.totalBytes)}</span>
            {previous && (
              <>
                {" · 较上次 "}
                <span
                  className="font-mono font-medium"
                  style={{
                    color:
                      latest.totalBytes > previous.totalBytes
                        ? "var(--amber)"
                        : "var(--green)",
                  }}
                >
                  {fmtDelta(latest.totalBytes - previous.totalBytes)}
                </span>
              </>
            )}
          </p>
        )}
      </div>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        可见总量只算扫描能看到的部分（受保护的记忆、密钥等不计），大小按磁盘实际占用估算。
      </p>
      {snapshots.length < 2 ? (
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
          还在攒数据：每次扫描都会记一笔当时占了多少。扫满两次后，这里就能看出涨了还是降了、哪个文件夹涨得最快。
          {snapshots.length === 1 && latest
            ? `现在记了 1 笔（${fmtDate(latest.scannedAtMs)}，可见总量 ${fmtSize(latest.totalBytes)}）。`
            : "重新扫描一次，就记下第一笔。"}
        </p>
      ) : (
        <>
          <div
            className="mt-3 flex h-24 items-end gap-1.5"
            role="img"
            aria-label={`最近 ${snapshots.length} 次扫描的可见总量趋势，最新 ${fmtSize(latest?.totalBytes ?? 0)}`}
          >
            {snapshots.map((t, idx) => (
              <div key={`${t.scannedAtMs}-${idx}`} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <div
                  className="w-full rounded-t-md"
                  style={{
                    height: `${Math.max(6, (t.totalBytes / maxTotal) * 72)}px`,
                    background:
                      idx === snapshots.length - 1 ? "var(--accent)" : "var(--surface-alt)",
                  }}
                  title={`${fmtDateTime(t.scannedAtMs)} 可见总量 ${fmtSize(t.totalBytes)}，可清理 ${fmtSize(t.cleanableBytes)}`}
                />
                <span className="text-[10px] leading-none text-[var(--dim)]">
                  {fmtDate(t.scannedAtMs).slice(5)}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-[var(--dim)]">
            能清的和上次比{" "}
            <span className="font-mono">
              {previous && latest ? fmtDelta(latest.cleanableBytes - previous.cleanableBytes) : ""}
            </span>
            （现在 {fmtSize(latest?.cleanableBytes ?? 0)}）
          </p>
          {growers.length > 0 ? (
            <div className="mt-2 text-sm">
              <p className="text-[var(--dim)]">涨得最快的文件夹（和上次扫描比）：</p>
              <ul className="mt-1 space-y-0.5">
                {growers.map((d) => (
                  <li key={d.displayPath} className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-mono text-xs">{d.displayPath}</span>
                    <span className="shrink-0 font-mono text-xs font-medium text-[var(--amber)]">
                      {fmtDelta(d.delta)} · 现 {fmtSize(d.size)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--dim)]">没有哪个文件夹明显变大（涨超过 1MB 的都没有）。</p>
          )}
        </>
      )}
      {topDirs.length > 0 && (
        <div className="mt-3 border-t border-[var(--border)] pt-2.5">
          <p className="text-xs text-[var(--dim)]">最占地方的文件夹</p>
          <ul className="mt-1.5 space-y-1.5">
            {topDirs.slice(0, 5).map((d) => (
              <li key={d.displayPath}>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate font-mono text-xs">{d.displayPath}</span>
                  <span className="shrink-0 font-mono text-xs">{fmtSize(d.size)}</span>
                </div>
                <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)]"
                    style={{
                      width: `${Math.max(2, (d.size / Math.max(1, topDirs[0]?.size ?? 1)) * 100)}%`,
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export function AlertSettings({
  cleanableBytes,
  thresholdBytes,
  growthThresholdBytes,
  dirThresholdBytes,
  inputs,
  error,
  saving,
  onInputChange,
  onSave,
}: {
  cleanableBytes: number;
  thresholdBytes: number;
  growthThresholdBytes: number;
  dirThresholdBytes: number;
  inputs: { clean: string | null; growth: string | null; dir: string | null };
  error: string;
  saving: boolean;
  onInputChange: (key: "clean" | "growth" | "dir", v: string) => void;
  onSave: () => void;
}) {
  const rows: {
    key: "clean" | "growth" | "dir";
    label: string;
    hint: string;
    bytes: number;
  }[] = [
    {
      key: "clean",
      label: "能清的东西超过多少，提醒我",
      hint: `现在能清 ${fmtSize(cleanableBytes)}`,
      bytes: thresholdBytes,
    },
    {
      key: "growth",
      label: "比上次扫描涨了多少，算暴涨提醒我",
      hint: "需要扫过两次才能比",
      bytes: growthThresholdBytes,
    },
    {
      key: "dir",
      label: "单个文件夹超过多少，提醒我",
      hint: "哪个文件夹大得离谱，一眼指出",
      bytes: dirThresholdBytes,
    },
  ];
  return (
    <section className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3">
      <h2 className="font-semibold">提醒线（自己定）</h2>
      <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">
        超过线，就在页面最上面提醒你；每周一上午还会自动扫一次，
        超线了发消息提醒。只提醒，绝不自动删除。
      </p>
      <div className="mt-2.5 space-y-2.5">
        {rows.map((row) => (
          <div key={row.key} className="flex items-center gap-2">
            <label className="min-w-0 flex-1 text-sm">
              <span className="block">{row.label}</span>
              <span className="block text-xs text-[var(--dim)]">{row.hint}</span>
            </label>
            <input
              aria-label={row.label}
              inputMode="numeric"
              value={inputs[row.key] ?? String(Math.round(row.bytes / 1024 / 1024))}
              onChange={(e) => onInputChange(row.key, e.target.value)}
              className="w-20 shrink-0 rounded-full bg-[var(--surface-alt)] px-2 py-1.5 text-center font-mono text-sm tabular-nums outline-none"
            />
            <span className="shrink-0 text-sm text-[var(--dim)]">MB</span>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={onSave}
        disabled={saving}
        className="mt-3 w-full rounded-full bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-50"
      >
        {saving ? "保存中…" : "保存提醒线"}
      </button>
      <p className="mt-1.5 min-h-5 text-sm text-[var(--red)]">{error}</p>
    </section>
  );
}

export type TrashSort = "size" | "time" | "name";

export function TrashSection({
  trash,
  trashBytes,
  selected,
  onToggleSelect,
  onPreview,
  onSelectIds,
  onClearSelection,
  onReconcile,
  reconciling,
}: {
  trash: TrashItem[];
  trashBytes: number;
  selected: Set<number>;
  onToggleSelect: (id: number) => void;
  onPreview: (item: TrashItem) => void;
  onSelectIds: (ids: number[]) => void;
  onClearSelection: () => void;
  onReconcile?: () => void;
  reconciling?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<TrashSort>("time");
  const [shown, setShown] = useState(PAGE);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = trash.filter(
      (t) =>
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.displayPath.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q),
    );
    return [...filtered].sort((a, b) =>
      sort === "size"
        ? b.size - a.size
        : sort === "name"
          ? a.name.localeCompare(b.name, "zh-CN")
          : b.trashedAtMs - a.trashedAtMs,
    );
  }, [trash, search, sort]);
  const stale = visible.filter(
    (t) => Date.now() - t.trashedAtMs > 30 * 24 * 60 * 60 * 1000,
  );
  return (
    <section className="pt-4">
      <p className="text-sm text-[var(--dim)]">回收站里一共占了</p>
      <p className="mt-1 font-mono text-4xl font-bold">{fmtSize(trashBytes)}</p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        放进回收站还不算省下空间；恢复会回到原来的地方（原位置已有同名文件时自动恢复到 restored/，绝不覆盖），彻底删除才真省下来。
      </p>
      {onReconcile && (
        <button type="button" onClick={onReconcile} disabled={reconciling}
          className="mt-2 rounded-full bg-[var(--surface)] px-3.5 py-1.5 text-sm font-medium disabled:opacity-50">
          {reconciling ? "对账中…" : "与磁盘对账（补登/清幽灵行，不删文件）"}
        </button>
      )}
      {stale.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-3.5 py-3 text-sm">
          <span className="flex-1">
            {search.trim() ? "当前搜索结果里有" : "有"} {stale.length} 项放超过 30 天了。确定不要，可以彻底删除把空间省下来（还是要你点头确认）。
          </span>
          <button
            type="button"
            onClick={() => onSelectIds(stale.map((t) => t.id))}
            className="shrink-0 rounded-full px-3.5 py-1.5 font-semibold"
            style={{ background: "var(--amber-capsule)", color: "var(--on-amber-capsule)" }}
          >
            勾选全部超 30 天项（{stale.length} 项）
          </button>
        </div>
      )}
      {trash.length === 0 ? (
        <p className="py-16 text-center text-sm text-[var(--dim)]">
          回收站是空的。在「清理」里勾好、移进来之后，这里就能恢复或彻底删除。
        </p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              aria-label="搜索回收站"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜回收站里的名字或原位置"
              className="min-w-0 flex-1 rounded-full bg-[var(--surface)] px-4 py-2 text-sm outline-none placeholder:text-[var(--dim)]"
            />
            <select
              aria-label="回收站排序"
              value={sort}
              onChange={(e) => setSort(e.target.value as TrashSort)}
              className="shrink-0 rounded-full bg-[var(--surface)] px-3 py-2 text-sm"
            >
              <option value="time">最近移入在前</option>
              <option value="size">大的在前</option>
              <option value="name">按名字</option>
            </select>
          </div>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => onSelectIds(visible.map((t) => t.id))}
              className="rounded-full bg-[var(--surface)] px-3.5 py-1.5 text-sm font-medium"
            >
              全选当前 {visible.length} 项
            </button>
            <button
              type="button"
              onClick={onClearSelection}
              className="rounded-full bg-[var(--surface)] px-3.5 py-1.5 text-sm font-medium text-[var(--dim)]"
            >
              清空勾选
            </button>
          </div>
          {visible.length === 0 ? (
            <p className="py-12 text-center text-sm text-[var(--dim)]">没找到符合的，换个词试试。</p>
          ) : (
            <>
              <ul className="mt-3 divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface)]">
                {visible.slice(0, shown).map((item) => (
                  <li key={item.id} className="flex items-start gap-2 px-3 py-3">
                    <label className="flex min-h-9 items-center pr-1">
                      <input
                        type="checkbox"
                        aria-label={`勾选回收站项 ${item.name}`}
                        checked={selected.has(item.id)}
                        onChange={() => onToggleSelect(item.id)}
                        className="h-5 w-5 accent-[var(--accent)]"
                      />
                    </label>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">
                        {item.kind === "dir" && <FolderIcon />}
                        {item.name}
                      </p>
                      <p className="truncate font-mono text-xs text-[var(--dim)]">
                        原来在 {item.displayPath}
                      </p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
                        <span>
                          {item.category} · {fmtDateTime(item.trashedAtMs)} 移入 · 已存放{" "}
                          {Math.max(
                            0,
                            Math.floor((Date.now() - item.trashedAtMs) / 86400000),
                          )}{" "}
                          天
                        </span>
                        {Date.now() - item.trashedAtMs > 30 * 86400000 && (
                          <Capsule tone="amber">放超过 30 天了</Capsule>
                        )}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono font-semibold">{fmtSize(item.size)}</p>
                      <button
                        type="button"
                        onClick={() => onPreview(item)}
                        className="mt-0.5 px-1 text-sm font-medium text-[var(--accent)]"
                      >
                        看一眼
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              {visible.length > shown && (
                <button
                  type="button"
                  onClick={() => setShown((v) => v + PAGE)}
                  className="mt-2 w-full rounded-full bg-[var(--surface)] py-2.5 text-sm font-medium"
                >
                  显示更多（还剩 {visible.length - shown} 项）
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

export type LedgerFilter = "all" | "purged" | "in_trash" | "restored";

export function LedgerSection({ data }: { data: State }) {
  const [filter, setFilter] = useState<LedgerFilter>("all");
  const [shown, setShown] = useState(PAGE);
  const entries = useMemo(
    () => data.ledger.filter((e) => filter === "all" || e.status === filter),
    [data.ledger, filter],
  );
  return (
    <section className="min-h-[480px] pt-4">
      <h2 className="text-lg font-semibold">清理账本</h2>
      <p className="mt-0.5 text-sm text-[var(--dim)]">
        以前清过什么、到底省下多少、还能不能反悔，都记在这里。
      </p>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="min-h-[92px] rounded-[var(--radius)] bg-[var(--surface)] px-2 py-3">
          <p className="text-xs text-[var(--dim)]">真省下来的</p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--green)]">
            {fmtSize(data.ledgerSummary.purgedBytes)}
          </p>
          <p className="text-xs text-[var(--dim)]">
            已彻底删除 {data.ledgerSummary.purgedCount} 项
          </p>
        </div>
        <div className="min-h-[92px] rounded-[var(--radius)] bg-[var(--surface)] px-2 py-3">
          <p className="text-xs text-[var(--dim)]">还在回收站</p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums">
            {fmtSize(data.ledgerSummary.inTrashBytes)}
          </p>
          <p className="text-xs text-[var(--dim)]">
            {data.ledgerSummary.inTrashCount} 项，还能恢复
          </p>
        </div>
        <div className="min-h-[92px] rounded-[var(--radius)] bg-[var(--surface)] px-2 py-3">
          <p className="text-xs text-[var(--dim)]">恢复回去的</p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums">
            {fmtSize(data.ledgerSummary.restoredBytes)}
          </p>
          <p className="text-xs text-[var(--dim)]">
            {data.ledgerSummary.restoredCount} 项，没省下
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="账本筛选">
        {(
          [
            ["all", "全部"],
            ["purged", "已真删"],
            ["in_trash", "回收站里"],
            ["restored", "已恢复"],
          ] as [LedgerFilter, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
              filter === key
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "bg-[var(--surface)] text-[var(--dim)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {data.ledger.length === 0 ? (
        <p className="py-16 text-center text-sm leading-relaxed text-[var(--dim)]">
          账本还是空的，还没清过东西。
          <br />
          在「清理」里勾选、移进回收站之后，这里就会开始记账。
        </p>
      ) : entries.length === 0 ? (
        <p className="py-16 text-center text-sm text-[var(--dim)]">这一类还没有记录。</p>
      ) : (
        <>
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface)]">
            {entries.slice(0, shown).map((entry) => (
              <li key={entry.id} className="px-3.5 py-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 flex-1 truncate font-medium">
                    {entry.kind === "dir" && <FolderIcon />}
                    {entry.name}
                  </p>
                  <p className="shrink-0 font-mono font-semibold tabular-nums">
                    {fmtSize(entry.size)}
                  </p>
                </div>
                <p className="mt-0.5 truncate font-mono text-xs text-[var(--dim)]">
                  原来在 {entry.displayPath}
                </p>
                <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                  {entry.status === "purged" ? (
                    <Capsule tone="red">已彻底删除 · 省下了 · 不能恢复</Capsule>
                  ) : entry.status === "in_trash" ? (
                    <Capsule tone="amber">在回收站 · 还没省下 · 能恢复</Capsule>
                  ) : (
                    <Capsule tone="green">已恢复回原处 · 没省下</Capsule>
                  )}
                  <span className="text-[var(--dim)]">
                    {fmtDateTime(entry.trashedAtMs)} 移进回收站
                    {entry.resolvedAtMs
                      ? ` · ${fmtDateTime(entry.resolvedAtMs)} ${entry.status === "purged" ? "彻底删除" : "恢复"}`
                      : ` · 已放 ${Math.max(0, Math.floor((Date.now() - entry.trashedAtMs) / 86400000))} 天`}
                    {entry.category ? ` · ${entry.category}` : ""}
                  </span>
                </p>
              </li>
            ))}
          </ul>
          {entries.length > shown && (
            <button
              type="button"
              onClick={() => setShown((v) => v + PAGE)}
              className="mt-2 w-full rounded-full bg-[var(--surface)] py-2.5 text-sm font-medium"
            >
              显示更多（还剩 {entries.length - shown} 项）
            </button>
          )}
        </>
      )}
      {data.ledger.length >= 200 && (
        <p className="mt-2 text-xs text-[var(--dim)]">
          只显示最近 200 项；上面的汇总数字是全部历史的。
        </p>
      )}
    </section>
  );
}
