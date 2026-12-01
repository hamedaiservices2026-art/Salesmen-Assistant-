import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { ChevronLeft, ChevronRight, CircleAlert } from "lucide-react";
import { focusName } from "@/domain/focus";
import { groupName, lineName } from "@/domain/lines";
import type { Unit } from "@/domain/money";
import type { Locale } from "@/i18n/config";
import { listFocusInfo } from "@/server/admin/focus-lookup";
import { listAllLines } from "@/server/admin/lines";
import { getSchemeEditor } from "@/server/admin/schemes";
import { requireRole } from "@/server/auth/guard";
import { getCompanyPrefs } from "@/server/repos/company";
import { currentDay } from "@/server/today";
import { PageHeader } from "@/ui/admin/PageHeader";
import type { FormRefs } from "@/ui/admin/scheme-form";
import { INTL_TAG } from "@/ui/intl-tag";
import { unitLabel } from "@/ui/unit-label";
import { componentLabel, groupRef } from "@/domain/commission";
import { formatYm, inRange, parseYm, shiftMonth, type Ym } from "../targets/ym";
import { SchemeEditor } from "./scheme-editor";

const navLink =
  "inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[10px] border border-line bg-white px-3 text-[14px] font-semibold text-brand hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";
const tabBase =
  "inline-flex min-h-11 items-center rounded-[10px] px-4 text-[14.5px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

