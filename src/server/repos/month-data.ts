import { schemeGroupMembers, schemeGroups, type LineKind } from "@/domain/lines";
import { groupCodeOf, groupRef } from "@/domain/commission/groups";
// Internal loaders shared by the rep repos. Every query is scoped to ctx.companyId and,
// for per-rep rows, ctx.userId.
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { monthGrid, sellingDays, todayIn, type ISODate } from "@/domain/calendar";
import type { Scheme, SchemeInput } from "@/domain/commission";
import { carriedComponents, carriedFrom, monthKey, pickScheme, resolveTargets } from "@/domain/carry";
import type { Unit } from "@/domain/money";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { latestCoverage, type CoverageInfo } from "./coverage";

export type MonthCalendar = {
  start: ISODate;
  end: ISODate;
  dates: ISODate[]; // every day of the month
  selling: ISODate[];
  weekStartsOn: number;
};

export type LineInfo = {
  lineId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  nameUr: string;
  unit: Unit;
  kind: LineKind;
  /** The date the line was created, in the company's time zone. */
  createdOn: ISODate;
  /** Optional category (beverage, food, ...); group subtotals are computed from it. */
  groupCode: string | null;
  /** Optional package size in millilitres. */
  sizeMl: number | null;
  /** Packs (shrink packs) per case, for report rows counted in packs. */
  packsPerCase: number | null;
  /** The group this line is the total of (its figure is that group's sum); null for an ordinary line. */
  sumOfGroup: string | null;
};

export type FocusTotal = {
  id: string;
  name: string;
  nameEn: string | null;
  nameUr: string | null;
  unit: Unit;
  target: number;
  startsOn: ISODate;
  endsOn: ISODate;
  /** Asked on the rep's close screen (the admin's switch; off by default). */
  showOnClose: boolean;
  achieved: number; // limited to the item's own window
};

export type MonthTotals = {
  lines: LineInfo[];
  targets: Map<string, number>;
  achieved: Map<string, number>;
  focus: FocusTotal[];
  /** The rep's latest coverage per coverage line; those lines' target and achieved come from it. */
  coverage: Map<string, CoverageInfo>;
  /** Targets carried from an earlier month (the month's own are not entered yet): the latest such month, or null. */
  targetsFrom: { year: number; month: number } | null;
  /** The rep's category targets set apart from the sum of their lines (plan 4 B2), by category code; resolved like `targets`. */
  groupTargets: Map<string, number>;
};

export function monthBounds(year: number, month: number): { start: ISODate; end: ISODate; dates: ISODate[] } {
  const dates = monthGrid(year, month, 0).filter((d): d is ISODate => d !== null);
  return { start: dates[0]!, end: dates[dates.length - 1]!, dates };
}

/** Selling days from the company's weekdays and holidays. */
export async function loadCalendar(ctx: Ctx, year: number, month: number): Promise<MonthCalendar> {
  const { start, end, dates } = monthBounds(year, month);
  const [company] = await ctx.db
    .select({ sellingWeekdays: s.companies.sellingWeekdays, weekStartsOn: s.companies.weekStartsOn })
    .from(s.companies)
    .where(eq(s.companies.id, ctx.companyId));
  if (!company) throw new Error("company not found");
  const holidays = await ctx.db
    .select({ date: s.holidays.date })
    .from(s.holidays)
    .where(and(eq(s.holidays.companyId, ctx.companyId), gte(s.holidays.date, start), lte(s.holidays.date, end)));
  return {
    start,
    end,
    dates,
    selling: sellingDays(year, month, company.sellingWeekdays, holidays.map((h) => h.date)),
    weekStartsOn: company.weekStartsOn,
  };
}

/** Active target lines of the company, in display order, coverage lines included (see isDailyLine). */
export async function loadLines(ctx: Ctx, opts: { includeInactive?: boolean } = {}): Promise<LineInfo[]> {
  const rows = await ctx.db
    .select()
    .from(s.targetLines)
    .where(
      opts.includeInactive
        ? eq(s.targetLines.companyId, ctx.companyId)
        : and(eq(s.targetLines.companyId, ctx.companyId), eq(s.targetLines.active, true)),
    )
    .orderBy(asc(s.targetLines.sort), asc(s.targetLines.id));
  return rows.map((r) => ({
    lineId: r.id,
    code: r.code,
    nameAr: r.nameAr,
    nameEn: r.nameEn,
    nameUr: r.nameUr,
    unit: r.unit,
    kind: r.kind,
    createdOn: todayIn(ctx.timeZone, r.createdAt),
    groupCode: r.groupCode,
    sizeMl: r.sizeMl,
    packsPerCase: r.packsPerCase,
    sumOfGroup: r.sumOfGroup,
  }));
}

