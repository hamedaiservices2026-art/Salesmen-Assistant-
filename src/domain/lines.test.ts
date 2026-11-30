import { describe, expect, it } from "vitest";
import { casesFromPacks, groupName, groupTotals, isLineCode, lineName, lineShapeError, missingStandardLines, sizeLabel } from "./lines";

describe("lineShapeError", () => {
  it("rejects a collection line that is not in value", () =>
    expect(lineShapeError({ unit: "cases", kind: "collection" })).toBe("collection_needs_value"));
  it("rejects a coverage line that is not in outlets", () =>
    expect(lineShapeError({ unit: "value", kind: "coverage" })).toBe("coverage_needs_outlets"));
  it("rejects outlets on a non-coverage line", () =>
    expect(lineShapeError({ unit: "outlets", kind: "sales" })).toBe("outlets_only_for_coverage"));
  it("accepts a coverage line in outlets", () =>
    expect(lineShapeError({ unit: "outlets", kind: "coverage" })).toBeNull());
  it("accepts ordinary lines", () => {
    expect(lineShapeError({ unit: "cases", kind: "sales" })).toBeNull();
    expect(lineShapeError({ unit: "value", kind: "collection" })).toBeNull();
  });
});

describe("isLineCode", () => {
  it("accepts lowercase codes", () => expect(isLineCode("can185")).toBe(true));
  it("rejects spaces and capitals", () => expect(isLineCode("Can 185")).toBe(false));
  it("limits the length to 32", () => {
    expect(isLineCode("a".repeat(32))).toBe(true);
    expect(isLineCode("a".repeat(33))).toBe(false);
  });
});

describe("lineName", () => {
  const l = { nameAr: "أ", nameEn: "A", nameUr: "" };
  it("falls back to Arabic when the Urdu name is empty", () => expect(lineName(l, "ur")).toBe("أ"));
  it("returns the English name", () => expect(lineName(l, "en")).toBe("A"));
  it("returns the Arabic name", () => expect(lineName(l, "ar")).toBe("أ"));
});

describe("groups and sizes", () => {
  const lines = [
    { lineId: "a", unit: "cases" as const, groupCode: "beverage" },
    { lineId: "b", unit: "cases" as const, groupCode: "beverage" },
    { lineId: "f", unit: "cases" as const, groupCode: "food" },
    { lineId: "x", unit: "value" as const, groupCode: "mixed" },
    { lineId: "y", unit: "cases" as const, groupCode: "mixed" },
    { lineId: "n", unit: "cases" as const, groupCode: null },
  ];
  it("sums each group's lines and targets, skipping mixed units and ungrouped lines", () => {
    expect(groupTotals(lines, new Map([["a", 40], ["b", 60], ["f", 15], ["n", 9]]), { a: 100, b: 200 })).toEqual([
      { groupCode: "beverage", unit: "cases", lineIds: ["a", "b"], total: 100, target: 300 },
      { groupCode: "food", unit: "cases", lineIds: ["f"], total: 15, target: 0 },
    ]);
  });
  it("converts packs to cases exactly and rounds half up", () => {
    expect(casesFromPacks(73 * 5 + 4, 5)).toEqual({ whole: 73, remainderPacks: 4, rounded: 74 });
    expect(casesFromPacks(12, 5)).toEqual({ whole: 2, remainderPacks: 2, rounded: 2 });
    expect(casesFromPacks(10, 4)).toEqual({ whole: 2, remainderPacks: 2, rounded: 3 });
    expect(casesFromPacks(10, 0)).toEqual({ whole: 2, remainderPacks: 0, rounded: 2 });
  });
  it("names known groups per locale and shows other codes as they are", () => {
    expect(groupName("beverage", "en")).toBe("Beverages");
    expect(groupName("food", "ar")).toBe("أغذية");
    expect(groupName("snacks", "ar")).toBe("snacks");
    expect(sizeLabel(250)).toBe("250 ml");
    expect(sizeLabel(null)).toBeNull();
  });
  it("lists the standard lines a company lacks", () => {
    expect(missingStandardLines([]).map((l) => l.code)).toEqual(["can185", "can250", "can320", "food"]);
    expect(
      missingStandardLines([
        { code: "k250", active: true, kind: "sales", groupCode: "beverage", sizeMl: 250 },
        { code: "can185", active: false, kind: "sales", groupCode: null, sizeMl: null },
        { code: "snacks", active: true, kind: "sales", groupCode: "food", sizeMl: null },
      ]).map((l) => l.code),
    ).toEqual(["can320"]);
  });
});
