import { describe, expect, it } from "vitest";
import { casesFromPacks, derivedParts, derivedTotals, groupName, groupTotals, isLineCode, lineName, lineShapeError, missingStandardLines, sizeLabel } from "./lines";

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
      { groupCode: "beverage", unit: "cases", lineIds: ["a", "b"], total: 100, target: 300, targetSum: 300, targetSet: false },
      { groupCode: "food", unit: "cases", lineIds: ["f"], total: 15, target: 0, targetSum: 0, targetSet: false },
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

describe("derived total lines (the Kinza total = the sum of the beverage sizes)", () => {
  const lines = [
    { lineId: "kinza", unit: "cases" as const, kind: "sales" as const, groupCode: null, sumOfGroup: "beverage" },
    { lineId: "c185", unit: "cases" as const, kind: "sales" as const, groupCode: "beverage", sumOfGroup: null },
    { lineId: "c250", unit: "cases" as const, kind: "sales" as const, groupCode: "beverage", sumOfGroup: null },
    { lineId: "c320", unit: "cases" as const, kind: "sales" as const, groupCode: "beverage", sumOfGroup: null },
    { lineId: "food", unit: "cases" as const, kind: "sales" as const, groupCode: "food", sumOfGroup: null },
  ];

  it("names the size lines of a total line, and none for an ordinary line", () => {
    expect(derivedParts(lines[0]!, lines)).toEqual(["c185", "c250", "c320"]);
    expect(derivedParts(lines[1]!, lines)).toBeNull();
    expect(derivedParts(lines[4]!, lines)).toBeNull();
  });

  it("a total line whose group has no lines (or only lines in another unit) stays an ordinary input", () => {
    expect(derivedParts(lines[0]!, [lines[0]!, lines[4]!])).toBeNull();
    expect(derivedParts(lines[0]!, [lines[0]!, { ...lines[1]!, unit: "value" as const }])).toBeNull();
  });

  it("sums the sizes: 74 + 31 + blank = 105", () => {
    expect(derivedTotals(lines, { c250: 74, c320: 31 })).toEqual({ kinza: 105 });
    expect(derivedTotals(lines, new Map([["c185", 1]]))).toEqual({ kinza: 1 });
  });

  it("gives nothing when no size holds a figure", () => {
    expect(derivedTotals(lines, {})).toEqual({});
  });

  it("a total line is never counted inside a group subtotal", () => {
    const withGroup = [{ ...lines[0]!, groupCode: "beverage" }, ...lines.slice(1)];
    expect(groupTotals(withGroup, { kinza: 105, c250: 74, c320: 31 }).find((g) => g.groupCode === "beverage")?.total).toBe(105);
    expect(derivedParts(withGroup[0]!, withGroup)).toEqual(["c185", "c250", "c320"]);
  });
});
