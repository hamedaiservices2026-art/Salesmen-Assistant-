import { revalidatePath } from "next/cache";
import type { Ctx } from "@/server/ctx";
import { checkPostHeaders, readCappedBody } from "@/server/http/guarded-post";
import { REQUESTED_WITH } from "./upload-request-shared";
import { REP_IMPORT_MAX_BYTES, runRepImport, type RepImportOutcome } from "./rep-import";
import { singleFlight } from "./uploads";

/** Room for the multipart framing and the other form fields around the file. */
const BODY_LIMIT = REP_IMPORT_MAX_BYTES + 64 * 1024;

export type RepImportResponse =
  | { failure: "forbidden" | "bad_request" | "too_large" | "no_file" | "busy" | "failed" }
  | { outcome: RepImportOutcome };

/**
 * The reps import endpoint's logic (plan 4 D4). Admin only; same-origin, the custom header and the
 * declared length are checked before the body is read, and the body is read with a hard cap. The
 * reply carries the new accounts' invite links once (`no-store`); they are never logged.
 */
export async function handleRepImport(request: Request, ctx: Ctx | null): Promise<Response> {
  const json = (status: number, body: RepImportResponse) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  if (!ctx || ctx.role !== "admin") return json(403, { failure: "forbidden" });
  const bad = checkPostHeaders(request.headers, { requestedWith: REQUESTED_WITH, maxBody: BODY_LIMIT, requestUrl: request.url });
  if (bad === "too_large") return json(413, { failure: "too_large" });
  if (bad) return json(403, { failure: "bad_request" });
  let form: FormData;
  try {
    const body = await readCappedBody(request, BODY_LIMIT);
    if (body === null) return json(413, { failure: "too_large" });
    form = await new Response(body as BodyInit, { headers: request.headers }).formData();
  } catch {
    return json(400, { failure: "no_file" });
  }
  const mode = form.get("mode") === "apply" ? "apply" : "preview";
  const file = form.get("file");
  if (!(file instanceof File) || file.name === "") return json(400, { failure: "no_file" });
  if (file.size > REP_IMPORT_MAX_BYTES) return json(413, { failure: "too_large" });
  try {
    const run = await singleFlight(`reps|${ctx.companyId}|${ctx.userId}`, async () => runRepImport(ctx, await file.arrayBuffer(), mode));
    if (run.busy) return json(409, { failure: "busy" });
    if (run.value.ok && run.value.mode === "apply") revalidatePath("/admin/users");
    return json(200, { outcome: run.value });
  } catch (e) {
    console.error("rep import failed", e instanceof Error ? e.name : "unknown error");
    return json(500, { failure: "failed" });
  }
}
