import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { carriedFrom as latestCarried, monthKey, resolveTargets } from "@/domain/carry";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { groupCodeOf, groupRef } from "@/domain/commission/groups";
import { groupName, lineName, schemeGroups } from "@/domain/lines";
import { AMOUNT_MAX, maxAmountFor, type Unit } from "@/domain/money";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { loadLines, type LineInfo } from "@/server/repos/month-data";

export type TargetGrid = {
  reps: { id: string; name: string; login: string }[];
  lines: LineInfo[];
  /**
   * The categories a rep may hold a target of their own for (plan 4 B2): the company's active sales
   * categories in one unit (`schemeGroups`). Their cells are keyed `${userId}|group:<code>` in
   * `amounts` and `carried`; a missing key means the category's target is the sum of its lines.
   */
  groups: { code: string; unit: Unit; lineIds: string[] }[];
  /** Keyed by `${userId}|${lineId}`; a missing key means no target. */
  amounts: Record<string, number>;
  /**
   * Targets carried into the month from an earlier one (`resolveTargets`), for the cells the month
   * has no target of its own: what the reps' screens use until the month's own are entered.
   */
  carried: Record<string, number>;
  /** The latest month a target was carried from, or null when nothing is carried. */
  carriedFrom: { year: number; month: number } | null;
};

export type TargetEntry = { userId: string; lineId: string; amount: number | null };
export type ApplyTargetsInput = {
  year: number;
  month: number;
  entries: TargetEntry[];
  source: "form" | "excel";
  uploadId?: string;
};
export type ApplyTargetsResult = { ok: true; changed: number } | { ok: false; errors: Record<string, string> };

export type TargetChangeRow = {
  at: Date;
  repName: string;
  lineName: string;
  unit: Unit;
  year: number;
  month: number;
  oldAmount: number | null;
  newAmount: number | null;
  source: "form" | "excel";
  byName: string;
  /** A category target change (plan 4 B2): `lineName` is then the category's name. */
  category: boolean;
};

export const targetKey = (userId: string, lineId: string) => `${userId}|${lineId}`;

const TARGET_ROLES = ["rep", "supervisor"] as const;
const LOG_LIMIT_MAX = 200;
export { AMOUNT_MAX };

/** The reps (and supervisors, who also carry targets) and sales and collection lines of one month, with the amounts set. */
export async function getTargetGrid(ctx: Ctx, period: { year: number; month: number }): Promise<TargetGrid> {
  assertRole(ctx, ["admin"]);
  const [reps, lines, lineRows, groupRows] = await Promise.all([
    ctx.db
      .select({ id: s.users.id, name: s.users.name, login: s.users.login })
      .from(s.users)
      .where(and(eq(s.users.companyId, ctx.companyId), eq(s.users.active, true), inArray(s.users.role, [...TARGET_ROLES])))
      .orderBy(asc(s.users.name), asc(s.users.id)),
    loadLines(ctx),
    ctx.db
      .select({ userId: s.targets.userId, lineId: s.targets.lineId, year: s.targets.year, month: s.targets.month, amount: s.targets.amount })
      .from(s.targets)
      .where(and(eq(s.targets.companyId, ctx.companyId), lte(sql`${s.targets.year} * 100 + ${s.targets.month}`, monthKey(period.year, period.month)))),
    ctx.db
      .select({ userId: s.categoryTargets.userId, groupCode: s.categoryTargets.groupCode, year: s.categoryTargets.year, month: s.categoryTargets.month, amount: s.categoryTargets.amount })
      .from(s.categoryTargets)
      .where(
        and(
          eq(s.categoryTargets.companyId, ctx.companyId),
          lte(sql`${s.categoryTargets.year} * 100 + ${s.categoryTargets.month}`, monthKey(period.year, period.month)),
        ),
      ),
  ]);
  // Category targets resolve with the line targets, as `loadTargets` does for the rep's own screens.
  const rows = [...lineRows, ...groupRows.map((r) => ({ userId: r.userId, lineId: groupRef(r.groupCode), year: r.year, month: r.month, amount: r.amount }))];
  const own = rows.filter((r) => r.year === period.year && r.month === period.month);
  const groups = schemeGroups(lines).map((g) => ({ code: g.code, unit: g.unit, lineIds: g.lineIds }));
  const active = new Set([...lines.map((l) => l.lineId), ...groups.map((g) => groupRef(g.code))]);
  const carried: Record<string, number> = {};
  let carriedFrom: { year: number; month: number } | null = null;
  for (const rep of reps) {
    const resolved = resolveTargets(rows.filter((r) => r.userId === rep.id), period.year, period.month, active);
    for (const [lineId, t] of resolved) {
      if (t.year === period.year && t.month === period.month) continue;
      carried[targetKey(rep.id, lineId)] = t.amount;
    }
    const from = latestCarried(resolved, period.year, period.month);
    if (from && (!carriedFrom || monthKey(from.year, from.month) > monthKey(carriedFrom.year, carriedFrom.month))) carriedFrom = from;
  }
  return {
    reps,
    lines: lines.filter((l) => l.kind !== "coverage"),
    groups,
    amounts: Object.fromEntries(own.map((r) => [targetKey(r.userId, r.lineId), r.amount])),
    carried,
    carriedFrom,
  };
}

