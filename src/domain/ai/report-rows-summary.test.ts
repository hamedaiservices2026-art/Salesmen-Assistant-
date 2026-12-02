import { describe, expect, it } from "vitest";
import fixture from "./fixtures/hhc-sales-summary-2026-07-01.json";
import { parseStoredDraft } from "./draft-schema";
import { combinePhotoDrafts } from "./photo-merge";
import {
  casesOfMilli,
  lineFigures,
  matchRow,
  matchRows,
  mergeFooters,
  mergeRows,
  milliText,
  readMilli,
  readPhotoRows,
  reportWarnings,
  rowFields,
  sizeOfPackage,
  type MatchLine,
  type ReportRow,
} from "./report-rows";
import { DEMO_LINES, demoAliases, demoRowPatterns } from "@/domain/demo/pepsi";
import { vocabulary } from "./aliases";
import { parseSizedSpeech } from "./sized-speech";
import { parseSpokenClose } from "./transcript";

const LINES: MatchLine[] = DEMO_LINES.map((l) => ({ code: l.code, unit: "cases", kind: "sales", groupCode: l.groupCode, sizeMl: l.sizeMl, packsPerCase: null }));
const PATTERNS = demoRowPatterns();

function readAll() {
  return fixture.photos.map((p) => {
    const r = readPhotoRows(p);
    if (!r) throw new Error("unreadable fixture");
    return { ...r, rows: matchRows(r.rows, LINES, PATTERNS) };
  });
}

describe("Sales Summary figures", () => {
  it("reads converted cases exactly in thousandths, and prints them back", () => {
    expect(readMilli("42.6667")).toBe(42667);
    expect(readMilli("43.8")).toBe(43800);
    expect(readMilli("8")).toBe(8000);
    expect(readMilli("0.6")).toBe(600);
    expect(readMilli("٤٢٫٦٦٦٧")).toBe(42667);
    expect(readMilli("1.0005")).toBe(1001);
    expect(readMilli("-3")).toBeNull();
    expect(readMilli("1,234")).toBeNull();
    expect(readMilli("abc")).toBeNull();
    expect(milliText(42667)).toBe("42.667");
    expect(milliText(7250)).toBe("7.25");
    expect(milliText(8000)).toBe("8");
    expect(casesOfMilli(42667)).toBe(43);
    expect(casesOfMilli(7250)).toBe(7);
    expect(casesOfMilli(1500)).toBe(2);
  });

  it("finds the package size in a package code", () => {
    expect(sizeOfPackage("CSD_CAN240")).toBe(240);
    expect(sizeOfPackage("LRB - Other_NRB300")).toBe(300);
    expect(sizeOfPackage("Water_PET1500")).toBe(1500);
    expect(sizeOfPackage("CSD_MSPET2250")).toBe(2250);
    expect(sizeOfPackage("LRB - Other_SSPET4")).toBeNull();
  });

  it("treats a TOTAL row among the rows as a cross-check, never a sale", () => {
    const r = readPhotoRows(fixture.photos[2])!;
    expect(r.rows.map((x) => x.name)).not.toContain("Water");
    expect(r.footer.categoryTotals).toEqual([{ category: "Water", milli: 196520 }]);
    expect(r.footer.grandTotal).toBe(920170);
  });
});

describe("matching Sales Summary rows", () => {
  const row = (category: string, name: string, milli: number): ReportRow => ({ name, category, milli, qty: casesOfMilli(milli), unit: "carton", value: null, confidence: 0.95 });

  it("goes by the admin pattern on the package code", () => {
    expect(matchRow(row("CSD", "CSD_CAN240", 43800), LINES, PATTERNS)).toEqual({ lineCode: "csd_can240", matchedBy: "pattern" });
    expect(matchRow(row("LRB - Other", "LRB - Other_CAN240", 9250), LINES, PATTERNS)).toEqual({ lineCode: "lrb_can240", matchedBy: "pattern" });
  });

  it("without a pattern, goes by size inside the category's group only, else unmatched", () => {
    expect(matchRow(row("CSD", "CSD_CAN240", 43800), LINES, [])).toEqual({ lineCode: "csd_can240", matchedBy: "size" });
    expect(matchRow(row("LRB - Other", "Other_CAN240", 9250), LINES, [])).toEqual({ lineCode: "lrb_can240", matchedBy: "size" });
    // 240 ml exists in two groups: with no category it is not guessed.
    expect(matchRow(row("", "CAN240", 1000), LINES, [])).toEqual({ lineCode: null, matchedBy: null });
    // An unknown package is unmatched (no food fallback for a summary row).
    expect(matchRow(row("Juice", "Juice_TETRA", 1000), [...LINES, { code: "food", unit: "cases", kind: "sales", groupCode: "food", sizeMl: null, packsPerCase: null }], [])).toEqual({ lineCode: null, matchedBy: null });
  });

  it("never lets a shorter code match a longer one (PET200 is not PET2000)", () => {
    const lines: MatchLine[] = [{ code: "pet200", unit: "cases", kind: "sales", groupCode: "csd", sizeMl: null, packsPerCase: null }];
    expect(matchRow(row("CSD", "CSD_PET2000", 1000), lines, [{ lineCode: "pet200", pattern: "CSD_PET200" }])).toEqual({ lineCode: null, matchedBy: null });
  });
});

