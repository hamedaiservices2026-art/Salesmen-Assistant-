import { revalidatePath } from "next/cache";
import type { Ctx } from "@/server/ctx";
import { REQUESTED_WITH } from "@/server/admin/upload-request-shared";
import { singleFlight } from "@/server/admin/uploads";
import { checkPostHeaders, readCappedBody } from "@/server/http/guarded-post";
import { applyMslFile, MSL_MAX_BYTES, previewMslFile, type MslCheck } from "./import";

const BODY_LIMIT = MSL_MAX_BYTES + 64 * 1024;

export type MslUploadResponse = {
  mode?: "preview" | "apply";
  failure?: "forbidden" | "bad_request" | "too_large" | "no_file" | "busy" | "failed";
  result?: MslCheck & { applied: boolean };
};

const json = (status: number, body: MslUploadResponse): Response => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * POST /admin/msl/upload (multipart `mode` = preview | apply, `file`): an admin only; the same-origin
 * and custom-header checks before the body, a capped body. `preview` checks the file and writes
 * nothing; `apply` checks it again and applies it only when every row is valid.
 */
export async function handleMslUpload(request: Request, ctx: Ctx | null): Promise<Response> {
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
  if (!(file instanceof File) || file.size === 0) return json(400, { mode, failure: "no_file" });
  if (file.size > MSL_MAX_BYTES) return json(413, { mode, failure: "too_large" });
  try {
    const out = await singleFlight(`msl|${ctx.companyId}|${ctx.userId}`, async () => {
      const data = await file.arrayBuffer();
      if (mode === "preview") return { ...(await previewMslFile(ctx, data)), applied: false };
      const r = await applyMslFile(ctx, { fileName: file.name, data });
      return { ...r, applied: r.ok && r.batchId !== undefined };
    });
    if (out.busy) return json(409, { mode, failure: "busy" });
    if (out.value.applied) {
      revalidatePath("/admin/msl");
      revalidatePath("/app/msl");
    }
    const { applied, ...rest } = out.value as MslCheck & { applied: boolean; batchId?: string };
    delete (rest as { batchId?: string }).batchId;
    return json(200, { mode, result: { ...rest, applied } });
  } catch (e) {
    console.error("msl upload failed", e instanceof Error ? e.name : "unknown error");
    return json(500, { mode, failure: "failed" });
  }
}
