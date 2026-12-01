import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { requireCtx } from "@/server/auth/guard";
import { getCompanyPrefs } from "@/server/repos/company";
import { statementFor, statementMonths, statementReps } from "@/server/repos/statement";
import { currentDay } from "@/server/today";
import { parseYm } from "@/ui/history-rows";
import { PrintButton } from "@/ui/components/PrintButton";
import { StatementPicker } from "@/ui/components/StatementPicker";
import { StatementView } from "@/ui/components/StatementView";

/**
 * The monthly statement in the rep app. A rep sees only his own months; a supervisor can also pick
 * any rep of his team (`statementFor` refuses anyone else: the page is then not found).
 */
export default async function StatementPage({ searchParams }: { searchParams: Promise<{ ym?: string; rep?: string }> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const today = currentDay(ctx.timeZone);
  const ym = typeof sp.ym === "string" ? sp.ym : today.slice(0, 7);
  const parsed = parseYm(ym, today);
  if (!parsed) notFound();
  const repId = typeof sp.rep === "string" && sp.rep !== "" ? sp.rep : ctx.userId;
  const [st, months, reps, t, locale, prefs] = await Promise.all([
    statementFor(ctx, { repId, ...parsed, today }),
    statementMonths(ctx, { repId, today }),
    ctx.role === "supervisor" ? statementReps(ctx) : null,
    getTranslations("statement"),
    getLocale(),
    getCompanyPrefs(ctx),
  ]);
  if (!st || !months) notFound();
  const offered = months.some((m) => m.year === parsed.year && m.month === parsed.month) ? months : [parsed, ...months];

  return (
    <>
      <header className="flex flex-col gap-1 bg-brand px-5 py-4 text-white print:bg-white print:px-0 print:text-ink">
        <Link
          href="/app/history"
          className="no-print flex min-h-11 w-fit items-center gap-1.5 text-[13px] font-medium text-on-brand-2 no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          <ArrowLeft aria-hidden="true" size={18} strokeWidth={1.8} className="rtl:rotate-180" />
          {t("back")}
        </Link>
        <h1 className="m-0 text-[18px] font-bold">{t("title")}</h1>
      </header>
      <main className="flex flex-1 flex-col gap-4 px-5 pb-4 pt-[18px] print:px-0">
        <StatementPicker
          action="/app/statement"
          locale={locale as Locale}
          reps={reps}
          repId={st.rep.id}
          selfId={ctx.userId}
          months={offered}
          ym={ym}
        />
        <div className="no-print flex print:hidden">
          <PrintButton label={t("print")} />
        </div>
        <StatementView st={st} locale={locale as Locale} currency={prefs.currency} />
      </main>
    </>
  );
}
