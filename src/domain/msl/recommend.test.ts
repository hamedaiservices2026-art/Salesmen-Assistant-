import { describe, expect, it } from "vitest";
import { MSI_ITEM_CATEGORIES, MSI_PAGE_1, MSI_PAGE_2 } from "./fixtures";
import { analyseReview, rankItems, recommendationLines, tdpAfter, type Catalog, type CatalogEntry } from "./recommend";
import { cleanReview, mergeReviews, type MsiReview } from "./review";

const catalog = (entries: Partial<CatalogEntry>[]): Catalog =>
  new Map(entries.map((e) => [e.code!, { code: e.code!, description: e.description ?? "", category: e.category ?? null, volume: e.volume ?? 0 }]));

const photoCatalog = catalog(Object.entries(MSI_ITEM_CATEGORIES).map(([code, category]) => ({ code, category, volume: code === "402089" ? 900 : 10 })));
const req95 = { defaultBp: 9500 };
const page1 = () => cleanReview(MSI_PAGE_1)!;
const both = () => mergeReviews([cleanReview(MSI_PAGE_1)!, cleanReview(MSI_PAGE_2)!]);

describe("analyseReview: the photo at 95%", () => {
  const a = analyseReview(page1(), photoCatalog, req95);
  it("CSD 74/78 → 94.87%, 75 required, 1 more", () => {
    expect(a.categories[0]).toMatchObject({ category: "csd", target: 78, actual: 74, pctH: 9487, requiredBp: 9500, requiredCount: 75, needed: 1, status: "need", available: 3, short: 0 });
  });
  it("Water 7/7 → 100%, already reached", () => {
    expect(a.categories[1]).toMatchObject({ category: "water", pctH: 10000, needed: 0, status: "reached" });
  });
  it("LRB 30/32 → 93.75%, ceil(30.4) = 31, 1 more", () => {
    expect(a.categories[2]).toMatchObject({ category: "lrb", pctH: 9375, requiredCount: 31, needed: 1, status: "need", available: 1 });
  });
  it("TOTAL 111/117 → 94.87%, 112 required, 1 more", () => {
    expect(a.total).toMatchObject({ target: 117, actual: 111, pctH: 9487, requiredCount: 112, needed: 1, status: "need", short: 0 });
  });
  it("sell first: LRB (bigger gap in points: 1.25 vs 0.13) then CSD, the most recently bought first", () => {
    const needed = a.picks.filter((p) => p.reason === "needed");
    expect(needed.map((p) => [p.code, p.category, p.qty])).toEqual([
      ["830006", "lrb", 1],
      ["109012", "csd", 5],
    ]);
    expect(a.picks.filter((p) => p.reason === "extra").map((p) => p.code)).toEqual(["109010", "402089"]);
  });
  it("says the visible list is cut (4 of 6) but enough to reach 95%", () => {
    expect(a.listCut).toEqual({ read: 4, remaining: 6 });
    expect(a.reachable).toBe(true);
    expect(a.unknownItems).toEqual([]);
  });
  it("recommendation lines", () => {
    expect(recommendationLines(a)).toEqual([
      { kind: "sell", category: "csd", label: "CSD", count: 1, requiredBp: 9500, codes: ["109012"] },
      { kind: "reached", category: "water", label: "Water" },
      { kind: "sell", category: "lrb", label: "LRB - Others", count: 1, requiredBp: 9500, codes: ["830006"] },
    ]);
  });
  it("TDP after selling the two needed items: 113/117 = 96.58%", () => {
    expect(tdpAfter(a, ["830006", "109012"])).toEqual({ target: 117, actual: 113, beforeH: 9487, afterH: 9658 });
    expect(tdpAfter(a, ["000000"])!.actual).toBe(111);
  });
});

