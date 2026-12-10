import type { ISODate } from "./calendar";
import { derivedParts, groupTotals, type LineKind } from "./lines";
import type { Unit } from "./money";

// The monthly statement: a rep's month laid out for review (sales by category, days, commission).
// Pure helpers only; the figures themselves come from the month loaders and the commission engine.

/** Whole percent of the target, floored; null without a target. Integer arithmetic. */
export function pctOfTarget(achieved: number, target: number): number | null {
  return target > 0 ? Math.floor((achieved * 100) / target) : null;
}

/**
 * - `closed`: a confirmed close; `open`: a close an admin's upload created that the rep has not confirmed;
 * - `missing`: a past selling day with no close, on or after the rep's first confirmed close;
 * - `today`: today, not closed yet; `off`: not a selling day; `before`: a selling day before he started.
 */
export type DayStatus = "closed" | "open" | "missing" | "today" | "off" | "before";
export type StatementDayStatus = { date: ISODate; status: DayStatus; selling: boolean };
export type DayCounts = { selling: number; closed: number; open: number; missing: number };

/**
 * The status of every day of the month up to today (all of it for a past month), with the counts.
 * Missing days follow the history screen's rule: only from the rep's first confirmed close on, so a
 * new rep is not shown a month of missing days.
 */
export function dayStatuses(i: {
  dates: readonly ISODate[];
  selling: readonly ISODate[];
  closes: ReadonlyMap<ISODate, "confirmed" | "draft">;
  today: ISODate;
  firstClose: ISODate | null;
}): { rows: StatementDayStatus[]; counts: DayCounts } {
  const selling = new Set(i.selling);
  const counts: DayCounts = { selling: i.selling.length, closed: 0, open: 0, missing: 0 };
  const rows: StatementDayStatus[] = [];
  for (const date of i.dates) {
    if (date > i.today) break;
    const isSelling = selling.has(date);
    const close = i.closes.get(date);
    let status: DayStatus;
    if (close === "confirmed") status = "closed";
    else if (close === "draft") status = "open";
    else if (!isSelling) status = "off";
    else if (date === i.today) status = "today";
    else if (i.firstClose !== null && date >= i.firstClose) status = "missing";
    else status = "before";
    if (status === "closed") counts.closed++;
    if (status === "open") counts.open++;
    if (status === "missing") counts.missing++;
    rows.push({ date, status, selling: isSelling });
  }
  return { rows, counts };
}

type SectionLine = { lineId: string; unit: Unit; kind: LineKind; groupCode: string | null; sumOfGroup: string | null };

export type SectionRow = { lineId: string; target: number; achieved: number; pct: number | null };
export type StatementSection = {
  /** The category, or null for the lines without one (always last). */
  groupCode: string | null;
  lines: SectionRow[];
  /** The category's subtotal (the sum of its lines, not counting a total line); null for the lines without a category or a mixed-unit category. */
  /** `targetSet`: the target is the category's own (B2), not the sum of its lines (`targetSum`). */
  subtotal: { unit: Unit; target: number; achieved: number; pct: number | null; targetSum: number; targetSet: boolean } | null;
};

/**
 * The lines grouped by category in first-seen order, each category's lines then its total line (the
 * Kinza total, when the category has parts), with the category subtotal; the lines without a
 * category come last.
 */
export function statementSections(
  lines: readonly SectionLine[],
  targets: ReadonlyMap<string, number>,
  achieved: ReadonlyMap<string, number>,
  /** Category targets set apart from the sum (B2), code → amount; the subtotal's target is that one when set. */
  groupTargets: ReadonlyMap<string, number> = new Map(),
): StatementSection[] {
  const row = (lineId: string): SectionRow => {
    const target = targets.get(lineId) ?? 0;
    const a = achieved.get(lineId) ?? 0;
    return { lineId, target, achieved: a, pct: pctOfTarget(a, target) };
  };
  const totals = new Map(groupTotals(lines, achieved, targets, groupTargets).map((g) => [g.groupCode, g]));
  const order: string[] = [];
  const byGroup = new Map<string, string[]>();
  const totalLines = new Map<string, string[]>();
  const ungrouped: string[] = [];
  for (const l of lines) {
    if (l.sumOfGroup && derivedParts(l, lines)) {
      totalLines.set(l.sumOfGroup, [...(totalLines.get(l.sumOfGroup) ?? []), l.lineId]);
      continue;
    }
    if (l.groupCode && !l.sumOfGroup) {
      if (!byGroup.has(l.groupCode)) {
        order.push(l.groupCode);
        byGroup.set(l.groupCode, []);
      }
      byGroup.get(l.groupCode)!.push(l.lineId);
      continue;
    }
    ungrouped.push(l.lineId);
  }
  const out: StatementSection[] = order.map((g) => {
    const t = totals.get(g);
    return {
      groupCode: g,
      lines: [...byGroup.get(g)!, ...(totalLines.get(g) ?? [])].map(row),
      subtotal: t ? { unit: t.unit, target: t.target, achieved: t.total, pct: pctOfTarget(t.total, t.target), targetSum: t.targetSum, targetSet: t.targetSet } : null,
    };
  });
  if (ungrouped.length > 0) out.push({ groupCode: null, lines: ungrouped.map(row), subtotal: null });
  return out;
}

/**
 * Text for a spreadsheet cell: a value starting with `=`, `+`, `-`, `@`, a tab or a carriage return
 * is prefixed with `'`, so no name or label typed into the app is ever read as a formula.
 */
export function safeCellText(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}
