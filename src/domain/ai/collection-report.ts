// The HHC "COLLECTION REPORT" printout: the day's collected money by type (CASH, POS, a bank or
// wire transfer) and a Total. The types fill the close's collected-by-type fields; the Total is
// only a cross-check (a mismatch makes the fields low, for the rep to check). The header's Balance,
// Credit Limit, POS Account and POS Serial are never collections or sales: a line of such a type
// is dropped. Nothing is summed into a field, converted or guessed. Pure.
import { z } from "zod";
import { LOW_CONFIDENCE, type CollectedKey, type DraftField } from "./draft";
import { readValue } from "./extraction";
import { normaliseArabic } from "./normalise";

const CollectionSchema = z
  .object({
    lines: z
      .array(z.object({ type: z.string().max(80), amount: z.union([z.string().max(40), z.number()]), confidence: z.number().optional() }).passthrough())
      .max(10)
      .optional(),
    total: z.union([z.string().max(40), z.number()]).nullable().optional(),
  })
  .passthrough();

const typeKey = (type: string) => normaliseArabic(type).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Which collected field a printed type is, or null (Balance, Credit Limit, an account number, anything unknown). */
export function collectionTypeKey(type: string): CollectedKey | null {
  const k = typeKey(type);
  if (k === "" || /balance|credit|limit|account|serial|رصيد|حد|ائتمان|مديونيه/.test(k)) return null;
  if (/transfer|wire|bank|تحويل|حواله|بنك/.test(k)) return "collectedTransfer";
  if (/pos|mada|card|visa|مدى|مدي|شبكه|بطاقه|نقاطالبيع/.test(k)) return "collectedPos";
  if (/cash|نقد|كاش|كاش/.test(k)) return "collectedCash";
  return null;
}

export type CollectionReading = {
  fields: Partial<Record<CollectedKey, DraftField>>;
  /** The printed Total against the sum of the types read (halalas); null when no Total was readable. */
  check: { stated: number; parts: number } | null;
  /** Lines left out: a type that is not a collection, an unreadable amount, or a type read twice. */
  dropped: number;
};

/** The collection part of a photo reply (`{ collection: { lines, total } }`), or null when it has none. */
export function readCollection(raw: unknown): CollectionReading | null {
  if (typeof raw !== "object" || raw === null) return null;
  const parsed = CollectionSchema.safeParse((raw as { collection?: unknown }).collection);
  if (!parsed.success || (parsed.data.lines ?? []).length === 0) return null;
  const fields: CollectionReading["fields"] = {};
  const twice = new Set<CollectedKey>();
  let dropped = 0;
  for (const l of parsed.data.lines ?? []) {
    const key = collectionTypeKey(l.type);
    const value = readValue(String(l.amount), "value");
    if (key === null || !value.ok) {
      dropped += 1;
      continue;
    }
    if (fields[key] !== undefined) {
      // The same type printed twice is not summed: the first stays, low, for the rep to check.
      twice.add(key);
      dropped += 1;
      continue;
    }
    const c = typeof l.confidence === "number" && Number.isFinite(l.confidence) ? Math.min(1, Math.max(0, l.confidence)) : 0;
    fields[key] = { value: value.value, confidence: c, low: c < LOW_CONFIDENCE, seenAs: String(l.amount).slice(0, 80) };
  }
  if (Object.keys(fields).length === 0) return null;
  for (const k of twice) fields[k] = { ...fields[k]!, low: true, confidence: Math.min(fields[k]!.confidence, LOW_CONFIDENCE - 0.01) };

  const total = parsed.data.total === null || parsed.data.total === undefined ? null : readValue(String(parsed.data.total), "value");
  const parts = Object.values(fields).reduce((s, f) => s + f!.value, 0);
  const check = total !== null && total.ok ? { stated: total.value, parts } : null;
  if (check !== null && check.stated !== check.parts) {
    for (const k of Object.keys(fields) as CollectedKey[]) fields[k] = { ...fields[k]!, low: true, confidence: Math.min(fields[k]!.confidence, LOW_CONFIDENCE - 0.01) };
  }
  return { fields, check, dropped };
}

/** The sum of the collected-by-type figures, or null when none was entered. */
export function collectedSum(v: { collectedCash?: number | null; collectedPos?: number | null; collectedTransfer?: number | null }): number | null {
  const parts = [v.collectedCash, v.collectedPos, v.collectedTransfer].filter((n): n is number => typeof n === "number");
  return parts.length === 0 ? null : parts.reduce((s, n) => s + n, 0);
}
