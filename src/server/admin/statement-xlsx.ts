import ExcelJS from "exceljs";
import { componentLabel } from "@/domain/commission";
import { focusName } from "@/domain/focus";
import { categoryRefs, groupName, lineName } from "@/domain/lines";
import { formatAmount, type Currency, type Unit } from "@/domain/money";
import { safeCellText } from "@/domain/statement";
import ar from "@/i18n/messages/ar.json";
import type { Statement } from "@/server/repos/statement";
import { explainResult } from "@/ui/commission-copy";
import { unitLabel } from "@/ui/unit-label";

type Messages = { [k: string]: string | Messages };

/** An Arabic catalog string with `{name}` placeholders filled (the statement's strings have no plurals). */
function arText(key: string, values: Record<string, string | number> = {}): string {
  let node: string | Messages | undefined = ar as unknown as Messages;
  for (const part of key.split(".")) node = typeof node === "object" ? node[part] : undefined;
  if (typeof node !== "string") return key;
  return node.replace(/\{(\w+)\}/g, (m, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : m));
}

const st_ = (key: string, values?: Record<string, string | number>) => arText(`statement.${key}`, values);

/** A figure as a spreadsheet number: cases and outlets as counted, money in currency units (halalas ÷ 100). */
function cellNumber(n: number, unit: Unit): number {
  return unit === "value" ? n / 100 : n;
}

const NUM = { cases: "#,##0", outlets: "#,##0", value: "#,##0.00" } as const;

/**
 * The statement as an Excel workbook: a summary sheet and a day-by-day sheet, right to left, with
 * Arabic headers. Every text cell goes through `safeCellText` and no cell is a formula, so a name an
 * admin or rep typed can never run as one.
 */
