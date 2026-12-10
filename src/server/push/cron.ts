import type { Db } from "@/db/client";
import type { ISODate } from "@/domain/calendar";
import { runMaintenance, type MaintenanceResult } from "@/server/maintenance";
import { maybeSendAlert, recordCronRun } from "@/server/ops/alert";
import { reportError } from "@/server/ops/report";
import { pushConfig } from "./config";
import { cronAuthorized } from "./cron-auth";
import { runDailyPush, type DailyReport, type DailyRun } from "./daily";
import { webPushSender, type PushSender } from "./send";

export type CronReply = { run: DailyRun; push: DailyReport | "off" | "failed"; maintenance: MaintenanceResult | null };

/**
 * GET /api/cron/daily (Vercel Cron, once a day on the Hobby plan) and `?run=reminder` (an external
 * scheduler, for the evening "close today" reminder). Refused unless it carries the CRON_SECRET
 * bearer. The morning run also does the retention sweep. Push is skipped when the VAPID keys are
 * not set. The answer holds counts only.
 */
export async function handleDailyCron(
  request: Request,
  deps: { db: Db; env?: Record<string, string | undefined>; sender?: PushSender; now?: Date; today?: (timeZone: string) => ISODate },
): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!cronAuthorized(request.headers.get("authorization"), env.CRON_SECRET)) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const run: DailyRun = new URL(request.url).searchParams.get("run") === "reminder" ? "reminder" : "morning";
  const now = deps.now ?? new Date();
  let maintenance: MaintenanceResult | null = null;
  if (run === "morning") {
    try {
      maintenance = await runMaintenance(deps.db, now, { force: true });
    } catch (e) {
      console.error("cron: maintenance failed", e instanceof Error ? e.name : "unknown error");
      await reportError(deps.db, { source: "cron", route: "/api/cron/daily/maintenance", error: e }, now);
    }
  }
  let push: CronReply["push"] = "off";
  const config = pushConfig(env);
  if (config) {
    try {
      push = await runDailyPush(deps.db, { run, sender: deps.sender ?? webPushSender(config), ...(deps.today ? { today: deps.today } : {}) });
    } catch (e) {
      console.error("cron: push failed", e instanceof Error ? e.name : "unknown error");
      await reportError(deps.db, { source: "cron", route: "/api/cron/daily/push", error: e }, now);
      push = "failed";
    }
  }
  const body: CronReply = { run, push, maintenance };
  // For the owner's health page: when the job last ran and whether each part finished (counts only).
  await recordCronRun(deps.db, now, push !== "failed" && (run !== "morning" || maintenance !== null), { run, push: typeof push === "string" ? push : "sent", maintenance: maintenance !== null });
  // New error groups found since the last alert are mailed here too (at most hourly; off without the keys).
  await maybeSendAlert(deps.db, now, { env });
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
