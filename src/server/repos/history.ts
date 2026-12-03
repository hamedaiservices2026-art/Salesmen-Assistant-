import { and, asc, desc, eq, gte, inArray, isNull, lte, min } from "drizzle-orm";
import { inRetention } from "@/server/files/files";
import type { ISODate } from "@/domain/calendar";
import { evaluateScheme, type Evaluation } from "@/domain/commission";
import { reconcile } from "@/domain/reconciliation";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { currentDay } from "@/server/today";
import {
  loadCalendar,
  loadMonthTotals,
  loadSchemeInForce,
  monthBounds,
  schemeInput,
  type MonthTotals,
  type SchemeInForce,
} from "./month-data";

export type HistoryMonth = {
  year: number;
  month: number;
  lines: {
    lineId: string;
    pct: number | null;
  }[]; /** Null when the company has no published scheme for the month. */
  commission: number | null;
  /** The month's figure is too large to compute exactly (the commission is then null). */
  tooLarge: boolean;
};
export type HistoryDay = {
  date: ISODate;
  lines: Record<string, number>;
  /** Lines an admin's Excel upload set, with what the rep typed himself (null when nothing). */
  admin: Record<string, { amount: number; repAmount: number | null }>;
  cashToHandOver: number;
  /** Whether the rep entered any money (false: a close with sales only; `cashToHandOver` is then 0, "not entered"). */
  moneyEntered: boolean;
  /** The day's money as stored (all 0 when `moneyEntered` is false). */
  /** `collected`: collections by type (cash, POS, transfer), present only when the rep entered them. */
  money: { cashSales: number; creditSales: number; collections: number; expenses: number; collected?: { cash: number; pos: number; transfer: number } };
  /** Created by an admin's upload and not yet confirmed by the rep: an open day. */
  draft: boolean;
  /** The day's returns that have photos (not deleted), in return order; absent when none has any. */
  returnPhotos?: { description: string; photos: string[] }[];
};

/** Months in which the rep has a close or a target, newest first. */
export async function activeMonths(
  ctx: Ctx,
): Promise<{ year: number; month: number }[]> {
  const [targetRows, closeRows] = await Promise.all([
    ctx.db
      .selectDistinct({ year: s.targets.year, month: s.targets.month })
      .from(s.targets)
      .where(
        and(
          eq(s.targets.companyId, ctx.companyId),
          eq(s.targets.userId, ctx.userId),
        ),
      ),
    ctx.db
      .selectDistinct({ date: s.dailyCloses.date })
      .from(s.dailyCloses)
      .where(
        and(
          eq(s.dailyCloses.companyId, ctx.companyId),
          eq(s.dailyCloses.userId, ctx.userId),
        ),
      ),
  ]);
  const keys = new Set<number>(targetRows.map((r) => r.year * 100 + r.month));
  for (const r of closeRows)
    keys.add(Number(r.date.slice(0, 4)) * 100 + Number(r.date.slice(5, 7)));
  return [...keys]
    .sort((a, b) => b - a)
    .map((k) => ({ year: Math.floor(k / 100), month: k % 100 }));
}

export async function getHistoryMonths(
  ctx: Ctx,
  opts: { today?: ISODate } = {},
): Promise<HistoryMonth[]> {
  const today = opts.today ?? currentDay(ctx.timeZone);
  const thisMonth = today.slice(0, 7);
  // A month later than today's has no history yet (a target set ahead of time is not listed).
  const months = (await activeMonths(ctx)).filter((m) => m.year * 100 + m.month <= Number(thisMonth.replace("-", "")));
  return Promise.all(
    months.map(async ({ year, month }) => {
      const { totals, evaluation, tooLarge } = await monthCommission(ctx, year, month, today);
      const lines = totals.lines.map((l) => {
        const target = totals.targets.get(l.lineId) ?? 0;
        const achieved = totals.achieved.get(l.lineId) ?? 0;
        return {
          lineId: l.lineId,
          pct: target > 0 ? Math.floor((achieved * 100) / target) : null,
        };
      });
      return { year, month, lines, commission: evaluation ? evaluation.total : null, tooLarge };
    }),
  );
}

export type MonthCommission = {
  /** The month's figures on its active lines (what the rep's screens show). */
  totals: MonthTotals;
  /** A past month: the figures on every line, the ones turned off since included (what the scheme was evaluated on); null for the current month. */
  allTotals: MonthTotals | null;
  scheme: SchemeInForce | null;
  /** The commission engine's result: null without a scheme in force, or when too large. */
  evaluation: Evaluation | null;
  tooLarge: boolean;
  past: boolean;
  asOf: ISODate;
};

/**
 * The month's commission exactly as the history screen and the monthly statement show it: the
 * scheme and targets in force for that month (carried forward by month), evaluated as of the month's
 * last day for a past month and as of today for the current one.
 */
export async function monthCommission(ctx: Ctx, year: number, month: number, today: ISODate): Promise<MonthCommission> {
  const key = `${year}-${String(month).padStart(2, "0")}`;
  const past = key < today.slice(0, 7);
  // A past month's published scheme is evaluated on all of the company's lines, the ones turned off
  // since included, so turning a line off never rewrites what that month paid (R23a).
  const [totals, scheme, allTotals] = await Promise.all([
    loadMonthTotals(ctx, year, month),
    loadSchemeInForce(ctx, year, month),
    past ? loadMonthTotals(ctx, year, month, { includeInactive: true }) : null,
  ]);
  const asOf = past ? monthBounds(year, month).end : today;
  let evaluation: Evaluation | null = null;
  let tooLarge = false;
  if (scheme) {
    try {
      evaluation = evaluateScheme({ id: scheme.id, name: scheme.name, components: scheme.components }, schemeInput(allTotals ?? totals), { asOf });
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      tooLarge = true;
    }
  }
  return { totals, allTotals, scheme, evaluation, tooLarge, past, asOf };
}

