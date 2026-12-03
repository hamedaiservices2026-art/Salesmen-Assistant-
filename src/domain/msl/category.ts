// Must Sell List (MSL) categories: the three groups a Pepsi-type handheld reports TDP for.
// Pure and client-safe.

export const MSL_CATEGORIES = ["csd", "water", "lrb"] as const;
export type MslCategory = (typeof MSL_CATEGORIES)[number];

export const isMslCategory = (v: unknown): v is MslCategory => typeof v === "string" && (MSL_CATEGORIES as readonly string[]).includes(v);

/** Lower case, letters and digits only ("LRB - Others" → "lrbothers"). */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9؀-ۿ]/g, "");

/**
 * The category a label names, as the handheld or the TDP file writes it: "CSD", "Water",
 * "LRB - Others", "LRB-Other", "% CSD Growth", "% LRB - Other Growth". The bare "LRB" / "% LRB Growth"
 * column of the file is the total of every non-water group, not a category, so it is null.
 */
export function categoryFromLabel(label: unknown): MslCategory | null {
  if (typeof label !== "string") return null;
  const k = squash(label).replace(/growth$/, "");
  if (k === "csd" || k === "مشروباتغازية" || k === "غازية") return "csd";
  if (k === "water" || k === "مياه" || k === "ماء") return "water";
  if (/^lrbothers?$/.test(k) || k === "lrbo") return "lrb";
  return null;
}

/**
 * The category from the TDP file's growth columns on one row: the one category column with a value.
 * None, or more than one, is unknown (null).
 */
export function categoryFromGrowth(g: { csd: unknown; water: unknown; lrb: unknown }): MslCategory | null {
  const has = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const found = (["csd", "water", "lrb"] as const).filter((c) => has(g[c]));
  return found.length === 1 ? found[0]! : null;
}

// Order matters: water first ("Aquafina Sparkling" is water), then the still and energy brands
// (`MIRINDA PLUS` is an LRB line even though `MIRINDA` alone is a CSD).
const WATER = /\b(aquafina|nova|berain|water)\b/i;
const LRB = /\b(gatorade|lipton|ice ?tea|sting|rockstar|britvic|tropicana|starbucks|mirinda plus|tonic|ginger ale|energy|juice)\b/i;
const CSD = /\b(pepsi|7 ?up|mirinda|mtn dew|mountain dew|shani|evervess|cream soda)\b/i;

/** A best guess from the SKU's full description in the TDP file; null when no brand word is known. */
export function categoryFromDescription(description: unknown): MslCategory | null {
  if (typeof description !== "string") return null;
  const d = description.replace(/ /g, " ");
  if (WATER.test(d)) return "water";
  if (LRB.test(d)) return "lrb";
  if (CSD.test(d)) return "csd";
  return null;
}

export type CategorySource = "growth" | "map" | "description";

/**
 * The category used for a SKU, in order of trust: the file's own growth columns, then the admin's
 * map, then the description guess. Null when none says.
 */
export function resolveCategory(p: { growth: MslCategory | null; map: MslCategory | null; description: MslCategory | null }): {
  category: MslCategory | null;
  source: CategorySource | null;
} {
  if (p.growth) return { category: p.growth, source: "growth" };
  if (p.map) return { category: p.map, source: "map" };
  if (p.description) return { category: p.description, source: "description" };
  return { category: null, source: null };
}