export async function buildStatementWorkbook(st: Statement, opts: { currency: Currency }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const unitText = (u: Unit) => unitLabel((k) => arText(k), u, opts.currency);
  const text = (v: string) => safeCellText(v);
  const ym = `${st.year}-${String(st.month).padStart(2, "0")}`;
  const lineOf = new Map(st.lines.map((l) => [l.lineId, l]));

  const summary = wb.addWorksheet(st_("sheetSummary"), { views: [{ rightToLeft: true }] });
  summary.columns = [{ width: 28 }, { width: 36 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }];
  const bold = (row: ExcelJS.Row) => {
    row.font = { bold: true };
  };
  bold(summary.addRow([st_("title")]));
  summary.addRow([st_("colRep"), text(st.rep.name)]);
  summary.addRow([st_("colMonth"), ym]);
  summary.addRow([st.current ? st_("soFar") : st_("final")]);
  if (st.scheme) summary.addRow([st_("colScheme"), text(st.scheme.name)]);
  else summary.addRow([st_("noScheme")]);
  summary.addRow([]);

  bold(summary.addRow([st_("colCategory"), st_("colLine"), st_("colUnit"), st_("colTarget"), st_("colAchieved"), st_("colPct")]));
  for (const sec of st.sections) {
    const cat = sec.groupCode ? groupName(sec.groupCode, "ar") : st_("other");
    for (const r of sec.lines) {
      const l = lineOf.get(r.lineId)!;
      const row = summary.addRow([text(cat), text(lineName(l, "ar")), unitText(l.unit), cellNumber(r.target, l.unit), cellNumber(r.achieved, l.unit), r.pct ?? ""]);
      row.getCell(4).numFmt = NUM[l.unit];
      row.getCell(5).numFmt = NUM[l.unit];
    }
    if (sec.subtotal) {
      const u = sec.subtotal.unit;
      const row = summary.addRow([text(cat), st_("subtotal", { group: cat }), unitText(u), cellNumber(sec.subtotal.target, u), cellNumber(sec.subtotal.achieved, u), sec.subtotal.pct ?? ""]);
      row.font = { bold: true };
      // A category target set on its own (B2): say so, with the sum of its sizes, so the two can be compared.
      if (sec.subtotal.targetSet) summary.addRow([text(cat), st_("categoryTargetSet", { sum: formatAmount(sec.subtotal.targetSum, u) })]);
    }
  }
  summary.addRow([]);

  bold(summary.addRow([st_("daysTitle")]));
  summary.addRow([st_("daysSelling"), st.days.counts.selling]);
  summary.addRow([st_("daysClosed"), st.days.counts.closed]);
  summary.addRow([st_("daysOpen"), st.days.counts.open]);
  summary.addRow([st_("daysMissing"), st.days.counts.missing]);
  summary.addRow([]);

  bold(summary.addRow([st_("moneyTitle")]));
  const m = st.money;
  if (m.daysEntered === 0) summary.addRow([st_("moneyNone")]);
  else {
    const money: [string, number][] = [
      ["moneyCash", m.cashSales],
      ["moneyCredit", m.creditSales],
      ["moneyCollections", m.collections],
      ...(m.collectedCash + m.collectedPos + m.collectedTransfer > 0
        ? ([
            ["moneyCollectedCash", m.collectedCash],
            ["moneyCollectedPos", m.collectedPos],
            ["moneyCollectedTransfer", m.collectedTransfer],
          ] as [string, number][])
        : []),
      ["moneyExpenses", m.expenses],
      ["moneyHandOver", m.cashToHandOver],
    ];
    for (const [k, v] of money) summary.addRow([st_(k), cellNumber(v, "value"), unitText("value")]).getCell(2).numFmt = NUM.value;
    if (m.daysNotEntered > 0) summary.addRow([st_("moneySome", { n: m.daysNotEntered })]);
  }
  summary.addRow([]);

  bold(summary.addRow([st_("commissionTitle")]));
  if (st.tooLarge) summary.addRow([st_("tooLarge")]);
  else if (!st.scheme || !st.commission) summary.addRow([st_("noScheme")]);
  else {
    const names: Record<string, string> = {};
    const units: Record<string, Unit> = {};
    for (const l of st.lines) {
      names[l.lineId] = lineName(l, "ar");
      units[l.lineId] = l.unit;
    }
    for (const f of st.focus) {
      names[f.id] = focusName(f, "ar");
      units[f.id] = f.unit;
    }
    for (const g of categoryRefs(st.lines, "ar")) {
      names[g.id] = g.name;
      units[g.id] = g.unit;
    }
    const labels = new Map(st.scheme.components.map((c) => [c.id, componentLabel(c, "ar")]));
    for (const c of st.scheme.components) if (c.type === "gate") names[c.id] = labels.get(c.id)!;
    const fmt = (n: number, id?: string) => {
      const u = (id && units[id]) || "cases";
      return u === "value" ? (n / 100).toFixed(2) : String(n);
    };
    bold(summary.addRow([st_("colItem"), st_("colWhy"), st_("colAmount")]));
    for (const r of st.commission.results) {
      const sentence = explainResult(r, (k, v) => st_(k, v), names, fmt);
      summary.addRow([text(labels.get(r.componentId) ?? r.label), text(sentence), cellNumber(r.amount, "value")]).getCell(3).numFmt = NUM.value;
    }
    const total = summary.addRow([st.current ? st_("commissionSoFar") : st_("commissionTotal"), unitText("value"), cellNumber(st.commission.total, "value")]);
    total.font = { bold: true };
    total.getCell(3).numFmt = NUM.value;
  }

  const daily = wb.addWorksheet(st_("sheetDaily"), { views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }] });
  const dailyLines = st.lines.filter((l) => l.kind !== "coverage");
  daily.columns = [{ width: 13 }, { width: 13 }, ...st.groups.map(() => ({ width: 16 })), ...dailyLines.map(() => ({ width: 16 })), { width: 14 }];
  bold(
    daily.addRow([
      st_("colDate"),
      st_("colStatus"),
      ...st.groups.map((g) => st_("subtotal", { group: groupName(g.groupCode, "ar") })),
      ...dailyLines.map((l) => text(lineName(l, "ar"))),
      st_("colMoney"),
    ]),
  );
  for (const d of st.days.rows) {
    const row = daily.addRow([
      d.date,
      st_(`status.${d.status}`),
      ...st.groups.map((g) => (d.status === "closed" || d.status === "open" ? cellNumber(d.groups[g.groupCode] ?? 0, g.unit) : "")),
      ...dailyLines.map((l) => (d.lines[l.lineId] === undefined ? "" : cellNumber(d.lines[l.lineId]!, l.unit))),
      d.moneyEntered === null ? "" : d.moneyEntered ? st_("moneyYes") : st_("moneyNo"),
    ]);
    st.groups.forEach((g, i) => (row.getCell(3 + i).numFmt = NUM[g.unit]));
    dailyLines.forEach((l, i) => (row.getCell(3 + st.groups.length + i).numFmt = NUM[l.unit]));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
