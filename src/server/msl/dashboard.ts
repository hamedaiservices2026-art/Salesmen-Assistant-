import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import * as s from "@/db/schema";
import type { ISODate } from "@/domain/calendar";
import { MSL_CATEGORIES, type MslCategory } from "@/domain/msl/category";
import { tdpHundredths } from "@/domain/msl/tdp";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { activeBatch, listBatches, loadCatalogSkus, type CatalogSku, type MslBatchRow } from "./catalog";

// What the admin (/admin/msl) and the supervisor (/app/team) see. The admin reads his company; the
// supervisor reads only visits of reps he supervises. No customer-level detail leaves the admin's
// screen; the supervisor sees counts per rep.

export type Ratio = { target: number; actual: number; pctH: number | null };
const ratio = (target: number, actual: number): Ratio => ({ target, actual, pctH: tdpHundredths(actual, target) });

export type OutletTdp = { outletId: string; name: string | null; route: string | null; msl: number; compliant: number; pctH: number | null };
export type RouteTrendPoint = { batchId: string; periodTo: string | null; createdAt: Date; route: string; pctH: number | null };
export type RepTdp = { userId: string; name: string; visits: number; avgBeforeH: number | null; soldToday: number; gainedTodayH: number };

export type MslOverview = {
  batch: MslBatchRow | null;
  overall: Ratio | null;
  byCategory: { category: MslCategory; ratio: Ratio }[];
  uncategorised: number;
  outlets: OutletTdp[];
  mostMissing: CatalogSku[];
  unmapped: CatalogSku[];
  routeTrend: RouteTrendPoint[];
  reps: RepTdp[];
  today: { visits: number; soldMsl: number; gainedH: number };
};

const OUTLETS_SHOWN = 100;
const MISSING_SHOWN = 15;
const TREND_BATCHES = 6;

/** The admin's MSL page: the active file's TDP overall, by category and by outlet, the SKUs most often missing, the route trend over the last files, and the reps' visits. */
export async function mslOverview(ctx: Ctx, opts: { today: ISODate }): Promise<MslOverview> {
  assertRole(ctx, ["admin"]);
  const batch = await activeBatch(ctx);
  const skus = await loadCatalogSkus(ctx);
  const visits = await repVisitStats(ctx, { today: opts.today, userIds: null });
  if (!batch) {
    return { batch: null, overall: null, byCategory: [], uncategorised: 0, outlets: [], mostMissing: [], unmapped: [], routeTrend: [], reps: visits.reps, today: visits.today };
  }
  const outletRows = await ctx.db
    .select({
      outletId: s.mslOutletSkus.outletId,
      name: sql<string | null>`max(coalesce(${s.mslOutletSkus.outletName}, ${s.mslOutletSkus.outletNameAr}))`,
      route: sql<string | null>`max(${s.mslOutletSkus.route})`,
      msl: sql<number>`count(*) filter (where ${s.mslOutletSkus.msl})`.mapWith(Number),
      compliant: sql<number>`count(*) filter (where ${s.mslOutletSkus.msl} and ${s.mslOutletSkus.compliant})`.mapWith(Number),
    })
    .from(s.mslOutletSkus)
    .where(and(eq(s.mslOutletSkus.companyId, ctx.companyId), eq(s.mslOutletSkus.batchId, batch.id)))
    .groupBy(s.mslOutletSkus.outletId);
  const outlets = outletRows
    .map((o) => ({ ...o, pctH: tdpHundredths(o.compliant, o.msl) }))
    .sort((a, b) => (a.pctH ?? 10_001) - (b.pctH ?? 10_001) || (a.outletId < b.outletId ? -1 : 1))
    .slice(0, OUTLETS_SHOWN);

  let target = 0;
  let actual = 0;
  const perCat = new Map<MslCategory, { t: number; a: number }>();
  let uncategorised = 0;
  for (const k of skus) {
    target += k.outlets;
    actual += k.compliant;
    if (!k.category) {
      uncategorised += 1;
      continue;
    }
    const v = perCat.get(k.category) ?? { t: 0, a: 0 };
    v.t += k.outlets;
    v.a += k.compliant;
    perCat.set(k.category, v);
  }
  const mostMissing = skus
    .filter((k) => k.missing > 0)
    .sort((a, b) => b.missing - a.missing || b.volume - a.volume || (a.code < b.code ? -1 : 1))
    .slice(0, MISSING_SHOWN);
  const unmapped = skus.filter((k) => k.source === null || k.source === "description" || k.source === "map").sort((a, b) => (a.category === null ? 0 : 1) - (b.category === null ? 0 : 1) || (a.code < b.code ? -1 : 1));

  return {
    batch,
    overall: ratio(target, actual),
    byCategory: MSL_CATEGORIES.filter((c) => perCat.has(c)).map((c) => ({ category: c, ratio: ratio(perCat.get(c)!.t, perCat.get(c)!.a) })),
    uncategorised,
    outlets,
    mostMissing,
    unmapped,
    routeTrend: await routeTrend(ctx),
    reps: visits.reps,
    today: visits.today,
  };
}

