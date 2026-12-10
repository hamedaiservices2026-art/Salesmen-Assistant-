import type { Locale } from "@/i18n/config";
import { groupRef } from "./commission/groups";
import type { Unit } from "./money";

export type LineKind = "sales" | "collection" | "coverage";

export type LineShapeError =
  | "collection_needs_value"
  | "coverage_needs_outlets"
  | "outlets_only_for_coverage";

/** A collection line is always in value; a coverage line is always in outlets; outlets is only for coverage. */
export function lineShapeError(i: { unit: Unit; kind: LineKind }): LineShapeError | null {
  if (i.kind === "collection" && i.unit !== "value") return "collection_needs_value";
  if (i.kind === "coverage" && i.unit !== "outlets") return "coverage_needs_outlets";
  if (i.unit === "outlets" && i.kind !== "coverage") return "outlets_only_for_coverage";
  return null;
}

export function isLineCode(code: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(code);
}

/** The line's name in the locale; the Arabic name when the chosen one is empty. */
export function lineName(l: { nameAr: string; nameEn: string; nameUr: string }, locale: Locale): string {
  const chosen = locale === "en" ? l.nameEn : locale === "ur" ? l.nameUr : l.nameAr;
  return chosen.trim() === "" ? l.nameAr : chosen;
}

/** Lines shown on the daily screens; coverage lines are tracked on their own panel. */
export function isDailyLine(l: { kind: LineKind }): boolean {
  return l.kind !== "coverage";
}

// ---------------------------------------------------------------------------------------------
// Groups and package sizes. A line may belong to a category (`group_code`: beverage, food, ...)
// and name a package size in millilitres; a group's figure is always the sum of its lines,
// computed, never stored.

/** How a line is grouped and how its report rows are converted. */
/** `packsPerCase`: packs per case for a line sold in packs too (the 250 ml line: 5); null when it never is. */
export type LineGrouping = { groupCode: string | null; sizeMl: number | null; packsPerCase: number | null };

export const SIZE_ML_MAX = 5_000;
export const PACKS_PER_CASE_MAX = 100;
/** The 250 ml carton (×30) is five 6-pack shrinks; only that size is sold in packs. */
export const DEFAULT_PACKS_PER_CASE = 5;

/** Same shape as a line code. */
export function isGroupCode(code: string): boolean {
  return isLineCode(code);
}

/** The built-in names of the groups this app knows; any other group shows its code. */
export const GROUP_NAMES: Record<string, { ar: string; en: string; ur: string }> = {
  beverage: { ar: "مشروبات", en: "Beverages", ur: "مشروبات" },
  food: { ar: "أغذية", en: "Food", ur: "اشیائے خوردونوش" },
  // The categories of an HHC "SALES SUMMARY" printout (the demo company's).
  csd: { ar: "مشروبات غازية", en: "CSD", ur: "کاربونیٹڈ مشروبات" },
  lrb: { ar: "مشروبات أخرى", en: "LRB - Other", ur: "دیگر مشروبات" },
  water: { ar: "مياه", en: "Water", ur: "پانی" },
};

/** Words a rep may say or a report may print for a known group (normalised later by the reader). */
export const GROUP_WORDS: Record<string, string[]> = {
  beverage: ["مشروبات", "المشروبات", "مشروب", "مشروبات غازية", "beverages", "beverage", "drinks"],
  food: ["أغذية", "الأغذية", "اغذية", "مواد غذائية", "food"],
};

export function groupName(code: string, locale: Locale): string {
  const known = Object.hasOwn(GROUP_NAMES, code) ? GROUP_NAMES[code] : undefined;
  if (!known) return code;
  return locale === "en" ? known.en : locale === "ur" ? known.ur : known.ar;
}

/** The line's size label: `250 ml` (Western digits), or null when it has no size. */
export function sizeLabel(sizeMl: number | null | undefined): string | null {
  return typeof sizeMl === "number" && sizeMl > 0 ? `${sizeMl} ml` : null;
}

/**
 * `target` is the category's target: its own (`targetSet`, plan 4 B2) when one is set, else
 * `targetSum`, the sum of its lines' targets.
 */
export type GroupTotal = { groupCode: string; unit: Unit; lineIds: string[]; total: number; target: number; targetSum: number; targetSet: boolean };

