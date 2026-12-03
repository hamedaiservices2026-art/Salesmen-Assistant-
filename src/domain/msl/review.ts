// The "MSI Review" screen of the handheld, as read from a photo (or built from the TDP file when the
// rep has no photo), and the rep's edited draft. One cleaner is used for the model's reply and for
// the draft the rep sends back, so neither can carry a value the other could not. Nothing is ever
// guessed: a field that cannot be read is null. Pure and client-safe.

import type { ISODate } from "@/domain/calendar";
import { westernDigits } from "@/domain/digits";
import { categoryFromLabel, type MslCategory } from "./category";
import { parsePercentText, tdpHundredths } from "./tdp";

export type MsiCategoryRow = {
  /** The label as printed ("LRB - Others"), kept for the rep to see. */
  label: string;
  category: MslCategory | null;
  target: number | null;
  actual: number | null;
  /** The TDP% printed on the screen, in hundredths, to cross-check the counts. */
  shownH: number | null;
};
export type MsiItem = {
  code: string;
  description: string;
  lastInvoiceDate: ISODate | null;
  qty: number | null;
};
export type MsiReview = {
  customerCode: string | null;
  customerName: string | null;
  categories: MsiCategoryRow[];
  total: { target: number | null; actual: number | null; shownH: number | null } | null;
  items: MsiItem[];
  /** "Remaining Items N" at the foot of the list. */
  remainingCount: number | null;
  /** Rows the reader saw but whose item code it could not read (never invented). */
  unreadableItems: number;
};

export type MsiProblem = "blurry" | "too_dark" | "not_msi" | "cut_off";
export const MSI_PROBLEMS: readonly MsiProblem[] = ["blurry", "too_dark", "not_msi", "cut_off"];

export const MAX_ITEMS = 200;
export const MAX_CATEGORIES = 10;
const TEXT_MAX = 120;
const COUNT_MAX = 100_000;

/** An item code: 3 to 12 digits (the handheld's codes are 6). Spaces inside are dropped. */
export function cleanCode(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = westernDigits(String(v)).replace(/\s+/g, "");
  return /^\d{3,12}$/.test(s) ? s : null;
}

/** The customer code: 4 to 20 digits. */
function cleanCustomerCode(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = westernDigits(String(v)).replace(/\s+/g, "");
  return /^\d{4,20}$/.test(s) ? s : null;
}

function cleanText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v
    .replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s === "" ? null : Array.from(s).slice(0, TEXT_MAX).join("");
}

/** A whole count 0..100000 ("78", 78, "٧٨"); anything else null. */
export function cleanCount(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 && v <= COUNT_MAX ? v : null;
  if (typeof v !== "string") return null;
  const s = westernDigits(v).trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number(s);
  return n <= COUNT_MAX ? n : null;
}

/** "2026-07-21", "2026 07 21", "2026/07/21", "21/07/2026" → ISO date when it is a real date. */
export function cleanDate(v: unknown): ISODate | null {
  if (typeof v !== "string") return null;
  const s = westernDigits(v).trim();
  let y: string | undefined, m: string | undefined, d: string | undefined;
  let hit = /^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})$/.exec(s);
  if (hit) [, y, m, d] = hit;
  else if ((hit = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/.exec(s))) [, d, m, y] = hit;
  if (!y || !m || !d) return null;
  const iso = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso ? null : iso;
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * The reply or draft as an `MsiReview`, or null when it is not an object. Unknown fields are
 * ignored; every value is checked and an unusable one becomes null. An item whose code cannot be
 * read is not kept but counted in `unreadableItems`; a code listed twice is kept once (first row).
 * A category row is kept when its label names a category or it carries a count.
 */
export function cleanReview(raw: unknown): MsiReview | null {
  const o = obj(raw);
  if (!o) return null;
  const categories: MsiCategoryRow[] = [];
  let total: MsiReview["total"] = null;
  for (const r of Array.isArray(o.categories) ? o.categories.slice(0, MAX_CATEGORIES * 2) : []) {
    const c = obj(r);
    if (!c) continue;
    const label = cleanText(c.label) ?? cleanText(c.category) ?? "";
    const row = { target: cleanCount(c.target), actual: cleanCount(c.actual), shownH: parsePercentText(c.tdp ?? c.shownPct ?? null) };
    if (/^(total|الإجمالي|المجموع)$/i.test(label.trim())) {
      total = row;
      continue;
    }
    const category = categoryFromLabel(label) ?? (typeof c.category === "string" ? categoryFromLabel(c.category) : null);
    if (label === "" && row.target === null && row.actual === null) continue;
    if (categories.length < MAX_CATEGORIES) categories.push({ label: label || (category ?? ""), category, ...row });
  }
  const t = obj(o.total);
  if (t) total = { target: cleanCount(t.target), actual: cleanCount(t.actual), shownH: parsePercentText(t.tdp ?? t.shownPct ?? null) };

  const items: MsiItem[] = [];
  const seen = new Set<string>();
  let unreadable = cleanCount(o.unreadableItems) ?? 0;
  for (const r of Array.isArray(o.items) ? o.items.slice(0, MAX_ITEMS * 2) : []) {
    const it = obj(r);
    if (!it) continue;
    const code = cleanCode(it.code);
    if (code === null) {
      unreadable += 1;
      continue;
    }
    if (seen.has(code) || items.length >= MAX_ITEMS) continue;
    seen.add(code);
    items.push({ code, description: cleanText(it.description) ?? "", lastInvoiceDate: cleanDate(it.lastInvoiceDate), qty: cleanCount(it.qty) });
  }
  return {
    customerCode: cleanCustomerCode(o.customerCode),
    customerName: cleanText(o.customerName),
    categories,
    total,
    items,
    remainingCount: cleanCount(o.remainingCount),
    unreadableItems: Math.min(unreadable, MAX_ITEMS),
  };
}

