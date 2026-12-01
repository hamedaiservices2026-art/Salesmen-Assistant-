// The admin's mapping screen for report item names the photo reader could not place (plan 4 D3).
// Names are counted when a rep confirms a close read from a report photo (`recordUnmatched`, called
// by `saveClose`); the admin maps a name to a line (it becomes one of that line's labels, the
// pattern the matcher looks for) or ignores it. Names only: no quantity, value, rep or close.
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { ALIASES_PER_FIELD, cleanAlias } from "@/domain/ai/aliases";
import { lineKey } from "@/domain/ai/draft";
import { itemKey } from "@/domain/ai/report-rows";
import { cleanUnmatchedName, unmatchedKey, UNMATCHED_PER_CLOSE } from "@/domain/ai/unmatched";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";

export type UnmatchedItem = { id: string; name: string; seenCount: number; lastSeenAt: Date };
export type UnmatchedResult = { ok: true } | { ok: false; error: "not_found" | "too_many" | "stale" };

const LIST_MAX = 100;

/**
 * Counts `names` for the company: one row per normalised name, `seen_count + 1` and `last_seen_at`
 * on each confirmed close that had it. An ignored name stays ignored; a mapped name that comes back
 * unmatched is listed again. Runs inside the close's transaction (`db`), bounded by the per-close cap.
 */
export async function recordUnmatched(db: Db, companyId: string, names: readonly string[], now: Date): Promise<void> {
  const seen = new Set<string>();
  for (const raw of names.slice(0, UNMATCHED_PER_CLOSE)) {
    const name = cleanUnmatchedName(raw);
    if (name === null) continue;
    const key = unmatchedKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    await db
      .insert(s.aiUnmatchedItems)
      .values({ id: randomUUID(), companyId, nameKey: key, name, seenCount: 1, lastSeenAt: now, status: "open", updatedAt: now })
      .onConflictDoUpdate({
        target: [s.aiUnmatchedItems.companyId, s.aiUnmatchedItems.nameKey],
        set: {
          seenCount: sql`${s.aiUnmatchedItems.seenCount} + 1`,
          lastSeenAt: now,
          status: sql`case when ${s.aiUnmatchedItems.status} = 'mapped' then 'open' else ${s.aiUnmatchedItems.status} end`,
          lineCode: sql`case when ${s.aiUnmatchedItems.status} = 'mapped' then null else ${s.aiUnmatchedItems.lineCode} end`,
          updatedAt: now,
        },
        setWhere: eq(s.aiUnmatchedItems.companyId, companyId),
      });
  }
}

/** The open names of the caller's company, the most often seen first. Admin only. */
export async function listUnmatched(ctx: Ctx): Promise<UnmatchedItem[]> {
  assertRole(ctx, ["admin"]);
  return ctx.db
    .select({ id: s.aiUnmatchedItems.id, name: s.aiUnmatchedItems.name, seenCount: s.aiUnmatchedItems.seenCount, lastSeenAt: s.aiUnmatchedItems.lastSeenAt })
    .from(s.aiUnmatchedItems)
    .where(and(eq(s.aiUnmatchedItems.companyId, ctx.companyId), eq(s.aiUnmatchedItems.status, "open")))
    .orderBy(desc(s.aiUnmatchedItems.seenCount), desc(s.aiUnmatchedItems.lastSeenAt), asc(s.aiUnmatchedItems.id))
    .limit(LIST_MAX);
}

async function openItem(db: Db, ctx: Ctx, id: string) {
  const [item] = await db
    .select({ id: s.aiUnmatchedItems.id, name: s.aiUnmatchedItems.name })
    .from(s.aiUnmatchedItems)
    .where(and(eq(s.aiUnmatchedItems.id, String(id)), eq(s.aiUnmatchedItems.companyId, ctx.companyId), eq(s.aiUnmatchedItems.status, "open")))
    .for("update");
  return item;
}

/** Marks a name as not a line (hidden from the list from now on). Admin only. */
export async function ignoreUnmatched(ctx: Ctx, input: { id: string }): Promise<UnmatchedResult> {
  assertRole(ctx, ["admin"]);
  return ctx.db.transaction(async (t) => {
    const tx = t as unknown as Db;
    const item = await openItem(tx, ctx, input.id);
    if (!item) return { ok: false as const, error: "not_found" as const };
    await tx
      .update(s.aiUnmatchedItems)
      .set({ status: "ignored", updatedAt: new Date() })
      .where(and(eq(s.aiUnmatchedItems.id, item.id), eq(s.aiUnmatchedItems.companyId, ctx.companyId)));
    return { ok: true as const };
  });
}

/**
 * Maps a name to one of the company's active daily sales lines (by code): the name is added to that
 * line's labels in the company's field map (`line:<code>`, at most 8, the same labels the mapping
 * form edits and the matcher reads as patterns) and the name leaves the list. `too_many` when the
 * line already has 8 labels. Admin only.
 */
export async function mapUnmatched(ctx: Ctx, input: { id: string; lineCode: string }): Promise<UnmatchedResult> {
  assertRole(ctx, ["admin"]);
  const code = String(input.lineCode);
  const [line] = await ctx.db
    .select({ code: s.targetLines.code })
    .from(s.targetLines)
    .where(and(eq(s.targetLines.companyId, ctx.companyId), eq(s.targetLines.code, code), eq(s.targetLines.active, true), eq(s.targetLines.kind, "sales")));
  if (!line) return { ok: false, error: "not_found" };
  return ctx.db.transaction(async (t) => {
    const tx = t as unknown as Db;
    const item = await openItem(tx, ctx, input.id);
    if (!item) return { ok: false as const, error: "not_found" as const };
    const label = cleanAlias(item.name);
    if (label === null) return { ok: false as const, error: "not_found" as const };

    // The field map row is locked, so a mapping form save and this take turns (the version moves on,
    // so a form loaded before this is refused as stale and reloads).
    const [map] = await tx
      .select({ aliases: s.aiFieldMaps.aliases })
      .from(s.aiFieldMaps)
      .where(eq(s.aiFieldMaps.companyId, ctx.companyId))
      .for("update");
    const aliases = { ...(map?.aliases ?? {}) };
    const key = lineKey(line.code);
    const own = Array.isArray(aliases[key]) ? aliases[key]!.filter((a): a is string => typeof a === "string") : [];
    if (!own.some((a) => itemKey(a) === itemKey(label))) {
      if (own.length >= ALIASES_PER_FIELD) return { ok: false as const, error: "too_many" as const };
      aliases[key] = [...own, label];
      if (map) {
        await tx
          .update(s.aiFieldMaps)
          .set({ aliases, version: sql`${s.aiFieldMaps.version} + 1`, updatedBy: ctx.userId, updatedAt: new Date() })
          .where(eq(s.aiFieldMaps.companyId, ctx.companyId));
      } else {
        // The company's first labels: version 1, as the mapping form's first save would make it.
        const inserted = await tx
          .insert(s.aiFieldMaps)
          .values({ companyId: ctx.companyId, aliases, version: 1, updatedBy: ctx.userId })
          .onConflictDoNothing()
          .returning({ version: s.aiFieldMaps.version });
        if (!inserted[0]) return { ok: false as const, error: "stale" as const };
      }
    }
    await tx
      .update(s.aiUnmatchedItems)
      .set({ status: "mapped", lineCode: line.code, updatedAt: new Date() })
      .where(and(eq(s.aiUnmatchedItems.id, item.id), eq(s.aiUnmatchedItems.companyId, ctx.companyId)));
    return { ok: true as const };
  });
}
