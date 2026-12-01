// Report item names the photo reader could not place (plan 4 D3). When a rep confirms a close read
// from a report photo, the names of the rows the matcher left unmatched (whether the rep then put
// them on a line or skipped them) are counted for the admin's mapping screen. Names only: never a
// quantity, a value or who sold it. Pure.
import { cleanLabelLenient } from "./aliases";
import { itemKey, type DraftReport } from "./report-rows";

/** At most this many names are taken from one close. */
export const UNMATCHED_PER_CLOSE = 40;
/** A name is kept to this many characters (the admin's label limit). */
export const UNMATCHED_NAME_MAX = 60;

/** The key one name is counted under: the matcher's own item key (spacing and punctuation ignored). */
export function unmatchedKey(name: string): string {
  return itemKey(name);
}

/** A posted or read name, made safe to store and show; null when nothing readable is left. */
export function cleanUnmatchedName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const cleaned = cleanLabelLenient(name.slice(0, 400));
  if (cleaned === null) return null;
  const capped = Array.from(cleaned).slice(0, UNMATCHED_NAME_MAX).join("").trim();
  return capped !== "" && unmatchedKey(capped).length >= 2 ? capped : null;
}

/** The names of the rows the matcher did not place (unmatched, skipped, or placed by the rep), each once. */
export function unmatchedNames(report: DraftReport | undefined | null): string[] {
  if (!report) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of report.rows) {
    if (out.length >= UNMATCHED_PER_CLOSE) break;
    if (r.matchedBy !== null && r.matchedBy !== "rep") continue;
    const name = cleanUnmatchedName(r.name);
    if (name === null) continue;
    const key = unmatchedKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** The names a close form posted (hidden `unmatched` inputs): cleaned, each once, at most `UNMATCHED_PER_CLOSE`. */
export function postedUnmatched(values: readonly unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values.slice(0, UNMATCHED_PER_CLOSE * 2)) {
    if (out.length >= UNMATCHED_PER_CLOSE) break;
    const name = cleanUnmatchedName(v);
    if (name === null) continue;
    const key = unmatchedKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}
