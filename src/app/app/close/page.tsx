import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { draftContextKey } from "@/domain/ai/draft";
import { formatAmount, inputValue, type Unit } from "@/domain/money";
import { requireCtx } from "@/server/auth/guard";
import { userKeyOf } from "@/server/auth/user-key";
import { getCompanyPrefs } from "@/server/repos/company";
import { focusName } from "@/domain/focus";
import { derivedParts, groupName, isDailyLine, lineName as localLineName, sizeLabel } from "@/domain/lines";
import type { Locale } from "@/i18n/config";
import { unitLabel as labelFor } from "@/ui/unit-label";
import { AI_NOTICE_VERSION } from "@/server/ai/availability";
import { aiStatus } from "@/server/ai/consent";
import { closeStamp, getClose } from "@/server/repos/closes";
import { isSubmissionKey } from "@/domain/offline/submission";
import { loadCalendar } from "@/server/repos/month-data";
import { getMonthView } from "@/server/repos/month-view";
import { currentDay } from "@/server/today";
import { AppHeader } from "@/ui/components/AppHeader";
import type { ReturnRow } from "@/ui/components/ReturnsEditor";
import { INTL_TAG } from "@/ui/intl-tag";
import { closeMonth, focusOn, resolveCloseDate } from "./close-date";
import { CloseForm, type FormItem } from "./close-form";
import { isOptionalLine } from "./parse-form";

