import type { Db } from "@/db/client";
import { maybeSendAlert } from "./alert";
import { recordError, type ErrorReport } from "./error-log";

/**
 * Counts a server error in the owner's error log and, when the alert email is configured and a new
 * kind of error appeared, sends the hourly alert. For the places that catch a failure and carry on
 * (AI calls, the daily job, maintenance). Never throws.
 */
export async function reportError(db: Db, report: ErrorReport, now: Date = new Date()): Promise<void> {
  try {
    await recordError(db, report, now);
    await maybeSendAlert(db, now);
  } catch {
    /* best effort */
  }
}
