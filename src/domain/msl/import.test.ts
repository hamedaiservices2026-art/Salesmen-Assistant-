import { describe, expect, it } from "vitest";
import { parseTdpGrid, skuCategories } from "./import";
import { sampleTdpGrid } from "./sample";

describe("parseTdpGrid: the TDP by SKU export", () => {
  it("reads the sample in the real layout (period, Grand Total skipped, categories)", () => {
    const r = parseTdpGrid(sampleTdpGrid());
    if (!r.ok) throw new Error("not ok");
    expect(r.errors).toEqual([]);
    expect(r.meta).toEqual({ from: "2026-08-01", to: "2026-08-23", fileTdpH: 7000 });
    expect(r.counts).toEqual({ rows: 12, outlets: 2, mslSkus: 8, mslRows: 11, compliant: 6 });
    const first = r.rows[0]!;
    expect(first).toMatchObject({ row: 4, route: "900001", outletId: "10000000001", outletName: "Sample Market 1", skuCode: "101614", msl: true, compliant: true, volume: 5, category: "csd", categorySource: "growth" });
    const notMsl = r.rows.find((x) => x.skuCode === "101110")!;
    expect(notMsl).toMatchObject({ msl: false, compliant: null });
    const sting = r.rows.find((x) => x.skuCode === "305300")!;
    expect(sting).toMatchObject({ description: "Sting Energy Berry NRB MP6x300ml", category: "lrb", categorySource: "description", compliant: false, volume: null });
    expect(r.rows.find((x) => x.skuCode === "999001")).toMatchObject({ category: null, categorySource: null });
  });

  it("finds the header wherever it is in the first rows, and accepts the header row first", () => {
    const g = sampleTdpGrid().slice(1);
    const r = parseTdpGrid(g);
    expect(r.ok && r.rows.length).toBe(12);
    expect(r.ok && r.meta.from).toBeNull();
  });

  it("refuses a sheet without the required columns, naming them", () => {
    expect(parseTdpGrid([["a", "b"], [1, 2]])).toEqual({ ok: false, error: "no_header", missing: ["outletId", "skuCode", "mslFlag", "compliance"] });
    const g = sampleTdpGrid();
    g[1] = g[1]!.map((v) => (v === "Compliance" ? "Other" : v));
    expect(parseTdpGrid(g)).toMatchObject({ ok: false, missing: ["compliance"] });
    expect(parseTdpGrid([])).toEqual({ ok: false, error: "empty" });
  });

  it("reports every bad row by row and column; good rows are still returned but the caller applies none", () => {
    const g = sampleTdpGrid();
    g[3]![8] = "Maybe"; // MSL flag, row 4
    g[4]![9] = null; // MSL Yes without compliance, row 5
    g[5]![9] = "Partly"; // row 6
    g[6]![11] = "lots"; // volume, row 7
    g[7]![1] = null; // outlet, row 8
    g.push([...g[8]!]); // duplicate of row 9 → row 16
    const r = parseTdpGrid(g);
    if (!r.ok) throw new Error("not ok");
    expect(r.errors).toEqual([
      { row: 4, column: "mslFlag", code: "bad_msl_flag" },
      { row: 5, column: "compliance", code: "missing_compliance" },
      { row: 6, column: "compliance", code: "bad_compliance" },
      { row: 7, column: "volume", code: "bad_volume" },
      { row: 8, column: "outletId", code: "missing_outlet" },
      { row: 16, column: "skuCode", code: "duplicate_row" },
    ]);
  });

  it("accepts numeric codes and Arabic-Indic digits, and a blank compliance on a non-MSL row", () => {
    const g = sampleTdpGrid();
    g[3]![6] = 101614;
    g[3]![1] = "١٠٠٠٠٠٠٠٠٠١";
    const r = parseTdpGrid(g);
    expect(r.ok && r.errors).toEqual([]);
    expect(r.ok && r.rows[0]!.outletId).toBe("10000000001");
  });

  it("a sheet of only headers is empty", () => {
    expect(parseTdpGrid(sampleTdpGrid().slice(0, 3))).toEqual({ ok: false, error: "empty" });
  });

  it("skuCategories: a growth column on any row of the SKU wins over the description", () => {
    const r = parseTdpGrid(sampleTdpGrid());
    if (!r.ok) throw new Error("not ok");
    const m = skuCategories(r.rows);
    expect(m.get("101614")).toEqual({ category: "csd", source: "growth" });
    expect(m.get("801020")).toEqual({ category: "water", source: "growth" });
    expect(m.get("301030")).toEqual({ category: "csd", source: "description" });
    expect(m.get("999001")).toEqual({ category: null, source: null });
  });
});
