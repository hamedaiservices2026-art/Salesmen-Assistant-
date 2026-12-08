"use client";

import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { westernDigits } from "@/domain/digits";
import { milliText, type ReportWarning, type DraftReport } from "@/domain/ai/report-rows";

/** `packs`: the line takes Pack rows (it is sold in packs, or counted in money). */
export type RowLineOption = { code: string; label: string; packs: boolean };

const select =
  "block min-h-11 w-full rounded-lg border border-line bg-white px-2 text-[14px] text-ink focus:border-brand focus:outline-2 focus:outline-brand";

/** Hundredths (`10800`) as `108` or `108.5`, Western digits. */
const qtyText = (h: number) => (h % 100 === 0 ? String(h / 100) : (h / 100).toFixed(2));
const money = (halalas: number) => (halalas / 100).toFixed(2);

/**
 * The rows read from the report photos: what each row is (name as printed, quantity and unit) and
 * the line it counts on; an unmatched row is shown first with its line to choose, and any row can
 * be moved to another line or not counted. Warnings (footer totals that do not add up, conflicting
 * readings, leftover packs) are shown above, never block. Text from the model is plain text in `<bdi>`.
 */
export function ReportRows({
  report,
  warnings,
  lines,
  lineLabel,
  onAssign,
}: {
  report: DraftReport;
  warnings: ReportWarning[];
  lines: RowLineOption[];
  lineLabel: (code: string) => string;
  onAssign: (index: number, lineCode: string | null) => void;
}) {
  const t = useTranslations("close.rows");
  const order = report.rows.map((r, i) => ({ r, i })).sort((a, b) => Number(a.r.lineCode !== null || a.r.skipped === true) - Number(b.r.lineCode !== null || b.r.skipped === true) || a.i - b.i);
  const unmatched = report.rows.filter((r) => r.lineCode === null && !r.skipped).length;

  const warningText = (w: ReportWarning): string => {
    switch (w.kind) {
      case "qty_total":
        return t("warn.qty", { rows: qtyText(w.rows), footer: qtyText(w.footer) });
      case "value_total":
        return t("warn.value", { rows: money(w.rows), footer: money(w.footer) });
      case "unmatched":
        return t("warn.unmatched", { count: w.count });
      case "conflict":
        return t("warn.conflict", { count: w.count });
      case "remainder":
        return t("warn.remainder", { line: lineLabel(w.code), packs: w.packs, ppc: w.packsPerCase });
      case "category_total":
        return t("warn.categoryTotal", { category: westernDigits(w.category), rows: milliText(w.rows), footer: milliText(w.footer) });
      case "grand_total":
        return t("warn.grandTotal", { rows: milliText(w.rows), footer: milliText(w.footer) });
      case "rounded":
        return t("warn.rounded", { count: w.count });
    }
  };

  return (
    <section aria-labelledby="h-rows" className="flex flex-col gap-2">
      {warnings.length > 0 && (
        <ul role="status" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {warnings.map((w, k) => (
            <li key={k} className="flex items-start gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">
              <TriangleAlert aria-hidden="true" size={18} strokeWidth={2.2} className="mt-px shrink-0" />
              <span>{warningText(w)}</span>
            </li>
          ))}
        </ul>
      )}
      <details open={unmatched > 0 || undefined} className="rounded-[14px] border border-line bg-white px-4">
        <summary id="h-rows" className="flex min-h-12 cursor-pointer items-center text-[15px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
          {t("title", { count: report.rows.length, photos: report.photos })}
        </summary>
        <ul className="m-0 flex list-none flex-col p-0 pb-2">
          {order.map(({ r, i }) => (
            <li key={i} className="flex flex-col gap-1.5 border-t border-line-soft py-2.5">
              <p className="m-0 text-[13.5px] text-ink">
                {r.category && r.category !== "" && !r.name.includes(r.category) && (
                  <>
                    <bdi dir="auto">{westernDigits(r.category)}</bdi> ·{" "}
                  </>
                )}
                <bdi dir="auto">{westernDigits(r.name)}</bdi>
              </p>
              <p className="m-0 text-[13px] font-semibold text-ink-2">
                {r.milli !== undefined ? t("qtyCases", { qty: milliText(r.milli) }) : r.qtyMilli !== undefined ? t("qtyCarton", { qty: milliText(r.qtyMilli) }) : t(r.unit === "pack" ? "qtyPack" : "qtyCarton", { qty: r.qty })}
                {r.value !== null && <> · {t("value", { value: money(r.value) })}</>}
                {(r.seen ?? 1) > 1 && <> · {t("seenTwice")}</>}
                {(r.conflict?.length ?? 0) > 0 && <span className="text-alert"> · {t("conflict", { other: r.conflict!.map((q) => (r.milli !== undefined ? milliText(q) : String(q))).join(", ") })}</span>}
              </p>
              <label className="flex flex-col gap-1">
                <span className={`text-[13px] font-medium ${r.lineCode === null && !r.skipped ? "text-alert" : "text-ink-2"}`}>
                  {r.packIssue && r.lineCode === null && !r.skipped ? t("packNoLine") : r.lineCode === null && !r.skipped ? t("chooseLine") : t("countsOn")}
                </span>
                <select
                  className={select}
                  value={r.skipped ? "__skip" : (r.lineCode ?? "")}
                  onChange={(e) => onAssign(i, e.currentTarget.value === "__skip" ? null : e.currentTarget.value)}
                >
                  {r.lineCode === null && !r.skipped && <option value="">{t("pick")}</option>}
                  {lines.filter((l) => r.unit !== "pack" || l.packs).map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                  <option value="__skip">{t("skip")}</option>
                </select>
              </label>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
