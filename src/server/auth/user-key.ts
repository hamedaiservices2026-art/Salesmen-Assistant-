import { createHash } from "node:crypto";
import type { Ctx } from "@/server/ctx";

/**
 * A short hash of the signed-in user (company and id), never the id itself: what the phone stores
 * beside a close draft or a queued close, so two reps on one phone never share one, and so the
 * server can refuse a queued close sent under another rep's session.
 */
export function userKeyOf(ctx: Pick<Ctx, "companyId" | "userId">): string {
  return createHash("sha256").update(`${ctx.companyId}:${ctx.userId}`).digest("hex").slice(0, 24);
}
