import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db/testing";
import { seedDemo, type SeedResult } from "@/db/seed";
import type { Db } from "@/db/client";
import * as s from "@/db/schema";
import type { Ctx } from "@/server/ctx";
import { getStatement } from "@/server/repos/statement";
import { buildStatementWorkbook } from "./statement-xlsx";

let db: Db;
let seed: SeedResult;

beforeEach(async () => {
  db = await createTestDb();
  seed = await seedDemo(db);
});

const ahmed = (): Ctx => ({ db, companyId: seed.companyId, userId: seed.repId, role: "rep", locale: "en", timeZone: "Asia/Riyadh" });

async function load(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}

describe("the statement workbook", () => {
  it("one summary sheet and one daily sheet, right to left, with Arabic headers and the engine's figures", async () => {
    const st = await getStatement(ahmed(), { year: 2026, month: 11, today: "2026-12-01" });
    const wb = await load(await buildStatementWorkbook(st, { currency: "SAR" }));
    expect(wb.worksheets.map((w) => w.name)).toEqual(["الملخص", "الأيام"]);
    for (const w of wb.worksheets) expect(w.views[0]?.rightToLeft).toBe(true);
    const summary = wb.getWorksheet("الملخص")!;
    const texts: unknown[] = [];
    summary.eachRow((r) => r.eachCell((c) => texts.push(c.value)));
    expect(texts).toContain("التارجت");
    expect(texts).toContain("أحمد");
    // The commission total, in riyals, is the engine's total.
    const totalRow = summary.getRows(1, summary.rowCount)!.find((r) => r.getCell(1).value === "إجمالي العمولة")!;
    expect(totalRow.getCell(3).value).toBe(st.commission!.total / 100);
    const daily = wb.getWorksheet("الأيام")!;
    expect(daily.getRow(1).getCell(1).value).toBe("التاريخ");
    expect(daily.rowCount).toBe(1 + 30);
  });

  it("text a spreadsheet would run as a formula is written as plain text; no cell holds a formula", async () => {
    await db.update(s.users).set({ name: "=HYPERLINK(\"http://x\",\"a\")" }).where(eq(s.users.id, seed.repId));
    await db.update(s.targetLines).set({ nameAr: "+SUM(1,2)" }).where(eq(s.targetLines.id, "bev"));
    await db.update(s.schemes).set({ name: "@cmd" }).where(eq(s.schemes.id, "scheme-2026-11"));
    const st = await getStatement(ahmed(), { year: 2026, month: 11, today: "2026-12-01" });
    const wb = await load(await buildStatementWorkbook(st, { currency: "SAR" }));
    const values: unknown[] = [];
    for (const w of wb.worksheets)
      w.eachRow((r) =>
        r.eachCell((c) => {
          expect(c.type).not.toBe(ExcelJS.ValueType.Formula);
          values.push(c.value);
        }),
      );
    const strings = values.filter((v): v is string => typeof v === "string");
    expect(strings).toContain("'=HYPERLINK(\"http://x\",\"a\")");
    expect(strings.some((v) => v.startsWith("'+SUM(1,2)"))).toBe(true);
    expect(strings.every((v) => !/^[=+@]/.test(v))).toBe(true);
    expect(strings.some((v) => v.includes("'@cmd"))).toBe(true);
  });
});
