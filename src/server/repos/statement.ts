import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { ISODate } from "@/domain/calendar";
import type { Component, Evaluation } from "@/domain/commission";
import { groupTotals, type LineKind } from "@/domain/lines";
import type { Unit } from "@/domain/money";
import { dayStatuses, statementSections, type DayCounts, type DayStatus, type StatementSection } from "@/domain/statement";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { repCtx } from "@/server/admin/rep-ctx";
import { assertRole } from "@/server/auth/roles";
import { activeMonths, getFirstCloseDate, getHistoryDays, monthCommission } from "./history";
import { loadCalendar } from "./month-data";

export type StatementLine = {
  lineId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  nameUr: string;
  unit: Unit;
  kind: LineKind;
  groupCode: string | null;
  sizeMl: number | null;
  sumOfGroup: string | null;
  /** Turned off since (a past month only shows it when it has a target or sales). */
  active: boolean;
};

export type StatementDay = {
  date: ISODate;
  status: DayStatus;
  selling: boolean;
  /** Per line, as stored (an admin's open draft included, like the month's totals). */
  lines: Record<string, number>;
  /** Per category: the sum of its lines on the day. */
  groups: Record<string, number>;
  /** Null without a close. */
  moneyEntered: boolean | null;
};

export type Statement = {
  rep: { id: string; name: string };
  year: number;
  month: number;
  /** The month is still running: the figures are so far, not final. */
  current: boolean;
  /** The date the commission was evaluated as of (the month's last day, or today). */
  asOf: ISODate;
  lines: StatementLine[];
  sections: StatementSection[];
  /** The categories of the daily table, in order, with their unit. */
  groups: { groupCode: string; unit: Unit }[];
  targetsFrom: { year: number; month: number } | null;
  /** The scheme in force for the month and the month it is from (carried when it differs). */
  scheme: { name: string; from: { year: number; month: number }; components: Component[] } | null;
  /** The commission engine's result for the month; null without a scheme or when too large. */
  commission: Evaluation | null;
  tooLarge: boolean;
  /** Focus items of the month, for naming the commission's focus conditions. */
  focus: { id: string; name: string; nameEn: string | null; nameUr: string | null; unit: Unit }[];
  days: { rows: StatementDay[]; counts: DayCounts };
  /** The money typed on the closes with money; the days closed with sales only are counted, never read as 0. */
  /** `collectedCash`/`Pos`/`Transfer`: collections by type, summed over the closes that split them (0 when none did). */
  money: {
    daysEntered: number;
    daysNotEntered: number;
    cashSales: number;
    creditSales: number;
    collections: number;
    collectedCash: number;
    collectedPos: number;
    collectedTransfer: number;
    expenses: number;
    cashToHandOver: number;
  };
};

/**
 * The monthly statement of the rep in `ctx` (his own context, or one `repCtx` made). Every figure
 * comes from the month loaders and `monthCommission`, the same calls as the history and commission
 * screens, so the statement and those screens never disagree.
 */