/** The model's reason for an empty reading, when it gave one of ours. */
export function msiProblem(raw: unknown): MsiProblem | null {
  const p = obj(raw)?.problem;
  return typeof p === "string" && (MSI_PROBLEMS as readonly string[]).includes(p) ? (p as MsiProblem) : null;
}

/** Whether a reading holds anything at all (a header, a category row or an item). */
export function hasContent(r: MsiReview): boolean {
  return r.customerCode !== null || r.categories.length > 0 || r.total !== null || r.items.length > 0 || r.remainingCount !== null;
}

/**
 * Several photos of one screen (the list scrolls) as one reading: the header and the category table
 * from the first photo that has them, the items of all photos in order with a code kept once,
 * the largest "Remaining Items" read. `customerMismatch` is set when two photos show different
 * customer codes (the rep is told; nothing is merged silently across customers).
 */
export function mergeReviews(reads: readonly MsiReview[]): MsiReview & { customerMismatch: boolean } {
  const codes = new Set(reads.map((r) => r.customerCode).filter((c): c is string => c !== null));
  const items: MsiItem[] = [];
  const seen = new Set<string>();
  for (const r of reads)
    for (const it of r.items)
      if (!seen.has(it.code) && items.length < MAX_ITEMS) {
        seen.add(it.code);
        items.push(it);
      }
  const counts = reads.map((r) => r.remainingCount).filter((n): n is number => n !== null);
  return {
    customerCode: reads.find((r) => r.customerCode !== null)?.customerCode ?? null,
    customerName: reads.find((r) => r.customerName !== null)?.customerName ?? null,
    categories: reads.find((r) => r.categories.length > 0)?.categories ?? [],
    total: reads.find((r) => r.total !== null)?.total ?? null,
    items,
    remainingCount: counts.length > 0 ? Math.max(...counts) : null,
    unreadableItems: reads.reduce((a, r) => a + r.unreadableItems, 0),
    customerMismatch: codes.size > 1,
  };
}

export type ReviewWarning =
  /** Fewer items read than "Remaining Items": the list continues, another photo is needed. */
  | { kind: "list_cut"; read: number; remaining: number }
  /** A printed TDP% that does not match target/actual (a digit may be misread). */
  | { kind: "pct_mismatch"; label: string; shownH: number; computedH: number }
  /** The categories do not add up to the TOTAL row. */
  | { kind: "total_mismatch" }
  /** Item codes that are not on the company's MSL list (shown, never counted). */
  | { kind: "unknown_items"; codes: string[] }
  /** Rows whose code could not be read. */
  | { kind: "unreadable_items"; count: number }
  /** A category row with a count missing. */
  | { kind: "missing_count"; label: string }
  | { kind: "no_categories" }
  | { kind: "customer_mismatch" };

/**
 * What the rep must look at before he confirms. `mslCodes` is the company's MSL list (empty when
 * none is uploaded: then no item is reported unknown, the analysis says the list is missing).
 */
export function reviewWarnings(r: MsiReview & { customerMismatch?: boolean }, mslCodes: ReadonlySet<string>): ReviewWarning[] {
  const out: ReviewWarning[] = [];
  if (r.customerMismatch) out.push({ kind: "customer_mismatch" });
  if (r.remainingCount !== null && r.items.length < r.remainingCount) out.push({ kind: "list_cut", read: r.items.length, remaining: r.remainingCount });
  if (r.categories.length === 0) out.push({ kind: "no_categories" });
  for (const c of r.categories) {
    if (c.target === null || c.actual === null) {
      out.push({ kind: "missing_count", label: c.label });
      continue;
    }
    const computed = tdpHundredths(c.actual, c.target);
    if (c.shownH !== null && computed !== null && computed !== c.shownH) out.push({ kind: "pct_mismatch", label: c.label, shownH: c.shownH, computedH: computed });
  }
  if (r.total && r.total.target !== null && r.total.actual !== null && r.categories.length > 0 && r.categories.every((c) => c.target !== null && c.actual !== null)) {
    const t = r.categories.reduce((a, c) => a + (c.target ?? 0), 0);
    const a = r.categories.reduce((x, c) => x + (c.actual ?? 0), 0);
    if (t !== r.total.target || a !== r.total.actual) out.push({ kind: "total_mismatch" });
  }
  if (mslCodes.size > 0) {
    const unknown = r.items.map((i) => i.code).filter((c) => !mslCodes.has(c));
    if (unknown.length > 0) out.push({ kind: "unknown_items", codes: unknown });
  }
  if (r.unreadableItems > 0) out.push({ kind: "unreadable_items", count: r.unreadableItems });
  return out;
}

/** An empty draft for the no-photo path (the rep types or picks the customer). */
export function emptyReview(): MsiReview {
  return { customerCode: null, customerName: null, categories: [], total: null, items: [], remainingCount: null, unreadableItems: 0 };
}
