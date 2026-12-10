import { groupTotals, isDailyLine, type LineKind } from "@/domain/lines";
import { and, eq, gte, lte } from "drizzle-orm";
import { dayCounts, type ISODate } from "@/domain/calendar";
import type { Unit } from "@/domain/money";
import { computePace, markDay, nextDayRequired, type DayMark } from "@/domain/pace";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { getCompanyPrefs } from "./company";
import type { CoverageInfo } from "./coverage";
import { loadCalendar, loadMonthTotals, type FocusTotal } from "./month-data";

export type LineView = {
  lineId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  nameUr: string;
  unit: Unit;
  kind: LineKind;
  /** The date the line was created (company time zone); a close dated earlier does not need it. */
  createdOn: ISODate;
  /** Category, package size and packs per case (see `LineInfo`). */
  groupCode: string | null;
  sizeMl: number | null;
  packsPerCase: number | null;
  /** The group this line totals (its figure is that group's sum), or null. */
  sumOfGroup: string | null;
  target: number;
  achieved: number;
  pace: ReturnType<typeof computePace>;
  /** Needed per selling day after today (null when none remain). */
  nextDayRequired: number | null;
  /** Every day of the month; empty for a coverage line, which has no daily figures. */
  days: { date: ISODate; mark: DayMark; amount: number | null }[];
  /** A coverage line's latest update of the month (null before the first one, and on every other line). */
  coverage: CoverageInfo | null;
};

/**
 * A category of the month (plan 4 B2, D2): the sum of its daily lines' achieved against its target,
 * which is the rep's own category target when the admin set one (`targetSet`), else the sum of its
 * lines' targets (`targetSum`). The pace follows the same rule as a line's.
 */
export type GroupView = {
  groupCode: string;
  unit: Unit;
  lineIds: string[];
  target: number;
  targetSum: number;
  targetSet: boolean;
  achieved: number;
  /** Today's figure of the category (its lines' amounts on today's confirmed close; 0 when none). */
  today: number;
  pace: ReturnType<typeof computePace>;
};

export type FocusView = {
  id: string;
  name: string;
  nameEn: string | null;
  nameUr: string | null;
  unit: Unit;
  target: number;
  startsOn: ISODate;
  endsOn: ISODate;
  /** Asked on the rep's close screen (off unless the admin turned it on). */
  showOnClose: boolean;
  achieved: number;
  perDay: number | null;
};

export type MonthView = {
  year: number;
  month: number;
  today: ISODate;
  counts: { total: number; elapsed: number; left: number };
  weekStartsOn: number;
  lines: LineView[];
  /** The categories of the daily lines, in first-seen order (see `GroupView`). */
  groups: GroupView[];
  /** The rep's category targets set apart from the sum (code → amount), for the commission input. */
  groupTargets: Record<string, number>;
  focus: FocusView[];
  hasClosedToday: boolean;
  /** Whether `today` is a selling day. */
  todaySelling: boolean;
  /** The month's own targets are not entered yet: the latest earlier month they are carried from, or null. */
  targetsFrom: { year: number; month: number } | null;
};

/** ceil(remaining ÷ selling days left in the item's window from today); null when nothing is left. */
function focusPerDay(f: FocusTotal, selling: ISODate[], today: ISODate): number | null {
  const remaining = Math.max(0, f.target - f.achieved);
  const from = today > f.startsOn ? today : f.startsOn;
  const daysLeft = selling.filter((d) => d >= from && d <= f.endsOn).length;
  if (remaining === 0 || daysLeft === 0) return null;
  return Math.ceil(remaining / daysLeft);
}

/** Per-date line amounts of the rep's confirmed closes in the month (drafts are open days). */
async function loadDayAmounts(ctx: Ctx, start: ISODate, end: ISODate) {
  const rows = await ctx.db
    .select({ date: s.dailyCloses.date, lineId: s.closeLines.lineId, amount: s.closeLines.amount })
    .from(s.dailyCloses)
    .leftJoin(
      s.closeLines,
      and(eq(s.closeLines.closeId, s.dailyCloses.id), eq(s.closeLines.companyId, ctx.companyId)),
    )
    .where(
      and(
        eq(s.dailyCloses.companyId, ctx.companyId),
        eq(s.dailyCloses.userId, ctx.userId),
        // A close an admin's upload created is a draft: the day is still open for him to close.
        eq(s.dailyCloses.status, "confirmed"),
        gte(s.dailyCloses.date, start),
        lte(s.dailyCloses.date, end),
      ),
    );
  const closedDates = new Set(rows.map((r) => r.date));
  const amounts = new Map<string, number>(); // `${lineId}|${date}`
  for (const r of rows) if (r.lineId !== null && r.amount !== null) amounts.set(`${r.lineId}|${r.date}`, r.amount);
  return { closedDates, amounts };
}

