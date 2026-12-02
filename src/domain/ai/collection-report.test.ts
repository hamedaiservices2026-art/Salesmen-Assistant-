import { describe, expect, it } from "vitest";
import fixture from "./fixtures/hhc-collection-2026-03-19.json";
import { collectedSum, collectionTypeKey, readCollection } from "./collection-report";
import { draftKeys } from "./draft";
import { parseStoredDraft } from "./draft-schema";
import { reconcile } from "@/domain/reconciliation";

describe("collection types", () => {
  it("names cash, POS and transfer as printed, in English or Arabic", () => {
    expect(collectionTypeKey("CASH (SAR)")).toBe("collectedCash");
    expect(collectionTypeKey("كاش")).toBe("collectedCash");
    expect(collectionTypeKey("POS (SAR)")).toBe("collectedPos");
    expect(collectionTypeKey("شبكة")).toBe("collectedPos");
    expect(collectionTypeKey("mada")).toBe("collectedPos");
    expect(collectionTypeKey("WIRE TRANSFER (SAR)")).toBe("collectedTransfer");
    expect(collectionTypeKey("تحويل بنكي")).toBe("collectedTransfer");
  });

  it("never takes Balance, Credit Limit or an account line as a collection", () => {
    expect(collectionTypeKey("Balance")).toBeNull();
    expect(collectionTypeKey("Credit Limit")).toBeNull();
    expect(collectionTypeKey("POS Account")).toBeNull();
    expect(collectionTypeKey("POS Serial")).toBeNull();
    expect(collectionTypeKey("Something else")).toBeNull();
  });
});

describe("the owner's HHC Collection Report of 2026-03-19 (fixture)", () => {
  it("reads cash and POS in halalas, and the Total agrees", () => {
    const r = readCollection(fixture.photo)!;
    expect(r.fields.collectedCash).toMatchObject({ value: 3_408_853, low: false, seenAs: "34088.53" });
    expect(r.fields.collectedPos).toMatchObject({ value: 627_514, low: false });
    expect(r.fields.collectedTransfer).toBeUndefined();
    expect(r.check).toEqual({ stated: 4_036_367, parts: 4_036_367 });
    expect(collectedSum({ collectedCash: 3_408_853, collectedPos: 627_514 })).toBe(4_036_367);
  });

  it("a Total that does not add up makes every type low (a warning, never a block)", () => {
    const wrong = { collection: { ...fixture.photo.collection, total: "40000.00" } };
    const r = readCollection(wrong)!;
    expect(r.check).toEqual({ stated: 4_000_000, parts: 4_036_367 });
    expect(r.fields.collectedCash?.low).toBe(true);
    expect(r.fields.collectedPos?.low).toBe(true);
  });

  it("drops a Balance line the model put among the collections, and does not sum a type read twice", () => {
    const r = readCollection({
      collection: {
        lines: [
          { type: "CASH (SAR)", amount: "100.00", confidence: 0.95 },
          { type: "Balance", amount: "955199.12", confidence: 0.95 },
          { type: "CASH", amount: "50.00", confidence: 0.95 },
          { type: "TRANSFER (SAR)", amount: "20.00", confidence: 0.95 },
        ],
        total: null,
      },
    })!;
    expect(r.fields.collectedCash).toMatchObject({ value: 10_000, low: true });
    expect(r.fields.collectedTransfer?.value).toBe(2_000);
    expect(r.dropped).toBe(2);
    expect(r.check).toBeNull();
  });

  it("has no reading without collection lines", () => {
    expect(readCollection({})).toBeNull();
    expect(readCollection({ collection: { lines: [{ type: "Balance", amount: "1" }] } })).toBeNull();
  });

  it("is a draft the browser keeps, and the collected keys are draft keys", () => {
    const keys = draftKeys([]).map((k) => k.key);
    expect(keys).toEqual(expect.arrayContaining(["collectedCash", "collectedPos", "collectedTransfer"]));
    const r = readCollection(fixture.photo)!;
    const draft = { source: "photo", date: "2026-03-19", fields: r.fields, problems: [], reportDate: "2026-03-19", dateMismatch: false, collectionCheck: r.check };
    expect(parseStoredDraft(draft)).not.toBeNull();
  });
});

describe("cash to hand over with collections by type", () => {
  it("leaves card and transfer collections out of the cash", () => {
    const base = { cashSales: 100_000, collections: 4_036_367, expenses: 5_000, loaded: 0, sold: 0, returned: 0 };
    expect(reconcile(base).cashToHandOver).toBe(100_000 + 4_036_367 - 5_000);
    expect(reconcile({ ...base, collectedPos: 627_514, collectedTransfer: 0 }).cashToHandOver).toBe(100_000 + 3_408_853 - 5_000);
  });
});
