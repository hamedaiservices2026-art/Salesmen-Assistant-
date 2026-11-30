import { describe, expect, it } from "vitest";
import type { CloseDraft } from "./draft";
import { assignRow, combinePhotoDrafts } from "./photo-merge";
import { matchRows, type MatchLine } from "./report-rows";

const LINES: MatchLine[] = [
  { code: "can250", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 250, packsPerCase: 5 },
  { code: "can320", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 320, packsPerCase: null },
];
const photo = (rows: { name: string; qty: number; unit?: "carton" | "pack" }[], over: Partial<CloseDraft> = {}): CloseDraft => ({
  source: "photo",
  date: "2026-11-30",
  fields: {},
  problems: [],
  reportDate: "2026-11-30",
  dateMismatch: false,
  report: { rows: matchRows(rows.map((r) => ({ name: r.name, qty: r.qty, unit: r.unit ?? "carton", value: null, confidence: 0.95 })), LINES), footer: { totalQty: 2000, totalValue: null }, photos: 1 },
  ...over,
});

describe("combinePhotoDrafts", () => {
  it("merges an overlap once, converts packs and sums per line", () => {
    const a = photo([{ name: "A 250مل", qty: 10 }, { name: "B 320مل", qty: 8 }]);
    const b = photo([{ name: "B 320مل", qty: 8 }, { name: "C 250مل", qty: 2, unit: "pack" }], { reportDate: null });
    const d = combinePhotoDrafts([a, b], LINES)!;
    expect(d.report!.rows).toHaveLength(3);
    expect(d.report!.photos).toBe(2);
    expect(d.fields["line:can320"]).toMatchObject({ value: 8 });
    expect(d.fields["line:can250"]).toMatchObject({ value: 10, low: true, seenAs: "10 Carton + 2 Pack" });
    expect(d.reportDate).toBe("2026-11-30");
  });
  it("keeps a mismatched date and flags a money field read differently", () => {
    const a = photo([], { fields: { cashSales: { value: 100, confidence: 0.9, low: false, seenAs: "1" } } });
    const b = photo([], { reportDate: "2026-11-29", dateMismatch: true, fields: { cashSales: { value: 200, confidence: 0.9, low: false, seenAs: "2" } } });
    const d = combinePhotoDrafts([a, b], LINES)!;
    expect(d).toMatchObject({ dateMismatch: true, reportDate: "2026-11-29" });
    expect(d.fields.cashSales).toMatchObject({ value: 100, low: true });
  });
});

describe("assignRow", () => {
  it("puts an unmatched row on the line the rep picks, or skips it", () => {
    const d = combinePhotoDrafts([photo([{ name: "X 330مل", qty: 4 }, { name: "A 250مل", qty: 1 }])], LINES)!;
    expect(d.report!.rows[0]!.lineCode).toBeNull();
    const put = assignRow(d, 0, "can320", LINES);
    expect(put.fields["line:can320"]).toMatchObject({ value: 4, low: true });
    const skipped = assignRow(put, 1, null, LINES);
    expect(skipped.fields["line:can250"]).toBeUndefined();
    expect(skipped.report!.rows[1]).toMatchObject({ skipped: true, lineCode: null });
    expect(assignRow(d, 0, "nope", LINES)).toBe(d);
  });
  it("refuses to put a Pack row on a line not sold in packs, and allows the 250 ml line", () => {
    const d = combinePhotoDrafts([photo([{ name: "كينزا 320مل شرنك", qty: 2, unit: "pack" }])], LINES)!;
    expect(d.report!.rows[0]).toMatchObject({ lineCode: null, packIssue: true });
    expect(assignRow(d, 0, "can320", LINES)).toBe(d);
    const put = assignRow(d, 0, "can250", LINES);
    expect(put.report!.rows[0]).toMatchObject({ lineCode: "can250", matchedBy: "rep" });
    expect(put.report!.rows[0]!.packIssue).toBeUndefined();
    expect(put.fields["line:can250"]).toMatchObject({ value: 0, low: true, seenAs: "0 Carton + 2 Pack" });
  });
});