/**
 * The group subtotals of `lines` (in first-seen order): the sum of each group's lines' amounts and
 * targets. A group whose lines are counted in different units has no subtotal (cases and money do
 * not add up). Lines without a group are left out. Integer arithmetic only. `groupTargets`: the
 * category targets set apart from the sum (code → amount, a 0 included); a group without one keeps
 * the sum.
 */
export function groupTotals(
  lines: readonly { lineId: string; unit: Unit; groupCode?: string | null; sumOfGroup?: string | null }[],
  amounts: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
  targets: ReadonlyMap<string, number> | Readonly<Record<string, number>> = new Map(),
  groupTargets: ReadonlyMap<string, number> | Readonly<Record<string, number>> = new Map(),
): GroupTotal[] {
  const read = (m: ReadonlyMap<string, number> | Readonly<Record<string, number>>, k: string): number => {
    const v = m instanceof Map ? m.get(k) : Object.hasOwn(m, k) ? (m as Record<string, number>)[k] : undefined;
    return typeof v === "number" && Number.isSafeInteger(v) ? v : 0;
  };
  const out = new Map<string, { groupCode: string; unit: Unit; lineIds: string[]; total: number; target: number; mixed: boolean }>();
  for (const l of lines) {
    // A total line (the Kinza total) is the group's sum already: never counted in it again.
    if (!l.groupCode || l.sumOfGroup) continue;
    const g = out.get(l.groupCode) ?? { groupCode: l.groupCode, unit: l.unit, lineIds: [], total: 0, target: 0, mixed: false };
    if (g.unit !== l.unit) g.mixed = true;
    g.lineIds.push(l.lineId);
    g.total += read(amounts, l.lineId);
    g.target += read(targets, l.lineId);
    out.set(l.groupCode, g);
  }
  const setOf = (code: string): number | undefined => {
    const v = groupTargets instanceof Map ? groupTargets.get(code) : Object.hasOwn(groupTargets, code) ? (groupTargets as Record<string, number>)[code] : undefined;
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
  };
  return [...out.values()]
    .filter((g) => !g.mixed && g.lineIds.length > 0)
    .map((g) => {
      const set = setOf(g.groupCode);
      return { groupCode: g.groupCode, unit: g.unit, lineIds: g.lineIds, total: g.total, target: set ?? g.target, targetSum: g.target, targetSet: set !== undefined };
    });
}

/** A category a commission component can name (`group:<code>`): its single unit and its lines. */
export type SchemeGroup = { code: string; unit: Unit; lineIds: string[] };

/**
 * The categories of `lines` a commission scheme can name: per group code, its sales lines that are
 * not a category total (the Kinza total is the sum already), when they share one unit. Pass the
 * month's lines (active ones for the current month); first-seen order.
 */
export function schemeGroups(
  lines: readonly { lineId: string; unit: Unit; kind: LineKind; groupCode?: string | null; sumOfGroup?: string | null }[],
): SchemeGroup[] {
  return groupTotals(lines.filter((l) => l.kind === "sales"), new Map()).map((g) => ({ code: g.groupCode, unit: g.unit, lineIds: g.lineIds }));
}

/**
 * The category references (`group:<code>`) of `lines` with their name in the locale and their unit,
 * so a screen naming a commission result's `lineId` can name a category as it names a line.
 */
export function categoryRefs(
  lines: readonly { lineId: string; unit: Unit; kind: LineKind; groupCode?: string | null; sumOfGroup?: string | null }[],
  locale: Locale,
): { id: string; code: string; name: string; unit: Unit }[] {
  return schemeGroups(lines).map((g) => ({ id: groupRef(g.code), code: g.code, name: groupName(g.code, locale), unit: g.unit }));
}

/** The members of each category, as `SchemeInput.groups` takes them. */
export function schemeGroupMembers(groups: readonly SchemeGroup[]): Record<string, string[]> {
  return Object.fromEntries(groups.map((g) => [g.code, [...g.lineIds]]));
}

