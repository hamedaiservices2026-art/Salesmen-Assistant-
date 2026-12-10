import { createHash, randomUUID } from "node:crypto";
import { and, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";

export type ErrorSource = (typeof s.errorLog.source.enumValues)[number];

/** Longest message kept, after scrubbing. */
export const MESSAGE_MAX = 160;
const ROUTE_MAX = 120;
const HOUR_MS = 60 * 60 * 1000;
/** Error-log rows of no company (and of a company without its own choice) are kept this long. */
export const ERROR_LOG_DAYS = 30;
const SWEEP_BATCH = 1000;

const CLASS = /^[A-Za-z_$][A-Za-z0-9_$.]{0,59}$/;

/**
 * The error's class name when it looks like one (`TypeError`, `PostgresError`), else `Error`.
 * A thrown non-Error value is `NonError` (its value is never kept).
 */
export function errorClass(e: unknown): string {
  if (!(e instanceof Error)) return "NonError";
  const name = e.name || e.constructor?.name || "Error";
  return CLASS.test(name) ? name : "Error";
}

/**
 * A message with anything that could be personal or secret taken out, then cut to 160 characters:
 * quoted text, `key=(value)` details (Postgres puts row values there), e-mail addresses, URLs
 * (only the host is kept), long hex/ids/tokens, every run of digits and any non-ASCII text. What is left is the shape
 * of the message ("duplicate key value violates unique constraint …"), enough to group it.
 */
export function scrubMessage(raw: unknown): string {
  let m = typeof raw === "string" ? raw : "";
  m = m
    .replace(/\(([^()]*)\)=\(([^()]*)\)/g, "(…)=(…)")
    .replace(/"[^"]*"|'[^']*'|`[^`]*`|«[^»]*»/g, "…")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@]*@)?([^/\s?#:@]+)[^\s]*/gi, (_m, host: string) => `<url ${host}>`)
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "<id>")
    .replace(/\d+/g, "#")
    // Words in another script (an Arabic or Urdu name, a customer) are never kept.
    .replace(/[^\x00-\x7F]+/g, "…")
    .replace(/\s+/g, " ")
    .trim();
  return m.length > MESSAGE_MAX ? `${m.slice(0, MESSAGE_MAX - 1)}…` : m;
}

/**
 * A route pattern: the path without query or fragment, each segment that looks like an id, a
 * token, a date or a number replaced by `:id`, cut to 120 characters. `/admin/invite/<token>`
 * becomes `/admin/invite/:id`, so an invite secret is never stored.
 */
export function routePattern(raw: unknown): string {
  let p = typeof raw === "string" ? raw : "";
  p = p.split(/[?#]/)[0] ?? "";
  if (/^[a-z]+:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
      p = "";
    }
  }
  const segs = p
    .split("/")
    .filter(Boolean)
    .map((seg) => {
      if (/^\[.*\]$/.test(seg) || /^\(.*\)$/.test(seg)) return seg; // a Next route pattern segment
      if (/^[a-z][a-z0-9-]{0,30}$/.test(seg) && !/\d{3,}/.test(seg)) return seg;
      return ":id";
    });
  const out = `/${segs.join("/")}`;
  return out.length > ROUTE_MAX ? out.slice(0, ROUTE_MAX) : out;
}

export type ErrorReport = {
  source: ErrorSource;
  route: string;
  error: unknown;
  companyId?: string | null;
};

/** The start of the UTC hour of `now`. */
export const hourOf = (now: Date) => new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);

export function fingerprintOf(r: { source: ErrorSource; route: string; errorClass: string; message: string; companyId: string | null }): string {
  return createHash("sha256")
    .update([r.source, r.route, r.errorClass, r.message, r.companyId ?? ""].join("\u0000"))
    .digest("hex")
    .slice(0, 32);
}

/**
 * Counts one error in its group for the current hour (one upsert). Never throws and never logs
 * what it was given: the feature that failed must not fail again because of the log. A company id
 * that does not exist (or any other write failure) is retried once without it.
 */
export async function recordError(db: Db, report: ErrorReport, now: Date = new Date()): Promise<void> {
  const errorClassName = errorClass(report.error);
  const message = scrubMessage(report.error instanceof Error ? report.error.message : "");
  const route = routePattern(report.route);
  const write = async (companyId: string | null) => {
    const fingerprint = fingerprintOf({ source: report.source, route, errorClass: errorClassName, message, companyId });
    await db
      .insert(s.errorLog)
      .values({
        id: randomUUID(),
        companyId,
        fingerprint,
        hour: hourOf(now),
        source: report.source,
        route,
        errorClass: errorClassName,
        message,
        count: 1,
        firstSeenAt: now,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: [s.errorLog.fingerprint, s.errorLog.hour],
        set: { count: sql`${s.errorLog.count} + 1`, lastSeenAt: sql`greatest(${s.errorLog.lastSeenAt}, excluded.last_seen_at)` },
      });
  };
  const companyId = typeof report.companyId === "string" && report.companyId ? report.companyId : null;
  try {
    await write(companyId);
  } catch {
    if (companyId === null) return;
    try {
      await write(null);
    } catch {
      /* the log is best effort */
    }
  }
}

/**
 * Deletes error-log rows past retention, at most 1000 per call (system maintenance, across
 * companies): a company's rows after its `error_days` (default 30), rows of no company after 30.
 */
export async function sweepErrors(db: Db, now: Date): Promise<number> {
  const due = sql`${s.errorLog.lastSeenAt} < ${now.toISOString()}::timestamptz - make_interval(days => coalesce((select ${s.retentionSettings.errorDays} from ${s.retentionSettings} where ${s.retentionSettings.companyId} = ${s.errorLog.companyId}), ${ERROR_LOG_DAYS}))`;
  const batch = db.select({ id: s.errorLog.id }).from(s.errorLog).where(due).limit(SWEEP_BATCH);
  const deleted = await db.delete(s.errorLog).where(inArray(s.errorLog.id, batch)).returning({ id: s.errorLog.id });
  return deleted.length;
}

/** Rows not yet named in an alert whose group (fingerprint) was never alerted before: the new groups. */
export async function newErrorGroups(db: Db): Promise<{ fingerprint: string; source: string; route: string; errorClass: string; count: number }[]> {
  const fresh = await db
    .select({
      fingerprint: s.errorLog.fingerprint,
      source: s.errorLog.source,
      route: s.errorLog.route,
      errorClass: s.errorLog.errorClass,
      count: sql<number>`sum(${s.errorLog.count})::int`,
    })
    .from(s.errorLog)
    .where(
      and(
        isNull(s.errorLog.alertedAt),
        sql`not exists (select 1 from ${s.errorLog} e2 where e2.fingerprint = ${s.errorLog.fingerprint} and e2.alerted_at is not null)`,
      ),
    )
    .groupBy(s.errorLog.fingerprint, s.errorLog.source, s.errorLog.route, s.errorLog.errorClass);
  return fresh.sort((a, b) => b.count - a.count || a.fingerprint.localeCompare(b.fingerprint));
}

/** Marks every row not yet alerted as alerted at `now` (old rows of known groups included). */
export async function markAlerted(db: Db, now: Date): Promise<void> {
  await db.update(s.errorLog).set({ alertedAt: now }).where(isNull(s.errorLog.alertedAt));
}
