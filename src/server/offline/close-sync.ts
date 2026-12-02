import { z } from "zod";
import type { ISODate } from "@/domain/calendar";
import { isSubmissionKey } from "@/domain/offline/submission";
import { submitCloseData } from "@/app/app/close/submit";
import { PIN_ROLES, type Role } from "@/server/auth/roles";
import { userKeyOf } from "@/server/auth/user-key";
import type { Ctx } from "@/server/ctx";
import { checkPostHeaders, readCappedBody } from "@/server/http/guarded-post";
import { currentDay } from "@/server/today";

/** The custom header the phone's queue sends (a plain cross-site form cannot). */
export const CLOSE_SYNC_HEADER = "close-queue";
const MAX_BODY = 64 * 1024;
const MAX_FIELDS = 300;

/** Fields a queued close never carries: it is always a typed close (no AI receipt, no report names). */
const DROPPED = new Set(["draftId", "unmatched"]);

const Body = z.object({
  key: z.string().refine(isSubmissionKey),
  userKey: z.string().regex(/^[0-9a-f]{24}$/),
  base: z.string().max(40).nullable(),
  fields: z.array(z.tuple([z.string().max(80), z.string().max(2000)])).max(MAX_FIELDS),
});

export type CloseSyncResult =
  | { result: "synced" | "duplicate" }
  | { result: "attention"; errors: Record<string, string> }
  | { result: "signed_out" | "wrong_user" | "bad_request" | "forbidden" };

const reply = (status: number, body: CloseSyncResult) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * One close from the phone's queue (plan 4 C2). The rep's own session only (rep or supervisor);
 * a close queued under another rep's session on the same phone is refused (`wrong_user`). It goes
 * through exactly the close screen's path (`submitCloseData`) with its submission key, so a retry
 * is never applied twice, and with the version of the day the phone saw, so it never overwrites a
 * close that changed since. Every check runs on the server's today at the moment it arrives.
 */
export async function handleCloseSyncPost(request: Request, ctx: Ctx | null, opts: { today?: ISODate } = {}): Promise<Response> {
  if (checkPostHeaders(request.headers, { requestedWith: CLOSE_SYNC_HEADER, maxBody: MAX_BODY, requestUrl: request.url }) !== null) {
    return reply(403, { result: "forbidden" });
  }
  if (!ctx || !(PIN_ROLES as readonly Role[]).includes(ctx.role)) return reply(401, { result: "signed_out" });
  const raw = await readCappedBody(request, MAX_BODY);
  if (raw === null) return reply(400, { result: "bad_request" });
  let parsed: z.infer<typeof Body>;
  try {
    const r = Body.safeParse(JSON.parse(new TextDecoder().decode(raw)));
    if (!r.success) return reply(400, { result: "bad_request" });
    parsed = r.data;
  } catch {
    return reply(400, { result: "bad_request" });
  }
  if (parsed.userKey !== userKeyOf(ctx)) return reply(409, { result: "wrong_user" });

  const data = new FormData();
  for (const [name, value] of parsed.fields) if (!DROPPED.has(name)) data.append(name, value);
  const result = await submitCloseData(ctx, data, {
    today: opts.today ?? currentDay(ctx.timeZone),
    submissionKey: parsed.key,
    base: { seen: parsed.base },
  });
  if (!result.ok) return reply(200, { result: "attention", errors: result.errors });
  return reply(200, { result: result.duplicate ? "duplicate" : "synced" });
}
