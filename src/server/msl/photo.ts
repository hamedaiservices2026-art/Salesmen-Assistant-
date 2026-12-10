import { AI_REQUESTED_WITH } from "@/domain/ai/draft";
import type { ISODate } from "@/domain/calendar";
import { PHOTO_MAX_BYTES } from "@/domain/files";
import { cleanReview, hasContent, msiProblem, type MsiProblem, type MsiReview } from "@/domain/msl/review";
import { aiAvailability } from "@/server/ai/availability";
import { aiCall, logRejection, type AiCallFail } from "@/server/ai/call";
import { readAiConfig, type AiConfig } from "@/server/ai/config";
import { parseJsonReply } from "@/server/ai/json";
import { peekAi, peekUpload } from "@/server/ai/quota";
import type { RunDeps } from "@/server/ai/run";
import type { AiProvider } from "@/server/ai/types";
import { assertOwnContext, assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { removeOwnFile, saveUpload } from "@/server/files/files";
import { takeUploadSlot, UPLOAD_BUSY_RETRY_AFTER_SECONDS } from "@/server/files/in-flight";
import type { FileStore } from "@/server/files/store";
import { checkPostHeaders, readCappedBody } from "@/server/http/guarded-post";
import { currentDay } from "@/server/today";
import { mslPhotoPrompt } from "./prompt";
import { reportError } from "@/server/ops/report";

// POST /app/ai/msl-photo: one photo of the handheld's MSI Review screen read into a draft the rep
// checks. The same guards and order as the close photo (`close-photo.ts`): own context, headers
// before the body, a capped body, availability and quota peeks before the upload, the photo
// stored by `saveUpload` (decoded and re-encoded; the provider sees only that JPEG), one vision
// call, the usage log without content. The photo is then deleted at once (soft delete, removed by
// the next sweep): an MSI photo is never kept, which is stricter than the report-photo retention.

export const MSL_PHOTO_MAX_BODY = PHOTO_MAX_BYTES + 65_536;
const BUDGET_MS = 50_000;
const MIN_PROVIDER_MS = 5_000;
const CALL_TIMEOUT_MS = 20_000;
const RUN_CAP_MS = 44_000;
const MAX_OUTPUT_TOKENS = 3_000;

export type MslPhotoFail = {
  ok: false;
  reason: AiCallFail["reason"] | "too_large" | "unsupported_type" | "too_many_pixels" | "corrupt" | "busy" | "storage_failed" | "bad_date" | MsiProblem;
};
export type MslPhotoResult = { ok: true; review: MsiReview; fallback: boolean } | MslPhotoFail;

export type MslPhotoOpts = {
  today?: ISODate;
  now?: Date;
  store?: FileStore;
  config?: AiConfig;
  providers?: AiProvider[];
  deps?: Partial<RunDeps>;
  deadlineAt?: number;
};

const fail = (reason: MslPhotoFail["reason"]): MslPhotoFail => ({ ok: false, reason });

/** The reply as a reading, or null when it is not one (no header, table or item). */
export function mslPhotoReading(raw: unknown, onProblem: (p: MsiProblem) => void = () => {}): MsiReview | null {
  const review = cleanReview(raw);
  if (!review || !hasContent(review)) {
    const p = msiProblem(raw);
    if (p) onProblem(p);
    return null;
  }
  return review;
}

export async function readMslPhoto(ctx: Ctx, input: { bytes: Uint8Array }, opts: MslPhotoOpts = {}): Promise<MslPhotoResult> {
  assertOwnContext(ctx);
  assertRole(ctx, ["rep", "supervisor"]);
  const deadlineAt = Number.isFinite(opts.deadlineAt) ? (opts.deadlineAt as number) : Date.now() + BUDGET_MS;
  const now = opts.now ?? new Date();
  const today = opts.today ?? currentDay(ctx.timeZone);
  const config = opts.config ?? readAiConfig(process.env);

  const available = await aiAvailability(ctx, "vision", config, opts.providers);
  if (!available.ok) return fail(available.reason);
  const peek = await peekAi(ctx, "vision", now, { day: config.globalDay.vision, minute: config.globalMinute.vision });
  if (peek === "rate_limited") return fail("rate_limited");
  if (peek !== "ok") {
    await logRejection(ctx, "vision", "msl_photo", null, peek, now);
    return fail("quota");
  }

  const upload = await saveUpload(ctx, { kind: "report", date: today, bytes: input.bytes }, { store: opts.store, now, today });
  if (!upload.ok) return fail(upload.error);
  try {
    if (deadlineAt - Date.now() < MIN_PROVIDER_MS) return fail("failed");
    const { system, prompt } = mslPhotoPrompt();
    const image = upload.jpeg;
    let problem: MsiProblem | null = null;
    const r = await aiCall(
      ctx,
      {
        kind: "vision",
        feature: "msl_photo",
        call: (p, signal) => p.vision({ image, system, prompt, maxOutputTokens: MAX_OUTPUT_TOKENS }, signal),
        parse: (text) =>
          mslPhotoReading(parseJsonReply(text), (p) => {
            problem = p;
          }),
        fallbackOnInvalid: true,
        callTimeoutMs: CALL_TIMEOUT_MS,
        runCapMs: RUN_CAP_MS,
      },
      { now, config, providers: opts.providers, deps: opts.deps, deadlineAt },
    );
    if (!r.ok) return fail(r.reason === "unreadable" && problem !== null ? problem : r.reason);
    return { ok: true, review: r.value, fallback: r.fallback };
  } finally {
    // Never kept: the reading goes back to the rep's screen, the photo goes to the sweep.
    await removeOwnFile(ctx, upload.id).catch(() => undefined);
  }
}

export type MslPhotoResponse = { review: MsiReview } | { reason: MslPhotoFail["reason"] | "unauthorized" | "forbidden" | "bad_request" | "no_file" };

const STATUS: Record<MslPhotoFail["reason"], number> = {
  disabled: 503,
  no_provider: 503,
  company_off: 403,
  no_notice: 403,
  rate_limited: 429,
  quota: 429,
  failed: 502,
  unreadable: 422,
  too_large: 413,
  unsupported_type: 400,
  too_many_pixels: 400,
  corrupt: 400,
  busy: 503,
  storage_failed: 500,
  bad_date: 400,
  blurry: 422,
  too_dark: 422,
  not_msi: 422,
  cut_off: 422,
};

const json = (status: number, body: MslPhotoResponse, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** POST /app/ai/msl-photo (multipart `file`): `{ review }` or `{ reason }`, never cached. */
export async function handleMslPhotoPost(request: Request, ctx: Ctx | null, deps: MslPhotoOpts = {}): Promise<Response> {
  try {
    const deadlineAt = deps.deadlineAt ?? Date.now() + BUDGET_MS;
    if (!ctx) return json(401, { reason: "unauthorized" });
    if ((ctx.role !== "rep" && ctx.role !== "supervisor") || ctx.actingFor !== undefined) return json(403, { reason: "forbidden" });
    const bad = checkPostHeaders(request.headers, { requestedWith: AI_REQUESTED_WITH, maxBody: MSL_PHOTO_MAX_BODY, requestUrl: request.url });
    if (bad === "too_large") return json(413, { reason: "too_large" });
    if (bad) return json(403, { reason: "bad_request" });
    const giveBack = takeUploadSlot(ctx);
    if (!giveBack) return json(429, { reason: "busy" }, { "Retry-After": String(UPLOAD_BUSY_RETRY_AFTER_SECONDS) });
    try {
      if (!(await peekUpload(ctx, deps.today ?? currentDay(ctx.timeZone)))) return json(429, { reason: "quota" });
      let file: FormDataEntryValue | null;
      try {
        const body = await readCappedBody(request, MSL_PHOTO_MAX_BODY);
        if (body === null) return json(413, { reason: "too_large" });
        file = (await new Response(body as BodyInit, { headers: request.headers }).formData()).get("file");
      } catch {
        return json(400, { reason: "bad_request" });
      }
      if (!(file instanceof File) || file.size === 0) return json(400, { reason: "no_file" });
      if (file.size > PHOTO_MAX_BYTES) return json(413, { reason: "too_large" });
      const r = await readMslPhoto(ctx, { bytes: new Uint8Array(await file.arrayBuffer()) }, { ...deps, deadlineAt });
      if (r.ok) return json(200, { review: r.review });
      return json(STATUS[r.reason], { reason: r.reason });
    } finally {
      giveBack();
    }
  } catch (e) {
    console.error("msl photo failed", e instanceof Error ? e.name : "unknown error");
    if (ctx) await reportError(ctx.db, { source: "ai", route: "/app/ai/msl-photo", error: e, companyId: ctx.companyId });
    return json(500, { reason: "failed" });
  }
}
