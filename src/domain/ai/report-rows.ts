// The item rows of a handheld sales report (the SalesBuzz "المبيعات" screen): one row per item with
// its quantity, unit (Carton or Pack) and value, a footer with the total quantity and value. Rows
// are read from 1 to 6 photos of the scrolling list, so a row can appear in two photos (the last
// row of one photo is the first of the next); the same item name is the same row. Pure.
//
// Nothing is guessed: a row goes to a line only by an admin pattern, by its package size (`250مل`)
// when exactly one active sales line has that size, or (no size at all) to the one line of group
// food; anything else is "unmatched" and shown to the rep. Values stay integers: quantities in
// units, money in halalas, cases from packs via each line's packs per case.
//
// A second layout is the HHC "SALES SUMMARY" printout: rows of (product category, package code,
// sales converted to standard cases), a TOTAL per category and a grand total. Its figures are
// already converted and often fractional (`42.6667`): they are kept exactly, in thousandths of a
// case (`milli`), summed per line, and only the line's figure is rounded half up to whole cases
// (the close stores whole cases); the rep sees every exact figure and a warning when one was
// rounded. Its rows go to a line by an admin pattern on the package code (`CSD_CAN240`), else by
// the package size within the category's group; never by the food fallback. TOTAL rows and the
// grand total are only cross-checks.
import { z } from "zod";
import { casesFromPacks, type LineKind } from "@/domain/lines";
import { maxAmountFor, parseAmount, type Unit } from "@/domain/money";
import { westernDigits } from "@/domain/digits";
import { lineKey, LOW_CONFIDENCE, type DraftField, type DraftKey } from "./draft";
import { normaliseArabic } from "./normalise";

export const MAX_PHOTOS = 6;
export const MAX_ROWS_PER_PHOTO = 60;
const NAME_MAX = 120;

export type RowUnit = "carton" | "pack";
/** Why a photo gave no rows, as the model reported it. */
export const PHOTO_PROBLEMS = ["blurry", "too_dark", "not_report", "cut_off"] as const;
export type PhotoProblem = (typeof PHOTO_PROBLEMS)[number];

/** One row as read from a photo: integers only (`qty` in units, `value` in halalas or null when not readable). */
export type ReportRow = {
  name: string;
  qty: number;
  unit: RowUnit;
  value: number | null;
  confidence: number;
  /** The unit was not printed or not readable; carton was assumed and the row is low. */
  unitGuessed?: boolean;
  /** Sales Summary rows: the printed product category (`CSD`, `LRB - Other`). */
  category?: string;
  /** Sales Summary rows: the converted cases exactly, in thousandths (`42.6667` → 42667); `qty` is it rounded half up. */
  milli?: number;
  /** A Carton row with a fraction of a carton (`0.25`, `0.5`): the exact quantity in thousandths; `qty` is it rounded half up. Food comes in part cartons. */
  qtyMilli?: number;
};

export type RowMatch = "pattern" | "size" | "group" | "rep";
/** A row with the line it goes to (null: unmatched or skipped). */
export type MatchedRow = ReportRow & {
  lineCode: string | null;
  matchedBy: RowMatch | null;
  /** The rep chose "do not count this row". */
  skipped?: boolean;
  /** Merged rows: the other quantities read for the same item in other photos (it is not summed). */
  conflict?: number[];
  /** How many photos showed this row (more than one: an overlap). */
  seen?: number;
  /** A Pack row whose line is not sold in packs (no packs per case): not converted, left for the rep. */
  packIssue?: boolean;
};

/** A Sales Summary TOTAL row: the category and its printed total in thousandths of a case. */
export type CategoryTotal = { category: string; milli: number };
/**
 * The footer totals: quantity in hundredths of a unit (`108.00` → 10800), value in halalas; for a
 * Sales Summary, the TOTAL row of each category and the grand total, in thousandths of a case.
 */
export type ReportFooter = { totalQty: number | null; totalValue: number | null; categoryTotals?: CategoryTotal[]; grandTotal?: number | null };

