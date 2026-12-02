import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";

/** A submission key is kept 30 days: twice as long as the phone keeps a queued close (14 days). */
export const SUBMISSION_TTL_MS = 30 * 24 * 3_600_000;
const SWEEP_BATCH = 1000;

/** Deletes at most one batch of submission keys past their 30 days (system maintenance, across companies). */
export async function sweepSubmissions(db: Db, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - SUBMISSION_TTL_MS);
  const deleted = await db
    .delete(s.closeSubmissions)
    .where(
      sql`${s.closeSubmissions.id} in (select ${s.closeSubmissions.id} from ${s.closeSubmissions} where ${s.closeSubmissions.createdAt} < ${cutoff.toISOString()}::timestamptz limit ${SWEEP_BATCH})`,
    )
    .returning({ id: s.closeSubmissions.id });
  return deleted.length;
}
