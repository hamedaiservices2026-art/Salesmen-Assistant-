import { describe, expect, it } from "vitest";
import { MSI_PAGE_1, MSI_PAGE_2, MSI_NOT_A_REVIEW } from "./fixtures";
import { cleanCode, cleanCount, cleanDate, cleanReview, emptyReview, hasContent, mergeReviews, msiProblem, reviewWarnings } from "./review";

const page1 = () => cleanReview(MSI_PAGE_1)!;
const page2 = () => cleanReview(MSI_PAGE_2)!;

describe("cleanReview: the photo's reading", () => {
  it("reads page 1 of the photo", () => {
    const r = page1();
    expect(r.customerCode).toBe("178441078235");
    expect(r.categories.map((c) => [c.category, c.target, c.actual, c.shownH])).toEqual([
      ["csd", 78, 74, 9487],
      ["water", 7, 7, 10000],
      ["lrb", 32, 30, 9375],
    ]);
    expect(r.total).toEqual({ target: 117, actual: 111, shownH: 9487 });
    expect(r.items.map((i) => i.code)).toEqual(["109010", "109012", "402089", "830006"]);
    expect(r.items[0]).toEqual({ code: "109010", description: "CN SHAN REG 150X30 TRY", lastInvoiceDate: "2026-07-21", qty: 3 });
    expect(r.remainingCount).toBe(6);
    expect(r.unreadableItems).toBe(0);
  });

  it("never guesses: unreadable values are null, an unreadable code is counted, not kept", () => {
    const r = cleanReview({
      customerCode: "17844?078235",
      customerName: "  ",
      categories: [{ label: "CSD", target: "7?", actual: 74, tdp: "9?.87%" }],
      items: [
        { code: "1090?0", description: "CN SHAN", lastInvoiceDate: "2026-02-30", qty: "x" },
        { code: "109012", description: "CAN MIR", lastInvoiceDate: "2026 07 28", qty: "5" },
        { code: "109012", description: "dup", lastInvoiceDate: null, qty: "9" },
      ],
      remainingCount: "six",
    })!;
    expect(r.customerCode).toBeNull();
    expect(r.customerName).toBeNull();
    expect(r.categories[0]).toMatchObject({ category: "csd", target: null, actual: 74, shownH: null });
    expect(r.items).toEqual([{ code: "109012", description: "CAN MIR", lastInvoiceDate: "2026-07-28", qty: 5 }]);
    expect(r.unreadableItems).toBe(1);
    expect(r.remainingCount).toBeNull();
  });

  it("refuses what is not an object, ignores unknown fields and strips control and direction marks", () => {
    expect(cleanReview(null)).toBeNull();
    expect(cleanReview([1])).toBeNull();
    const r = cleanReview({ customerName: "A‮B\u0000C", evil: "x", items: "nope" })!;
    expect(r.customerName).toBe("A B C");
    expect(r.items).toEqual([]);
    expect(hasContent(r)).toBe(false);
    expect(hasContent(emptyReview())).toBe(false);
    expect(hasContent(page2())).toBe(true);
  });

  it("caps the item list", () => {
    const items = Array.from({ length: 500 }, (_, i) => ({ code: String(100000 + i) }));
    expect(cleanReview({ items })!.items).toHaveLength(200);
  });

  it("keeps a category row with an unknown label (shown to the rep, never counted as a category)", () => {
    const r = cleanReview({ categories: [{ label: "Snacks", target: 4, actual: 2 }] })!;
    expect(r.categories[0]).toMatchObject({ label: "Snacks", category: null });
  });

  it("problems", () => {
    expect(msiProblem(MSI_NOT_A_REVIEW)).toBe("not_msi");
    expect(msiProblem({ problem: "evil" })).toBeNull();
  });
});

describe("value cleaners", () => {
  it.each([
    ["109010", "109010"],
    [109010, "109010"],
    ["١٠٩٠١٠", "109010"],
    ["109 010", "109010"],
    ["10", null],
    ["ABC123", null],
  ])("code %s → %s", (v, c) => expect(cleanCode(v)).toBe(c));
  it.each([
    ["2026-07-21", "2026-07-21"],
    ["2026 07 21", "2026-07-21"],
    ["2026/7/1", "2026-07-01"],
    ["21/07/2026", "2026-07-21"],
    ["2026-13-01", null],
    ["yesterday", null],
  ])("date %s → %s", (v, d) => expect(cleanDate(v)).toBe(d));
  it("counts", () => {
    expect(cleanCount("٧٨")).toBe(78);
    expect(cleanCount(-1)).toBeNull();
    expect(cleanCount(1.5)).toBeNull();
    expect(cleanCount("1e3")).toBeNull();
  });
});

describe("mergeReviews: the list continues on another photo", () => {
  it("takes the header and table from page 1 and every item once, in order", () => {
    const m = mergeReviews([page1(), page2()]);
    expect(m.customerCode).toBe("178441078235");
    expect(m.categories).toHaveLength(3);
    expect(m.items.map((i) => i.code)).toEqual(["109010", "109012", "402089", "830006", "301030", "305300"]);
    expect(m.remainingCount).toBe(6);
    expect(m.customerMismatch).toBe(false);
  });
  it("in any photo order", () => {
    const m = mergeReviews([page2(), page1()]);
    expect(m.customerCode).toBe("178441078235");
    expect(m.items).toHaveLength(6);
  });
  it("flags two different customers", () => {
    const other = { ...page1(), customerCode: "999999999" };
    expect(mergeReviews([page1(), other]).customerMismatch).toBe(true);
  });
});

describe("reviewWarnings", () => {
  const msl = new Set(["109010", "109012", "402089", "830006", "301030", "305300"]);
  it("page 1 alone: the list continues (4 read of 6), nothing else", () => {
    expect(reviewWarnings(page1(), msl)).toEqual([{ kind: "list_cut", read: 4, remaining: 6 }]);
  });
  it("both pages: no warning", () => {
    expect(reviewWarnings(mergeReviews([page1(), page2()]), msl)).toEqual([]);
  });
  it("a printed percentage that does not match its counts, a total that does not add up, unknown and unreadable items", () => {
    const r = cleanReview({
      categories: [
        { label: "CSD", target: 78, actual: 71, tdp: "94.87%" },
        { label: "Water", target: 7 },
        { label: "TOTAL", target: 85, actual: 78 },
      ],
      items: [{ code: "555555" }, { code: "??" }],
    })!;
    const w = reviewWarnings(r, msl);
    expect(w).toContainEqual({ kind: "pct_mismatch", label: "CSD", shownH: 9487, computedH: 9103 });
    expect(w).toContainEqual({ kind: "missing_count", label: "Water" });
    expect(w).toContainEqual({ kind: "unknown_items", codes: ["555555"] });
    expect(w).toContainEqual({ kind: "unreadable_items", count: 1 });
  });
  it("total mismatch", () => {
    const r = cleanReview({ categories: [{ label: "CSD", target: 10, actual: 9 }, { label: "TOTAL", target: 11, actual: 9 }] })!;
    expect(reviewWarnings(r, msl)).toContainEqual({ kind: "total_mismatch" });
  });
  it("no categories, and no MSL list uploaded: no item is called unknown", () => {
    const r = cleanReview({ items: [{ code: "555555" }] })!;
    expect(reviewWarnings(r, new Set())).toEqual([{ kind: "no_categories" }]);
  });
});
