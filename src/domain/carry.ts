// Carry-forward. A month's real targets and commission scheme often arrive days after it starts,
// so a month without its own rows uses the latest earlier ones. This is resolution when the
// figures are read, never a copy: once the admin enters the month's own targets or publishes its
// own scheme they take over at once, and a past month never sees anything entered for a later one.
// Pure.

import type { Component } from "./commission";

/** A sortable month number: 2026-12 → 202612. */
export function monthKey(year: number, month: number): number {
  return year * 100 + month;
}

export type TargetRow = { lineId: string; year: number; month: number; amount: number };
export type ResolvedTarget = { amount: number; year: number; month: number };

/**
 * The rep's target per line for (year, month). Pass one rep's rows.
 * - Once the month has ANY row of its own (any line, an explicit 0 included), only that month's rows
 *   count: a line without a row that month has no target, and a stored 0 is a real zero (B3, "zero
 *   target means zero"). Nothing is carried into such a month.
 * - A month with no row of its own carries per line: the row of the latest earlier month that has
 *   one for that line.
 * `lines`, when given, limits the result to those line ids (an inactive line is not carried). A line
 * with no row up to the month has no target.
 */
export function resolveTargets(rows: readonly TargetRow[], year: number, month: number, lines?: ReadonlySet<string>): Map<string, ResolvedTarget> {
  const wanted = monthKey(year, month);
  const out = new Map<string, ResolvedTarget>();
  const hasOwn = rows.some((r) => r.year === year && r.month === month);
  for (const r of rows) {
    const k = monthKey(r.year, r.month);
    if (k > wanted || (hasOwn && k !== wanted) || (lines && !lines.has(r.lineId))) continue;
    const have = out.get(r.lineId);
    if (!have || monthKey(have.year, have.month) < k) out.set(r.lineId, { amount: r.amount, year: r.year, month: r.month });
  }
  return out;
}

/** The latest carried-from month among resolved targets that did not come from (year, month), or null when none was carried. */
export function carriedFrom(resolved: ReadonlyMap<string, ResolvedTarget>, year: number, month: number): { year: number; month: number } | null {
  let best: { year: number; month: number } | null = null;
  for (const t of resolved.values()) {
    if (t.year === year && t.month === month) continue;
    if (!best || monthKey(t.year, t.month) > monthKey(best.year, best.month)) best = { year: t.year, month: t.month };
  }
  return best;
}

/** The published scheme in force for (year, month): its own, else the latest published one of an earlier month; null before the first. */
export function pickScheme<T extends { year: number; month: number; published: boolean }>(rows: readonly T[], year: number, month: number): T | null {
  const wanted = monthKey(year, month);
  let best: T | null = null;
  for (const r of rows) {
    if (!r.published || monthKey(r.year, r.month) > wanted) continue;
    if (!best || monthKey(r.year, r.month) > monthKey(best.year, best.month)) best = r;
  }
  return best;
}

function monthStart(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

/**
 * The components of a scheme carried into (year, month): everything except a bonus whose window
 * ended before the month started (a November bonus must not pay again in December). In the
 * scheme's own month nothing is dropped, since its bonuses end inside it or later.
 */
export function carriedComponents(components: readonly Component[], year: number, month: number): Component[] {
  const start = monthStart(year, month);
  return components.filter((c) => c.type !== "bonus" || c.endsOn >= start);
}
