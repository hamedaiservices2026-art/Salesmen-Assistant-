import { notFound } from "next/navigation";
import { FileSpreadsheet } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { requireRole } from "@/server/auth/guard";
import { getCompanyPrefs } from "@/server/repos/company";
import { statementFor, statementMonths, statementReps } from "@/server/repos/statement";
import { currentDay } from "@/server/today";
import { Card } from "@/ui/admin/Card";
import { PageHeader } from "@/ui/admin/PageHeader";
import { secondaryButton } from "@/ui/admin/form-styles";
import { parseYm } from "@/ui/history-rows";
import { PrintButton } from "@/ui/components/PrintButton";
import { StatementPicker } from "@/ui/components/StatementPicker";
import { StatementView } from "@/ui/components/StatementView";

/** Any rep's or supervisor's monthly statement for the admin, with print and an Excel export. */
export default async function AdminStatementPage({ searchParams }: { searchParams: Promise<{ ym?: string; rep?: string }> }) {
  const ctx = await requireRole(["admin"]);
  const [t, locale, prefs, sp, reps] = await Promise.all([
    getTranslations("statement"),
    getLocale() as Promise<Locale>,
    getCompanyPrefs(ctx),
    searchParams,
    statementReps(ctx),
  ]);
  const today = currentDay(prefs.timeZone);
  const header = <PageHeader title={t("title")} subtitle={t("adminSub")} />;
  if (reps.length === 0) {
    return (
      <>
        {header}
        <Card label={t("title")}>
          <p className="m-0 px-5 py-4 text-sm text-ink-2">{t("adminEmpty")}</p>
        </Card>
      </>
    );
  }
  const ym = typeof sp.ym === "string" ? sp.ym : today.slice(0, 7);
  const parsed = parseYm(ym, today);
  if (!parsed) notFound();
  const repId = typeof sp.rep === "string" && sp.rep !== "" ? sp.rep : reps[0]!.id;
  const [st, months] = await Promise.all([statementFor(ctx, { repId, ...parsed, today }), statementMonths(ctx, { repId, today })]);
  if (!st || !months) notFound();
  const offered = months.some((m) => m.year === parsed.year && m.month === parsed.month) ? months : [parsed, ...months];
  const exportHref = `/admin/statement/export?rep=${encodeURIComponent(st.rep.id)}&ym=${ym}`;

  return (
    <>
      <div className="no-print print:hidden">{header}</div>
      <Card label={t("pickLabel")} className="no-print px-5 py-4 print:hidden">
        <StatementPicker action="/admin/statement" locale={locale} reps={reps} repId={st.rep.id} selfId={ctx.userId} months={offered} ym={ym} />
        <div className="mt-3 flex flex-wrap gap-2.5">
          <PrintButton label={t("print")} />
          <a href={exportHref} className={secondaryButton} download>
            <FileSpreadsheet aria-hidden="true" size={18} strokeWidth={1.8} />
            {t("export")}
          </a>
        </div>
      </Card>
      <div className="max-w-[760px] print:max-w-none">
        <StatementView st={st} locale={locale} currency={prefs.currency} />
      </div>
    </>
  );
}