/**
 * Selling-day counts for the pace. The month's figures include a close made today (a draft too, since
 * drafts count in the totals), so today then counts as a day gone: the expected figure is for the same
 * days as the achieved one. With nothing closed today the days before today are used, as the achieved
 * figure covers exactly those.
 */
export async function countsWithToday(ctx: Ctx, selling: ISODate[], today: ISODate) {
  const base = dayCounts(selling, today);
  if (!selling.includes(today)) return base;
  const [row] = await ctx.db
    .select({ id: s.dailyCloses.id })
    .from(s.dailyCloses)
    .where(and(eq(s.dailyCloses.companyId, ctx.companyId), eq(s.dailyCloses.userId, ctx.userId), eq(s.dailyCloses.date, today)))
    .limit(1);
  return row ? { total: base.total, elapsed: base.elapsed + 1, left: base.left - 1 } : base;
}

export async function getMonthView(
  ctx: Ctx,
  opts: { year: number; month: number; today: ISODate },
): Promise<MonthView> {
  const { year, month, today } = opts;
  const cal = await loadCalendar(ctx, year, month);
  const [totals, days, prefs] = await Promise.all([
    loadMonthTotals(ctx, year, month),
    loadDayAmounts(ctx, cal.start, cal.end),
    getCompanyPrefs(ctx),
  ]);
  const counts = dayCounts(cal.selling, today);
  const paceCounts = await countsWithToday(ctx, cal.selling, today);
  const selling = new Set(cal.selling);

  const lines: LineView[] = totals.lines.map((l) => {
    const target = totals.targets.get(l.lineId) ?? 0;
    const achieved = totals.achieved.get(l.lineId) ?? 0;
    if (l.kind === "coverage") {
      // No pace: coverage is a count as of a date. The status stays `no_target` so nothing ranks it as behind or ahead.
      const pace: LineView["pace"] = {
        expected: 0,
        gap: 0,
        remaining: Math.max(0, target - achieved),
        requiredDaily: null,
        status: "no_target",
        pct: target > 0 ? Math.floor((achieved * 100) / target) : null,
      };
      return { ...l, target, achieved, pace, nextDayRequired: null, days: [], coverage: totals.coverage.get(l.lineId) ?? null };
    }
    return {
      ...l,
      target,
      achieved,
      pace: computePace({ target, achieved, ...paceCounts, behindPct: prefs.behindPct }),
      nextDayRequired: nextDayRequired(Math.max(0, target - achieved), cal.selling, today),
      days: cal.dates.map((date) => {
        const amount = days.amounts.get(`${l.lineId}|${date}`) ?? null;
        const mark = markDay({ date, today, isSellingDay: selling.has(date), amount, target, total: counts.total });
        return { date, mark, amount };
      }),
      coverage: null,
    };
  });

  const daily = lines.filter(isDailyLine);
  const todayAmounts = new Map(daily.map((l) => [l.lineId, l.days.find((d) => d.date === today)?.amount ?? 0]));
  const todayByGroup = new Map(groupTotals(daily, todayAmounts).map((g) => [g.groupCode, g.total]));
  const groups: GroupView[] = groupTotals(
    daily,
    new Map(daily.map((l) => [l.lineId, l.achieved])),
    new Map(daily.map((l) => [l.lineId, l.target])),
    totals.groupTargets,
  ).map((g) => ({
    groupCode: g.groupCode,
    unit: g.unit,
    lineIds: g.lineIds,
    target: g.target,
    targetSum: g.targetSum,
    targetSet: g.targetSet,
    achieved: g.total,
    today: todayByGroup.get(g.groupCode) ?? 0,
    pace: computePace({ target: g.target, achieved: g.total, ...paceCounts, behindPct: prefs.behindPct }),
  }));

  const focus: FocusView[] = totals.focus.map((f) => ({
    id: f.id,
    name: f.name,
    nameEn: f.nameEn,
    nameUr: f.nameUr,
    unit: f.unit,
    target: f.target,
    startsOn: f.startsOn,
    endsOn: f.endsOn,
    showOnClose: f.showOnClose,
    achieved: f.achieved,
    perDay: focusPerDay(f, cal.selling, today),
  }));

  return {
    year,
    month,
    today,
    counts,
    weekStartsOn: cal.weekStartsOn,
    lines,
    groups,
    groupTargets: Object.fromEntries(totals.groupTargets),
    focus,
    hasClosedToday: days.closedDates.has(today),
    todaySelling: selling.has(today),
    targetsFrom: totals.targetsFrom,
  };
}
