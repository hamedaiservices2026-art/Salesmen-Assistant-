// The analysis of a confirmed MSI Review and the "sell these first" recommendation. Deterministic:
// the same review, catalog and requirement always give the same result. No model takes part.
// Pure and client-safe.

import type { ISODate } from "@/domain/calendar";
import { MSL_CATEGORIES, type MslCategory } from "./category";
import type { MsiItem, MsiReview } from "./review";
import { DEFAULT_REQUIRED_BP, neededFor, requiredCount, tdpHundredths } from "./tdp";

/** One SKU of the company's MSL list (from the active TDP file). */
export type CatalogEntry = {
  code: string;
  description: string;
  category: MslCategory | null;
  /** Total volume of the SKU across the company's outlets in the file (higher sells easier). */
  volume: number;
};
export type Catalog = ReadonlyMap<string, CatalogEntry>;

/** Required TDP in basis points: the company's figure, optionally per category. */
export type Requirement = { defaultBp: number; byCategory?: Partial<Record<MslCategory, number | null>> };

export const requiredBpFor = (req: Requirement, c: MslCategory | null): number => (c ? (req.byCategory?.[c] ?? null) : null) ?? req.defaultBp ?? DEFAULT_REQUIRED_BP;

export type CategoryStatus = "reached" | "need" | "no_target" | "unknown";

export type CategoryResult = {
  category: MslCategory | null;
  label: string;
  target: number | null;
  actual: number | null;
  /** Current TDP in hundredths (94.87% = 9487); null for no target or a missing count. */
  pctH: number | null;
  requiredBp: number;
  /** ceil(required × target): how many must be bought in all. */
  requiredCount: number;
  /** Additional SKUs to buy; 0 when reached. */
  needed: number;
  status: CategoryStatus;
  /** Items of this category on the visible remaining list (on the MSL list). */
  available: number;
  /** needed − available when the visible list cannot reach the requirement, else 0. */
  short: number;
};

export type Pick = {
  code: string;
  description: string;
  category: MslCategory | null;
  /** Suggested quantity: what the customer took last time, else 1. */
  qty: number;
  qtyFromHistory: boolean;
  lastInvoiceDate: ISODate | null;
  /** `needed`: required to reach a category's (or the total's) percentage; `extra`: beyond it. */
  reason: "needed" | "extra";
};

export type Analysis = {
  categories: CategoryResult[];
  total: CategoryResult | null;
  /** Ranked: every `needed` pick first (category with the biggest gap first), then the extras. */
  picks: Pick[];
  /** Items not on the company's MSL list: shown, never counted or recommended. */
  unknownItems: MsiItem[];
  /** Items on the MSL list whose category is unknown (the admin maps them). */
  uncategorised: MsiItem[];
  /** The visible list is shorter than "Remaining Items". */
  listCut: { read: number; remaining: number } | null;
  /** Every category's (and the total's) requirement can be met from the visible list. */
  reachable: boolean;
  /** No MSL list is uploaded for the company: nothing could be checked. */
  noCatalog: boolean;
};

/** Volume as a sortable number (unknown = 0). */
const vol = (catalog: Catalog, code: string) => catalog.get(code)?.volume ?? 0;

/**
 * Order within a category: SKUs the customer bought before first (an invoice date on the screen),
 * the most recent first, then the larger previous quantity, then the larger company-wide volume,
 * then the code (so a tie is always broken the same way).
 */