export async function getStatement(ctx: Ctx, opts: { year: number; month: number; today: ISODate }): Promise<Statement> {
  const { year, month, today } = opts;
  const [mc, cal, closes, firstClose, user] = await Promise.all([
    monthCommission(ctx, year, month, today),
    loadCalendar(ctx, year, month),
    getHistoryDays(ctx, year, month),
    getFirstCloseDate(ctx),
    ctx.db
      .select({ id: s.users.id, name: s.users.name })
      .from(s.users)
      .where(and(eq(s.users.id, ctx.userId), eq(s.users.companyId, ctx.companyId))),
  ]);
  const { totals, allTotals } = mc;
  const activeIds = new Set(totals.lines.map((l) => l.lineId));
  const shown = allTotals ?? totals;
  // A line turned off since is shown for a past month only when it holds a target or a sale then.
  const lineInfo = shown.lines.filter(
    (l) => activeIds.has(l.lineId) || (shown.targets.get(l.lineId) ?? 0) > 0 || (shown.achieved.get(l.lineId) ?? 0) > 0,
  );
  const lines: StatementLine[] = lineInfo.map((l) => ({
    lineId: l.lineId,
    code: l.code,
    nameAr: l.nameAr,
    nameEn: l.nameEn,
    nameUr: l.nameUr,
    unit: l.unit,
    kind: l.kind,
    groupCode: l.groupCode,
    sizeMl: l.sizeMl,
    sumOfGroup: l.sumOfGroup,
    active: activeIds.has(l.lineId),
  }));
  const sections = statementSections(lines, shown.targets, shown.achieved, shown.groupTargets);
  const groups = groupTotals(lines, new Map()).map((g) => ({ groupCode: g.groupCode, unit: g.unit }));

  const closeOf = new Map(closes.map((c) => [c.date, c]));
  const statuses = dayStatuses({
    dates: cal.dates,
    selling: cal.selling,
    closes: new Map(closes.map((c) => [c.date, c.draft ? ("draft" as const) : ("confirmed" as const)])),
    today,
    firstClose,
  });
  const rows: StatementDay[] = statuses.rows.map((d) => {
    const c = closeOf.get(d.date);
    const dayLines = c?.lines ?? {};
    return {
      ...d,
      lines: dayLines,
      groups: Object.fromEntries(groupTotals(lines, dayLines).map((g) => [g.groupCode, g.total])),
      moneyEntered: c ? c.moneyEntered : null,
    };
  });

  const money = { daysEntered: 0, daysNotEntered: 0, cashSales: 0, creditSales: 0, collections: 0, collectedCash: 0, collectedPos: 0, collectedTransfer: 0, expenses: 0, cashToHandOver: 0 };
  for (const c of closes) {
    if (c.draft) continue;
    if (!c.moneyEntered) {
      money.daysNotEntered++;
      continue;
    }
    money.daysEntered++;
    money.cashSales += c.money.cashSales;
    money.creditSales += c.money.creditSales;
    money.collections += c.money.collections;
    money.collectedCash += c.money.collected?.cash ?? 0;
    money.collectedPos += c.money.collected?.pos ?? 0;
    money.collectedTransfer += c.money.collected?.transfer ?? 0;
    money.expenses += c.money.expenses;
    money.cashToHandOver += c.cashToHandOver;
  }

  return {
    rep: { id: ctx.userId, name: user[0]?.name ?? "" },
    year,
    month,
    current: !mc.past,
    asOf: mc.asOf,
    lines,
    sections,
    groups,
    targetsFrom: totals.targetsFrom,
    scheme: mc.scheme ? { name: mc.scheme.name, from: mc.scheme.from, components: mc.scheme.components } : null,
    commission: mc.evaluation,
    tooLarge: mc.tooLarge,
    focus: shown.focus.map((f) => ({ id: f.id, name: f.name, nameEn: f.nameEn, nameUr: f.nameUr, unit: f.unit })),
    days: { rows, counts: statuses.counts },
    money,
  };
}

/**
 * The statement of `repId` for the caller, or null when he may not read it or the month is later
 * than today's. A rep reads only himself; a supervisor himself and his team; an admin any rep or
 * supervisor of his company (`repCtx`, a read-only context: every write refuses it).
 */
export async function statementFor(
  ctx: Ctx,
  opts: { repId: string; year: number; month: number; today: ISODate },
): Promise<Statement | null> {
  assertRole(ctx, ["rep", "supervisor", "admin"]);
  const { repId, year, month, today } = opts;
  if (year * 100 + month > Number(today.slice(0, 7).replace("-", ""))) return null;
  const forRep = repId === ctx.userId && ctx.role !== "admin" ? ctx : await repCtx(ctx, repId);
  if (!forRep) return null;
  return getStatement(forRep, { year, month, today });
}

/** The sellers whose statement the caller may pick: a supervisor himself and his reps; an admin every rep and supervisor of his company. */
export async function statementReps(ctx: Ctx): Promise<{ id: string; name: string; role: "rep" | "supervisor"; active: boolean }[]> {
  assertRole(ctx, ["supervisor", "admin"]);
  const rows = await ctx.db
    .select({ id: s.users.id, name: s.users.name, role: s.users.role, active: s.users.active, supervisorId: s.users.supervisorId })
    .from(s.users)
    .where(and(eq(s.users.companyId, ctx.companyId), inArray(s.users.role, ["rep", "supervisor"])))
    .orderBy(desc(s.users.active), asc(s.users.name), asc(s.users.id));
  return rows
    .filter((r) => ctx.role === "admin" || r.id === ctx.userId || (r.role === "rep" && r.supervisorId === ctx.userId))
    .map((r) => ({ id: r.id, name: r.name, role: r.role as "rep" | "supervisor", active: r.active }));
}

/**
 * The months to offer for `repId` (null when the caller may not read him): today's month first,
 * then every earlier month he has a close or a target in.
 */
export async function statementMonths(ctx: Ctx, opts: { repId: string; today: ISODate }): Promise<{ year: number; month: number }[] | null> {
  assertRole(ctx, ["rep", "supervisor", "admin"]);
  const forRep = opts.repId === ctx.userId && ctx.role !== "admin" ? ctx : await repCtx(ctx, opts.repId);
  if (!forRep) return null;
  const [y, m] = opts.today.split("-").map(Number) as [number, number];
  const now = y * 100 + m;
  const keys = new Set([now, ...(await activeMonths(forRep)).map((x) => x.year * 100 + x.month).filter((k) => k <= now)]);
  return [...keys].sort((a, b) => b - a).map((k) => ({ year: Math.floor(k / 100), month: k % 100 }));
}
