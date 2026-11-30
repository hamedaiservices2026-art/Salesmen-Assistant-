import { describe, expect, it } from "vitest";
import fixture from "./fixtures/salesbuzz-2026-11-30.json";
import {
  itemKey,
  lineFigures,
  matchRow,
  matchRows,
  mergeFooters,
  mergeRows,
  readHundredths,
  readMoney,
  readPhotoRows,
  readQty,
  reportWarnings,
  rowFields,
  sizeOfName,
  type MatchLine,
  type ReportRow,
} from "./report-rows";

const LINES: MatchLine[] = [
  { code: "can185", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 185, packsPerCase: null },
  { code: "can250", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 250, packsPerCase: 5 },
  { code: "can320", unit: "cases", kind: "sales", groupCode: "beverage", sizeMl: 320, packsPerCase: null },
  { code: "food", unit: "cases", kind: "sales", groupCode: "food", sizeMl: null, packsPerCase: null },
];
const row = (name: string, qty: number, unit: "carton" | "pack" = "carton", confidence = 0.95, value: number | null = null): ReportRow => ({ name, qty, unit, value, confidence });

describe("reading figures", () => {
  it("reads whole quantities, money and footer totals", () => {
    expect(readQty("10")).toBe(10);
    expect(readQty("10.00")).toBe(10);
    expect(readQty("١٢")).toBe(12);
    expect(readQty("2.5")).toBeNull();
    expect(readQty("-2")).toBeNull();
    expect(readMoney("3,928.70")).toBe(392870);
    expect(readMoney("0.00")).toBe(0);
    expect(readMoney(null)).toBeNull();
    expect(readHundredths("108.00")).toBe(10800);
    expect(readHundredths("108.5")).toBe(10850);
  });
  it("finds the package size in a row name", () => {
    expect(sizeOfName("كينزا ليمون زيرو- مشروب غازي 250مل*30حبة")).toBe(250);
    expect(sizeOfName("كينزا كولا دايت - 320مل * 24حبة")).toBe(320);
    expect(sizeOfName("كينزا دايت كولا-م غازي-250مل×6حبة -شرنك")).toBe(250);
    expect(sizeOfName("Kinza Cola 185 ml x 30")).toBe(185);
    expect(sizeOfName("مياه 1.5 لتر")).toBe(1500);
    expect(sizeOfName("بسكويت شاي 24 حبة")).toBeNull();
  });
  it("compares names without spaces, punctuation or letter variants", () => {
    expect(itemKey("كينزا كولا - مشروب غازي - 320مل × 24 حبة")).toBe(itemKey("كينزا كولا-مشروب غازي-320مل x 24حبه"));
  });
});

describe("matching rows to lines", () => {
  it("goes by size, by the food group for a name without size, else unmatched", () => {
    expect(matchRow(row("كينزا كولا 320مل", 1), LINES)).toEqual({ lineCode: "can320", matchedBy: "size" });
    expect(matchRow(row("بسكويت شاي", 1), LINES)).toEqual({ lineCode: "food", matchedBy: "group" });
    expect(matchRow(row("كينزا 330مل", 1), LINES)).toEqual({ lineCode: null, matchedBy: null });
    expect(matchRow(row("بسكويت", 1), LINES.filter((l) => l.code !== "food"))).toEqual({ lineCode: null, matchedBy: null });
  });
  it("lets an admin pattern win, the longest one, and a tie between lines match nothing", () => {
    const patterns = [
      { lineCode: "food", pattern: "مياه غازية" },
      { lineCode: "can185", pattern: "كينزا" },
    ];
    expect(matchRow(row("كينزا مياه غازية - 250مل *30حبة", 1), LINES, patterns)).toEqual({ lineCode: "food", matchedBy: "pattern" });
    expect(matchRow(row("x", 1), LINES, [{ lineCode: "can185", pattern: "x" }])).toEqual({ lineCode: "food", matchedBy: "group" }); // one-letter patterns are ignored
    expect(matchRow(row("ab", 1), LINES, [{ lineCode: "can185", pattern: "ab" }, { lineCode: "can250", pattern: "ab" }])).toEqual({ lineCode: null, matchedBy: null });
  });
  it("never matches two lines of the same size", () => {
    const twice = [...LINES, { ...LINES[1]!, code: "other250" }];
    expect(matchRow(row("كينزا 250مل", 1), twice).lineCode).toBeNull();
  });
});