export default async function SchemesPage({ searchParams }: { searchParams: Promise<{ ym?: string }> }) {
  const ctx = await requireRole(["admin"]);
  const [t, tAll, locale, prefs, { ym: ymParam }] = await Promise.all([
    getTranslations("admin.schemes"),
    getTranslations(),
    getLocale() as Promise<Locale>,
    getCompanyPrefs(ctx),
    searchParams,
  ]);
  const today = currentDay(prefs.timeZone);
  const current: Ym = { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) };
  // A malformed month falls back to the company's current one.
  let period = parseYm(ymParam) ?? current;
  let editor = await getSchemeEditor(ctx, period);
  if (!editor.ok) {
    period = current;
    editor = await getSchemeEditor(ctx, current);
    if (!editor.ok) throw new Error("the company's current month is not a valid period");
  }

  const [allLines, focusRows] = await Promise.all([
    listAllLines(ctx),
    listFocusInfo(ctx, editor.refs.focus.map((f) => f.id)),
  ]);
  const active = new Set(editor.refs.lines.map((l) => l.id));
  // A part can name a line or a category (`group:<code>`, the sum of its lines): the categories the
  // server offers (`editor.refs.groups`) come after the lines, marked so the pickers group them.
  const categories = (editor.refs.groups ?? []).map((g) => ({ id: groupRef(g.code), name: t("card.categoryOption", { name: groupName(g.code, locale) }), unit: g.unit, category: true }));
  const lines = [
    ...allLines.filter((l) => active.has(l.lineId)).map((l) => ({ id: l.lineId, name: lineName(l, locale), unit: l.unit })),
    ...categories,
  ];
  const focusUnit = new Map(focusRows.map((f) => [f.id, f.unit as Unit]));
  const focus = focusRows.map((f) => ({ id: f.id, name: focusName(f, locale), unit: f.unit as Unit }));
  const refs: FormRefs = {
    lines: [...editor.refs.lines, ...categories.map((c) => ({ id: c.id, unit: c.unit, kind: "sales" as const }))],
    focus: editor.refs.focus.map((f) => ({ ...f, unit: focusUnit.get(f.id) })),
    period: editor.refs.period,
  };

  const intl = INTL_TAG[locale];
  const monthName = (p: Ym) =>
    new Intl.DateTimeFormat(`${intl}-u-nu-latn`, { month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(Date.UTC(p.year, p.month - 1, 1)),
    );
  const stamp = new Intl.DateTimeFormat(`${intl}-u-nu-latn`, { dateStyle: "medium", timeZone: ctx.timeZone });
  const newest = editor.history[0];
  const latest = newest ? { version: newest.version, byName: newest.byName, at: stamp.format(newest.at) } : null;
  const unitLabels: Record<Unit, string> = {
    cases: unitLabel(tAll, "cases", prefs.currency),
    value: unitLabel(tAll, "value", prefs.currency),
    outlets: unitLabel(tAll, "outlets", prefs.currency),
  };

  // The published plan's own problems, named by its parts (they may differ from the draft being edited).
  const publishedProblems = editor.issuesInPublished.map((i) => {
    const at = /^components\.(\d+)/.exec(i.path)?.[1];
    const c = at === undefined ? undefined : editor.published?.[Number(at)];
    const message = t(`errors.${i.code}`);
    return c ? `${componentLabel(c, locale)}: ${message}` : message;
  });

  const prev = shiftMonth(period, -1);
  const next = shiftMonth(period, 1);
  const flip = "rtl:-scale-x-100";
  const ymText = formatYm(period);

  return (
    <main className="flex flex-col gap-5">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <nav aria-label={t("monthNav")} className="flex items-center gap-2.5">
            {inRange(prev) ? (
              <Link href={`/admin/schemes?ym=${formatYm(prev)}`} className={navLink} aria-label={t("prevMonth")}>
                <ChevronLeft size={18} strokeWidth={1.8} aria-hidden className={flip} />
              </Link>
            ) : (
              <span className="inline-block min-h-11 min-w-11" aria-hidden />
            )}
            <span className="min-w-36 text-center text-[15px] font-bold text-ink">{monthName(period)}</span>
            {inRange(next) ? (
              <Link href={`/admin/schemes?ym=${formatYm(next)}`} className={navLink} aria-label={t("nextMonth")}>
                <ChevronRight size={18} strokeWidth={1.8} aria-hidden className={flip} />
              </Link>
            ) : (
              <span className="inline-block min-h-11 min-w-11" aria-hidden />
            )}
          </nav>
        }
      />
      <nav aria-label={t("tabs.label")} className="flex flex-wrap gap-2 border-b border-line pb-3">
        <span aria-current="page" className={`${tabBase} bg-brand text-white`}>
          {t("tabs.commission")}
        </span>
        <Link href="/admin/incentives" className={`${tabBase} border border-line bg-white text-brand hover:bg-brand-tint`}>
          {t("tabs.incentives")}
        </Link>
        <Link href="/admin/focus" className={`${tabBase} border border-line bg-white text-brand hover:bg-brand-tint`}>
          {t("tabs.focus")}
        </Link>
      </nav>
      {publishedProblems.length > 0 && (
        <div role="alert" className="flex flex-col gap-1.5 rounded-[14px] bg-alert-tint px-5 py-3.5 text-alert">
          <p className="m-0 flex items-center gap-2 text-[14.5px] font-bold">
            <CircleAlert size={20} strokeWidth={1.8} aria-hidden />
            {t("publishedIssues.title")}
          </p>
          <p className="m-0 text-[13.5px]">{t("publishedIssues.body")}</p>
          <ul className="m-0 list-none p-0 text-[13.5px]">
            {publishedProblems.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {editor.carried && (
        <p role="note" className="m-0 rounded-[14px] border border-line bg-white px-5 py-3.5 text-[14px] text-ink-2">
          {t("carried", { from: monthName({ year: editor.carried.year, month: editor.carried.month }), month: monthName(period) })}
        </p>
      )}
      <SchemeEditor
        key={`${ymText}`}
        ym={ymText}
        // A month without its own scheme starts from the one carried into it (saved as this month's draft).
        initial={editor.draft ?? editor.published ?? editor.carried?.components ?? []}
        hasDraft={editor.draft !== null}
        version={editor.version}
        draftRev={editor.draftRev}
        latest={latest}
        refs={refs}
        lines={lines}
        focus={focus}
        reps={editor.reps}
        currencyLabel={unitLabels.value}
        unitLabels={unitLabels}
      />
    </main>
  );
}
