import type { LineKind } from "./lines";
import { groupTotals } from "./lines";
import type { Unit } from "./money";
import { ceilDiv, computePace, type PaceStatus } from "./pace";

// The supervisor's "today" board (plan 4 D1): per rep, who has closed today and, per category (or
// line without a category), today's sales against what was needed this morning and the month so
// far against the expected pace. Pure: the figures come from each rep's own month view.

/** One of the rep's lines this month. `today`: what his confirmed close of today holds (null: not closed, or no figure). */
export type BoardLine = {
  lineId: string;
  unit: Unit;
  kind: LineKind;
  groupCode: string | null;
  sumOfGroup: string | null;
  target: number;
  achieved: number;
  today: number | null;
};

export type BoardEntry = {
  /** `group:<code>` for a category, the line id otherwise. */
  key: string;
  groupCode: string | null;
  lineId: string | null;
  unit: Unit;
  target: number;
  achieved: number;
  expected: number;
  pct: number | null;
  status: PaceStatus;
  /** Today's figure, null when nothing was closed for today. */
  today: number | null;
  /** What today needed: ceil(what was left this morning / selling days left including today); null without a target or a day left. */
  needToday: number | null;
};

function entry(
  base: Pick<BoardEntry, "key" | "groupCode" | "lineId" | "unit">,
  target: number,
  achieved: number,
  today: number | null,
  counts: { total: number; elapsed: number; left: number },
  behindPct: number,
): BoardEntry {
  const p = computePace({ target, achieved, ...counts, behindPct });
  // The need is worked out from before today's sales, so it reads the same before and after the close.
  const before = Math.max(0, achieved - (today ?? 0));
  const needToday = target > 0 && counts.left > 0 ? ceilDiv(Math.max(0, target - before), counts.left) : null;
  return { ...base, target, achieved, expected: p.expected, pct: p.pct, status: p.status, today, needToday };
}

/**
 * The rep's board entries: one per category (its size lines summed; a category total line such as
 * the Kinza total is never counted again), then one per daily line without a category. A category
 * whose lines use different units is shown line by line. Coverage lines are left out (no pace).
 */
export function boardEntries(
  lines: readonly BoardLine[],
  counts: { total: number; elapsed: number; left: number },
  behindPct: number,
  /** The rep's category targets set apart from the sum (B2), code → amount; a category without one uses the sum. */
  groupTargets: Readonly<Record<string, number>> = {},
): BoardEntry[] {
  const daily = lines.filter((l) => l.kind !== "coverage");
  const sales = daily.filter((l) => l.kind === "sales");
  const targets = new Map(sales.map((l) => [l.lineId, l.target]));
  const achieved = new Map(sales.map((l) => [l.lineId, l.achieved]));
  const groups = groupTotals(sales, achieved, targets, groupTargets);
  const inGroup = new Set(groups.flatMap((g) => g.lineIds));
  // A category's total line belongs to its category; it is never its own entry.
  const totalOf = new Set(groups.map((g) => g.groupCode));
  const out: BoardEntry[] = [];
  const done = new Set<string>();
  for (const l of daily) {
    if (l.sumOfGroup && totalOf.has(l.sumOfGroup)) continue;
    if (inGroup.has(l.lineId)) {
      const g = groups.find((x) => x.lineIds.includes(l.lineId))!;
      if (done.has(g.groupCode)) continue;
      done.add(g.groupCode);
      const members = daily.filter((x) => g.lineIds.includes(x.lineId));
      const todays = members.map((x) => x.today).filter((x): x is number => x !== null);
      const today = todays.length > 0 ? todays.reduce((a, b) => a + b, 0) : null;
      out.push(entry({ key: `group:${g.groupCode}`, groupCode: g.groupCode, lineId: null, unit: g.unit }, g.target, g.total, today, counts, behindPct));
      continue;
    }
    out.push(entry({ key: l.lineId, groupCode: null, lineId: l.lineId, unit: l.unit }, l.target, l.achieved, l.today, counts, behindPct));
  }
  return out;
}

/** Who has not closed today first, then by name (code-unit order, the same on every platform). */
export function boardOrder<T extends { name: string; closedToday: boolean; repId: string }>(reps: readonly T[]): T[] {
  return [...reps].sort(
    (a, b) =>
      Number(a.closedToday) - Number(b.closedToday) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.repId < b.repId ? -1 : a.repId > b.repId ? 1 : 0),
  );
}

export function boardSummary(reps: readonly { closedToday: boolean }[]): { total: number; closed: number; notClosed: number } {
  const closed = reps.filter((r) => r.closedToday).length;
  return { total: reps.length, closed, notClosed: reps.length - closed };
}
