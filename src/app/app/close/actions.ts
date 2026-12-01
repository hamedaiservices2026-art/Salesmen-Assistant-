"use server";

import { postedUnmatched } from "@/domain/ai/unmatched";
import { derivedParts, isDailyLine } from "@/domain/lines";
import { requireCtx } from "@/server/auth/guard";
import { saveClose } from "@/server/repos/closes";
import { getMonthView } from "@/server/repos/month-view";
import { currentDay } from "@/server/today";
import { closeMonth, focusOn } from "./close-date";
import { isOptionalLine, parseCloseForm, returnIndexes, zeroEmptiedLines } from "./parse-form";
import { getClose } from "@/server/repos/closes";
import { isFileId } from "@/domain/files";
import { removeOwnFile } from "@/server/files/files";

/** `saved`: the close was confirmed; the form clears its stored draft and goes home. */
export type CloseState = { errors: Record<string, string>; saved?: true };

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

export async function saveCloseAction(_prev: CloseState, data: FormData): Promise<CloseState> {
  const ctx = await requireCtx();
  const today = currentDay(ctx.timeZone);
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
  if (!parsed.ok) return { errors: parsed.errors };

  // Lines that may be left empty: one created after the day, and a collection line (money is
  // optional). Emptied over a figure the rep stored, it becomes 0 (collections stays their sum).
  const optionalIds = daily
    .filter((l) => (isOptionalLine(l.createdOn, date) || l.kind === "collection") && derivedParts(l, daily) === null)
    .map((l) => l.lineId);
  const form = zeroEmptiedLines(parsed.form, optionalIds, optionalIds.length ? await getClose(ctx, date) : null);
  // Report item names the photo reader could not place: counted (names only) when the close came from a photo receipt.
  const unmatched = postedUnmatched(data.getAll("unmatched"));
  const result = await saveClose(ctx, form, { today, draftId: parsed.draftId, unmatched });
  if (!result.ok) return { errors: formFieldErrors(result.errors, returnIndexes(data)) };
  return { errors: {}, saved: true };
}

/**
 * The rep removes one of his own return photos (the picker's remove button). It is soft-deleted at
 * once and the sweep removes the bytes; another rep's or an unknown id is simply not found.
 */
export async function removePhotoAction(id: string): Promise<{ ok: boolean }> {
  const ctx = await requireCtx();
  if (typeof id !== "string" || !isFileId(id)) return { ok: false };
  return { ok: (await removeOwnFile(ctx, id)).ok };
}
