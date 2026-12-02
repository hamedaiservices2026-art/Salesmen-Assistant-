// A small anonymised "TDP by SKU" sheet in the exact layout of the real export (row 1 the period,
// managers and overall TDP%, row 2 the headers, row 3 the Grand Total, then outlet × SKU rows).
// Names, outlets and figures are synthetic. Used by tests; never real data.

const D = (iso: string) => new Date(`${iso}T00:00:00Z`);

export const SAMPLE_HEADER_ROW = [
  "Route #",
  "Outlet ID",
  "Outlet Name",
  "OutletName (Arabic)",
  "Customer Segment",
  "Customer Channel",
  "SKU Code",
  "SKU Description",
  "MSL Flag",
  "Compliance",
  null,
  "Volume",
  "Volume (MSL)",
  null,
  "% CSD Growth",
  "% Water Growth",
  "% LRB - Other Growth",
  "% LRB Growth",
] as const;

type R = [route: number, outlet: string, sku: string, desc: string, msl: "Yes" | "No", comp: string | null, vol: number | null, growth?: [number | null, number | null, number | null]];

const ROWS: R[] = [
  [900001, "10000000001", "101614", "PEPSI Zero MSPET 6x2.0L", "Yes", "Compliant", 5, [1.5, null, null]],
  [900001, "10000000001", "101380", "SHANI Regular CAN 6x330ml MP", "Yes", "Compliant", 2],
  [900001, "10000000001", "301030", "Pepsi Diet SSPET 24x400ml", "Yes", "Non-Compliant", null],
  [900001, "10000000001", "101110", "Pepsi Night Edition CAN 24x330ml", "No", null, 1],
  [900001, "10000000001", "801020", "Aquafina Still SSPET 30x330ml", "Yes", "Compliant", 450, [null, -0.15, null]],
  [900001, "10000000001", "806033", "Aquafina Still NRB 24x250ml", "Yes", "Non-Compliant", null],
  [900001, "10000000001", "621001", "MIRINDA PLUS Apple NRB 4x6x300ml Clus", "Yes", "Compliant", 3, [null, null, 0.5]],
  [900001, "10000000001", "305300", "Sting Energy Berry NRB MP6x300ml", "Yes", "Non-Compliant", null],
  [900001, "10000000001", "999001", "Unbranded Mystery Pack 1x1", "Yes", "Compliant", 1],
  [900002, "10000000002", "101614", "PEPSI Zero MSPET 6x2.0L", "Yes", "Non-Compliant", null],
  [900002, "10000000002", "801020", "Aquafina Still SSPET 30x330ml", "Yes", "Compliant", 30],
  [900002, "10000000002", "305300", "Sting Energy Berry NRB MP6x300ml", "Yes", "Non-Compliant", null],
];

/** The sheet as cells, row 1 first (exceljs-like values: Date objects for dates, numbers, strings, null). */
export function sampleTdpGrid(): unknown[][] {
  return [
    ["From", D("2026-08-01"), "To", D("2026-08-23"), "HOD Name", "Sample Head", "Manager Name", "Sample Manager", "Supervisor Name", "Sample Supervisor", "TDP %", 0.7, null, null, null, null, null, null],
    [...SAMPLE_HEADER_ROW],
    ["Grand Total", null, null, null, null, null, null, null, null, null, null, 492, 491, null, 1.5, -0.15, 0.5, 0.6],
    ...ROWS.map(([route, outlet, sku, desc, msl, comp, vol, g]) => [
      route,
      outlet,
      outlet.endsWith("1") ? "Sample Market 1" : "Sample Market 2",
      outlet.endsWith("1") ? "سوق تجريبي 1" : "سوق تجريبي 2",
      "Modern Trade",
      "Hypermarkets",
      sku,
      desc,
      msl,
      comp,
      null,
      vol,
      msl === "Yes" ? vol : null,
      null,
      g?.[0] ?? null,
      g?.[1] ?? null,
      g?.[2] ?? null,
      g ? (g[0] ?? g[2] ?? null) : null,
    ]),
  ];
}