/** What a draft carries about the rows (stored with the draft in the browser). */
export type DraftReport = { rows: MatchedRow[]; footer: ReportFooter; photos: number };

// ---------------------------------------------------------------------------------------------
// The model's reply

const RowSchema = z
  .object({
    name: z.string().max(200),
    qty: z.union([z.string().max(20), z.number()]),
    unit: z.string().max(20).nullable().optional(),
    value: z.union([z.string().max(30), z.number()]).nullable().optional(),
    confidence: z.number().optional(),
  })
  .passthrough();

const figure = z.union([z.string().max(30), z.number()]).nullable().optional();
const SummaryRowSchema = z
  .object({
    category: z.string().max(80).nullable().optional(),
    package: z.string().max(200),
    cases: z.union([z.string().max(30), z.number()]),
    confidence: z.number().optional(),
  })
  .passthrough();
/** The Sales Summary part of a photo reply: rows, the TOTAL rows and the grand total. */
const SummarySchema = z
  .object({
    rows: z.array(SummaryRowSchema).max(MAX_ROWS_PER_PHOTO).optional(),
    totals: z.array(z.object({ category: z.string().max(80), cases: figure }).passthrough()).max(20).optional(),
    grandTotal: figure,
  })
  .passthrough();

/** The part of a photo reply about rows; the rest (reportDate, fields) is `ExtractionSchema`'s. */
export const PhotoRowsSchema = z
  .object({
    problem: z.string().max(40).nullable().optional(),
    rows: z.array(RowSchema).max(MAX_ROWS_PER_PHOTO).optional(),
    summary: SummarySchema.nullable().optional(),
    footer: z
      .object({ totalQty: z.union([z.string().max(30), z.number()]).nullable().optional(), totalValue: z.union([z.string().max(30), z.number()]).nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const clamp01 = (c: unknown): number => (typeof c === "number" && Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0);

/** A quantity as printed: `10`, `10.00`, `١٠` → 10. A fraction other than zero, a sign or anything else is null. */
export function readQty(raw: string | number): number | null {
  const text = westernDigits(String(raw)).trim().replace(/٫/g, ".");
  const m = /^(\d{1,7})(?:\.0{1,3})?$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return n <= maxAmountFor("cases") ? n : null;
}

/** A money figure as printed (`368.00`, `3,928.70`) in halalas, or null. */
export function readMoney(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const text = westernDigits(String(raw)).trim().replace(/٫/g, ".");
  if (text === "" || /^[-−]/.test(text)) return null;
  return parseAmount(text, "value");
}

/** A footer quantity (`108.00`) in hundredths, or null. */
export function readHundredths(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const text = westernDigits(String(raw)).trim().replace(/٫/g, ".").replace(/,/g, "");
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/**
 * Converted cases as printed (`42.6667`, `8`, `693.05`, `٤٢٫٦٦٦٧`) in thousandths of a case, rounded
 * half up at the fourth decimal; null for a sign, a thousands separator or anything else.
 */
export function readMilli(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const text = westernDigits(String(raw)).trim().replace(/٫/g, ".");
  const m = /^(\d{1,8})(?:\.(\d{1,6}))?$/.exec(text);
  if (!m) return null;
  const frac = (m[2] ?? "").padEnd(6, "0");
  const milli = Number(m[1]) * 1000 + Number(frac.slice(0, 3)) + (Number(frac[3]) >= 5 ? 1 : 0);
  return milli <= maxAmountFor("cases") * 1000 ? milli : null;
}

/** Thousandths of a case as text: `42667` → `42.667`, `8000` → `8`, `7250` → `7.25`. */
export function milliText(milli: number): string {
  const whole = Math.floor(milli / 1000);
  const frac = String(milli % 1000).padStart(3, "0").replace(/0+$/, "");
  return frac === "" ? String(whole) : `${whole}.${frac}`;
}

/** Whole cases from thousandths, rounded half up. */
export function casesOfMilli(milli: number): number {
  return Math.floor((milli + 500) / 1000);
}

const cleanText = (raw: string, max: number) => Array.from(raw.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("");
/** A TOTAL row's marker in the category or package column. */
const isTotalWord = (text: string) => /^(total|totals|grandtotal|الاجمالي|اجمالي|المجموع)$/.test(itemKey(text));

function readUnit(raw: string | null | undefined): RowUnit | null {
  const u = normaliseArabic(String(raw ?? ""));
  if (/^(carton|cartons|ctn|case|cases|كرتون|كرتونه|كراتين)$/.test(u)) return "carton";
  if (/^(pack|packs|pk|شرنك|باكت|باك)$/.test(u)) return "pack";
  return null;
}

/**
 * The rows, footer and problem of a photo reply, or null when the reply has none of them in a
 * usable shape. A row without a name, or with a quantity that is not a number (a part carton such as 0.25 is kept exactly), is dropped
 * (`dropped` counts them); the name is cut to 120 characters; confidence is clamped to 0..1.
 */
export function readPhotoRows(raw: unknown): { rows: ReportRow[]; footer: ReportFooter; problem: PhotoProblem | null; dropped: number } | null {
  const parsed = PhotoRowsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const rows: ReportRow[] = [];
  let dropped = 0;
  for (const r of parsed.data.rows ?? []) {
    const name = cleanText(r.name, NAME_MAX);
    const milli = readMilli(r.qty);
    const unit = readUnit(r.unit);
    // A part carton (0.25) is a real quantity; a part pack is not.
    if (name === "" || milli === null || (milli % 1000 !== 0 && unit === "pack")) {
      dropped += 1;
      continue;
    }
    const qty = casesOfMilli(milli);
    const confidence = clamp01(r.confidence);
    rows.push({
      name,
      qty,
      ...(milli % 1000 !== 0 ? { qtyMilli: milli } : {}),
      unit: unit ?? "carton",
      value: readMoney(r.value ?? null),
      confidence: unit === null ? Math.min(confidence, 0.5) : confidence,
      ...(unit === null ? { unitGuessed: true } : {}),
    });
  }
  const problem = (PHOTO_PROBLEMS as readonly string[]).includes(parsed.data.problem ?? "") ? (parsed.data.problem as PhotoProblem) : null;
  const footer: ReportFooter = { totalQty: readHundredths(parsed.data.footer?.totalQty ?? null), totalValue: readMoney(parsed.data.footer?.totalValue ?? null) };
  const summary = parsed.data.summary;
  if (summary) {
    const categoryTotals: CategoryTotal[] = [];
    const addTotal = (category: string, raw: string | number | null | undefined) => {
      const milli = readMilli(raw);
      const name = cleanText(category, 60);
      if (milli !== null && name !== "" && !categoryTotals.some((t) => itemKey(t.category) === itemKey(name))) categoryTotals.push({ category: name, milli });
    };
    for (const r of summary.rows ?? []) {
      const category = cleanText(r.category ?? "", 60);
      const name = cleanText(r.package, NAME_MAX);
      // A TOTAL row put among the rows is a cross-check, never a sale.
      if (isTotalWord(category)) {
        addTotal(name, r.cases);
        continue;
      }
      if (isTotalWord(name)) {
        addTotal(category, r.cases);
        continue;
      }
      const milli = readMilli(r.cases);
      if (name === "" || milli === null) {
        dropped += 1;
        continue;
      }
      rows.push({ name, qty: casesOfMilli(milli), unit: "carton", value: null, confidence: clamp01(r.confidence), ...(category !== "" ? { category } : {}), milli });
    }
    for (const t of summary.totals ?? []) addTotal(t.category, t.cases ?? null);
    if (categoryTotals.length > 0) footer.categoryTotals = categoryTotals;
    const grand = readMilli(summary.grandTotal ?? null);
    if (grand !== null) footer.grandTotal = grand;
  }
  return { rows, footer, problem, dropped };
}

// ---------------------------------------------------------------------------------------------
// Matching rows to lines

/** What the matcher needs of a line. */
/** `packsPerCase` null: the line is not sold in packs (only 250 ml is), so a Pack row is never converted for it. */
export type MatchLine = { code: string; unit: Unit; kind: LineKind; groupCode: string | null; sizeMl: number | null; packsPerCase: number | null };
/** An admin's item-name pattern for a line (the mapping screen's labels for `line:<code>`). */
export type RowPattern = { lineCode: string; pattern: string };

/** An item name for comparing: Arabic letters normalised, Western digits, lower case, no spaces or punctuation (`×`, `*`, `-`). */
export function itemKey(name: string): string {
  // A Latin `x` between a size and a count (`320مل x 24`) is the same mark as `×` or `*`.
  return normaliseArabic(name)
    .replace(/(?<=[\d\s\p{L}])\s*x\s*(?=\d)/gu, " ")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

const WEIGHT_RE = /\d\s*(?:جرام|غرام|جم|غم|كجم|كيلو|كيلوجرام|gm|gr|g|kg)(?![\p{L}])/u;
const FOOD_WORDS = [
  "زيت", "زيتون", "طحين", "حلاو", "سمن", "عسل", "مربي", "دبس", "خل", "صلصه", "معجون", "سكر", "ارز", "دقيق", "عدس", "فول", "حمص",
  "تمر", "شوفان", "معكرونه", "مكرونه", "شاي", "قهوه", "نسكافيه", "بسكويت", "كاتشب", "مايونيز", "مخلل", "جبن", "حليب", "لبن", "قشطه",
  "ملح", "بهارات", "سمسم", "فستق", "بقول", "حبوب", "نشا", "خميره", "كاكاو", "شوكولاته", "كيك", "عصيدة", "بن ",
];
/** A name that is a food by its weight (`250 جرام`, `250جم`) or a common food word. Never a drink: a drink has no weight and none of these words. */
export function looksLikeFood(name: string): boolean {
  const text = normaliseArabic(name);
  if (WEIGHT_RE.test(text)) return true;
  const words = text.split(" ");
  return FOOD_WORDS.some((w) => words.some((x) => x === w || x === `ال${w}` || (w.length >= 4 && x.startsWith(w))));
}

/** The package size a row's name gives in ml (`250مل`, `320 ml`, `1.5 لتر`), or null. */
export function sizeOfName(name: string): number | null {
  const text = normaliseArabic(name);
  const ml = /(\d{2,4})\s*(?:مل|ml|م ل)(?![\p{L}])/u.exec(text) ?? /(\d{2,4})\s*(?:مل|ml)/u.exec(text);
  if (ml) return Number(ml[1]);
  const litre = /(\d(?:\.\d{1,2})?)\s*(?:لتر|ltr|liter|litre|l)(?![\p{L}])/u.exec(text);
  if (litre) return Math.round(Number(litre[1]) * 1000);
  return null;
}

/**
 * Which line a row goes to: (1) the longest admin pattern contained in the name (a tie between
 * lines: unmatched); (2) its size, when exactly one active daily sales line in cases has that size;
 * (3) a name with no size goes to the single sales line of group `food`. Else unmatched.
 */
export function matchRow(row: ReportRow, lines: readonly MatchLine[], patterns: readonly RowPattern[] = []): { lineCode: string | null; matchedBy: RowMatch | null; packIssue?: boolean } {
  const found = findLine(row, lines, patterns);
  if (found.lineCode === null || row.unit !== "pack") return found;
  // A Pack row counts only on a line sold in packs (or a line in money, which takes its value).
  const line = lines.find((l) => l.code === found.lineCode)!;
  return line.unit === "value" || packsOf(line) !== null ? found : { lineCode: null, matchedBy: null, packIssue: true };
}

/** The line's packs per case, or null when it is not sold in packs. */
export function packsOf(line: { packsPerCase: number | null }): number | null {
  return typeof line.packsPerCase === "number" && Number.isInteger(line.packsPerCase) && line.packsPerCase > 0 ? line.packsPerCase : null;
}

/** May the rep put this row on this line? A Pack row only on a line sold in packs or in money. */
export function rowFitsLine(row: Pick<ReportRow, "unit">, line: MatchLine): boolean {
  return row.unit !== "pack" || line.unit === "value" || packsOf(line) !== null;
}

/** The package size a Sales Summary package code gives in ml (`CSD_CAN240` → 240, `Water_PET1500` → 1500), or null. */
export function sizeOfPackage(name: string): number | null {
  const m = /[a-z](\d{3,4})$/.exec(itemKey(name));
  if (!m) return null;
  const ml = Number(m[1]);
  return ml >= 100 && ml <= 5000 ? ml : null;
}

/** `pk` occurs in `key` and is not followed there by another digit (`csdpet200` is not in `csdpet2000`). */
function containsCode(key: string, pk: string): boolean {
  for (let at = key.indexOf(pk); at >= 0; at = key.indexOf(pk, at + 1)) {
    if (!/\d/.test(key[at + pk.length] ?? "")) return true;
  }
  return false;
}

/**
 * A Sales Summary row: (1) the longest admin pattern found in its package code (or in category and
 * code together), not followed by another digit; a tie between lines matches nothing; (2) its
 * package size, among the active sales lines in cases of the group its category names (`LRB - Other`
 * → group `lrb`), or of all lines when the category names no group, when exactly one has it. Else
 * unmatched: never the food fallback, never a guess.
 */
function findSummaryLine(row: ReportRow, lines: readonly MatchLine[], patterns: readonly RowPattern[]): { lineCode: string | null; matchedBy: RowMatch | null } {
  const keys = [itemKey(row.name), itemKey(`${row.category ?? ""} ${row.name}`)];
  const known = new Set(lines.map((l) => l.code));
  let best: { len: number; codes: Set<string> } | null = null;
  for (const p of patterns) {
    if (!known.has(p.lineCode)) continue;
    const pk = itemKey(p.pattern);
    if (pk.length < 2 || !keys.some((k) => containsCode(k, pk))) continue;
    if (!best || pk.length > best.len) best = { len: pk.length, codes: new Set([p.lineCode]) };
    else if (pk.length === best.len) best.codes.add(p.lineCode);
  }
  if (best) return best.codes.size === 1 ? { lineCode: [...best.codes][0]!, matchedBy: "pattern" } : { lineCode: null, matchedBy: null };

  const size = sizeOfPackage(row.name);
  if (size === null) return { lineCode: null, matchedBy: null };
  const sales = lines.filter((l) => l.kind === "sales" && l.unit === "cases");
  const cat = itemKey(row.category ?? "");
  const groups = [...new Set(sales.map((l) => l.groupCode).filter((g): g is string => !!g))].filter((g) => {
    const gk = itemKey(g);
    return cat !== "" && gk !== "" && (cat.startsWith(gk) || gk.startsWith(cat));
  });
  const pool = groups.length === 1 ? sales.filter((l) => l.groupCode === groups[0]) : groups.length === 0 ? sales : [];
  const sized = pool.filter((l) => l.sizeMl === size);
  return sized.length === 1 ? { lineCode: sized[0]!.code, matchedBy: "size" } : { lineCode: null, matchedBy: null };
}

function findLine(row: ReportRow, lines: readonly MatchLine[], patterns: readonly RowPattern[]): { lineCode: string | null; matchedBy: RowMatch | null } {
  if (row.milli !== undefined) return findSummaryLine(row, lines, patterns);
  const key = itemKey(row.name);
  const known = new Set(lines.map((l) => l.code));
  let best: { len: number; codes: Set<string> } | null = null;
  for (const p of patterns) {
    if (!known.has(p.lineCode)) continue;
    const pk = itemKey(p.pattern);
    if (pk.length < 2 || !key.includes(pk)) continue;
    if (!best || pk.length > best.len) best = { len: pk.length, codes: new Set([p.lineCode]) };
    else if (pk.length === best.len) best.codes.add(p.lineCode);
  }
  if (best) return best.codes.size === 1 ? { lineCode: [...best.codes][0]!, matchedBy: "pattern" } : { lineCode: null, matchedBy: null };

  // A weight (`250 جرام`) or a food word (زيت, طحينة) says food, even when the name also carries a volume (`175 مل`).
  const foodLines = lines.filter((l) => l.kind === "sales" && l.groupCode === "food");
  if (foodLines.length === 1 && looksLikeFood(row.name)) return { lineCode: foodLines[0]!.code, matchedBy: "group" };

  const sales = lines.filter((l) => l.kind === "sales" && l.unit === "cases");
  const size = sizeOfName(row.name);
  if (size !== null) {
    const sized = sales.filter((l) => l.sizeMl === size);
    return sized.length === 1 ? { lineCode: sized[0]!.code, matchedBy: "size" } : { lineCode: null, matchedBy: null };
  }
  const food = lines.filter((l) => l.kind === "sales" && l.groupCode === "food");
  return food.length === 1 ? { lineCode: food[0]!.code, matchedBy: "group" } : { lineCode: null, matchedBy: null };
}

export function matchRows(rows: readonly ReportRow[], lines: readonly MatchLine[], patterns: readonly RowPattern[] = []): MatchedRow[] {
  return rows.map((r) => ({ ...r, ...matchRow(r, lines, patterns) }));
}

// ---------------------------------------------------------------------------------------------
// Several photos: overlap and conflicts

/**
 * The rows of several photos (in the order taken) as one list. The same item (same `itemKey` and
 * unit) is one row: shown twice with the same quantity it is kept once (`seen` counts the photos;
 * a value read in either photo is kept); with different quantities it is NOT summed: the most
 * confident reading stays, the others go in `conflict` and the row is low, for the rep to check.
 */
export function mergeRows(photos: readonly (readonly MatchedRow[])[]): MatchedRow[] {
  const out: MatchedRow[] = [];
  const byKey = new Map<string, number>();
  for (const rows of photos) {
    for (const r of rows) {
      // A Sales Summary row is (category, package); the same package printed again is the same row.
      const key = `${itemKey(r.category ?? "")}|${itemKey(r.name)}|${r.unit}`;
      const at = byKey.get(key);
      if (at === undefined) {
        byKey.set(key, out.length);
        out.push({ ...r, seen: r.seen ?? 1 });
        continue;
      }
      const kept = out[at]!;
      const seen = (kept.seen ?? 1) + 1;
      const same = kept.milli !== undefined || r.milli !== undefined ? kept.milli === r.milli : (kept.qtyMilli ?? kept.qty * 1000) === (r.qtyMilli ?? r.qty * 1000);
      if (same) {
        const value = kept.value ?? r.value;
        out[at] = { ...(r.confidence > kept.confidence ? { ...kept, ...r, lineCode: kept.lineCode, matchedBy: kept.matchedBy } : kept), value, seen };
        continue;
      }
      const winner = r.confidence > kept.confidence ? { ...r, lineCode: kept.lineCode, matchedBy: kept.matchedBy } : kept;
      const loser = winner === kept ? r : kept;
      // A Sales Summary conflict is kept in thousandths, like the row's own `milli`.
      const size = (x: MatchedRow) => x.milli ?? x.qty;
      const conflict = [...new Set([...(kept.conflict ?? []), ...(r.conflict ?? []), size(loser)])].filter((q) => q !== size(winner));
      out[at] = { ...winner, seen, conflict, confidence: Math.min(winner.confidence, 0.5) };
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Line figures

export type LineFromRows = {
  code: string;
  unit: Unit;
  /** Cases lines sold in packs: the exact total in packs (cartons × packs per case + packs); else the cartons. */
  packs: number;
  cartons: number;
  packRows: number;
  packsPerCase: number | null;
  /** The figure for the line: cases rounded half up, or the money in halalas for a value line. */
  amount: number;
  /** Cases: the packs that do not make a whole case (shown to the rep). */
  remainderPacks: number;
  /** Sales Summary rows: their exact converted cases in thousandths (added to `amount` rounded half up). */
  milli: number;
  confidence: number;
  low: boolean;
  rows: number;
};

/** Sums the counted rows (matched, not skipped) per line, in integers. A value line takes the rows' values (a row without one makes it low). */
export function lineFigures(rows: readonly MatchedRow[], lines: readonly MatchLine[]): LineFromRows[] {
  const byCode = new Map(lines.map((l) => [l.code, l]));
  const out = new Map<string, LineFromRows>();
  for (const r of rows) {
    if (r.skipped || r.lineCode === null) continue;
    const line = byCode.get(r.lineCode);
    if (!line) continue;
    const ppc = packsOf(line);
    // A Pack row on a line not sold in packs is never converted (the matcher leaves it unmatched).
    if (line.unit !== "value" && r.unit === "pack" && ppc === null) continue;
    const f = out.get(line.code) ?? { code: line.code, unit: line.unit, packs: 0, cartons: 0, packRows: 0, packsPerCase: ppc, amount: 0, remainderPacks: 0, milli: 0, confidence: 1, low: false, rows: 0 };
    f.rows += 1;
    f.confidence = Math.min(f.confidence, r.confidence);
    if (r.confidence < LOW_CONFIDENCE || (r.conflict?.length ?? 0) > 0 || r.unitGuessed || r.matchedBy === "rep") f.low = true;
    if (line.unit === "value") {
      if (r.value === null) f.low = true;
      else f.amount += r.value;
    } else if (r.milli !== undefined) {
      f.milli += r.milli;
    } else if (r.qtyMilli !== undefined && r.unit === "carton") {
      f.milli += r.qtyMilli; // part cartons add up exactly and are rounded once per line
    } else if (r.unit === "pack") {
      f.packs += r.qty;
      f.packRows += r.qty;
    } else {
      f.packs += r.qty * (ppc ?? 1);
      f.cartons += r.qty;
    }
    out.set(line.code, f);
  }
  for (const f of out.values()) {
    if (f.unit === "value") continue;
    // Converted cases are summed exactly first, then rounded once per line (never per row).
    const converted = casesOfMilli(f.milli);
    if (f.packsPerCase === null) {
      f.amount = f.cartons + converted;
      continue;
    }
    const c = casesFromPacks(f.packs, f.packsPerCase);
    f.amount = c.rounded + converted;
    f.remainderPacks = c.remainderPacks;
    if (c.remainderPacks > 0) f.low = true;
  }
  return [...out.values()];
}

/** The line figures as draft fields (`line:<code>`); a figure above its unit's cap is left out. */
export function rowFields(figures: readonly LineFromRows[]): Partial<Record<DraftKey, DraftField>> {
  const fields: Partial<Record<DraftKey, DraftField>> = {};
  for (const f of figures) {
    if (!Number.isSafeInteger(f.amount) || f.amount > maxAmountFor(f.unit)) continue;
    const seenAs =
      f.unit === "value"
        ? `${f.rows} rows`
        : f.milli > 0 && f.cartons === 0 && f.packs === 0
          ? f.milli % 1000 === 0
            ? `${milliText(f.milli)} cases`
            : `${milliText(f.milli)} cases → ${f.amount}`
          : f.packRows > 0
            ? `${f.cartons} Carton + ${f.packRows} Pack`
            : `${f.cartons} Carton`;
    const confidence = f.low ? Math.min(f.confidence, LOW_CONFIDENCE - 0.01) : f.confidence;
    fields[lineKey(f.code)] = { value: f.amount, confidence, low: f.low || confidence < LOW_CONFIDENCE, seenAs };
  }
  return fields;
}

// ---------------------------------------------------------------------------------------------
// Cross-checks

export type ReportWarning =
  | { kind: "qty_total"; footer: number; rows: number }
  | { kind: "value_total"; footer: number; rows: number }
  | { kind: "unmatched"; count: number }
  | { kind: "conflict"; count: number }
  | { kind: "remainder"; code: string; packs: number; packsPerCase: number }
  /** Sales Summary: a category's TOTAL row (thousandths) differs from its rows read. */
  | { kind: "category_total"; category: string; footer: number; rows: number }
  /** Sales Summary: the grand total (thousandths) differs from all the rows read. */
  | { kind: "grand_total"; footer: number; rows: number }
  /** Sales Summary: `count` lines hold a fractional total, stored rounded half up to whole cases. */
  | { kind: "rounded"; count: number };

/**
 * How far a printed Sales Summary total may be from the sum of its rows, in thousandths: totals
 * are printed to two decimals and rows to up to four, so a hundredth of a case is not a mismatch.
 */
export const SUMMARY_TOLERANCE_MILLI = 10;

/**
 * What the rep should look at (never a block): the footer's total quantity (all units, as the screen
 * adds them) or value differs from the rows read (checked only when every row has the figure);
 * unmatched rows; conflicting readings; packs that do not make a whole case.
 */
export function reportWarnings(report: DraftReport, figures: readonly LineFromRows[] = []): ReportWarning[] {
  const out: ReportWarning[] = [];
  const rows = report.rows;
  if (report.footer.totalQty !== null && rows.length > 0) {
    const sum = rows.reduce((s, r) => s + (r.qtyMilli !== undefined ? Math.round(r.qtyMilli / 10) : r.qty * 100), 0);
    if (sum !== report.footer.totalQty) out.push({ kind: "qty_total", footer: report.footer.totalQty, rows: sum });
  }
  if (report.footer.totalValue !== null && rows.length > 0 && rows.every((r) => r.value !== null)) {
    const sum = rows.reduce((s, r) => s + (r.value ?? 0), 0);
    if (sum !== report.footer.totalValue) out.push({ kind: "value_total", footer: report.footer.totalValue, rows: sum });
  }
  const unmatched = rows.filter((r) => r.lineCode === null && !r.skipped).length;
  if (unmatched > 0) out.push({ kind: "unmatched", count: unmatched });
  const conflicts = rows.filter((r) => (r.conflict?.length ?? 0) > 0).length;
  if (conflicts > 0) out.push({ kind: "conflict", count: conflicts });
  for (const f of figures) if (f.unit !== "value" && f.packsPerCase !== null && f.remainderPacks > 0) out.push({ kind: "remainder", code: f.code, packs: f.remainderPacks, packsPerCase: f.packsPerCase });
  // Sales Summary cross-checks: every row read (counted or not), against what the printout says.
  const summaryRows = rows.filter((r) => r.milli !== undefined);
  if (summaryRows.length > 0) {
    for (const t of report.footer.categoryTotals ?? []) {
      const key = itemKey(t.category);
      const mine = summaryRows.filter((r) => itemKey(r.category ?? "") === key);
      if (mine.length === 0) continue;
      const sum = mine.reduce((s, r) => s + (r.milli ?? 0), 0);
      if (Math.abs(sum - t.milli) > SUMMARY_TOLERANCE_MILLI) out.push({ kind: "category_total", category: t.category, footer: t.milli, rows: sum });
    }
    const grand = report.footer.grandTotal;
    if (typeof grand === "number") {
      const sum = summaryRows.reduce((s, r) => s + (r.milli ?? 0), 0);
      if (Math.abs(sum - grand) > SUMMARY_TOLERANCE_MILLI) out.push({ kind: "grand_total", footer: grand, rows: sum });
    }
  }
  const rounded = figures.filter((f) => f.unit !== "value" && f.milli % 1000 !== 0).length;
  if (rounded > 0) out.push({ kind: "rounded", count: rounded });
  return out;
}

/** The footer of several photos: the first readable figure of each (the screen shows the same footer on every photo). */
export function mergeFooters(footers: readonly ReportFooter[]): ReportFooter {
  const out: ReportFooter = {
    totalQty: footers.find((f) => f.totalQty !== null)?.totalQty ?? null,
    totalValue: footers.find((f) => f.totalValue !== null)?.totalValue ?? null,
  };
  // Sales Summary: each category's TOTAL as first read (a later photo may show it again), the first grand total.
  const totals: CategoryTotal[] = [];
  for (const f of footers) for (const t of f.categoryTotals ?? []) if (!totals.some((k) => itemKey(k.category) === itemKey(t.category))) totals.push(t);
  if (totals.length > 0) out.categoryTotals = totals.slice(0, 20);
  const grand = footers.find((f) => typeof f.grandTotal === "number")?.grandTotal;
  if (typeof grand === "number") out.grandTotal = grand;
  return out;
}
