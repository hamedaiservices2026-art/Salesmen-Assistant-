// The "Demo – Pepsi" sample company (an FMCG distributor in the Eastern Province): its lines (one per
// package code of the HHC "SALES SUMMARY" printout), the admin's item-name patterns for those codes,
// its people, its December 2026 targets and EXAMPLE commission scheme, and the daily figures its
// sample closes are made of. Pure: `src/server/admin/demo-company.ts` writes it through the same
// domain functions an admin's screens use. Every name and figure here is synthetic.
import type { Component } from "@/domain/commission/types";
import { groupRef } from "@/domain/commission/groups";
import type { ISODate } from "@/domain/calendar";

/** A fixed id, so the demo is found again by id (never by name) and cannot collide with a real company's UUID. */
export const DEMO_COMPANY_ID = "demo-pepsi";
export const DEMO_COMPANY_NAME = "Demo – Pepsi";
export const DEMO_PERIOD = { year: 2026, month: 12 } as const;
export const DEMO_TIME_ZONE = "Asia/Riyadh";

export type DemoLine = {
  code: string;
  nameAr: string;
  nameEn: string;
  nameUr: string;
  groupCode: "csd" | "lrb" | "water";
  sizeMl: number | null;
  /** The package code(s) the printout uses for it: the admin's patterns. */
  patterns: string[];
  /** The figure on the owner's printout of 2026-07-01, in thousandths of a case: a typical day. */
  dayMilli: number;
  /** The company runs an incentive on this package (red-boxed on the printout). */
  incentive?: boolean;
};

const line = (
  code: string,
  groupCode: DemoLine["groupCode"],
  sizeMl: number | null,
  ar: string,
  en: string,
  ur: string,
  patterns: string[],
  dayMilli: number,
  incentive = false,
): DemoLine => ({ code, groupCode, sizeMl, nameAr: ar, nameEn: en, nameUr: ur, patterns, dayMilli, ...(incentive ? { incentive } : {}) });

