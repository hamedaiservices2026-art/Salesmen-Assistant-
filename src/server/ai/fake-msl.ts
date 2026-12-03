import { MSI_NOT_A_REVIEW, MSI_PAGE_1, MSI_PAGE_2 } from "@/domain/msl/fixtures";
import { PHOTO_MAX_PIXELS, PHOTO_MAX_SIDE, sniffImage } from "@/domain/files";
import { loadSharp } from "@/server/files/sharp";
import { AiError } from "./types";

// The fake provider's reading of an MSI Review photo (MSL coaching). Like the report photos it is a
// fixed function of the image WIDTH: 647 = page 1 of the brief's photo (header, table, 4 of the 6
// remaining items), 648 = page 2 (the rest of the scrolled list), 649 = not an MSI screen, any other
// width = page 1. Offline and deterministic (tests and `pnpm e2e:ai`).

/** First line of the MSI Review system text; the fake recognises the job by it. */
export const MSL_PROMPT_FIRST_LINE = "You read the MSI Review screen of a sales handheld and reply with JSON only.";

export async function fakeMslReply(image: Uint8Array): Promise<string> {
  if (sniffImage(image.subarray(0, 16)) === null) throw new AiError("bad_request", "fake");
  let width: number | undefined;
  try {
    const sharp = await loadSharp();
    const meta = await sharp(image, { limitInputPixels: PHOTO_MAX_PIXELS, failOn: "error" }).metadata();
    width = meta.width && meta.height && meta.width <= PHOTO_MAX_SIDE && meta.height <= PHOTO_MAX_SIDE ? meta.width : undefined;
  } catch {
    width = undefined;
  }
  if (width === undefined) throw new AiError("bad_request", "fake");
  if (width === 648) return JSON.stringify(MSI_PAGE_2);
  if (width === 649) return JSON.stringify(MSI_NOT_A_REVIEW);
  return JSON.stringify(MSI_PAGE_1);
}
