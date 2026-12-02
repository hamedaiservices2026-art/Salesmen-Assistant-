import { postedUnmatched } from "@/domain/ai/unmatched";
import type { ISODate } from "@/domain/calendar";
import { derivedParts, isDailyLine } from "@/domain/lines";
import type { Ctx } from "@/server/ctx";
import { getClose, saveClose, type QueuedSubmission } from "@/server/repos/closes";
import { getMonthView } from "@/server/repos/month-view";
import { closeMonth, focusOn } from "./close-date";
import { isOptionalLine, parseCloseForm, returnIndexes, zeroEmptiedLines } from "./parse-form";

export type SubmitResult = { ok: true; duplicate?: true } | { ok: false; errors: Record<string, string> };

/** Field names the form uses for the keys `saveClose` reports. */
function formFieldErrors(errors: Record<string, string>, kept: number[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, code] of Object.entries(errors)) {
    const ret = /^returns\.(\d+)\.(\w+)$/.exec(key);
    if (ret) out[`ret.${kept[Number(ret[1])] ?? ret[1]}.${ret[2]}`] = code;
    else out[key.startsWith("lines.") ? `line.${key.slice(6)}` : key] = code;
  }
  return out;
}

/**
 * The day close as the form posts it: parsed against the rep's lines for that day, then saved.
 * The same path for the close screen's own submit and for a close sent later from the phone's
 * queue (plan 4 C2), which adds its submission key and the version of the day it saw; every check
 * (date gate, amounts, photos) runs on the server's today at the moment it arrives.
 */
export async function submitCloseData(ctx: Ctx, data: FormData, opts: { today: ISODate } & QueuedSubmission): Promise<SubmitResult> {
  const { today } = opts;
  const posted = data.get("date");
  const date = typeof posted === "string" ? posted.trim() : "";
  const { year, month } = closeMonth(date, today);
  const view = await getMonthView(ctx, { year, month, today });

  const daily = view.lines.filter(isDailyLine);
  const parsed = parseCloseForm(
    data,
    daily.map((l) => ({ lineId: l.lineId, unit: l.unit, kind: l.kind, optional: isOptionalLine(l.createdOn, date), derived: derivedParts(l, daily) !== null })),
    // Only the focus items the admin shows on the close screen are read; a hidden one keeps what it holds.
    focusOn(view.focus, date)
      .filter((f) => f.showOnClose)
      .map((f) => ({ id: f.id, unit: f.unit })),
  );
  if (!parsed.ok) return { ok: false, errors: parsed.errors };

  // Lines that may be left empty: one created after the day, and a collection line (money is
  // optional). Emptied over a figure the rep stored, it becomes 0 (collections stays their sum).
  const optionalIds = daily
    .filter((l) => (isOptionalLine(l.createdOn, date) || l.kind === "collection") && derivedParts(l, daily) === null)
    .map((l) => l.lineId);
  const form = zeroEmptiedLines(parsed.form, optionalIds, optionalIds.length ? await getClose(ctx, date) : null);
  // Report item names the photo reader could not place: counted (names only) when the close came from a photo receipt.
  const unmatched = postedUnmatched(data.getAll("unmatched"));
  const result = await saveClose(ctx, form, {
    today,
    draftId: parsed.draftId,
    unmatched,
    ...(opts.submissionKey !== undefined ? { submissionKey: opts.submissionKey } : {}),
    ...(opts.base !== undefined ? { base: opts.base } : {}),
  });
  if (!result.ok) return { ok: false, errors: formFieldErrors(result.errors, returnIndexes(data)) };
  return result.duplicate ? { ok: true, duplicate: true } : { ok: true };
}
