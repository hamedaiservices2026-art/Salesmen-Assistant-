import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { markAlerted, newErrorGroups } from "./error-log";

type Env = Record<string, string | undefined>;

/** Least time between two alert emails. */
export const ALERT_INTERVAL_MS = 60 * 60 * 1000;
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const DEFAULT_FROM = "Salesman Assistant <onboarding@resend.dev>";

export type AlertConfig = { apiKey: string; to: string; from: string };

/**
 * The alert email is on only when `RESEND_API_KEY` and `ALERT_EMAIL` (one address) are both set.
 * `ALERT_FROM` is the sender (a Resend-verified address); default Resend's test sender, which only
 * delivers to the Resend account's own address. Anything missing or malformed: off, silently.
 */
export function alertConfig(env: Env = process.env): AlertConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim() ?? "";
  const to = env.ALERT_EMAIL?.trim() ?? "";
  if (!apiKey || !EMAIL.test(to)) return null;
  const from = env.ALERT_FROM?.trim() || DEFAULT_FROM;
  return { apiKey, to, from };
}

/** Makes sure the single ops-state row exists. */
export async function ensureOpsState(db: Db): Promise<void> {
  await db.insert(s.opsState).values({ id: 1 }).onConflictDoNothing();
}

/** Records a run of the daily job: its time, whether it finished and its counts (no data). */
export async function recordCronRun(db: Db, now: Date, ok: boolean, result: Record<string, unknown>): Promise<void> {
  try {
    await ensureOpsState(db);
    await db.update(s.opsState).set({ lastCronAt: now, lastCronOk: ok, lastCronResult: result }).where(eq(s.opsState.id, 1));
  } catch {
    console.error("ops state write failed");
  }
}

export type Mailer = (config: AlertConfig, mail: { subject: string; text: string }) => Promise<boolean>;

/** Sends through Resend's HTTP API. The key goes in the header only; the answer body is never read or logged. */
export const resendMailer: Mailer = async (config, mail) => {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: config.from, to: [config.to], subject: mail.subject, text: mail.text }),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
};

/**
 * The email for new error groups: how many, and for each its class, where and how often. No
 * message text, no company, no user: the details are on the health page, behind the owner's sign-in.
 */
export function alertEmail(groups: { source: string; route: string; errorClass: string; count: number }[]): { subject: string; text: string } {
  const lines = groups.slice(0, 20).map((g) => `- ${g.errorClass} (${g.source}) at ${g.route}: ${g.count}`);
  if (groups.length > 20) lines.push(`- and ${groups.length - 20} more`);
  return {
    subject: `Salesman Assistant: ${groups.length} new server error group${groups.length === 1 ? "" : "s"}`,
    text: [
      "New kinds of server errors were recorded in the last hour.",
      "",
      ...lines,
      "",
      "Open /admin/health (signed in as the owner) for the details. This email holds no user data.",
    ].join("\n"),
  };
}

export type AlertOutcome = "off" | "none" | "throttled" | "sent" | "failed";

/**
 * Sends one email when new error groups appeared, at most once per hour across all server
 * instances (the hour is claimed with one conditional UPDATE before sending). Off and silent
 * without the configuration. Never throws.
 */
export async function maybeSendAlert(db: Db, now: Date, deps: { env?: Env; mailer?: Mailer } = {}): Promise<AlertOutcome> {
  const config = alertConfig(deps.env ?? process.env);
  if (!config) return "off";
  try {
    const groups = await newErrorGroups(db);
    if (groups.length === 0) return "none";
    await ensureOpsState(db);
    const claimed = await db
      .update(s.opsState)
      .set({ lastAlertAt: now })
      .where(
        and(
          eq(s.opsState.id, 1),
          or(isNull(s.opsState.lastAlertAt), lt(s.opsState.lastAlertAt, sql`${new Date(now.getTime() - ALERT_INTERVAL_MS).toISOString()}::timestamptz`)),
        ),
      )
      .returning({ id: s.opsState.id });
    if (claimed.length === 0) return "throttled";
    await markAlerted(db, now);
    const ok = await (deps.mailer ?? resendMailer)(config, alertEmail(groups));
    return ok ? "sent" : "failed";
  } catch {
    console.error("alert email failed");
    return "failed";
  }
}
