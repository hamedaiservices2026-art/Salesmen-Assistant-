import { and, eq, gte, inArray, lt, lte } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { ISODate } from "@/domain/calendar";
import type { Locale } from "@/i18n/config";
import type { Ctx } from "@/server/ctx";
import { loadCalendar } from "@/server/repos/month-data";
import { currentDay } from "@/server/today";
import { pushMessage, type PushKind } from "./messages";
import type { PushSender } from "./send";
import { DEFAULT_PREFS, type PushPrefs } from "./subscriptions";

/**
 * `morning`: the one daily run (Vercel Hobby allows one cron a day): the morning brief, a rep's
 * "you did not close the last selling day", and a supervisor's "some of your reps did not close".
 * `reminder`: "close today" to reps who have not, for an external scheduler in the evening.
 */
export type DailyRun = "morning" | "reminder";
export type DailyReport = { companies: number; notifications: number; sent: number; failed: number; removed: number };

const PARALLEL = 8;

function previousMonth(year: number, month: number): [number, number] {
  return month === 1 ? [year - 1, 12] : [year, month - 1];
}

/**
 * Sends the day's notifications to every subscribed rep and supervisor (system maintenance,
 * across companies). Each payload is a generic title and body in the user's language and a link
 * into the app: never a name, a figure or a customer. A subscription the push service says is gone
 * (404/410) is deleted; any other failure is counted and the run goes on. Never throws for a send.
 */