export const DEMO_LINES: DemoLine[] = [
  line("csd_can240", "csd", 240, "غازي علب 240 مل", "CSD can 240 ml", "سی ایس ڈی کین 240 ملی لیٹر", ["CSD_CAN240"], 43_800),
  line("csd_nrb250", "csd", 250, "غازي زجاج 250 مل", "CSD NRB 250 ml", "سی ایس ڈی بوتل 250 ملی لیٹر", ["CSD_NRB250"], 8_000, true),
  line("csd_can320", "csd", 320, "غازي علب 320 مل", "CSD can 320 ml", "سی ایس ڈی کین 320 ملی لیٹر", ["CSD_CAN320"], 71_000),
  line("csd_can330", "csd", 330, "غازي علب 330 مل", "CSD can 330 ml", "سی ایس ڈی کین 330 ملی لیٹر", ["CSD_CAN330"], 241_250),
  line("csd_sspet400", "csd", 400, "غازي بلاستيك 400 مل", "CSD PET 400 ml", "سی ایس ڈی پیٹ 400 ملی لیٹر", ["CSD_SSPET400"], 7_000),
  line("csd_pet1000", "csd", 1000, "غازي بلاستيك 1 لتر", "CSD PET 1 L", "سی ایس ڈی پیٹ 1 لیٹر", ["CSD_PET1000"], 208_000),
  line("csd_pet2000", "csd", 2000, "غازي بلاستيك 2 لتر", "CSD PET 2 L", "سی ایس ڈی پیٹ 2 لیٹر", ["CSD_PET2000"], 89_000),
  line("csd_mspet2250", "csd", 2250, "غازي بلاستيك 2.25 لتر", "CSD PET 2.25 L", "سی ایس ڈی پیٹ 2.25 لیٹر", ["CSD_MSPET2250"], 25_000),
  line("lrb_can185", "lrb", 185, "مشروبات أخرى علب 185 مل", "LRB other can 185 ml", "دیگر مشروبات کین 185 ملی لیٹر", ["Other_CAN185"], 1_000),
  line("lrb_can240", "lrb", 240, "مشروبات أخرى علب 240 مل", "LRB other can 240 ml", "دیگر مشروبات کین 240 ملی لیٹر", ["Other_CAN240"], 9_250),
  line("lrb_can250", "lrb", 250, "مشروبات أخرى علب 250 مل", "LRB other can 250 ml", "دیگر مشروبات کین 250 ملی لیٹر", ["Other_CAN250"], 600),
  line("lrb_nrb300", "lrb", 300, "مشروبات أخرى زجاج 300 مل", "LRB other NRB 300 ml", "دیگر مشروبات بوتل 300 ملی لیٹر", ["Other_NRB300"], 7_250, true),
  line("lrb_can320", "lrb", 320, "مشروبات أخرى علب 320 مل", "LRB other can 320 ml", "دیگر مشروبات کین 320 ملی لیٹر", ["Other_CAN320"], 11_000),
  line("lrb_sspet400", "lrb", 400, "مشروبات أخرى بلاستيك 400 مل", "LRB other PET 400 ml", "دیگر مشروبات پیٹ 400 ملی لیٹر", ["Other_SSPET4", "Other_SSPET400"], 1_500),
  line("water_sspet200", "water", 200, "مياه 200 مل", "Water PET 200 ml", "پانی 200 ملی لیٹر", ["Water_SSPET200"], 31_250),
  line("water_can250", "water", 250, "مياه علب 250 مل", "Water can 250 ml", "پانی کین 250 ملی لیٹر", ["Water_CAN250"], 1_600),
  line("water_sspet330", "water", 330, "مياه 330 مل", "Water PET 330 ml", "پانی 330 ملی لیٹر", ["Water_SSPET330"], 42_667),
  line("water_sspet500", "water", 500, "مياه 500 مل", "Water PET 500 ml", "پانی 500 ملی لیٹر", ["Water_SSPET500"], 62_000),
  line("water_pet1500", "water", 1500, "مياه 1.5 لتر", "Water PET 1.5 L", "پانی 1.5 لیٹر", ["Water_PET1500"], 59_000),
];

/** The admin's patterns for the package codes, as the matcher takes them. */
export function demoRowPatterns(): { lineCode: string; pattern: string }[] {
  return DEMO_LINES.flatMap((l) => l.patterns.map((pattern) => ({ lineCode: l.code, pattern })));
}

/** The same patterns as the mapping screen stores them (`line:<code>` → labels). */
export function demoAliases(): Record<string, string[]> {
  return Object.fromEntries(DEMO_LINES.map((l) => [`line:${l.code}`, [...l.patterns]]));
}

export type DemoRep = {
  login: string;
  name: string;
  /** Monthly target relative to the base (a bigger route carries a bigger target). */
  targetFactor: number;
  /** How the rep sells against his target: 1.12 = 112 %. */
  level: number;
};

export const DEMO_ADMIN = { login: "admin@demo-pepsi.example", name: "مدير الشركة التجريبية" };
export const DEMO_SUPERVISOR = { login: "dp.supervisor", name: "خالد العنزي (مشرف الدمام)" };
export const DEMO_REPS: DemoRep[] = [
  { login: "dp.rep1", name: "فهد القحطاني (الدمام 1)", targetFactor: 1, level: 1.13 },
  { login: "dp.rep2", name: "سعود الدوسري (الدمام 2)", targetFactor: 0.95, level: 1.02 },
  { login: "dp.rep3", name: "ماجد الشهري (الخبر)", targetFactor: 1.05, level: 0.85 },
  { login: "dp.rep4", name: "عبدالله الغامدي (القطيف)", targetFactor: 0.9, level: 0.6 },
];

/** Selling days of December 2026 (Saturday to Thursday): what a typical day is multiplied by for the month. */
export const DEMO_MONTH_SELLING_DAYS = 27;