describe("analyseReview: edge cases", () => {
  it("both pages: nothing cut", () => {
    const a = analyseReview(both(), photoCatalog, req95);
    expect(a.listCut).toBeNull();
    expect(a.picks).toHaveLength(6);
  });

  it("a higher requirement the visible list cannot reach names the category", () => {
    const a = analyseReview(page1(), photoCatalog, { defaultBp: 10000 });
    const lrb = a.categories.find((c) => c.category === "lrb")!;
    expect(lrb).toMatchObject({ needed: 2, available: 1, short: 1 });
    expect(a.reachable).toBe(false);
    expect(recommendationLines(a)).toContainEqual({ kind: "short", category: "lrb", label: "LRB - Others", short: 1 });
  });

  it("a per-category requirement overrides the company's", () => {
    const a = analyseReview(page1(), photoCatalog, { defaultBp: 9500, byCategory: { csd: 9000 } });
    expect(a.categories[0]).toMatchObject({ requiredBp: 9000, needed: 0, status: "reached" });
    expect(a.picks.filter((p) => p.reason === "needed").map((p) => p.code)).toEqual(["830006"]);
  });

  it("a target of 0 has no percentage and needs nothing", () => {
    const r = cleanReview({ categories: [{ label: "Water", target: 0, actual: 0 }] })!;
    const a = analyseReview(r, photoCatalog, req95);
    expect(a.categories[0]).toMatchObject({ status: "no_target", pctH: null, needed: 0 });
    expect(recommendationLines(a)).toEqual([{ kind: "no_target", category: "water", label: "Water" }]);
  });

  it("a category missing in the photo is not invented", () => {
    const r = cleanReview({ categories: [{ label: "CSD", target: 10, actual: 9 }] })!;
    expect(analyseReview(r, photoCatalog, req95).categories.map((c) => c.category)).toEqual(["csd"]);
  });

  it("items not on the MSL list are flagged, not counted or recommended", () => {
    const r: MsiReview = { ...page1(), items: [...page1().items, { code: "777777", description: "X", lastInvoiceDate: "2026-08-01", qty: 9 }] };
    const a = analyseReview(r, photoCatalog, req95);
    expect(a.unknownItems.map((i) => i.code)).toEqual(["777777"]);
    expect(a.picks.map((p) => p.code)).not.toContain("777777");
  });

  it("an item on the list without a category is reported for the admin, and can still fill the total", () => {
    const cat = catalog([{ code: "109010", category: null }]);
    const r = cleanReview({ categories: [{ label: "TOTAL", target: 10, actual: 9 }], items: [{ code: "109010" }] })!;
    const a = analyseReview(r, cat, req95);
    expect(a.uncategorised.map((i) => i.code)).toEqual(["109010"]);
    expect(a.picks).toEqual([expect.objectContaining({ code: "109010", reason: "needed", qty: 1, qtyFromHistory: false })]);
  });

  it("a total that needs more than the categories do (overrides) takes the best other items", () => {
    const a = analyseReview(page1(), photoCatalog, { defaultBp: 9800, byCategory: { csd: 9000, lrb: 9000, water: 9000 } });
    // TOTAL: ceil(0.98 × 117) = 115 → 4 more; categories need nothing at 90%.
    expect(a.total).toMatchObject({ needed: 4, short: 0 });
    expect(a.picks.filter((p) => p.reason === "needed")).toHaveLength(4);
  });

  it("the total cannot be reached from the visible list", () => {
    const a = analyseReview(page1(), photoCatalog, { defaultBp: 10000, byCategory: { csd: 0, lrb: 0 } });
    expect(a.total).toMatchObject({ needed: 6, short: 2 });
    expect(a.reachable).toBe(false);
  });

  it("no MSL list uploaded: nothing is checked, nothing is called unknown", () => {
    const a = analyseReview(page1(), new Map(), req95);
    expect(a.noCatalog).toBe(true);
    expect(a.unknownItems).toEqual([]);
    expect(a.categories[0]!.available).toBe(0);
    expect(a.categories[0]!.short).toBe(1);
  });

  it("a row with a missing count is 'unknown', never 0", () => {
    const r = cleanReview({ categories: [{ label: "CSD", target: 78 }] })!;
    expect(analyseReview(r, photoCatalog, req95).categories[0]).toMatchObject({ status: "unknown", needed: 0, pctH: null });
  });

  it("the total is summed from the categories when the TOTAL row is missing", () => {
    const r = { ...page1(), total: null };
    expect(analyseReview(r, photoCatalog, req95).total).toMatchObject({ target: 117, actual: 111 });
  });

  it("is deterministic", () => {
    expect(analyseReview(both(), photoCatalog, req95)).toEqual(analyseReview(both(), photoCatalog, req95));
  });
});

describe("rankItems", () => {
  it("bought before (recent first), then previous quantity, then company volume, then code", () => {
    const cat = catalog([
      { code: "1001", volume: 5 },
      { code: "1002", volume: 50 },
      { code: "1003", volume: 1 },
      { code: "1004", volume: 1 },
      { code: "1005", volume: 1 },
    ]);
    const items = [
      { code: "1001", description: "", lastInvoiceDate: null, qty: null },
      { code: "1002", description: "", lastInvoiceDate: null, qty: null },
      { code: "1003", description: "", lastInvoiceDate: "2026-07-01", qty: 1 },
      { code: "1004", description: "", lastInvoiceDate: "2026-07-20", qty: 1 },
      { code: "1005", description: "", lastInvoiceDate: "2026-07-20", qty: 4 },
    ];
    expect(rankItems(items, cat).map((i) => i.code)).toEqual(["1005", "1004", "1003", "1002", "1001"]);
  });
});
