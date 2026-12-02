import { describe, expect, it } from "vitest";
import { categoryFromDescription, categoryFromGrowth, categoryFromLabel, resolveCategory } from "./category";
import { formatHundredths, neededFor, parsePercentText, parseRequiredPct, requiredCount, tdpHundredths } from "./tdp";

describe("tdpHundredths: the handheld's TDP%", () => {
  it.each([
    [74, 78, 9487],
    [7, 7, 10000],
    [30, 32, 9375],
    [111, 117, 9487],
    [106, 115, 9217],
    [0, 5, 0],
    [1, 3, 3333],
    [2, 3, 6667],
  ])("%i of %i = %i hundredths", (a, t, h) => expect(tdpHundredths(a, t)).toBe(h));

  it("matches the photo's printed figures exactly", () => {
    expect(formatHundredths(tdpHundredths(74, 78)!)).toBe("94.87%");
    expect(formatHundredths(tdpHundredths(7, 7)!)).toBe("100%");
    expect(formatHundredths(tdpHundredths(30, 32)!)).toBe("93.75%");
    expect(formatHundredths(tdpHundredths(111, 117)!)).toBe("94.87%");
  });
  it("rounds half up (1/8 = 12.5%, 1/16 = 6.25%, 1/1600 = 0.0625% → 0.06%, 1/2400 → 0.04%)", () => {
    expect(tdpHundredths(1, 8)).toBe(1250);
    expect(tdpHundredths(1, 1600)).toBe(6);
    expect(tdpHundredths(1, 2400)).toBe(4);
    expect(tdpHundredths(1, 1601)).toBe(6);
  });
  it("has no percentage for a target of 0 or a non-integer", () => {
    expect(tdpHundredths(0, 0)).toBeNull();
    expect(tdpHundredths(3, 0)).toBeNull();
    expect(tdpHundredths(1.5, 3)).toBeNull();
  });
});

describe("neededFor: ceil(required × target) − actual", () => {
  it("photo: CSD 74/78 at 95% → 75 required, 1 more", () => {
    expect(requiredCount(9500, 78)).toBe(75);
    expect(neededFor(9500, 78, 74)).toBe(1);
  });
  it("photo: LRB 30/32 at 95% → ceil(30.4) = 31, 1 more", () => {
    expect(requiredCount(9500, 32)).toBe(31);
    expect(neededFor(9500, 32, 30)).toBe(1);
  });
  it("photo: Water 7/7 already reached; TOTAL 111/117 → ceil(111.15) = 112, 1 more", () => {
    expect(neededFor(9500, 7, 7)).toBe(0);
    expect(neededFor(9500, 117, 111)).toBe(1);
  });
  it("an exact product does not round up (95% of 20 = 19)", () => {
    expect(requiredCount(9500, 20)).toBe(19);
    expect(neededFor(9500, 20, 18)).toBe(1);
  });
  it("is never negative and is 0 for a target of 0", () => {
    expect(neededFor(9500, 10, 12)).toBe(0);
    expect(neededFor(9500, 0, 0)).toBe(0);
    expect(neededFor(0, 10, 0)).toBe(0);
    expect(neededFor(10000, 10, 0)).toBe(10);
  });
  it("clamps the required percentage to 0..100", () => {
    expect(requiredCount(12000, 10)).toBe(10);
    expect(requiredCount(-5, 10)).toBe(0);
  });
});

describe("percent text", () => {
  it.each([
    ["94.87%", 9487],
    ["100%", 10000],
    ["93.75 %", 9375],
    ["٩٤٫٨٧٪", 9487],
    ["94,87%", 9487],
    ["95", 9500],
    ["92.5", 9250],
    ["٩٥", 9500],
    ["101", null],
    ["abc", null],
    ["9.999", null],
    [null, null],
  ])("%s → %s", (s, h) => expect(parsePercentText(s)).toBe(h));
  it("parseRequiredPct is the same rule", () => expect(parseRequiredPct("95")).toBe(9500));
  it("formats", () => {
    expect(formatHundredths(9500)).toBe("95%");
    expect(formatHundredths(9350)).toBe("93.5%");
    expect(formatHundredths(9305)).toBe("93.05%");
    expect(formatHundredths(-13)).toBe("-0.13%");
  });
});

describe("categories", () => {
  it.each([
    ["CSD", "csd"],
    ["Water", "water"],
    ["LRB - Others", "lrb"],
    ["LRB-Other", "lrb"],
    ["% LRB - Other Growth", "lrb"],
    ["% CSD Growth", "csd"],
    ["% LRB Growth", null],
    ["TOTAL", null],
  ])("label %s → %s", (l, c) => expect(categoryFromLabel(l)).toBe(c));
  it("growth: exactly one category column", () => {
    expect(categoryFromGrowth({ csd: 1.5, water: null, lrb: null })).toBe("csd");
    expect(categoryFromGrowth({ csd: null, water: -0.15, lrb: null })).toBe("water");
    expect(categoryFromGrowth({ csd: null, water: null, lrb: 0 })).toBe("lrb");
    expect(categoryFromGrowth({ csd: 1, water: 1, lrb: null })).toBeNull();
    expect(categoryFromGrowth({ csd: null, water: null, lrb: null })).toBeNull();
  });
  it.each([
    ["PEPSI Zero MSPET 6x2.0L", "csd"],
    ["MIRINDA Citrus CAN 24x325ml MP", "csd"],
    ["MIRINDA PLUS Apple NRB 4x6x300ml Clus", "lrb"],
    ["Aquafina Sparkling CAN 6x250ml", "water"],
    ["BRITVIC Ginger Ale CAN 6x300ml MP", "lrb"],
    ["Sting Energy Berry NRB MP6x300ml", "lrb"],
    ["Mountain Dew Zero Extra Fizz Can 6x325ml", "csd"],
    ["LIPTON ICE TEA Peach CAN 6x310ml MP", "lrb"],
    ["Unbranded Mystery Pack", null],
  ])("description %s → %s", (d, c) => expect(categoryFromDescription(d)).toBe(c));
  it("resolve: growth, then the admin's map, then the description", () => {
    expect(resolveCategory({ growth: "csd", map: "lrb", description: "water" })).toEqual({ category: "csd", source: "growth" });
    expect(resolveCategory({ growth: null, map: "lrb", description: "water" })).toEqual({ category: "lrb", source: "map" });
    expect(resolveCategory({ growth: null, map: null, description: "water" })).toEqual({ category: "water", source: "description" });
    expect(resolveCategory({ growth: null, map: null, description: null })).toEqual({ category: null, source: null });
  });
});
