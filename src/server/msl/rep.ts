import { randomUUID } from "node:crypto";
import { and, asc, eq, ilike, or, sql } from "drizzle-orm";
import * as s from "@/db/schema";
import type { ISODate } from "@/domain/calendar";
import { MSL_CATEGORIES, type MslCategory } from "@/domain/msl/category";
import { analyseReview, type Analysis } from "@/domain/msl/recommend";
import { cleanCode, cleanReview, hasContent, type MsiReview } from "@/domain/msl/review";
import { assertOwnContext, assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { currentDay } from "@/server/today";
import { activeBatch, getMslSettings, loadCatalog, requirementOf } from "./catalog";

// The rep's side: find a customer in the active file, build a review from it (no photo), confirm a
// review into a saved visit with its analysis, and mark what he sold. A rep or supervisor acting as
// himself only; every row is his company's.

const REP = ["rep", "supervisor"] as const;
const SEARCH_MAX = 10;

export type OutletHit = { outletId: string; name: string | null; nameAr: string | null; route: string | null };

/** Customers of the active file whose code or name contains `q` (at least 2 characters), at most 10. */
export async function searchOutlets(ctx: Ctx, q: string): Promise<OutletHit[]> {
  assertRole(ctx, REP);
  const term = String(q ?? "").trim().slice(0, 60);
  if (term.length < 2) return [];
  const batch = await activeBatch(ctx);
  if (!batch) return [];
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return ctx.db
    .selectDistinct({ outletId: s.mslOutletSkus.outletId, name: s.mslOutletSkus.outletName, nameAr: s.mslOutletSkus.outletNameAr, route: s.mslOutletSkus.route })
    .from(s.mslOutletSkus)
    .where(
      and(
        eq(s.mslOutletSkus.companyId, ctx.companyId),
        eq(s.mslOutletSkus.batchId, batch.id),
        or(ilike(s.mslOutletSkus.outletId, like), ilike(s.mslOutletSkus.outletName, like), ilike(s.mslOutletSkus.outletNameAr, like)),
      ),
    )
    .orderBy(asc(s.mslOutletSkus.outletId))
    .limit(SEARCH_MAX);
}

const LABEL: Record<MslCategory, string> = { csd: "CSD", water: "Water", lrb: "LRB - Others" };

/**
 * A review built from the active file for one customer (the no-photo path): per category the MSL
 * SKUs (target) and the compliant ones (actual), and the non-compliant SKUs as the remaining list
 * (no invoice date or quantity: the file has none). SKUs without a category count in the total
 * only. Null when the customer is not in the file.
 */
export async function reviewFromOutlet(ctx: Ctx, outletId: string): Promise<MsiReview | null> {
  assertRole(ctx, REP);
  const batch = await activeBatch(ctx);
  if (!batch || typeof outletId !== "string" || outletId.length === 0 || outletId.length > 40) return null;
  const rows = await ctx.db
    .select({ code: s.mslOutletSkus.skuCode, description: s.mslOutletSkus.description, compliant: s.mslOutletSkus.compliant, name: s.mslOutletSkus.outletName, nameAr: s.mslOutletSkus.outletNameAr })
    .from(s.mslOutletSkus)
    .where(and(eq(s.mslOutletSkus.companyId, ctx.companyId), eq(s.mslOutletSkus.batchId, batch.id), eq(s.mslOutletSkus.outletId, outletId), eq(s.mslOutletSkus.msl, true)))
    .orderBy(asc(s.mslOutletSkus.skuCode));
  if (rows.length === 0) return null;
  const catalog = await loadCatalog(ctx);
  const per = new Map<MslCategory, { target: number; actual: number }>();
  for (const r of rows) {
    const c = catalog.get(r.code)?.category;
    if (!c) continue;
    const v = per.get(c) ?? { target: 0, actual: 0 };
    v.target += 1;
    if (r.compliant) v.actual += 1;
    per.set(c, v);
  }
  const missing = rows.filter((r) => !r.compliant);
  return {
    customerCode: outletId,
    customerName: rows[0]!.name ?? rows[0]!.nameAr,
    categories: MSL_CATEGORIES.filter((c) => per.has(c)).map((c) => ({ label: LABEL[c], category: c, target: per.get(c)!.target, actual: per.get(c)!.actual, shownH: null })),
    total: { target: rows.length, actual: rows.length - missing.length, shownH: null },
    items: missing.map((r) => ({ code: r.code, description: r.description ?? "", lastInvoiceDate: null, qty: null })),
    remainingCount: missing.length,
    unreadableItems: 0,
  };
}

export type ConfirmResult = { ok: true; visitId: string; analysis: Analysis } | { ok: false; error: "empty" | "invalid" };

/**
 * The rep confirms his (possibly edited) review: it is cleaned again on the server (whatever the
 * browser sent), analysed against the company's MSL list and required TDP, and saved as a visit
 * (customer, counts, what was recommended). Returns the analysis for the screen.
 */
export async function confirmReview(ctx: Ctx, input: { review: unknown; source: unknown }, opts: { today?: ISODate } = {}): Promise<ConfirmResult> {
  assertOwnContext(ctx);
  assertRole(ctx, REP);
  const review = cleanReview(input.review);
  if (!review) return { ok: false, error: "invalid" };
  if (!hasContent(review)) return { ok: false, error: "empty" };
  const source = input.source === "photo" ? "photo" : "manual";
  const [catalog, settings] = await Promise.all([loadCatalog(ctx), getMslSettings(ctx)]);
  const analysis = analyseReview(review, catalog, requirementOf(settings));
  const visitId = randomUUID();
  await ctx.db.insert(s.mslVisits).values({
    id: visitId,
    companyId: ctx.companyId,
    userId: ctx.userId,
    visitDate: opts.today ?? currentDay(ctx.timeZone),
    customerCode: review.customerCode,
    customerName: review.customerName,
    source,
    targetTotal: analysis.total?.target ?? null,
    actualTotal: analysis.total?.actual ?? null,
    requiredBp: settings.requiredBp,
    needed: analysis.total?.needed ?? analysis.categories.reduce((a, c) => a + c.needed, 0),
    categories: analysis.categories.map((c) => ({ category: c.category, target: c.target, actual: c.actual, needed: c.needed })),
    recommended: analysis.picks.filter((p) => p.reason === "needed").map((p) => p.code),
  });
  return { ok: true, visitId, analysis };
}

/**
 * The rep marks the items he sold during the visit (replacing an earlier mark). Only codes on the
 * company's MSL list count towards `sold_msl`, never more than the visit's target minus actual (what
 * was missing). Another rep's or company's visit, or a visit of an earlier day, is `not_found`.
 */
export async function markSold(
  ctx: Ctx,
  input: { visitId: string; codes: unknown },
  opts: { today?: ISODate } = {},
): Promise<{ ok: true; soldMsl: number } | { ok: false; error: "not_found" | "invalid" }> {
  assertOwnContext(ctx);
  assertRole(ctx, REP);
  if (typeof input.visitId !== "string" || !/^[0-9a-f-]{36}$/.test(input.visitId)) return { ok: false, error: "not_found" };
  if (!Array.isArray(input.codes) || input.codes.length > 200) return { ok: false, error: "invalid" };
  const codes = [...new Set(input.codes.map(cleanCode).filter((c): c is string => c !== null))];
  const catalog = await loadCatalog(ctx);
  const soldMsl = codes.filter((c) => catalog.has(c)).length;
  const today = opts.today ?? currentDay(ctx.timeZone);
  const done = await ctx.db
    .update(s.mslVisits)
    .set({ sold: codes, soldMsl: sql`least(${soldMsl}, greatest(coalesce(${s.mslVisits.targetTotal}, 0) - coalesce(${s.mslVisits.actualTotal}, 0), 0))`, updatedAt: new Date() })
    .where(and(eq(s.mslVisits.id, input.visitId), eq(s.mslVisits.companyId, ctx.companyId), eq(s.mslVisits.userId, ctx.userId), eq(s.mslVisits.visitDate, today)))
    .returning({ soldMsl: s.mslVisits.soldMsl });
  return done[0] ? { ok: true, soldMsl: done[0].soldMsl } : { ok: false, error: "not_found" };
}
