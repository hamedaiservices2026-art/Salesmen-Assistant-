// Synthetic MSL / TDP data for a demo company: about 60 SKUs across CSD, Water and LRB - Others,
// 6 outlets with mixed compliance, loaded through the real import (`parseTdpGrid` → `insertBatch`).
// One customer (178441078235) matches the brief's MSI Review photo: its six missing MSL SKUs are the
// six items of the photo's remaining list, in the same categories. Every name and figure is sample
// data. The controller wires `seedDemoMsl` into the demo-company button.

import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { MSI_CUSTOMER_CODE, MSI_ITEM_CATEGORIES } from "@/domain/msl/fixtures";
import { parseTdpGrid } from "@/domain/msl/import";
import { SAMPLE_HEADER_ROW } from "@/domain/msl/sample";
import type { Ctx } from "@/server/ctx";
import { insertBatch } from "@/server/msl/import";

export const DEMO_MSL_FILE = "demo-tdp-by-sku.xlsx";

type Sku = { code: string; desc: string; cat: "csd" | "water" | "lrb" | null; msl: boolean; growth: boolean };

const CSD_BRANDS = ["PEPSI Regular", "PEPSI Diet", "PEPSI Zero", "7UP Regular", "7UP Zero", "MIRINDA Orange", "MIRINDA Citrus", "MTN DEW Regular", "SHANI Regular", "MIRINDA Apple"];
const CSD_PACKS = ["CAN 6x325ml MP", "MSPET 12x1.0L", "NRB 4x6x250ml CLU"];
const WATER = ["Aquafina Still SSPET 30x330ml", "Aquafina Still SSPET 12x330ml", "Aquafina MSPET 6x1.5L", "Aquafina Still SSPET 24x500ml", "Aquafina Still NRB 24x250ml", "Aquafina Sparkling CAN 6x250ml", "Aquafina Still SSPET 48x200ml", "Aquafina Still NRB 6x750ml", "Aquafina Still SSPET 40x330ml", "Aquafina MSPET 12x1.0L"];
const LRB = ["GATORADE Cool Blue SSPET 12x495ml", "GATORADE Lemon Lime SSPET 12x495ml", "LIPTON ICE TEA Peach CAN 6x310ml", "LIPTON ICE TEA Lemon CAN 6x310ml", "MIRINDA PLUS Apple NRB 24x300ml", "MIRINDA PLUS Mango NRB 24x300ml", "BRITVIC Ginger Ale CAN 6x300ml", "ROCKSTAR Classic CAN 6x250ml", "Sting Energy Gold NRB 6x300ml", "LIPTON ICE TEA Tropical CAN 6x315ml", "GATORADE Fruit Punch SSPET 12x495ml", "MIRINDA PLUS Tropical NRB 24x300ml", "Sting Energy Gold CAN 6x250ml", "BRITVIC Soda Water CAN 6x300ml", "ROCKSTAR Zero CAN 6x250ml", "LIPTON ICE TEA Peach Zero CAN 6x315ml", "GATORADE Orange SSPET 12x495ml", "MIRINDA PLUS Tangerine NRB 24x300ml"];

/** 59 SKUs: the photo's six (fixed codes), 24 more CSD, 10 Water, 18 more LRB, and one with no brand word; a few are off the MSL. */
export function demoSkus(): Sku[] {
  const out: Sku[] = [
    { code: "109010", desc: "SHANI Regular CAN 30x150ml TRAY", cat: "csd", msl: true, growth: false },
    { code: "109012", desc: "MIRINDA Citrus CAN 30x150ml TRAY", cat: "csd", msl: true, growth: false },
    { code: "402089", desc: "PEPSI Zero MSPET 6x2.25L TRAY", cat: "csd", msl: true, growth: false },
    { code: "301030", desc: "PEPSI Diet SSPET 24x400ml TRAY", cat: "csd", msl: true, growth: false },
    { code: "830006", desc: "BRITVIC Tonic CAN 6x300ml TRAY", cat: "lrb", msl: true, growth: false },
    { code: "305300", desc: "Sting Energy Berry NRB 6x300ml", cat: "lrb", msl: true, growth: false },
  ];
  let n = 0;
  for (const b of CSD_BRANDS)
    for (const p of CSD_PACKS) {
      if (out.filter((x) => x.cat === "csd").length >= 30) break;
      out.push({ code: String(101700 + n++), desc: `${b} ${p}`, cat: "csd", msl: n % 9 !== 0, growth: n % 2 === 0 });
    }
  WATER.forEach((d, i) => out.push({ code: String(801100 + i), desc: d, cat: "water", msl: i !== 9, growth: i % 2 === 0 }));
  LRB.forEach((d, i) => out.push({ code: String(706100 + i), desc: d, cat: "lrb", msl: i !== 17, growth: i % 3 === 0 }));
  out.push({ code: "990001", desc: "Promo Bundle Pack A 1x12", cat: null, msl: true, growth: false });
  return out;
}

