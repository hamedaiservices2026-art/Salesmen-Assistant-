"use server";

import { requireCtx } from "@/server/auth/guard";
import { currentDay } from "@/server/today";
import { isFileId } from "@/domain/files";
import { removeOwnFile } from "@/server/files/files";
import { submitCloseData } from "./submit";

/**
 * `saved`: the close was confirmed; the form clears its stored draft and goes home. `queued`: set
 * on the phone only, when the close was kept there with no signal (plan 4 C2).
 */
export type CloseState = { errors: Record<string, string>; saved?: true; queued?: true };

export async function saveCloseAction(_prev: CloseState, data: FormData): Promise<CloseState> {
  const ctx = await requireCtx();
  const result = await submitCloseData(ctx, data, { today: currentDay(ctx.timeZone) });
  if (!result.ok) return { errors: result.errors };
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
