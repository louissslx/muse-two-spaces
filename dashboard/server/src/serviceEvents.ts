import type { Ctx } from "@hatch/space-sdk";
import { desc, inArray } from "drizzle-orm";
import * as schema from "./schema";

// ---- 服务掉线前后对比 (service status transitions) ----
// Diff the previously stored services against the freshly collected
// ones and log every status change, so the page can say "刚掉线（上次
// 还连着）" instead of only "已断开", and can announce a recovery.
// No previous snapshot = no baseline = no events (never invent a drop).
type ServiceStatus = "connected" | "not_connected" | "unknown" | "missing";
export type ServiceItem = { name: string; status: string };

function diffServiceStatuses(
  before: ServiceItem[] | null,
  after: ServiceItem[],
): Array<{ name: string; fromStatus: ServiceStatus; toStatus: ServiceStatus }> {
  if (!before || before.length === 0) return [];
  const beforeMap = new Map(before.map((s) => [s.name, s.status as ServiceStatus]));
  const afterMap = new Map(after.map((s) => [s.name, s.status as ServiceStatus]));
  const changes: Array<{
    name: string;
    fromStatus: ServiceStatus;
    toStatus: ServiceStatus;
  }> = [];
  for (const [name, toStatus] of afterMap) {
    const fromStatus = beforeMap.get(name);
    // A service appearing for the first time is a new listing, not a
    // transition; only changes of already-known services are events.
    if (fromStatus && fromStatus !== toStatus) {
      changes.push({ name, fromStatus, toStatus });
    }
  }
  for (const [name, fromStatus] of beforeMap) {
    if (!afterMap.has(name) && fromStatus !== "missing") {
      changes.push({ name, fromStatus, toStatus: "missing" });
    }
  }
  return changes;
}

export async function recordServiceEvents(
  ctx: Ctx,
  before: ServiceItem[] | null,
  after: ServiceItem[],
): Promise<void> {
  const changes = diffServiceStatuses(before, after);
  if (changes.length === 0) return;
  const db = ctx.db<typeof schema>();
  const now = new Date();
  for (const change of changes) {
    await db.insert(schema.serviceEvents).values({ ...change, changedAt: now });
  }
  // Keep the log bounded: the page only reads the newest rows, and a
  // years-long tail helps nobody. Prune to the latest 200 events.
  const rows = await db
    .select({ id: schema.serviceEvents.id })
    .from(schema.serviceEvents)
    .orderBy(desc(schema.serviceEvents.id));
  const staleIds = rows.slice(200).map((row) => row.id);
  if (staleIds.length > 0) {
    await db
      .delete(schema.serviceEvents)
      .where(inArray(schema.serviceEvents.id, staleIds));
  }
}

// Name comparison for duplicate detection: case/space/punctuation
// differences do not make two registrations different capabilities.
