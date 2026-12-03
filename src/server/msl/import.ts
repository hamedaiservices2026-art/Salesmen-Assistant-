import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import { countRows, parseTdpGrid, TEMPLATE_HEADERS, type MslCounts, type MslMeta, type MslRow, type MslRowError } from "@/domain/msl/import";
import { normalizeText } from "@/domain/import/text";
import { assertRole } from "@/server/auth/roles";
import type { Ctx } from "@/server/ctx";
import { readGrid } from "@/server/import/xlsx";

/** The largest TDP file read (a month for every outlet of a distributor is well under this). */
export const MSL_MAX_BYTES = 4 * 1024 * 1024;
const GRID = { maxRows: 20_020, maxColumns: 24, maxBytes: MSL_MAX_BYTES } as const;
/** Row errors returned to the card; the count is always complete. */
export const MSL_SHOWN_ERRORS = 200;
const INSERT_CHUNK = 500;
const FILENAME_MAX = 200;

export type MslReadError = "not_xlsx" | "empty" | "too_large" | "no_header";
export type MslCheck = {
  ok: boolean;
  readError?: MslReadError;
  missing?: string[];
  meta?: MslMeta;
  counts?: MslCounts;
  errorCount: number;
  errors: MslRowError[];
};

type Parsed = { ok: true; meta: MslMeta; rows: MslRow[]; errors: MslRowError[]; counts: MslCounts } | { ok: false; readError: MslReadError; missing?: string[] };

/** The bytes as a checked TDP file. Nothing is written. */
export async function parseMslFile(data: ArrayBuffer): Promise<Parsed> {
  const grid = await readGrid(data, GRID);
  if (!grid.ok) return { ok: false, readError: grid.error };
  const parsed = parseTdpGrid(grid.grid);
  if (!parsed.ok) return { ok: false, readError: parsed.error, ...(parsed.missing ? { missing: parsed.missing } : {}) };
  return parsed;
}

const report = (p: Parsed): MslCheck =>
  p.ok
    ? { ok: p.errors.length === 0, meta: p.meta, counts: p.counts, errorCount: p.errors.length, errors: p.errors.slice(0, MSL_SHOWN_ERRORS) }
    : { ok: false, readError: p.readError, ...(p.missing ? { missing: p.missing } : {}), errorCount: 0, errors: [] };

/** Preview: the counts (outlets, MSL SKUs, compliant) and every row error, without applying anything. */
export async function previewMslFile(ctx: Ctx, data: ArrayBuffer): Promise<MslCheck> {
  assertRole(ctx, ["admin"]);
  if (data.byteLength > MSL_MAX_BYTES) return { ok: false, readError: "too_large", errorCount: 0, errors: [] };
  return report(await parseMslFile(data));
}

const cleanName = (name: string): string => normalizeText(String(name).replace(/[\u0000-\u001f\u007f]/g, " ")).slice(0, FILENAME_MAX) || "file";

/**
 * Applies a TDP file, all or nothing: any row error (or an unreadable file) and nothing is written.
 * In one transaction, under a per-company lock: the company's active file is set inactive (kept
 * for history), the new file and all its rows are inserted, and it becomes the active one.
 */
export async function applyMslFile(ctx: Ctx, input: { fileName: string; data: ArrayBuffer }): Promise<MslCheck & { batchId?: string }> {
  assertRole(ctx, ["admin"]);
  if (input.data.byteLength > MSL_MAX_BYTES) return { ok: false, readError: "too_large", errorCount: 0, errors: [] };
  const parsed = await parseMslFile(input.data);
  const checked = report(parsed);
  if (!parsed.ok || !checked.ok) return checked;
  const batchId = await insertBatch(ctx, { fileName: input.fileName, meta: parsed.meta, rows: parsed.rows });
  return { ...checked, batchId };
}

/**
 * Writes checked rows as the company's new active file (used by the upload and the demo data).
 * The caller has validated the rows; this only writes them.
 */
export async function insertBatch(ctx: Ctx, input: { fileName: string; meta: MslMeta; rows: readonly MslRow[] }): Promise<string> {
  assertRole(ctx, ["admin"]);
  const batchId = randomUUID();
  const counts = countRows(input.rows);
  await ctx.db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`msl|${ctx.companyId}`}))`);
    await tx
      .update(s.mslBatches)
      .set({ active: false })
      .where(and(eq(s.mslBatches.companyId, ctx.companyId), eq(s.mslBatches.active, true)));
    await tx.insert(s.mslBatches).values({
      id: batchId,
      companyId: ctx.companyId,
      periodFrom: input.meta.from,
      periodTo: input.meta.to,
      fileName: cleanName(input.fileName),
      uploadedBy: ctx.userId,
      rowCount: counts.rows,
      outletCount: counts.outlets,
      mslCount: counts.mslRows,
      compliantCount: counts.compliant,
      fileTdpH: input.meta.fileTdpH,
      active: true,
    });
    for (let i = 0; i < input.rows.length; i += INSERT_CHUNK) {
      await tx.insert(s.mslOutletSkus).values(
        input.rows.slice(i, i + INSERT_CHUNK).map((r) => ({
          id: randomUUID(),
          companyId: ctx.companyId,
          batchId,
          route: r.route,
          outletId: r.outletId,
          outletName: r.outletName,
          outletNameAr: r.outletNameAr,
          segment: r.segment,
          channel: r.channel,
          skuCode: r.skuCode,
          description: r.description,
          category: r.category,
          categorySource: r.categorySource,
          msl: r.msl,
          compliant: r.compliant,
          volume: r.volume,
        })),
      );
    }
  });
  return batchId;
}

/** The template: row 1 the period and TDP labels, row 2 the headers of the real export. */
export async function buildMslTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("TDP by SKU");
  sheet.addRow(["From", "2026-12-01", "To", "2026-12-31", "TDP %", null]);
  sheet.addRow([...TEMPLATE_HEADERS]);
  sheet.getRow(2).font = { bold: true };
  TEMPLATE_HEADERS.forEach((_, i) => (sheet.getColumn(i + 1).width = 18));
  const notes = wb.addWorksheet("notes");
  notes.addRow(["One row per outlet and SKU. MSL Flag: Yes / No. Compliance: Compliant / Non-Compliant (blank when MSL Flag is No)."]);
  notes.addRow(["The growth columns are optional; a value in one of them sets the SKU's category (CSD, Water, LRB - Other)."]);
  notes.addRow(["كل صف = منفذ + صنف. MSL Flag: Yes أو No. Compliance: Compliant أو Non-Compliant."]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
