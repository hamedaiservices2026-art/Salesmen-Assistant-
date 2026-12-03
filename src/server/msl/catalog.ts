import { and, asc, desc, eq, sql } from "drizzle-orm";
import * as s from "@/db/schema";
import { isMslCategory, resolveCategory, type MslCategory } from "@/domain/msl/category";
import type { Catalog, CatalogEntry, Requirement } from "@/domain/msl/recommend";
import { DEFAULT_REQUIRED_BP, MAX_BP } from "@/domain/msl/tdp";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";

// Reads of the company's active MSL list, its category map and its required TDP. Every query is
// scoped to `ctx.companyId`; nothing here takes a company id from the caller.

const ADMIN = ["admin"] as const;
/** Everyone of the company who uses MSL coaching may read the list (it is product data, not personal data). */
const READERS = ["rep", "supervisor", "admin"] as const;

export type MslBatchRow = {
  id: string;
  periodFrom: string | null;
  periodTo: string | null;
  fileName: string;
  rowCount: number;
  outletCount: number;
  mslCount: number;
  compliantCount: number;
  fileTdpH: number | null;
  active: boolean;
  createdAt: Date;
};

const batchCols = {
  id: s.mslBatches.id,
  periodFrom: s.mslBatches.periodFrom,
  periodTo: s.mslBatches.periodTo,
  fileName: s.mslBatches.fileName,
  rowCount: s.mslBatches.rowCount,
  outletCount: s.mslBatches.outletCount,
  mslCount: s.mslBatches.mslCount,
  compliantCount: s.mslBatches.compliantCount,
  fileTdpH: s.mslBatches.fileTdpH,
  active: s.mslBatches.active,
  createdAt: s.mslBatches.createdAt,
};

/** The company's active TDP file, or null when none is applied yet. */
export async function activeBatch(ctx: Ctx): Promise<MslBatchRow | null> {
  assertRole(ctx, READERS);
  const [row] = await ctx.db
    .select(batchCols)
    .from(s.mslBatches)
    .where(and(eq(s.mslBatches.companyId, ctx.companyId), eq(s.mslBatches.active, true)));
  return row ?? null;
}

/** The newest applied files, newest first (history and the route trend). */
export async function listBatches(ctx: Ctx, limit = 12): Promise<MslBatchRow[]> {
  assertRole(ctx, ADMIN);
  return ctx.db
    .select(batchCols)
    .from(s.mslBatches)
    .where(eq(s.mslBatches.companyId, ctx.companyId))
    .orderBy(desc(s.mslBatches.createdAt), desc(s.mslBatches.id))
    .limit(Math.min(50, Math.max(1, Math.trunc(limit))));
}

/** The admin's SKU → category map of the company. */
export async function categoryMap(ctx: Ctx): Promise<Map<string, MslCategory>> {
  assertRole(ctx, READERS);
  const rows = await ctx.db
    .select({ code: s.mslSkuCategories.skuCode, category: s.mslSkuCategories.category })
    .from(s.mslSkuCategories)
    .where(eq(s.mslSkuCategories.companyId, ctx.companyId));
  return new Map(rows.map((r) => [r.code, r.category]));
}

export type CatalogSku = CatalogEntry & { source: "growth" | "map" | "description" | null; outlets: number; compliant: number; missing: number };

/**
 * The company's MSL list from the active file: each SKU flagged MSL for at least one outlet, with
 * its resolved category (`resolveCategory`: growth columns, the admin's map, the description), its
 * total volume across outlets, and how many outlets have it compliant or missing.
 */