export default async function ClosePage({ searchParams }: { searchParams: Promise<{ date?: string | string[]; queued?: string | string[] }> }) {
  const ctx = await requireCtx();
  const [t, home, tRoot, locale, params, prefs] = await Promise.all([
    getTranslations("close"),
    getTranslations("home"),
    getTranslations(),
    getLocale(),
    searchParams,
    getCompanyPrefs(ctx),
  ]);
  const label = (unit: Unit) => labelFor((k) => tRoot(k as never), unit, prefs.currency);
  const today = currentDay(ctx.timeZone);
  const requested = Array.isArray(params.date) ? params.date[0] : params.date;
  // A close kept on the phone (plan 4 C2) to open here: only its key travels in the address.
  const queuedParam = Array.isArray(params.queued) ? params.queued[0] : params.queued;
  const { date, selling } = await resolveCloseDate(ctx, today, requested);

  const d = new Date(`${date}T00:00:00Z`);
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(INTL_TAG[locale as keyof typeof INTL_TAG] ?? "ar-EG", {
      ...o,
      numberingSystem: "latn",
      timeZone: "UTC",
    });
  const dateLine = t("dateLine", {
    weekday: fmt({ weekday: "long" }).format(d),
    day: d.getUTCDate(),
    month: fmt({ month: "long" }).format(d),
  });

  if (!selling) {
    return (
      <>
        <AppHeader greeting={t("title")} dateLine={dateLine} notificationsLabel={home("notifications")} />
        <main className="flex flex-1 flex-col gap-4 px-5 pb-4 pt-[18px]">
          <h2 className="m-0 text-[18px] font-bold">{t("notSellingTitle")}</h2>
          <p className="m-0 text-[14.5px] text-ink-2">{t("notSellingSub")}</p>
          <Link
            href="/app"
            className="flex min-h-[52px] items-center justify-center rounded-xl bg-brand text-base font-bold text-white no-underline hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            {t("backHome")}
          </Link>
        </main>
      </>
    );
  }

  const { year, month } = closeMonth(date, today);
  const [prevYear, prevMonth] = month === 1 ? [year - 1, 12] : [year, month - 1];
  const [view, saved, base, vision, stt, thisMonth, lastMonth] = await Promise.all([
    getMonthView(ctx, { year, month, today }),
    getClose(ctx, date),
    closeStamp(ctx, date),
    aiStatus(ctx, "vision"),
    aiStatus(ctx, "stt"),
    loadCalendar(ctx, year, month),
    loadCalendar(ctx, prevYear, prevMonth),
  ]);
  // Past selling days a report's date may point to, so "open that day's close" is offered only for a day that opens.
  const pastSellingDays = [...lastMonth.selling, ...thisMonth.selling].filter((d) => d < today);
  // A hash of the user, so two reps on one phone never share a stored draft.
  const userKey = userKeyOf(ctx);
  const lineName = (l: { nameAr: string; nameEn: string; nameUr: string }) => localLineName(l, locale as Locale);

  const dailyLines = view.lines.filter(isDailyLine);
  // A line an admin's upload set: what the admin recorded and, when it differs, what the rep typed.
  const adminNotes = (lineId: string, unit: Unit): string[] | undefined => {
    const a = saved?.admin[lineId];
    if (!a) return undefined;
    const text = (n: number) => `${formatAmount(n, unit)} ${label(unit)}`;
    const notes = [t("adminNote", { amount: text(a.amount) })];
    if (a.repAmount !== null && a.repAmount !== a.amount) notes.push(t("repNote", { amount: text(a.repAmount) }));
    return notes;
  };
  const lineItems: FormItem[] = dailyLines.map((l) => ({
    // A total that is the sum of its group (the Kinza total) is shown as the group's headline, never typed.
    ...(derivedParts(l, dailyLines) !== null && l.sumOfGroup ? { derived: { group: l.sumOfGroup } } : {}),
    name: `line.${l.lineId}`,
    label: lineName(l),
    unitLabel: label(l.unit),
    mode: l.unit === "cases" ? "numeric" : "decimal",
    collection: l.kind === "collection",
    optional: isOptionalLine(l.createdOn, date),
    notes: adminNotes(l.lineId, l.unit),
    adminAmount: saved?.admin[l.lineId]?.amount,
    line: { lineId: l.lineId, code: l.code, unit: l.unit, kind: l.kind, groupCode: l.groupCode, sizeMl: l.sizeMl, packsPerCase: l.packsPerCase },
    group: l.groupCode ? { code: l.groupCode, label: groupName(l.groupCode, locale as Locale) } : undefined,
    sizeLabel: sizeLabel(l.sizeMl) ?? undefined,
  }));
  const contextKey = draftContextKey(
    dailyLines.map((l) => ({ lineId: l.lineId, code: l.code, unit: l.unit, kind: l.kind })),
    date,
  );
  // Only the focus items the admin chose to show on the close screen (off by default).
  const focusItems: FormItem[] = focusOn(view.focus, date)
    .filter((f) => f.showOnClose)
    .map((f) => ({
    name: `focus.${f.id}`,
    label: t("focusItemLabel", { name: focusName(f, locale as Locale) }),
    unitLabel: label(f.unit),
    mode: f.unit === "cases" ? "numeric" : "decimal",
  }));

  const initial: Record<string, string> = {};
  if (saved) {
    for (const l of dailyLines) {
      const n = saved.admin[l.lineId]?.repAmount ?? saved.lines[l.lineId];
      if (n !== undefined) initial[`line.${l.lineId}`] = inputValue(n, l.unit);
    }
    for (const f of focusOn(view.focus, date)) {
      const n = saved.focus[f.id];
      if (n !== undefined) initial[`focus.${f.id}`] = inputValue(n, f.unit);
    }
    // A close an admin's upload created holds zeros the rep never entered: his money and stock
    // fields start blank so he has to fill them (cash sales is required) before it is confirmed.
    // A close confirmed with sales only keeps its money fields blank ("not entered"), not 0.
    if (!saved.draft) {
      if (saved.moneyEntered) {
        for (const k of ["cashSales", "creditSales", "collections", "expenses"] as const) {
          initial[k] = inputValue(saved[k], "value");
        }
        // Collected by type: 0 is "not entered" (closes before the split hold 0), so it starts blank.
        for (const k of ["collectedCash", "collectedPos", "collectedTransfer"] as const) {
          const n = saved[k] ?? 0;
          if (n > 0) initial[k] = inputValue(n, "value");
        }
      }
      for (const k of ["loaded", "sold", "returned"] as const) initial[k] = inputValue(saved[k], "cases");
    }
  }
  const initialReturns: ReturnRow[] = (saved?.returns ?? []).map((r, key) => ({
    key,
    description: r.description,
    quantity: inputValue(r.quantity, "cases"),
    reason: r.reason,
    photos: r.photos,
  }));

  const title =
    date === today
      ? t("title")
      : t("titleDay", { date: `${d.getUTCDate()} ${fmt({ month: "long" }).format(d)}` });

  return (
    <>
      <AppHeader greeting={title} dateLine={dateLine} notificationsLabel={home("notifications")} />
      <CloseForm
        date={date}
        lineItems={lineItems}
        focusItems={focusItems}
        initial={initial}
        initialReturns={initialReturns}
        currencyLabel={label("value")}
        stockUnitLabel={label("cases")}
        vision={vision}
        stt={stt}
        noticeVersion={AI_NOTICE_VERSION}
        userKey={userKey}
        contextKey={contextKey}
        pastSellingDays={pastSellingDays}
        base={base}
        timeZone={ctx.timeZone}
        queuedId={isSubmissionKey(queuedParam) ? queuedParam : null}
      />
    </>
  );
}