export async function runDailyPush(
  db: Db,
  opts: { run: DailyRun; sender: PushSender; today?: (timeZone: string) => ISODate },
): Promise<DailyReport> {
  const todayOf = opts.today ?? currentDay;
  const report: DailyReport = { companies: 0, notifications: 0, sent: 0, failed: 0, removed: 0 };
  const subs = await db
    .select({
      id: s.pushSubscriptions.id,
      endpoint: s.pushSubscriptions.endpoint,
      p256dh: s.pushSubscriptions.p256dh,
      auth: s.pushSubscriptions.auth,
      userId: s.users.id,
      role: s.users.role,
      locale: s.users.locale,
      companyId: s.users.companyId,
      timeZone: s.companies.timeZone,
    })
    .from(s.pushSubscriptions)
    .innerJoin(s.users, and(eq(s.users.id, s.pushSubscriptions.userId), eq(s.users.companyId, s.pushSubscriptions.companyId)))
    .innerJoin(s.companies, eq(s.companies.id, s.users.companyId))
    .where(and(eq(s.users.active, true), inArray(s.users.role, ["rep", "supervisor"])));
  const byCompany = new Map<string, typeof subs>();
  for (const r of subs) byCompany.set(r.companyId, [...(byCompany.get(r.companyId) ?? []), r]);

  const outbox: { sub: (typeof subs)[number]; kind: PushKind; url: string }[] = [];
  for (const [companyId, rows] of byCompany) {
    report.companies++;
    const timeZone = rows[0]!.timeZone;
    const today = todayOf(timeZone);
    const ctx: Ctx = { db, companyId, userId: "", role: "admin", locale: "ar", timeZone };
    const [y, m] = today.split("-").map(Number) as [number, number];
    const [py, pm] = previousMonth(y, m);
    const [thisCal, lastCal] = await Promise.all([loadCalendar(ctx, y, m), loadCalendar(ctx, py, pm)]);
    const todaySelling = thisCal.selling.includes(today);
    const prevSelling = [...lastCal.selling, ...thisCal.selling].filter((d) => d < today).at(-1) ?? null;

    const subscribed = [...new Set(rows.map((r) => r.userId))];
    // Every active rep of the company (a supervisor's alert is about his reps, subscribed or not).
    const reps = await db
      .select({ id: s.users.id, supervisorId: s.users.supervisorId })
      .from(s.users)
      .where(and(eq(s.users.companyId, companyId), eq(s.users.role, "rep"), eq(s.users.active, true)));
    const repIds = reps.map((r) => r.id);
    const days = [today, ...(prevSelling ? [prevSelling] : [])];
    const closed = new Set<string>();
    const started = new Set<string>();
    if (repIds.length > 0) {
      const [onDays, before] = await Promise.all([
        db
          .select({ userId: s.dailyCloses.userId, date: s.dailyCloses.date })
          .from(s.dailyCloses)
          .where(and(eq(s.dailyCloses.companyId, companyId), eq(s.dailyCloses.status, "confirmed"), inArray(s.dailyCloses.date, days), inArray(s.dailyCloses.userId, repIds))),
        // Reps who have closed at least once before the day asked about: a new rep is not chased.
        db
          .selectDistinct({ userId: s.dailyCloses.userId })
          .from(s.dailyCloses)
          .where(
            and(
              eq(s.dailyCloses.companyId, companyId),
              eq(s.dailyCloses.status, "confirmed"),
              lt(s.dailyCloses.date, opts.run === "reminder" ? today : (prevSelling ?? today)),
              gte(s.dailyCloses.date, `${py}-${String(pm).padStart(2, "0")}-01`),
              lte(s.dailyCloses.date, today),
              inArray(s.dailyCloses.userId, repIds),
            ),
          ),
      ]);
      for (const c of onDays) closed.add(`${c.userId}|${c.date}`);
      for (const c of before) started.add(c.userId);
    }
    const prefRows = await db
      .select({ userId: s.pushPrefs.userId, closeReminder: s.pushPrefs.closeReminder, teamAlert: s.pushPrefs.teamAlert, morningBrief: s.pushPrefs.morningBrief })
      .from(s.pushPrefs)
      .where(and(eq(s.pushPrefs.companyId, companyId), inArray(s.pushPrefs.userId, subscribed)));
    const prefs = new Map<string, PushPrefs>(prefRows.map((p) => [p.userId, p]));
    const missed = (repId: string, day: string | null) => day !== null && started.has(repId) && !closed.has(`${repId}|${day}`);

    for (const userId of subscribed) {
      const mine = rows.filter((r) => r.userId === userId);
      const role = mine[0]!.role;
      const p = prefs.get(userId) ?? DEFAULT_PREFS;
      const kinds: { kind: PushKind; url: string }[] = [];
      if (opts.run === "morning") {
        if (todaySelling && p.morningBrief) kinds.push({ kind: "morningBrief", url: "/app" });
        if (role === "rep" && p.closeReminder && missed(userId, prevSelling)) kinds.push({ kind: "closeMissed", url: `/app/close?date=${prevSelling}` });
        if (role === "supervisor" && p.teamAlert && reps.some((r) => r.supervisorId === userId && missed(r.id, prevSelling))) kinds.push({ kind: "teamAlert", url: "/app/team" });
      } else if (role === "rep" && todaySelling && p.closeReminder && started.has(userId) && !closed.has(`${userId}|${today}`)) {
        kinds.push({ kind: "closeReminder", url: "/app/close" });
      }
      for (const k of kinds) for (const sub of mine) outbox.push({ sub, ...k });
    }
  }

  report.notifications = outbox.length;
  const gone: string[] = [];
  for (let i = 0; i < outbox.length; i += PARALLEL) {
    await Promise.all(
      outbox.slice(i, i + PARALLEL).map(async ({ sub, kind, url }) => {
        const payload = JSON.stringify({ ...pushMessage(kind, sub.locale as Locale), url, tag: kind });
        let r: Awaited<ReturnType<PushSender["send"]>>;
        try {
          r = await opts.sender.send({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth }, payload);
        } catch {
          r = { ok: false, status: null };
        }
        if (r.ok) report.sent++;
        else {
          report.failed++;
          if (r.status === 404 || r.status === 410) gone.push(sub.id);
        }
      }),
    );
  }
  const unique = [...new Set(gone)];
  if (unique.length > 0) {
    await db.delete(s.pushSubscriptions).where(inArray(s.pushSubscriptions.id, unique));
    report.removed = unique.length;
  }
  return report;
}