describe("several photos", () => {
  it("keeps an overlapping row once and does not sum it", () => {
    const a = matchRows([row("كينزا كولا - 320مل × 24 حبة", 8, "carton", 0.9)], LINES);
    const b = matchRows([row("كينزا كولا-320مل x 24 حبة", 8, "carton", 0.95, 31971), row("كينزا ليمون 320مل", 4)], LINES);
    const merged = mergeRows([a, b]);
    expect(merged.map((r) => [r.qty, r.seen, r.value])).toEqual([
      [8, 2, 31971],
      [4, 1, null],
    ]);
  });
  it("flags the same item read with different quantities instead of summing", () => {
    const merged = mergeRows([matchRows([row("كينزا كولا 320مل", 8, "carton", 0.9)], LINES), matchRows([row("كينزا كولا 320مل", 6, "carton", 0.8)], LINES)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ qty: 8, conflict: [6], seen: 2 });
    expect(merged[0]!.confidence).toBeLessThan(0.8);
  });
  it("keeps a carton row and a pack row of the same item apart", () => {
    expect(mergeRows([matchRows([row("كينزا 250مل", 2), row("كينزا 250مل", 2, "pack")], LINES)])).toHaveLength(2);
  });
});

describe("line figures", () => {
  it("adds cartons and packs per line in packs, rounds half up and flags a remainder", () => {
    const rows = matchRows([row("A 250مل", 10), row("B 250مل", 2, "pack"), row("C 250مل", 2, "pack"), row("D 320مل", 3)], LINES);
    const figures = lineFigures(rows, LINES);
    expect(figures.find((f) => f.code === "can250")).toMatchObject({ packs: 54, cartons: 10, packRows: 4, amount: 11, remainderPacks: 4, low: true });
    expect(figures.find((f) => f.code === "can320")).toMatchObject({ cartons: 3, amount: 3, remainderPacks: 0, low: false, packsPerCase: null });
    const fields = rowFields(figures);
    expect(fields["line:can250"]).toMatchObject({ value: 11, low: true, seenAs: "10 Carton + 4 Pack" });
    expect(fields["line:can320"]).toMatchObject({ value: 3, low: false });
  });
  it("never converts a Pack row for a line not sold in packs (only 250 ml is): it is left for the rep", () => {
    const rows = matchRows([row("كينزا كولا 320مل × 6 شرنك", 2, "pack"), row("بسكويت", 3, "pack"), row("كينزا 320مل", 4)], LINES);
    expect(rows.map((r) => [r.lineCode, r.packIssue ?? false])).toEqual([
      [null, true],
      [null, true],
      ["can320", false],
    ]);
    expect(lineFigures(rows, LINES)).toEqual([expect.objectContaining({ code: "can320", amount: 4, packsPerCase: null, remainderPacks: 0, low: false })]);
    expect(reportWarnings({ rows, footer: { totalQty: null, totalValue: null }, photos: 1 })).toEqual([{ kind: "unmatched", count: 2 }]);
  });
  it("leaves out skipped and unmatched rows", () => {
    const rows = matchRows([row("A 250مل", 10), row("X 330مل", 5)], LINES);
    rows[0]!.skipped = true;
    expect(lineFigures(rows, LINES)).toEqual([]);
  });
  it("takes values for a value line", () => {
    const valueLines: MatchLine[] = [{ code: "food", unit: "value", kind: "sales", groupCode: "food", sizeMl: null, packsPerCase: null }];
    const figures = lineFigures(matchRows([row("بسكويت", 2, "carton", 0.95, 1250), row("شاي", 1, "carton", 0.95, 300)], valueLines), valueLines);
    expect(figures[0]).toMatchObject({ amount: 1550, low: false });
  });
});

describe("the owner's real report of 2026-11-30 (fixture of the expected reading)", () => {
  const photos = fixture.photos.map((p) => readPhotoRows(p)!);
  const merged = mergeRows(photos.map((p) => matchRows(p.rows, LINES)));
  const figures = lineFigures(merged, LINES);
  const footer = mergeFooters(photos.map((p) => p.footer));

  it("reads 19 rows, two of them packs, all matched by size", () => {
    expect(merged).toHaveLength(19);
    expect(merged.filter((r) => r.unit === "pack")).toHaveLength(2);
    expect(merged.every((r) => r.matchedBy === "size")).toBe(true);
  });
  it("gives 250 ml 73 cartons + 4 packs (74 cases, flagged) and 320 ml 31 cases", () => {
    expect(figures.find((f) => f.code === "can250")).toMatchObject({ cartons: 73, packRows: 4, packs: 369, amount: 74, remainderPacks: 4, low: true });
    expect(figures.find((f) => f.code === "can320")).toMatchObject({ cartons: 31, packRows: 0, amount: 31 });
    expect(figures.some((f) => f.code === "can185" || f.code === "food")).toBe(false);
  });
  it("agrees with the footer's total quantity 108.00 and skips the value check (a row's value was cut off)", () => {
    expect(footer).toEqual({ totalQty: 10800, totalValue: 392870 });
    const warnings = reportWarnings({ rows: merged, footer, photos: 2 }, figures);
    expect(warnings).toEqual([{ kind: "remainder", code: "can250", packs: 4, packsPerCase: 5 }]);
  });
  it("warns when the rows do not add up to the footer", () => {
    const short = merged.slice(1);
    expect(reportWarnings({ rows: short, footer, photos: 2 })).toContainEqual({ kind: "qty_total", footer: 10800, rows: 9800 });
  });
});
