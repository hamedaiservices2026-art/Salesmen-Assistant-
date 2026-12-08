import { describe, expect, it } from "vitest";
import { parseStoredDraft } from "./draft-schema";
import { lineFigures, looksLikeFood, matchRows, readPhotoRows, reportWarnings, rowFields, type MatchLine } from "./report-rows";
import { derivedTotals } from "@/domain/lines";

// The SalesBuzz screen of 8 December: drinks by the carton and three foods in part cartons.
const PHOTO = {
  rows: [
    { name: "كينزا ليمون زيرو- مشروب غازي 250مل*30حبة", qty: "8", unit: "Carton", value: "294.40", confidence: 0.9 },
    { name: "كينزا كولا دايت - 320مل * 24حبة", qty: "8", unit: "Carton", value: "317.06", confidence: 0.9 },
    { name: "طحينة الجميل فاخرة 12 * 250 جرام صافي", qty: "0.25", unit: "Carton", value: "27.01", confidence: 0.9 },
    { name: "زيت زيتون الجميل قارورة تعبئة 20*175 ملي", qty: "0.5", unit: "Carton", value: "37.38", confidence: 0.9 },
    { name: "حلاوة طحينية الجميل بالفستق 12* 250جم ك", qty: "0.25", unit: "Carton", value: "29.05", confidence: 0.9 },
    { name: "كينزا ليمون زيرو - 320مل * 24 حبة", qty: "11", unit: "Carton", value: "433.01", confidence: 0.9 },
  ],
  footer: { totalQty: "28", totalValue: "1137.91" },
};

const L = (code: string, unit: "cases" | "value", groupCode: string | null, sizeMl: number | null, packs: number | null = null): MatchLine => ({ code, unit, kind: "sales", groupCode, sizeMl, packsPerCase: packs });
const LINES: MatchLine[] = [L("can185", "cases", "beverage", 185), L("can250", "cases", "beverage", 250, 5), L("can320", "cases", "beverage", 320), L("food", "value", "food", null)];

describe("the part-carton food rows of the SalesBuzz screen", () => {
  const read = readPhotoRows(PHOTO)!;
  const matched = matchRows(read.rows, LINES);

  it("keeps a part carton exactly and drops nothing", () => {
    expect(read.dropped).toBe(0);
    expect(read.rows.map((r) => r.qtyMilli)).toEqual([undefined, undefined, 250, 500, 250, undefined]);
  });

  it("sends the three foods to the food line, the olive oil too (its 175 مل is a volume, not a drink size)", () => {
    expect(matched.map((r) => r.lineCode)).toEqual(["can250", "can320", "food", "food", "food", "can320"]);
  });

  it("fills Food with the foods' total value in halalas and the sizes in cartons", () => {
    const figures = lineFigures(matched, LINES);
    const by = Object.fromEntries(figures.map((f) => [f.code, f.amount]));
    expect(by).toEqual({ can250: 8, can320: 19, food: 2701 + 3738 + 2905 });
    const fields = rowFields(figures);
    expect(fields["line:food"]?.value).toBe(9344);
  });

  it("the Kinza total is the sum of the three sizes (derived from the filled lines)", () => {
    const lines = [
      { lineId: "c185", groupCode: "beverage", sumOfGroup: null, kind: "sales" as const, unit: "cases" as const },
      { lineId: "c250", groupCode: "beverage", sumOfGroup: null, kind: "sales" as const, unit: "cases" as const },
      { lineId: "c320", groupCode: "beverage", sumOfGroup: null, kind: "sales" as const, unit: "cases" as const },
      { lineId: "kinza", groupCode: null, sumOfGroup: "beverage", kind: "sales" as const, unit: "cases" as const },
    ];
    expect(derivedTotals(lines, { c185: 0, c250: 97, c320: 63 })).toEqual({ kinza: 160 });
  });

  it("the footer quantity check counts the part cartons exactly", () => {
    const sumQty = read.rows.reduce((s, r) => s + (r.qtyMilli ?? r.qty * 1000), 0) / 1000;
    expect(sumQty).toBe(8 + 8 + 0.25 + 0.5 + 0.25 + 11);
    const w = reportWarnings({ rows: matched, footer: { totalQty: 2800, totalValue: null }, photos: 1 } as never, lineFigures(matched, LINES));
    expect(w.some((x) => x.kind === "qty_total")).toBe(false);
  });

  it("a part pack is not a quantity", () => {
    const r = readPhotoRows({ rows: [{ name: "كينزا 250مل", qty: "0.5", unit: "Pack", value: null, confidence: 0.9 }] })!;
    expect(r.dropped).toBe(1);
  });

  it("survives being stored in a draft", () => {
    const stored = JSON.parse(JSON.stringify({ rows: matched }));
    const rows = (stored.rows as typeof matched).map((r) => ({ ...r }));
    expect(rows[3]!.qtyMilli).toBe(500);
    expect(parseStoredDraft).toBeDefined();
  });
});

describe("looksLikeFood", () => {
  it("knows foods by weight or word, never the drinks", () => {
    for (const n of ["حلاوة طحينية الجميل بالفستق 12* 250جم ك", "طحينة الجميل فاخرة 12 * 250 جرام صافي", "زيت زيتون الجميل قارورة تعبئة 20*175 ملي"]) expect(looksLikeFood(n)).toBe(true);
    for (const n of ["كينزا كولا دايت - مشروب غازي 250مل*30حبة", "كينزا مياه غازية - 250مل *30حبة", "كينزا رمان - مشروب غازي - 320مل *24 حبة"]) expect(looksLikeFood(n)).toBe(false);
  });
});