describe("voice per package line (the demo company's lines)", () => {
  const vocab = vocabulary(
    DEMO_LINES.map((l) => ({ lineId: l.code, code: l.code, unit: "cases" as const, kind: "sales" as const, nameAr: l.nameAr, nameEn: l.nameEn, nameUr: l.nameUr, sizeMl: l.sizeMl, groupCode: l.groupCode })),
    demoAliases(),
  );
  it("reads a package by its name, and the collected types", () => {
    const got = parseSpokenClose("غازي علب 330 مل 120، مياه 500 مل 60، شبكة 500", vocab);
    const fields = Object.fromEntries(got.fields.map((f) => [f.key, f.value]));
    expect(fields["line:csd_can330"]).toBe("120");
    expect(fields["line:water_sspet500"]).toBe("60");
    expect(fields.collectedPos).toBe("500");
  });
  it("never guesses a size two categories share (330 ml is CSD and Water)", () => {
    const sized = parseSizedSpeech("مقاس 330 40", LINES);
    expect(sized.fields).toEqual([]);
  });
});

describe("the owner's HHC Sales Summary of 2026-07-01 (fixture, three overlapping photos)", () => {
  const photos = readAll();
  const merged = mergeRows(photos.map((p) => p.rows));
  const footer = mergeFooters(photos.map((p) => p.footer));
  const figures = lineFigures(merged, LINES);
  const byCode = new Map(figures.map((f) => [f.code, f]));

  it("keeps each overlapping (category, package) once: 19 rows, all matched by pattern", () => {
    expect(merged).toHaveLength(19);
    expect(merged.every((r) => r.matchedBy === "pattern")).toBe(true);
    expect(merged.filter((r) => (r.seen ?? 1) > 1).map((r) => r.name)).toEqual([
      "LRB - Other_CAN185",
      "LRB - Other_CAN240",
      "LRB - Other_CAN250",
      "Water_SSPET200",
      "Water_CAN250",
    ]);
  });

  it("keeps exact thousandths per line and rounds only the line's figure", () => {
    expect(byCode.get("water_sspet330")).toMatchObject({ milli: 42667, amount: 43 });
    expect(byCode.get("csd_can330")).toMatchObject({ milli: 241250, amount: 241 });
    expect(byCode.get("csd_nrb250")).toMatchObject({ milli: 8000, amount: 8 });
    expect(byCode.get("lrb_nrb300")).toMatchObject({ milli: 7250, amount: 7 });
    const fields = rowFields(figures);
    expect(fields["line:water_sspet330"]?.seenAs).toBe("42.667 cases → 43");
    expect(fields["line:csd_nrb250"]?.seenAs).toBe("8 cases");
  });

  it("agrees with every category TOTAL and the grand total (only a rounding warning)", () => {
    expect(footer.categoryTotals).toEqual([
      { category: "CSD", milli: 693050 },
      { category: "LRB - Other", milli: 30600 },
      { category: "Water", milli: 196520 },
    ]);
    const warnings = reportWarnings({ rows: merged, footer, photos: 3 }, figures);
    expect(warnings.map((w) => w.kind)).toEqual(["rounded"]);
  });

  it("warns when a TOTAL row or the grand total does not add up", () => {
    const wrong = { ...footer, categoryTotals: footer.categoryTotals!.map((t) => (t.category === "CSD" ? { ...t, milli: 700000 } : t)), grandTotal: 930000 };
    const warnings = reportWarnings({ rows: merged, footer: wrong, photos: 3 }, figures);
    expect(warnings).toContainEqual({ kind: "category_total", category: "CSD", footer: 700000, rows: 693050 });
    expect(warnings).toContainEqual({ kind: "grand_total", footer: 930000, rows: 920167 });
  });

  it("flags the same package read with a different figure in two photos instead of summing", () => {
    const second = photos[1]!.rows.map((r) => (r.name === "LRB - Other_CAN240" ? { ...r, milli: 9500, qty: 10 } : r));
    const rows = mergeRows([photos[0]!.rows, second]);
    const r = rows.find((x) => x.name === "LRB - Other_CAN240")!;
    expect(r.milli).toBe(9250);
    expect(r.conflict).toEqual([9500]);
    expect(r.confidence).toBeLessThanOrEqual(0.5);
  });

  it("goes through the multi-photo draft and survives the browser's draft check", () => {
    const drafts = photos.map((p, i) => ({
      source: "photo" as const,
      date: "2026-07-01",
      fields: {},
      problems: [],
      reportDate: i === 0 ? "2026-07-01" : null,
      dateMismatch: false,
      report: { rows: p.rows, footer: p.footer, photos: 1 },
    }));
    const draft = combinePhotoDrafts(drafts, LINES)!;
    expect(draft.fields["line:csd_can240"]?.value).toBe(44);
    expect(Object.keys(draft.fields)).toHaveLength(19);
    expect(parseStoredDraft(draft)).not.toBeNull();
  });
});