const OUTLETS = [
  { id: MSI_CUSTOMER_CODE, name: "Sample Fuel Station Al Azizia 1", ar: "محطة وقود تجريبية العزيزية 1", route: "314003", channel: "MM Repertoire" },
  { id: "176120000001", name: "Sample Hypermarket 435", ar: "هايبر تجريبي 435", route: "314003", channel: "Hypermarkets" },
  { id: "176120000002", name: "Sample Grocery Dammam 7", ar: "بقالة تجريبية الدمام 7", route: "314003", channel: "Grocery" },
  { id: "176120000003", name: "Sample Minimarket Khobar 2", ar: "ميني ماركت تجريبي الخبر 2", route: "314004", channel: "MM Repertoire" },
  { id: "176120000004", name: "Sample Cafe Corniche", ar: "مقهى تجريبي الكورنيش", route: "314004", channel: "HoReCa" },
  { id: "176120000005", name: "Sample Fuel Station Qatif 3", ar: "محطة وقود تجريبية القطيف 3", route: "314004", channel: "MM Repertoire" },
];

/** The demo sheet as cells, in the real export's layout. Deterministic. */
export function demoMslGrid(): unknown[][] {
  const skus = demoSkus();
  const rows: unknown[][] = [];
  OUTLETS.forEach((o, oi) => {
    skus.forEach((k, ki) => {
      const missing = o.id === MSI_CUSTOMER_CODE ? k.code in MSI_ITEM_CATEGORIES : (ki * 7 + oi * 5) % 11 === 0 || (oi === 4 && ki % 4 === 0);
      const vol = missing ? null : Math.round(((ki * 13 + oi * 29) % 97) + 1 + (k.cat === "water" ? 200 : 0));
      const g = k.growth && !missing ? 0.1 : null;
      rows.push([
        Number(o.route),
        o.id,
        o.name,
        o.ar,
        "Traditional Trade",
        o.channel,
        k.code,
        k.desc,
        k.msl ? "Yes" : "No",
        k.msl ? (missing ? "Non-Compliant" : "Compliant") : null,
        null,
        vol,
        k.msl ? vol : null,
        null,
        k.cat === "csd" ? g : null,
        k.cat === "water" ? g : null,
        k.cat === "lrb" ? g : null,
        k.cat === "csd" ? null : g,
      ]);
    });
  });
  return [
    ["From", new Date("2026-11-01T00:00:00Z"), "To", new Date("2026-11-30T00:00:00Z"), "HOD Name", "Sample Head", "Manager Name", "Sample Manager", "Supervisor Name", "Sample Supervisor", "TDP %", null],
    [...SAMPLE_HEADER_ROW],
    ["Grand Total"],
    ...rows,
  ];
}

/**
 * Loads the demo MSL set into `companyId` as its active TDP file, through the real parser and
 * writer. Safe to run twice: a company whose active file is already the demo file is left alone.
 * Needs an admin of the company (else any user) to stand as the uploader. Returns the batch id,
 * or null when nothing was loaded.
 */
export async function seedDemoMsl(db: Db, companyId: string): Promise<string | null> {
  const [active] = await db
    .select({ id: s.mslBatches.id, fileName: s.mslBatches.fileName })
    .from(s.mslBatches)
    .where(and(eq(s.mslBatches.companyId, companyId), eq(s.mslBatches.active, true)));
  if (active?.fileName === DEMO_MSL_FILE) return null;
  const users = await db
    .select({ id: s.users.id, role: s.users.role })
    .from(s.users)
    .where(eq(s.users.companyId, companyId))
    .orderBy(asc(s.users.id));
  const uploader = users.find((u) => u.role === "admin") ?? users[0];
  if (!uploader) return null;
  const parsed = parseTdpGrid(demoMslGrid());
  if (!parsed.ok || parsed.errors.length > 0) throw new Error("demo MSL grid does not parse");
  const ctx: Ctx = { db, companyId, userId: uploader.id, role: "admin", locale: "ar", timeZone: "Asia/Riyadh" };
  return insertBatch(ctx, { fileName: DEMO_MSL_FILE, meta: parsed.meta, rows: parsed.rows });
}