export function rankItems(items: readonly MsiItem[], catalog: Catalog): MsiItem[] {
  return [...items].sort((a, b) => {
    const ab = a.lastInvoiceDate !== null ? 1 : 0;
    const bb = b.lastInvoiceDate !== null ? 1 : 0;
    if (ab !== bb) return bb - ab;
    if (a.lastInvoiceDate && b.lastInvoiceDate && a.lastInvoiceDate !== b.lastInvoiceDate) return a.lastInvoiceDate < b.lastInvoiceDate ? 1 : -1;
    const aq = a.qty ?? 0;
    const bq = b.qty ?? 0;
    if (aq !== bq) return bq - aq;
    const av = vol(catalog, a.code);
    const bv = vol(catalog, b.code);
    if (av !== bv) return bv - av;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
}

function result(label: string, category: MslCategory | null, target: number | null, actual: number | null, requiredBp: number, available: number): CategoryResult {
  if (target === null || actual === null) {
    return { category, label, target, actual, pctH: null, requiredBp, requiredCount: 0, needed: 0, status: "unknown", available, short: 0 };
  }
  if (target <= 0) {
    return { category, label, target, actual, pctH: null, requiredBp, requiredCount: 0, needed: 0, status: "no_target", available, short: 0 };
  }
  const needed = neededFor(requiredBp, target, actual);
  return {
    category,
    label,
    target,
    actual,
    pctH: tdpHundredths(Math.min(actual, target), target),
    requiredBp,
    requiredCount: requiredCount(requiredBp, target),
    needed,
    status: needed === 0 ? "reached" : "need",
    available,
    short: Math.max(0, needed - available),
  };
}

const pickOf = (it: MsiItem, category: MslCategory | null, reason: Pick["reason"]): Pick => ({
  code: it.code,
  description: it.description,
  category,
  qty: it.qty !== null && it.qty > 0 ? it.qty : 1,
  qtyFromHistory: it.qty !== null && it.qty > 0,
  lastInvoiceDate: it.lastInvoiceDate,
  reason,
});

/**
 * Analyses a confirmed review against the company's MSL list and required TDP.
 *
 * Per category row and for the total: current TDP%, the required count ceil(required × target)
 * and the additional SKUs needed (never negative; 0 = reached; a target of 0 has no percentage
 * and needs nothing). Items not on the MSL list are set aside (`unknownItems`); with no list
 * uploaded at all (`noCatalog`) every item is still listed but nothing is checked, and its category
 * is unknown. The picks: for each category that needs SKUs, in order of the larger number needed
 * (then the larger shortfall in percentage points, then CSD, Water, LRB), its best `needed`
 * remaining items (`rankItems`); if the total still needs more, the best remaining items of any
 * category; then every other remaining MSL item as `extra`.
 */
export function analyseReview(review: MsiReview, catalog: Catalog, req: Requirement): Analysis {
  const noCatalog = catalog.size === 0;
  const unknownItems = noCatalog ? [] : review.items.filter((i) => !catalog.has(i.code));
  const onList = noCatalog ? review.items : review.items.filter((i) => catalog.has(i.code));
  const catOf = (code: string): MslCategory | null => catalog.get(code)?.category ?? null;
  const uncategorised = noCatalog ? [] : onList.filter((i) => catOf(i.code) === null);

  const byCat = new Map<MslCategory, MsiItem[]>();
  for (const it of onList) {
    const c = catOf(it.code);
    if (c) byCat.set(c, [...(byCat.get(c) ?? []), it]);
  }
  for (const [c, list] of byCat) byCat.set(c, rankItems(list, catalog));

  const categories = review.categories.map((row) =>
    result(row.label, row.category, row.target, row.actual, requiredBpFor(req, row.category), row.category ? (byCat.get(row.category)?.length ?? 0) : 0),
  );
  categories.sort((a, b) => MSL_CATEGORIES.indexOf(a.category ?? ("zz" as MslCategory)) - MSL_CATEGORIES.indexOf(b.category ?? ("zz" as MslCategory)));

  // The total: the TOTAL row as printed, else the sum of complete category rows.
  let totalTarget = review.total?.target ?? null;
  let totalActual = review.total?.actual ?? null;
  if ((totalTarget === null || totalActual === null) && categories.length > 0 && categories.every((c) => c.target !== null && c.actual !== null)) {
    totalTarget = categories.reduce((a, c) => a + (c.target ?? 0), 0);
    totalActual = categories.reduce((a, c) => a + (c.actual ?? 0), 0);
  }
  const total = totalTarget === null && totalActual === null ? null : result("TOTAL", null, totalTarget, totalActual, req.defaultBp, onList.length);

  // Picks.
  const used = new Set<string>();
  const picks: Pick[] = [];
  const gapPts = (c: CategoryResult) => (c.pctH === null ? 0 : c.requiredBp - c.pctH);
  const order = categories
    .filter((c) => c.status === "need" && c.category !== null)
    .sort((a, b) => b.needed - a.needed || gapPts(b) - gapPts(a) || MSL_CATEGORIES.indexOf(a.category!) - MSL_CATEGORIES.indexOf(b.category!));
  for (const c of order) {
    for (const it of (byCat.get(c.category!) ?? []).slice(0, c.needed)) {
      used.add(it.code);
      picks.push(pickOf(it, c.category, "needed"));
    }
  }
  const rest = rankItems(
    onList.filter((i) => !used.has(i.code)),
    catalog,
  );
  let totalShort = 0;
  if (total && total.status === "need") {
    const more = Math.max(0, total.needed - picks.length);
    const extraNeeded = rest.slice(0, more);
    for (const it of extraNeeded) {
      used.add(it.code);
      picks.push(pickOf(it, catOf(it.code), "needed"));
    }
    totalShort = Math.max(0, more - extraNeeded.length);
    total.short = totalShort;
  }
  for (const it of rest) if (!used.has(it.code)) picks.push(pickOf(it, catOf(it.code), "extra"));

  const listCut = review.remainingCount !== null && review.items.length < review.remainingCount ? { read: review.items.length, remaining: review.remainingCount } : null;
  const reachable = categories.every((c) => c.short === 0) && totalShort === 0;
  return { categories, total, picks, unknownItems, uncategorised, listCut, reachable, noCatalog };
}

/** Lines of the short recommendation text, for the screen to word in the rep's language. */
export type RecommendationLine =
  | { kind: "sell"; category: MslCategory | null; label: string; count: number; requiredBp: number; codes: string[] }
  | { kind: "reached"; category: MslCategory | null; label: string }
  | { kind: "short"; category: MslCategory | null; label: string; short: number }
  | { kind: "no_target"; category: MslCategory | null; label: string };

export function recommendationLines(a: Analysis): RecommendationLine[] {
  const out: RecommendationLine[] = [];
  const needed = a.picks.filter((p) => p.reason === "needed");
  for (const c of a.categories) {
    if (c.status === "reached") out.push({ kind: "reached", category: c.category, label: c.label });
    else if (c.status === "no_target") out.push({ kind: "no_target", category: c.category, label: c.label });
    else if (c.status === "need") {
      const codes = needed.filter((p) => p.category === c.category && c.category !== null).map((p) => p.code);
      out.push({ kind: "sell", category: c.category, label: c.label, count: c.needed, requiredBp: c.requiredBp, codes });
      if (c.short > 0) out.push({ kind: "short", category: c.category, label: c.label, short: c.short });
    }
  }
  return out;
}

/** TDP after the visit: the confirmed counts plus the remaining MSL items marked sold. */
export function tdpAfter(a: Analysis, soldCodes: readonly string[]): { target: number; actual: number; beforeH: number | null; afterH: number | null } | null {
  if (!a.total || a.total.target === null || a.total.actual === null) return null;
  const listed = new Set(a.picks.map((p) => p.code));
  const sold = new Set(soldCodes.filter((c) => listed.has(c)));
  const actual = Math.min(a.total.target, a.total.actual + sold.size);
  return { target: a.total.target, actual, beforeH: tdpHundredths(a.total.actual, a.total.target), afterH: tdpHundredths(actual, a.total.target) };
}