/**
 * The rep's target per line for the month (`resolveTargets`): once the month has any row of its own,
 * only that month's rows (an explicit 0 is a real zero, a line without a row has no target); else each
 * line carried from the latest earlier month's row. Only an active line is carried; a month's own row
 * always counts. A present key with 0 is a stored zero, a missing key is no target. `from`: the latest
 * month a target was carried from, or null when none was.
 *
 * Category targets (plan 4 B2, `category_targets`) are resolved in the same pass, as if each were a
 * line named `group:<code>`: a month with any row of its own (a line's or a category's) uses only its
 * own, so a category target never outlives the month's line targets and a later month's line targets
 * never mix with an earlier month's category target. `activeIds` holds the line ids and the
 * `group:<code>` references that may be carried.
 */
export async function loadTargets(
  ctx: Ctx,
  year: number,
  month: number,
  activeIds?: ReadonlySet<string>,
): Promise<{ targets: Map<string, number>; groupTargets: Map<string, number>; from: { year: number; month: number } | null }> {
  const upTo = monthKey(year, month);
  const [lineRows, groupRows] = await Promise.all([
    ctx.db
      .select({ lineId: s.targets.lineId, year: s.targets.year, month: s.targets.month, amount: s.targets.amount })
      .from(s.targets)
      .where(and(eq(s.targets.companyId, ctx.companyId), eq(s.targets.userId, ctx.userId), lte(sql`${s.targets.year} * 100 + ${s.targets.month}`, upTo))),
    ctx.db
      .select({ groupCode: s.categoryTargets.groupCode, year: s.categoryTargets.year, month: s.categoryTargets.month, amount: s.categoryTargets.amount })
      .from(s.categoryTargets)
      .where(
        and(
          eq(s.categoryTargets.companyId, ctx.companyId),
          eq(s.categoryTargets.userId, ctx.userId),
          lte(sql`${s.categoryTargets.year} * 100 + ${s.categoryTargets.month}`, upTo),
        ),
      ),
  ]);
  const rows = [...lineRows, ...groupRows.map((r) => ({ lineId: groupRef(r.groupCode), year: r.year, month: r.month, amount: r.amount }))];
  const usable = activeIds ? rows.filter((r) => (r.year === year && r.month === month) || activeIds.has(r.lineId)) : rows;
  const resolved = resolveTargets(usable, year, month);
  const targets = new Map<string, number>();
  const groupTargets = new Map<string, number>();
  for (const [id, t] of resolved) {
    const code = groupCodeOf(id);
    if (code === null) targets.set(id, t.amount);
    else groupTargets.set(code, t.amount);
  }
  return { targets, groupTargets, from: carriedFrom(resolved, year, month) };
}

/** Per-line sums over the rep's closes dated within [start, end], whatever their status. */
async function loadLineSums(ctx: Ctx, start: ISODate, end: ISODate): Promise<Map<string, number>> {
  const rows = await ctx.db
    .select({ lineId: s.closeLines.lineId, total: sql<string>`sum(${s.closeLines.amount})`.mapWith(Number) })
    .from(s.closeLines)
    .innerJoin(s.dailyCloses, eq(s.closeLines.closeId, s.dailyCloses.id))
    .where(
      and(
        eq(s.closeLines.companyId, ctx.companyId),
        eq(s.dailyCloses.companyId, ctx.companyId),
        eq(s.dailyCloses.userId, ctx.userId),
        gte(s.dailyCloses.date, start),
        lte(s.dailyCloses.date, end),
      ),
    )
    .groupBy(s.closeLines.lineId);
  return new Map(rows.map((r) => [r.lineId, r.total]));
}

/** Focus items assigned to the rep whose window overlaps [start, end], with window-limited sums. */
async function loadFocus(ctx: Ctx, start: ISODate, end: ISODate): Promise<FocusTotal[]> {
  const items = await ctx.db
    .select({
      id: s.focusItems.id,
      name: s.focusItems.name,
      nameEn: s.focusItems.nameEn,
      nameUr: s.focusItems.nameUr,
      unit: s.focusItems.unit,
      target: s.focusItems.target,
      startsOn: s.focusItems.startsOn,
      endsOn: s.focusItems.endsOn,
      showOnClose: s.focusItems.showOnClose,
    })
    .from(s.focusItems)
    .innerJoin(s.focusAssignments, eq(s.focusAssignments.focusItemId, s.focusItems.id))
    .where(
      and(
        eq(s.focusItems.companyId, ctx.companyId),
        eq(s.focusAssignments.companyId, ctx.companyId),
        eq(s.focusAssignments.userId, ctx.userId),
        lte(s.focusItems.startsOn, end),
        gte(s.focusItems.endsOn, start),
      ),
    )
    .orderBy(asc(s.focusItems.startsOn), asc(s.focusItems.id));
  if (items.length === 0) return [];

  const sums = await ctx.db
    .select({ id: s.closeFocus.focusItemId, total: sql<string>`sum(${s.closeFocus.amount})`.mapWith(Number) })
    .from(s.closeFocus)
    .innerJoin(s.dailyCloses, eq(s.closeFocus.closeId, s.dailyCloses.id))
    .innerJoin(s.focusItems, eq(s.closeFocus.focusItemId, s.focusItems.id))
    .where(
      and(
        eq(s.closeFocus.companyId, ctx.companyId),
        eq(s.dailyCloses.companyId, ctx.companyId),
        eq(s.dailyCloses.userId, ctx.userId),
        inArray(
          s.closeFocus.focusItemId,
          items.map((i) => i.id),
        ),
        gte(s.dailyCloses.date, s.focusItems.startsOn),
        lte(s.dailyCloses.date, s.focusItems.endsOn),
      ),
    )
    .groupBy(s.closeFocus.focusItemId);
  const byId = new Map(sums.map((r) => [r.id, r.total]));
  return items.map((i) => ({ ...i, achieved: byId.get(i.id) ?? 0 }));
}

