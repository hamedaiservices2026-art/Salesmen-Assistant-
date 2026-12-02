// Several report photos of one day as one draft, and the rep's own choice of line for a row. Pure.
import type { CloseDraft, DraftKey } from "./draft";
import { lineFigures, mergeFooters, mergeRows, rowFields, rowFitsLine, type MatchLine, type MatchedRow } from "./report-rows";

const isLineField = (k: string) => k.startsWith("line:");

/** The draft's fields with the line fields replaced by the sums of its counted rows (when it has rows). */
export function withRowFields(draft: CloseDraft, lines: readonly MatchLine[]): CloseDraft {
  if (!draft.report) return draft;
  const fields: CloseDraft["fields"] = {};
  for (const [k, f] of Object.entries(draft.fields)) if (!isLineField(k)) fields[k as DraftKey] = f;
  Object.assign(fields, rowFields(lineFigures(draft.report.rows, lines)));
  return { ...draft, fields };
}

/**
 * The drafts of 1 to 6 photos (in the order taken) as one draft: rows merged (`mergeRows`: an
 * overlap kept once, a different reading flagged, never summed), the footer's first readable
 * totals, line fields from the merged rows; other fields from the first photo that has them (a
 * second photo with another value makes the field low); the first report date seen and a date
 * mismatch when any photo was dated another day; problems of all photos.
 */
export function combinePhotoDrafts(drafts: readonly CloseDraft[], lines: readonly MatchLine[]): CloseDraft | null {
  if (drafts.length === 0) return null;
  if (drafts.length === 1) return withRowFields(drafts[0]!, lines);
  const fields: CloseDraft["fields"] = {};
  for (const d of drafts) {
    for (const [k, f] of Object.entries(d.fields) as [DraftKey, NonNullable<CloseDraft["fields"][DraftKey]>][]) {
      const kept = fields[k];
      if (!kept) fields[k] = f;
      else if (kept.value !== f.value) fields[k] = { ...kept, low: true, confidence: Math.min(kept.confidence, f.confidence, 0.5) };
    }
  }
  const withReports = drafts.filter((d) => d.report);
  const mismatched = drafts.find((d) => d.dateMismatch);
  const first = drafts[0]!;
  const merged: CloseDraft = {
    source: "photo",
    date: first.date,
    fields,
    problems: drafts.flatMap((d) => d.problems).slice(0, 60),
    reportDate: mismatched?.reportDate ?? drafts.find((d) => d.reportDate !== null)?.reportDate ?? null,
    dateMismatch: mismatched !== undefined,
    ...(drafts.find((d) => d.collectionCheck) ? { collectionCheck: drafts.find((d) => d.collectionCheck)!.collectionCheck! } : {}),
    ...(withReports.length > 0
      ? {
          report: {
            rows: mergeRows(withReports.map((d) => d.report!.rows)),
            footer: mergeFooters(withReports.map((d) => d.report!.footer)),
            photos: Math.min(12, withReports.reduce((n, d) => n + d.report!.photos, 0)),
          },
        }
      : {}),
  };
  return withRowFields(merged, lines);
}

/** The rep puts row `index` on line `lineCode` (one of `lines`), or skips it (`null`); the line fields follow. */
export function assignRow(draft: CloseDraft, index: number, lineCode: string | null, lines: readonly MatchLine[]): CloseDraft {
  const report = draft.report;
  if (!report || !Number.isInteger(index) || index < 0 || index >= report.rows.length) return draft;
  const line = lineCode === null ? null : lines.find((l) => l.code === lineCode);
  if (line === undefined) return draft;
  // A Pack row only on a line sold in packs (or in money).
  if (line !== null && !rowFitsLine(report.rows[index]!, line)) return draft;
  const rows: MatchedRow[] = report.rows.map((r, i) => {
    if (i !== index) return r;
    const rest: MatchedRow = { ...r };
    delete rest.skipped;
    delete rest.packIssue;
    return lineCode === null ? { ...rest, lineCode: null, matchedBy: null, skipped: true } : { ...rest, lineCode, matchedBy: "rep" };
  });
  return withRowFields({ ...draft, report: { ...report, rows } }, lines);
}