/**
 * Sets or removes monthly targets in one go: all or nothing. `amount: null` removes a target. Only
 * entries that differ from what is stored are written, and each is logged once in `target_changes`.
 * Any entry with a problem returns `errors[userId|lineId]` (`not_found`, `coverage_line`, `invalid`)
 * and nothing is written. Several entries for one (user, line): the last one wins. With `tx` the
 * work joins that transaction (the Excel upload applies targets and its own rows together);
 * otherwise it opens its own.
 */
export async function applyTargets(ctx: Ctx, input: ApplyTargetsInput, tx?: Db): Promise<ApplyTargetsResult> {
  assertRole(ctx, ["admin"]);
  const { year, month } = input;
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
    return { ok: false, errors: { period: "invalid" } };
  }
  const run = (db: Db) => applyIn(db, ctx, input);
  if (tx) return run(tx);
  return ctx.db.transaction((t) => run(t as unknown as Db));
}

async function applyIn(db: Db, ctx: Ctx, input: ApplyTargetsInput): Promise<ApplyTargetsResult> {
  const { year, month } = input;
  const wanted = new Map<string, TargetEntry>();
  // `null` removes a target (blank cell: not entered). An explicit 0 is stored: it is a real target
  // of zero, and it marks the month as entered for the rep so nothing is carried into it (B3).
  for (const e of input.entries) {
    wanted.set(targetKey(String(e.userId), String(e.lineId)), {
      userId: String(e.userId),
      lineId: String(e.lineId),
      amount: e.amount,
    });
  }
  if (wanted.size === 0) return { ok: true, changed: 0 };

  // One writer at a time per company and month. A row lock cannot cover a target that does not exist
  // yet, so two saves creating the same one would both insert; this lock also fixes the lock order.
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`targets|${ctx.companyId}|${year}|${month}`}))`);

  // A `group:<code>` entry is a category target (plan 4 B2); everything else names a line.
  const groupWanted = new Map([...wanted].filter(([, e]) => e.lineId.startsWith("group:")));
  for (const k of groupWanted.keys()) wanted.delete(k);
  const userIds = [...new Set([...wanted.values(), ...groupWanted.values()].map((e) => e.userId))];
  const lineIds = [...new Set([...wanted.values()].map((e) => e.lineId))];
  // LOCK ORDER: users and lines are share-locked (FOR KEY SHARE) in id order before anything is
  // written, one query after the other, so the foreign-key checks of the inserts below cannot
  // deadlock with a close save or a scheme publish that locks the same rows in id order.
  const users = await db
      .select({ id: s.users.id })
      .from(s.users)
      .where(
        and(
          eq(s.users.companyId, ctx.companyId),
          eq(s.users.active, true),
          inArray(s.users.role, [...TARGET_ROLES]),
          inArray(s.users.id, userIds),
        ),
      )
      .orderBy(asc(s.users.id))
      .for("key share");
  const lines =
    lineIds.length === 0
      ? []
      : await db
          .select({ id: s.targetLines.id, kind: s.targetLines.kind, unit: s.targetLines.unit })
          .from(s.targetLines)
          .where(and(eq(s.targetLines.companyId, ctx.companyId), eq(s.targetLines.active, true), inArray(s.targetLines.id, lineIds)))
          .orderBy(asc(s.targetLines.id))
          .for("key share");
  // The categories a target may be set for: the company's active sales categories in one unit.
  const groupUnit = new Map<string, Unit>();
  if (groupWanted.size > 0) {
    const all = await db
      .select({ lineId: s.targetLines.id, unit: s.targetLines.unit, kind: s.targetLines.kind, groupCode: s.targetLines.groupCode, sumOfGroup: s.targetLines.sumOfGroup })
      .from(s.targetLines)
      .where(and(eq(s.targetLines.companyId, ctx.companyId), eq(s.targetLines.active, true)))
      .orderBy(asc(s.targetLines.sort), asc(s.targetLines.id));
    for (const g of schemeGroups(all)) groupUnit.set(g.code, g.unit);
  }
  const userOk = new Set(users.map((u) => u.id));
  const kindOf = new Map(lines.map((l) => [l.id, l.kind]));
  const unitOf = new Map(lines.map((l) => [l.id, l.unit]));

  const errors: Record<string, string> = {};
  for (const [key, e] of wanted) {
    if (!userOk.has(e.userId) || !kindOf.has(e.lineId)) errors[key] = "not_found";
    else if (kindOf.get(e.lineId) === "coverage") errors[key] = "coverage_line";
    else if (e.amount !== null && (typeof e.amount !== "number" || !Number.isSafeInteger(e.amount) || e.amount < 0 || e.amount > maxAmountFor(unitOf.get(e.lineId) ?? "value"))) errors[key] = "invalid";
  }
  for (const [key, e] of groupWanted) {
    const code = groupCodeOf(e.lineId);
    const unit = code === null ? undefined : groupUnit.get(code);
    if (!userOk.has(e.userId) || unit === undefined) errors[key] = "not_found";
    else if (e.amount !== null && (typeof e.amount !== "number" || !Number.isSafeInteger(e.amount) || e.amount < 0 || e.amount > maxAmountFor(unit))) errors[key] = "invalid";
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (wanted.size === 0) return { ok: true, changed: await applyGroupTargets(db, ctx, input, groupWanted) };

  // Lock the month's rows of these reps so two saves at once take turns and each logs the right old amount.
  const existing = await db
    .select({ id: s.targets.id, userId: s.targets.userId, lineId: s.targets.lineId, amount: s.targets.amount })
    .from(s.targets)
    .where(
      and(
        eq(s.targets.companyId, ctx.companyId),
        eq(s.targets.year, year),
        eq(s.targets.month, month),
        inArray(s.targets.userId, userIds),
        inArray(s.targets.lineId, lineIds),
      ),
    )
    .orderBy(asc(s.targets.userId), asc(s.targets.lineId))
    .for("update");
  const current = new Map(existing.map((r) => [targetKey(r.userId, r.lineId), r]));

  let changed = 0;
  // Written in (user, line) order, the order the existing rows were locked in.
  const ordered = [...wanted].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [key, e] of ordered) {
    const old = current.get(key);
    let oldAmount = old?.amount ?? null;
    if (oldAmount === e.amount) continue;
    if (e.amount === null) {
      await db.delete(s.targets).where(and(eq(s.targets.id, old!.id), eq(s.targets.companyId, ctx.companyId)));
    } else if (old) {
      await updateAmount(db, ctx, old.id, e.amount);
    } else {
      const inserted = await db
        .insert(s.targets)
        .values({ id: randomUUID(), companyId: ctx.companyId, userId: e.userId, lineId: e.lineId, year, month, amount: e.amount })
        .onConflictDoNothing({ target: [s.targets.userId, s.targets.year, s.targets.month, s.targets.lineId] })
        .returning({ id: s.targets.id });
      if (inserted.length === 0) {
        // Someone else created it first (not expected under the lock): update that row instead.
        const [row] = await db
          .select({ id: s.targets.id, amount: s.targets.amount })
          .from(s.targets)
          .where(
            and(
              eq(s.targets.companyId, ctx.companyId),
              eq(s.targets.userId, e.userId),
              eq(s.targets.lineId, e.lineId),
              eq(s.targets.year, year),
              eq(s.targets.month, month),
            ),
          )
          .for("update");
        if (!row) throw new Error("target insert conflicted but the row is gone");
        oldAmount = row.amount;
        if (oldAmount === e.amount) continue;
        await updateAmount(db, ctx, row.id, e.amount);
      }
    }
    await db.insert(s.targetChanges).values({
      id: randomUUID(),
      companyId: ctx.companyId,
      userId: e.userId,
      lineId: e.lineId,
      year,
      month,
      oldAmount,
      newAmount: e.amount,
      source: input.source,
      changedBy: ctx.userId,
      uploadId: input.uploadId ?? null,
    });
    changed += 1;
  }
  changed += await applyGroupTargets(db, ctx, input, groupWanted);
  return { ok: true, changed };
}

/**
 * Writes the checked category targets (keys `userId|group:<code>`) of one month, inside the caller's
 * transaction and after its month lock: rows locked in (user, code) order, only changes written, each
 * logged in `target_changes` with its `group_code`. Returns how many changed.
 */
async function applyGroupTargets(db: Db, ctx: Ctx, input: ApplyTargetsInput, groupWanted: Map<string, TargetEntry>): Promise<number> {
  if (groupWanted.size === 0) return 0;
  const { year, month } = input;
  const entries = [...groupWanted.values()].map((e) => ({ userId: e.userId, code: groupCodeOf(e.lineId)!, amount: e.amount }));
  const userIds = [...new Set(entries.map((e) => e.userId))];
  const codes = [...new Set(entries.map((e) => e.code))];
  const existing = await db
    .select({ id: s.categoryTargets.id, userId: s.categoryTargets.userId, groupCode: s.categoryTargets.groupCode, amount: s.categoryTargets.amount })
    .from(s.categoryTargets)
    .where(
      and(
        eq(s.categoryTargets.companyId, ctx.companyId),
        eq(s.categoryTargets.year, year),
        eq(s.categoryTargets.month, month),
        inArray(s.categoryTargets.userId, userIds),
        inArray(s.categoryTargets.groupCode, codes),
      ),
    )
    .orderBy(asc(s.categoryTargets.userId), asc(s.categoryTargets.groupCode))
    .for("update");
  const current = new Map(existing.map((r) => [`${r.userId}|${r.groupCode}`, r]));
  let changed = 0;
  const ordered = entries.sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  for (const e of ordered) {
    const old = current.get(`${e.userId}|${e.code}`);
    const oldAmount = old?.amount ?? null;
    if (oldAmount === e.amount) continue;
    if (e.amount === null) {
      await db.delete(s.categoryTargets).where(and(eq(s.categoryTargets.id, old!.id), eq(s.categoryTargets.companyId, ctx.companyId)));
    } else if (old) {
      await db
        .update(s.categoryTargets)
        .set({ amount: e.amount, updatedAt: new Date() })
        .where(and(eq(s.categoryTargets.id, old.id), eq(s.categoryTargets.companyId, ctx.companyId)));
    } else {
      // The month lock (taken by the caller) makes a concurrent insert of the same row impossible.
      await db.insert(s.categoryTargets).values({ id: randomUUID(), companyId: ctx.companyId, userId: e.userId, year, month, groupCode: e.code, amount: e.amount });
    }
    await db.insert(s.targetChanges).values({
      id: randomUUID(),
      companyId: ctx.companyId,
      userId: e.userId,
      lineId: null,
      groupCode: e.code,
      year,
      month,
      oldAmount,
      newAmount: e.amount,
      source: input.source,
      changedBy: ctx.userId,
      uploadId: input.uploadId ?? null,
    });
    changed += 1;
  }
  return changed;
}

async function updateAmount(db: Db, ctx: Ctx, id: string, amount: number): Promise<void> {
  await db
    .update(s.targets)
    .set({ amount, updatedAt: new Date() })
    .where(and(eq(s.targets.id, id), eq(s.targets.companyId, ctx.companyId)));
}

/** The newest target changes of the caller's company, newest first. */
export async function listTargetChanges(ctx: Ctx, opts: { limit: number }): Promise<TargetChangeRow[]> {
  assertRole(ctx, ["admin"]);
  const limit = Math.min(LOG_LIMIT_MAX, Math.max(1, Math.trunc(Number(opts.limit)) || 1));
  const rep = alias(s.users, "rep");
  const by = alias(s.users, "by");
  const rows = await ctx.db
    .select({
      at: s.targetChanges.createdAt,
      repName: rep.name,
      line: s.targetLines,
      groupCode: s.targetChanges.groupCode,
      year: s.targetChanges.year,
      month: s.targetChanges.month,
      oldAmount: s.targetChanges.oldAmount,
      newAmount: s.targetChanges.newAmount,
      source: s.targetChanges.source,
      byName: by.name,
    })
    .from(s.targetChanges)
    .innerJoin(rep, and(eq(rep.id, s.targetChanges.userId), eq(rep.companyId, ctx.companyId)))
    .innerJoin(by, and(eq(by.id, s.targetChanges.changedBy), eq(by.companyId, ctx.companyId)))
    // A category target change has no line (`group_code` instead).
    .leftJoin(s.targetLines, and(eq(s.targetLines.id, s.targetChanges.lineId), eq(s.targetLines.companyId, ctx.companyId)))
    .where(eq(s.targetChanges.companyId, ctx.companyId))
    .orderBy(desc(s.targetChanges.createdAt), desc(s.targetChanges.id))
    .limit(limit);
  // A line change whose line is not the company's is never shown (the inner join did that before categories).
  const groupUnits = new Map<string, Unit>();
  if (rows.some((r) => r.line === null && r.groupCode !== null)) {
    for (const g of schemeGroups(await loadLines(ctx, { includeInactive: true }))) groupUnits.set(g.code, g.unit);
  }
  return rows.flatMap((r): TargetChangeRow[] => {
    if (r.line) return [{ ...base(r), lineName: lineName(r.line, ctx.locale), unit: r.line.unit, category: false }];
    if (r.groupCode === null) return [];
    return [{ ...base(r), lineName: groupName(r.groupCode, ctx.locale), unit: groupUnits.get(r.groupCode) ?? "cases", category: true }];
  });
}

function base(r: { at: Date; repName: string; year: number; month: number; oldAmount: number | null; newAmount: number | null; source: "form" | "excel"; byName: string }) {
  return {
    at: r.at,
    repName: r.repName,
    year: r.year,
    month: r.month,
    oldAmount: r.oldAmount,
    newAmount: r.newAmount,
    source: r.source,
    byName: r.byName,
  };
}