/**
 * Lines, the rep's targets, his per-line sums for the month, and his focus items. A coverage line has
 * no target row and no close amounts: its target is the customers in his territory (`total`) and its
 * achieved the customers covered, from his latest coverage update of the month (0 and 0 without one).
 */
export async function loadMonthTotals(
  ctx: Ctx,
  year: number,
  month: number,
  opts: { includeInactive?: boolean } = {},
): Promise<MonthTotals> {
  const { start, end } = monthBounds(year, month);
  const [lines, active, achieved, focus, coverage] = await Promise.all([
    loadLines(ctx, opts),
    opts.includeInactive ? loadLines(ctx) : null,
    loadLineSums(ctx, start, end),
    loadFocus(ctx, start, end),
    latestCoverage(ctx, year, month),
  ]);
  const activeLines = active ?? lines;
  const activeIds = new Set([...activeLines.map((l) => l.lineId), ...schemeGroups(activeLines).map((g) => groupRef(g.code))]);
  const { targets, groupTargets, from: targetsFrom } = await loadTargets(ctx, year, month, activeIds);
  for (const l of lines) {
    if (l.kind !== "coverage") continue;
    const c = coverage.get(l.lineId);
    targets.set(l.lineId, c?.total ?? 0);
    achieved.set(l.lineId, c?.covered ?? 0);
  }
  return { lines, targets, achieved, focus, coverage, targetsFrom, groupTargets };
}

export function schemeInput(t: MonthTotals): SchemeInput {
  // Categories a component can name (`group:<code>`): the month's lines grouped. Left out when there
  // are none, so the input of a company without categories is exactly what it was before them.
  const groups = schemeGroups(t.lines);
  // Category targets set apart from the sum (B2), only for the month's categories; none: left out, as before.
  const own = groups.filter((g) => t.groupTargets.has(g.code));
  return {
    ...(groups.length > 0 ? { groups: schemeGroupMembers(groups) } : {}),
    ...(own.length > 0 ? { groupTargets: Object.fromEntries(own.map((g) => [g.code, t.groupTargets.get(g.code)!])) } : {}),
    lines: Object.fromEntries(
      t.lines.map((l) => [
        l.lineId,
        {
          target: t.targets.get(l.lineId) ?? 0,
          achieved: t.achieved.get(l.lineId) ?? 0,
          // Coverage is a count as of a date, not a running total: the projection keeps it as entered.
          ...(l.kind === "coverage" ? { hold: true } : {}),
        },
      ]),
    ),
    focus: Object.fromEntries(t.focus.map((f) => [f.id, { achieved: f.achieved }])),
  };
}

/** The published scheme in force for the month with the month it is from (`from` differs from the month when it is carried). */
export type SchemeInForce = Scheme & { from: { year: number; month: number } };

/**
 * The company's commission scheme in force for the month: its own published scheme, else the
 * latest published one of an earlier month (carried forward, minus the bonuses of the month it came
 * from; `carriedComponents`). Resolved by month, so publishing a later scheme never changes an
 * earlier month's result.
 */
export async function loadSchemeInForce(ctx: Ctx, year: number, month: number): Promise<SchemeInForce | null> {
  const rows = await ctx.db
    .select({ id: s.schemes.id, name: s.schemes.name, components: s.schemes.components, year: s.schemes.year, month: s.schemes.month, published: s.schemes.published })
    .from(s.schemes)
    .where(
      and(
        eq(s.schemes.companyId, ctx.companyId),
        eq(s.schemes.published, true),
        lte(sql`${s.schemes.year} * 100 + ${s.schemes.month}`, monthKey(year, month)),
      ),
    );
  const row = pickScheme(rows, year, month);
  if (!row) return null;
  const own = row.year === year && row.month === month;
  return { id: row.id, name: row.name, components: own ? row.components : carriedComponents(row.components, year, month), from: { year: row.year, month: row.month } };
}

/** The company's published scheme for the month (carried forward from an earlier month when it has none of its own), if any. */
export async function loadScheme(ctx: Ctx, year: number, month: number): Promise<Scheme | null> {
  const found = await loadSchemeInForce(ctx, year, month);
  return found ? { id: found.id, name: found.name, components: found.components } : null;
}
