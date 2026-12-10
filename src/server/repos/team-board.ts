import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import * as s from "@/db/schema";
import { dayCounts, type ISODate } from "@/domain/calendar";
import type { Unit } from "@/domain/money";
import { boardEntries, boardOrder, boardSummary, type BoardEntry } from "@/domain/team-board";
import { repCtx } from "@/server/admin/rep-ctx";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { getCompanyPrefs } from "./company";
import { loadCalendar } from "./month-data";
import { getMonthView } from "./month-view";

/** Reps read at a time (each is one `getMonthView`), so one board never holds many pool connections. */
const REP_CHUNK = 4;

export type BoardRep = {
  repId: string;
  name: string;
  closedToday: boolean;
  /** Latest confirmed close on or before today. */
  lastClose: ISODate | null;
  /** Confirmed closes of the month saved with sales only (money not entered): a neutral note. */
  daysWithoutMoney: number;
  entries: BoardEntry[];
};

export type TeamBoard = {
  today: ISODate;
  todaySelling: boolean;
  summary: { total: number; closed: number; notClosed: number };
  reps: BoardRep[];
  /** The units of the lines named by line id (a category entry carries its own unit). */
  lineUnits: Record<string, Unit>;
};

/**
 * The supervisor's board for today (plan 4 D1): his active reps only (`supervisor_id` = him), each
 * read through `repCtx` (the read-only context the statement uses), so every figure equals what the
 * rep sees on his own home screen.
 */
export async function getTeamBoard(ctx: Ctx, opts: { today: ISODate }): Promise<TeamBoard> {
  assertRole(ctx, ["supervisor"]);
  const { today } = opts;
  const [year, month] = today.split("-").map(Number) as [number, number];
  const [reps, cal, prefs] = await Promise.all([
    ctx.db
      .select({ id: s.users.id, name: s.users.name })
      .from(s.users)
      .where(and(eq(s.users.companyId, ctx.companyId), eq(s.users.role, "rep"), eq(s.users.active, true), eq(s.users.supervisorId, ctx.userId)))
      .orderBy(asc(s.users.name), asc(s.users.id)),
    loadCalendar(ctx, year, month),
    getCompanyPrefs(ctx),
  ]);
  const counts = dayCounts(cal.selling, today);
  const todaySelling = cal.selling.includes(today);

  const lastClose = new Map<string, ISODate>();
  const noMoney = new Map<string, number>();
  if (reps.length > 0) {
    const ids = reps.map((r) => r.id);
    const [last, money] = await Promise.all([
      ctx.db
        .select({ userId: s.dailyCloses.userId, date: sql<string>`max(${s.dailyCloses.date})` })
        .from(s.dailyCloses)
        .where(and(eq(s.dailyCloses.companyId, ctx.companyId), eq(s.dailyCloses.status, "confirmed"), lte(s.dailyCloses.date, today), inArray(s.dailyCloses.userId, ids)))
        .groupBy(s.dailyCloses.userId),
      ctx.db
        .select({ userId: s.dailyCloses.userId, n: sql<string>`count(*)`.mapWith(Number) })
        .from(s.dailyCloses)
        .where(
          and(
            eq(s.dailyCloses.companyId, ctx.companyId),
            eq(s.dailyCloses.status, "confirmed"),
            eq(s.dailyCloses.moneyEntered, false),
            gte(s.dailyCloses.date, cal.start),
            lte(s.dailyCloses.date, today),
            inArray(s.dailyCloses.userId, ids),
          ),
        )
        .groupBy(s.dailyCloses.userId),
    ]);
    for (const r of last) lastClose.set(r.userId, r.date);
    for (const r of money) noMoney.set(r.userId, r.n);
  }

  const out: BoardRep[] = [];
  const lineUnits: Record<string, Unit> = {};
  for (let i = 0; i < reps.length; i += REP_CHUNK) {
    const done = await Promise.all(
      reps.slice(i, i + REP_CHUNK).map(async (r) => {
        const rc = await repCtx(ctx, r.id);
        return rc ? { r, view: await getMonthView(rc, { year, month, today }) } : null;
      }),
    );
    for (const d of done) {
      if (!d) continue;
      const lines = d.view.lines.map((l) => ({
        lineId: l.lineId,
        unit: l.unit,
        kind: l.kind,
        groupCode: l.groupCode,
        sumOfGroup: l.sumOfGroup,
        target: l.target,
        achieved: l.achieved,
        today: l.days.find((x) => x.date === today)?.amount ?? null,
      }));
      for (const l of d.view.lines) lineUnits[l.lineId] = l.unit;
      out.push({
        repId: d.r.id,
        name: d.r.name,
        closedToday: d.view.hasClosedToday,
        lastClose: lastClose.get(d.r.id) ?? null,
        daysWithoutMoney: noMoney.get(d.r.id) ?? 0,
        entries: boardEntries(lines, counts, prefs.behindPct, d.view.groupTargets),
      });
    }
  }
  const ordered = boardOrder(out);
  return { today, todaySelling, summary: boardSummary(ordered), reps: ordered, lineUnits };
}