/** A rep's December target for a line, in whole cases: the typical day × selling days × his factor (at least 1). */
export function demoTarget(rep: DemoRep, l: DemoLine): number {
  return Math.max(1, Math.round((l.dayMilli * DEMO_MONTH_SELLING_DAYS * rep.targetFactor) / 1000));
}

/** A deterministic factor in 0.97..1.03 for (rep, day, line), so a re-run gives the same days. */
function noise(a: number, b: number, c: number): number {
  let h = (a * 73856093) ^ (b * 19349663) ^ (c * 83492791);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  h ^= h >>> 15;
  return 0.97 + ((h >>> 0) % 61) / 1000;
}

/** One sample day of a rep, in whole cases per line: his daily share of the target × his level × noise. */
export function demoDay(repIndex: number, dayIndex: number): Record<string, number> {
  const rep = DEMO_REPS[repIndex]!;
  const out: Record<string, number> = {};
  DEMO_LINES.forEach((l, i) => {
    const daily = demoTarget(rep, l) / DEMO_MONTH_SELLING_DAYS;
    out[l.code] = Math.max(0, Math.round(daily * rep.level * noise(repIndex + 1, dayIndex + 1, i + 1)));
  });
  return out;
}

/**
 * The day's money of a sample close, in halalas, collected by type: about 45 SAR a case, three
 * quarters cash, the rest by card (POS), and now and then a bank transfer from a key account.
 */
export function demoMoney(repIndex: number, dayIndex: number, cases: number): { cash: number; pos: number; transfer: number } {
  const total = cases * 4_500;
  const n = noise(repIndex + 11, dayIndex + 7, 3);
  const pos = Math.round(total * (n - 0.72)); // 25 %..31 %
  const transfer = (repIndex + dayIndex) % 4 === 0 ? Math.round(total * 0.1) : 0;
  return { cash: total - pos - transfer, pos, transfer };
}

/** SAR in halalas. */
const sar = (n: number) => n * 100;

/**
 * The December scheme, EXAMPLE numbers for the company to replace: per category 2,500 SAR at 100 %
 * of target (CSD 1,200, LRB-Other 600, Water 700) and double at 110 % (a second tier), plus 2 SAR a
 * case on the two incentive packages. Only the existing component types (tiered, per_unit).
 */
export function demoComponents(lineId: (code: string) => string): Component[] {
  const tier = (code: "csd" | "lrb" | "water", ar: string, en: string, at100: number): Component => ({
    id: `c_${code}`,
    type: "tiered",
    label: `مثال: عمولة ${ar} (أرقام للاستبدال)`,
    labelEn: `EXAMPLE: ${en} commission (replace these numbers)`,
    labelUr: `مثال: ${en} کمیشن (یہ اعداد بدلیں)`,
    lineId: groupRef(code),
    tiers: [
      { minPct: 100, pay: { kind: "fixed", amount: sar(at100) } },
      { minPct: 110, pay: { kind: "fixed", amount: sar(at100 * 2) } },
    ],
  });
  const perCase = (code: string, ar: string, en: string): Component => ({
    id: `i_${code}`,
    type: "per_unit",
    label: `مثال: حافز ${ar} 2 ريال للكرتون`,
    labelEn: `EXAMPLE: ${en} incentive, 2 SAR a case`,
    labelUr: `مثال: ${en} انسینٹیو، 2 ریال فی کارٹن`,
    lineId: lineId(code),
    rate: { kind: "per_case", amount: sar(2) },
  });
  return [
    tier("csd", "المشروبات الغازية", "CSD", 1_200),
    tier("lrb", "المشروبات الأخرى", "LRB-Other", 600),
    tier("water", "المياه", "Water", 700),
    perCase("csd_nrb250", "غازي زجاج 250", "CSD NRB 250"),
    perCase("lrb_nrb300", "أخرى زجاج 300", "LRB NRB 300"),
  ];
}

/** The first day sample closes start from. */
export const DEMO_FIRST_CLOSE: ISODate = "2026-11-21";
/** The last day sample closes go up to (never after the company's today). */
export const DEMO_LAST_CLOSE: ISODate = "2026-12-02";