export async function loadCatalogSkus(ctx: Ctx): Promise<CatalogSku[]> {
  assertRole(ctx, READERS);
  const batch = await activeBatch(ctx);
  if (!batch) return [];
  const rows = await ctx.db
    .select({
      code: s.mslOutletSkus.skuCode,
      description: sql<string | null>`max(${s.mslOutletSkus.description})`,
      growth: sql<string | null>`max(case when ${s.mslOutletSkus.categorySource} = 'growth' then ${s.mslOutletSkus.category} end)`,
      guess: sql<string | null>`max(case when ${s.mslOutletSkus.categorySource} = 'description' then ${s.mslOutletSkus.category} end)`,
      volume: sql<number>`coalesce(sum(${s.mslOutletSkus.volume}), 0)`.mapWith(Number),
      outlets: sql<number>`count(*) filter (where ${s.mslOutletSkus.msl})`.mapWith(Number),
      compliant: sql<number>`count(*) filter (where ${s.mslOutletSkus.msl} and ${s.mslOutletSkus.compliant})`.mapWith(Number),
    })
    .from(s.mslOutletSkus)
    .where(and(eq(s.mslOutletSkus.companyId, ctx.companyId), eq(s.mslOutletSkus.batchId, batch.id)))
    .groupBy(s.mslOutletSkus.skuCode)
    .having(sql`bool_or(${s.mslOutletSkus.msl})`)
    .orderBy(asc(s.mslOutletSkus.skuCode));
  const map = await categoryMap(ctx);
  return rows.map((r) => {
    const { category, source } = resolveCategory({
      growth: isMslCategory(r.growth) ? r.growth : null,
      map: map.get(r.code) ?? null,
      description: isMslCategory(r.guess) ? r.guess : null,
    });
    return { code: r.code, description: r.description ?? "", category, source, volume: r.volume, outlets: r.outlets, compliant: r.compliant, missing: r.outlets - r.compliant };
  });
}

/** The catalog as the analysis takes it. */
export async function loadCatalog(ctx: Ctx): Promise<Catalog> {
  return new Map((await loadCatalogSkus(ctx)).map((c) => [c.code, { code: c.code, description: c.description, category: c.category, volume: c.volume }]));
}

export type MslSettingsView = { requiredBp: number; csdBp: number | null; waterBp: number | null; lrbBp: number | null };

/** The company's required TDP (95% until the admin sets it). */
export async function getMslSettings(ctx: Ctx): Promise<MslSettingsView> {
  assertRole(ctx, READERS);
  const [row] = await ctx.db
    .select({ requiredBp: s.mslSettings.requiredBp, csdBp: s.mslSettings.csdBp, waterBp: s.mslSettings.waterBp, lrbBp: s.mslSettings.lrbBp })
    .from(s.mslSettings)
    .where(eq(s.mslSettings.companyId, ctx.companyId));
  return row ?? { requiredBp: DEFAULT_REQUIRED_BP, csdBp: null, waterBp: null, lrbBp: null };
}

export const requirementOf = (v: MslSettingsView): Requirement => ({ defaultBp: v.requiredBp, byCategory: { csd: v.csdBp, water: v.waterBp, lrb: v.lrbBp } });

const inRange = (n: number | null) => n === null || (Number.isInteger(n) && n >= 0 && n <= MAX_BP);

/** The admin sets the required TDP (basis points 0..10000; a category's null = the company's figure). */
export async function saveMslSettings(ctx: Ctx, v: MslSettingsView): Promise<{ ok: true } | { ok: false; error: "invalid" }> {
  assertRole(ctx, ADMIN);
  if (!inRange(v.requiredBp) || v.requiredBp === null || !inRange(v.csdBp) || !inRange(v.waterBp) || !inRange(v.lrbBp)) return { ok: false, error: "invalid" };
  const values = { requiredBp: v.requiredBp, csdBp: v.csdBp, waterBp: v.waterBp, lrbBp: v.lrbBp, updatedAt: new Date() };
  await ctx.db
    .insert(s.mslSettings)
    .values({ companyId: ctx.companyId, ...values })
    .onConflictDoUpdate({ target: s.mslSettings.companyId, set: values });
  return { ok: true };
}

/** The admin maps a SKU code to a category (or clears it with null). */
export async function setSkuCategory(ctx: Ctx, code: string, category: MslCategory | null): Promise<{ ok: true } | { ok: false; error: "invalid" }> {
  assertRole(ctx, ADMIN);
  if (typeof code !== "string" || !/^[0-9A-Za-z-]{1,20}$/.test(code)) return { ok: false, error: "invalid" };
  if (category === null) {
    await ctx.db.delete(s.mslSkuCategories).where(and(eq(s.mslSkuCategories.companyId, ctx.companyId), eq(s.mslSkuCategories.skuCode, code)));
    return { ok: true };
  }
  if (!isMslCategory(category)) return { ok: false, error: "invalid" };
  await ctx.db
    .insert(s.mslSkuCategories)
    .values({ companyId: ctx.companyId, skuCode: code, category, updatedAt: new Date() })
    .onConflictDoUpdate({ target: [s.mslSkuCategories.companyId, s.mslSkuCategories.skuCode], set: { category, updatedAt: new Date() } });
  return { ok: true };
}
