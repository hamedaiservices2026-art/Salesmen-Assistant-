import { MSL_PROMPT_FIRST_LINE } from "@/server/ai/fake-msl";

/**
 * The instructions for reading one photo of the handheld's "MSI Review" screen. The model only
 * transcribes; every number the rep sees is computed by the app from what he confirms. The rep's
 * own name and ID on the screen are deliberately not asked for.
 */
export function mslPhotoPrompt(): { system: string; prompt: string } {
  const system = [
    MSL_PROMPT_FIRST_LINE,
    "The screen is titled 'MSI Review'. It has a header (date, sales rep, customer code, customer name, channel),",
    "a table 'Category | Target MSL | Actual MSL | TDP%' (rows such as CSD, Water, LRB - Others, TOTAL),",
    "and a list 'Item | Item Description | Last Inv. Dt. | QTY' of items not yet bought, ending with 'Remaining Items N'.",
    "Copy exactly what is printed. Never guess: a value you cannot read clearly is null. Do not compute anything.",
    "Item codes are the digits in the Item column; copy them digit by digit. Descriptions are abbreviated; copy them as printed.",
    "If the list is cut off at the bottom of the photo, return only the rows you can read fully.",
    "Do not return the sales rep's name or ID.",
    "Reply with this JSON and nothing else:",
    '{"screen":"msi_review"|"other","problem":null|"blurry"|"too_dark"|"not_msi"|"cut_off",',
    '"customerCode":string|null,"customerName":string|null,',
    '"categories":[{"label":string,"target":string|null,"actual":string|null,"tdp":string|null}],',
    '"items":[{"code":string|null,"description":string|null,"lastInvoiceDate":"YYYY-MM-DD"|null,"qty":string|null}],',
    '"remainingCount":string|null}',
    "Include the TOTAL row in categories with label 'TOTAL'. If the photo is not an MSI Review screen, set screen 'other' and problem 'not_msi'.",
  ].join("\n");
  return { system, prompt: "Read this MSI Review screen." };
}