/** Exact cases from cartons and packs: whole cases, the packs left over, and the case count rounded half up (what a whole-case figure can hold). */
export function casesFromPacks(totalPacks: number, packsPerCase: number): { whole: number; remainderPacks: number; rounded: number } {
  const ppc = Number.isInteger(packsPerCase) && packsPerCase > 0 ? packsPerCase : DEFAULT_PACKS_PER_CASE;
  const whole = Math.floor(totalPacks / ppc);
  const remainderPacks = totalPacks - whole * ppc;
  return { whole, remainderPacks, rounded: whole + (remainderPacks * 2 >= ppc ? 1 : 0) };
}

export type StandardLine = { code: string; nameAr: string; nameEn: string; nameUr: string; unit: Unit; kind: LineKind } & LineGrouping;

/** The standard soft-drink and food lines a company can create in one click (and the pilot seeds). Only 250 ml is sold in packs (5 per case). */
export const STANDARD_LINES: StandardLine[] = [
  { code: "can185", nameAr: "كينزا 185 مل", nameEn: "Kinza 185 ml", nameUr: "کنزا 185 ملی لیٹر", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 185, packsPerCase: null },
  { code: "can250", nameAr: "كينزا 250 مل", nameEn: "Kinza 250 ml", nameUr: "کنزا 250 ملی لیٹر", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 250, packsPerCase: 5 },
  { code: "can320", nameAr: "كينزا 320 مل", nameEn: "Kinza 320 ml", nameUr: "کنزا 320 ملی لیٹر", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 320, packsPerCase: null },
  { code: "food", nameAr: "أغذية", nameEn: "Food", nameUr: "اشیائے خوردونوش", unit: "cases", kind: "sales", groupCode: "food", sizeMl: null, packsPerCase: null },
];

/**
 * Which standard lines a company still lacks: one is covered when a line with its code exists, or
 * (sized) an active sales line of that size exists, or (food) any line of group food exists.
 */
export function missingStandardLines(existing: readonly { code: string; active: boolean; kind: LineKind; groupCode: string | null; sizeMl: number | null }[]): StandardLine[] {
  return STANDARD_LINES.filter((std) => {
    if (existing.some((l) => l.code === std.code)) return false;
    if (std.sizeMl !== null && existing.some((l) => l.active && l.kind === "sales" && l.sizeMl === std.sizeMl)) return false;
    if (std.sizeMl === null && existing.some((l) => l.groupCode === std.groupCode)) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------------------------
// Derived total lines. A sales line with `sumOfGroup` (the pilot's Kinza line: `beverage`) is the
// sum of that group's lines. While the group has active sales lines in the same unit the rep never
// types it: the form shows the live sum and every save stores it, so the Kinza figure a target or
// a commission component reads always equals 185 + 250 + 320 ml. A total line whose group has no
// such lines is an ordinary input.

type DerivableLine = { lineId: string; unit: Unit; kind: LineKind; groupCode?: string | null; sumOfGroup?: string | null };

/** The ids of the lines `line` is the sum of, in the given order; null when `line` is an ordinary input. */
export function derivedParts(line: DerivableLine, lines: readonly DerivableLine[]): string[] | null {
  const group = line.sumOfGroup;
  if (!group || line.kind !== "sales") return null;
  const parts = lines.filter((p) => p.lineId !== line.lineId && p.groupCode === group && !p.sumOfGroup && p.kind === "sales" && p.unit === line.unit).map((p) => p.lineId);
  return parts.length > 0 ? parts : null;
}

/**
 * The figure of every derived total line: the sum of its parts' amounts. A total none of whose
 * parts holds a figure is left out (nothing entered yet), never 0. Integer arithmetic only.
 */
export function derivedTotals(
  lines: readonly DerivableLine[],
  amounts: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
): Record<string, number> {
  const read = (k: string): number | undefined => {
    const v = amounts instanceof Map ? amounts.get(k) : Object.hasOwn(amounts, k) ? (amounts as Record<string, number>)[k] : undefined;
    return typeof v === "number" && Number.isSafeInteger(v) ? v : undefined;
  };
  const out: Record<string, number> = {};
  for (const l of lines) {
    const parts = derivedParts(l, lines);
    if (!parts) continue;
    const known = parts.map(read).filter((v): v is number => v !== undefined);
    if (known.length > 0) out[l.lineId] = known.reduce((a, b) => a + b, 0);
  }
  return out;
}