/** The rep's closes in a month, newest first, with per-line amounts and cash to hand over. */
export async function getHistoryDays(
  ctx: Ctx,
  year: number,
  month: number,
): Promise<HistoryDay[]> {
  const { start, end } = monthBounds(year, month);
  const closes = await ctx.db
    .select()
    .from(s.dailyCloses)
    .where(
      and(
        eq(s.dailyCloses.companyId, ctx.companyId),
        eq(s.dailyCloses.userId, ctx.userId),
        gte(s.dailyCloses.date, start),
        lte(s.dailyCloses.date, end),
      ),
    )
    .orderBy(desc(s.dailyCloses.date));
  if (closes.length === 0) return [];

  const lineRows = await ctx.db
    .select({
      closeId: s.closeLines.closeId,
      lineId: s.closeLines.lineId,
      amount: s.closeLines.amount,
      source: s.closeLines.source,
      repAmount: s.closeLines.repAmount,
    })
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
    );
  const byClose = new Map<string, Record<string, number>>();
  const adminByClose = new Map<string, HistoryDay["admin"]>();
  for (const r of lineRows) {
    const rec = byClose.get(r.closeId) ?? {};
    rec[r.lineId] = r.amount;
    byClose.set(r.closeId, rec);
    if (r.source === "excel") {
      const admin = adminByClose.get(r.closeId) ?? {};
      admin[r.lineId] = { amount: r.amount, repAmount: r.repAmount };
      adminByClose.set(r.closeId, admin);
    }
  }

  const photosByClose = await returnPhotosOf(ctx, closes.map((c) => c.id));
  return closes.map((c) => {
    const photos = photosByClose.get(c.id);
    return {
      date: c.date,
      lines: byClose.get(c.id) ?? {},
      admin: adminByClose.get(c.id) ?? {},
      cashToHandOver: reconcile(c).cashToHandOver,
      moneyEntered: c.moneyEntered,
      money: {
        cashSales: c.cashSales,
        creditSales: c.creditSales,
        collections: c.collections,
        expenses: c.expenses,
        ...(c.collectedCash + c.collectedPos + c.collectedTransfer > 0 ? { collected: { cash: c.collectedCash, pos: c.collectedPos, transfer: c.collectedTransfer } } : {}),
      },
      draft: c.status === "draft",
      ...(photos ? { returnPhotos: photos } : {}),
    };
  });
}

/** Per close: its returns that have photos not deleted (and inside retention), with their ids oldest first. */
async function returnPhotosOf(ctx: Ctx, closeIds: string[]): Promise<Map<string, { description: string; photos: string[] }[]>> {
  const out = new Map<string, { description: string; photos: string[] }[]>();
  if (closeIds.length === 0) return out;
  const files = await ctx.db
    .select({ id: s.files.id, closeId: s.files.closeId, pos: s.files.returnPos })
    .from(s.files)
    .where(
      and(
        eq(s.files.companyId, ctx.companyId),
        eq(s.files.userId, ctx.userId),
        eq(s.files.kind, "return"),
        inArray(s.files.closeId, closeIds),
        isNull(s.files.deletedAt),
        inRetention(new Date()),
      ),
    )
    .orderBy(asc(s.files.createdAt), asc(s.files.id));
  if (files.length === 0) return out;
  const withPhotos = [...new Set(files.map((f) => f.closeId!))];
  const returns = await ctx.db
    .select({ closeId: s.returns.closeId, description: s.returns.description })
    .from(s.returns)
    .where(and(eq(s.returns.companyId, ctx.companyId), inArray(s.returns.closeId, withPhotos)))
    // The same order as getClose, so a position means the same return row.
    .orderBy(asc(s.returns.createdAt), asc(s.returns.id));
  for (const closeId of withPhotos) {
    const rows = returns.filter((r) => r.closeId === closeId);
    const list = rows
      .map((r, i) => ({ description: r.description, photos: files.filter((f) => f.closeId === closeId && f.pos === i).map((f) => f.id) }))
      .filter((r) => r.photos.length > 0);
    if (list.length > 0) out.set(closeId, list);
  }
  return out;
}

/**
 * The date of the rep's earliest confirmed close, or null. Upload-created drafts are open days
 * and never set the cutoff, so a draft cannot pull the gap rows back before the rep started.
 */
export async function getFirstCloseDate(ctx: Ctx): Promise<ISODate | null> {
  const [row] = await ctx.db
    .select({ first: min(s.dailyCloses.date) })
    .from(s.dailyCloses)
    .where(
      and(
        eq(s.dailyCloses.companyId, ctx.companyId),
        eq(s.dailyCloses.userId, ctx.userId),
        eq(s.dailyCloses.status, "confirmed"),
      ),
    );
  return row?.first ?? null;
}

/** The company's selling days of a month (weekdays minus holidays), ascending. */
export async function getMonthSellingDays(
  ctx: Ctx,
  year: number,
  month: number,
): Promise<ISODate[]> {
  return (await loadCalendar(ctx, year, month)).selling;
}