/** Each route's TDP in each of the last 6 applied files (oldest first). */
async function routeTrend(ctx: Ctx): Promise<RouteTrendPoint[]> {
  const batches = (await listBatches(ctx, TREND_BATCHES)).reverse();
  if (batches.length === 0) return [];
  const rows = await ctx.db
    .select({
      batchId: s.mslOutletSkus.batchId,
      route: sql<string>`coalesce(${s.mslOutletSkus.route}, '-')`,
      msl: sql<number>`count(*) filter (where ${s.mslOutletSkus.msl})`.mapWith(Number),
      compliant: sql<number>`count(*) filter (where ${s.mslOutletSkus.msl} and ${s.mslOutletSkus.compliant})`.mapWith(Number),
    })
    .from(s.mslOutletSkus)
    .where(and(eq(s.mslOutletSkus.companyId, ctx.companyId), inArray(s.mslOutletSkus.batchId, batches.map((b) => b.id))))
    .groupBy(s.mslOutletSkus.batchId, sql`coalesce(${s.mslOutletSkus.route}, '-')`);
  const out: RouteTrendPoint[] = [];
  for (const b of batches)
    for (const r of rows.filter((x) => x.batchId === b.id).sort((x, y) => (x.route < y.route ? -1 : 1)))
      out.push({ batchId: b.id, periodTo: b.periodTo, createdAt: b.createdAt, route: r.route, pctH: tdpHundredths(r.compliant, r.msl) });
  return out;
}

/**
 * Per rep, the visits of the month so far: count, average TDP before (lowest first), and today's
 * MSL SKUs sold and the TDP points they added. `userIds` null = every rep of the company (admin);
 * otherwise only those reps (the supervisor's own).
 */
async function repVisitStats(ctx: Ctx, opts: { today: ISODate; userIds: string[] | null }): Promise<{ reps: RepTdp[]; today: MslOverview["today"] }> {
  const monthStart = `${opts.today.slice(0, 7)}-01`;
  if (opts.userIds !== null && opts.userIds.length === 0) return { reps: [], today: { visits: 0, soldMsl: 0, gainedH: 0 } };
  const rows = await ctx.db
    .select({
      userId: s.mslVisits.userId,
      name: s.users.name,
      date: s.mslVisits.visitDate,
      target: s.mslVisits.targetTotal,
      actual: s.mslVisits.actualTotal,
      soldMsl: s.mslVisits.soldMsl,
    })
    .from(s.mslVisits)
    .innerJoin(s.users, and(eq(s.users.id, s.mslVisits.userId), eq(s.users.companyId, ctx.companyId)))
    .where(
      and(
        eq(s.mslVisits.companyId, ctx.companyId),
        gte(s.mslVisits.visitDate, monthStart),
        sql`${s.mslVisits.visitDate} <= ${opts.today}::date`,
        opts.userIds === null ? undefined : inArray(s.mslVisits.userId, opts.userIds),
      ),
    )
    .orderBy(desc(s.mslVisits.visitDate));
  const by = new Map<string, { name: string; visits: number; sumH: number; nH: number; soldToday: number; gainedTodayH: number }>();
  const today = { visits: 0, soldMsl: 0, gainedH: 0 };
  for (const r of rows) {
    const v = by.get(r.userId) ?? { name: r.name, visits: 0, sumH: 0, nH: 0, soldToday: 0, gainedTodayH: 0 };
    v.visits += 1;
    const before = r.target !== null && r.actual !== null ? tdpHundredths(r.actual, r.target) : null;
    if (before !== null) {
      v.sumH += before;
      v.nH += 1;
    }
    if (r.date === opts.today) {
      const after = r.target !== null && r.actual !== null ? tdpHundredths(Math.min(r.target, r.actual + r.soldMsl), r.target) : null;
      const gained = before !== null && after !== null ? after - before : 0;
      v.soldToday += r.soldMsl;
      v.gainedTodayH += gained;
      today.visits += 1;
      today.soldMsl += r.soldMsl;
      today.gainedH += gained;
    }
    by.set(r.userId, v);
  }
  const reps = [...by.entries()]
    .map(([userId, v]) => ({ userId, name: v.name, visits: v.visits, avgBeforeH: v.nH > 0 ? Math.round(v.sumH / v.nH) : null, soldToday: v.soldToday, gainedTodayH: v.gainedTodayH }))
    .sort((a, b) => (a.avgBeforeH ?? 10_001) - (b.avgBeforeH ?? 10_001) || (a.name < b.name ? -1 : 1));
  return { reps, today };
}

/** The supervisor's MSL section on /app/team: only reps whose supervisor he is. */
export async function teamMslSummary(ctx: Ctx, opts: { today: ISODate }): Promise<{ reps: RepTdp[]; today: MslOverview["today"] }> {
  assertRole(ctx, ["supervisor"]);
  const mine = await ctx.db
    .select({ id: s.users.id })
    .from(s.users)
    .where(and(eq(s.users.companyId, ctx.companyId), eq(s.users.supervisorId, ctx.userId), eq(s.users.role, "rep")));
  return repVisitStats(ctx, { today: opts.today, userIds: mine.map((m) => m.id) });
}
