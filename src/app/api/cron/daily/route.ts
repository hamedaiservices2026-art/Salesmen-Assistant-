import { getDb } from "@/db/client";
import { handleDailyCron } from "@/server/push/cron";

/** The sends and the retention sweep must fit in one invocation. */
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/** GET /api/cron/daily: the one daily job (see `handleDailyCron`). */
export async function GET(request: Request): Promise<Response> {
  return handleDailyCron(request, { db: await getDb() });
}
