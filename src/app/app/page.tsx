import { sellingDayNumber } from "@/domain/calendar";
import { getLocale, getTranslations } from "next-intl/server";
import { requireCtx } from "@/server/auth/guard";
import { getCompanyPrefs } from "@/server/repos/company";
import { focusName } from "@/domain/focus";
import { groupName, groupTotals, isDailyLine, lineName as localLineName } from "@/domain/lines";
import type { Locale } from "@/i18n/config";
import { unitLabel as labelFor } from "@/ui/unit-label";
import { getMonthView } from "@/server/repos/month-view";
import { getDisplayName } from "@/server/repos/profile";
import { currentDay } from "@/server/today";
import { formatAmount, formatPercent, type Unit } from "@/domain/money";
import { coverageNeed, coveragePct, coverageTiers } from "@/domain/coverage";
import { todayNeed } from "@/domain/pace";
import { loadScheme } from "@/server/repos/month-data";
import { AppHeader } from "@/ui/components/AppHeader";
import { InstallCard } from "@/ui/components/InstallGuide";
import { CoveragePanel } from "@/ui/components/CoveragePanel";
import { FocusList } from "@/ui/components/FocusList";
import { LineTabs } from "@/ui/components/LineTabs";
import { MonthCalendar } from "@/ui/components/MonthCalendar";
import { PrimaryLink } from "@/ui/components/PrimaryLink";
import { MslLink } from "@/ui/components/MslLink";
import { StatusChip } from "@/ui/components/StatusChip";
import { TodayPanel } from "@/ui/components/TodayPanel";
import { calendarCells, calendarSummary } from "@/ui/components/calendar-cells";
import { coverageNeedText, coverageSummary } from "@/ui/coverage-copy";
import { INTL_TAG } from "@/ui/intl-tag";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ line?: string | string[] }> }) {
  const ctx = await requireCtx();
  const [t, tSettings, tRoot, locale, params, prefs] = await Promise.all([
    getTranslations("home"),
    getTranslations("settings"),
    getTranslations(),
    getLocale(),
    searchParams,
    getCompanyPrefs(ctx),
  ]);
  const today = currentDay(ctx.timeZone);
  const [year, month] = today.split("-").map(Number) as [number, number];
  const [view, name] = await Promise.all([getMonthView(ctx, { year, month, today }), getDisplayName(ctx)]);

  const lineParam = Array.isArray(params.line) ? params.line[0] : params.line;
  const line = view.lines.find((l) => l.lineId === lineParam) ?? view.lines[0];
  const loc = locale as keyof typeof INTL_TAG;
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(INTL_TAG[loc] ?? "ar-EG", { ...o, numberingSystem: "latn", timeZone: "UTC" });
  const lineName = (l: { nameAr: string; nameEn: string; nameUr: string }) => localLineName(l, locale as Locale);

  const todayDate = new Date(`${today}T00:00:00Z`);
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: ctx.timeZone }).format(new Date()),
  );
  const greeting = t(hour < 12 ? "greetingMorning" : "greetingEvening", { name });
  const dateLine = t("dateLine", {
    weekday: fmt({ weekday: "long" }).format(todayDate),
    day: todayDate.getUTCDate(),
    month: fmt({ month: "long" }).format(todayDate),
    n: sellingDayNumber(view.counts),
    total: view.counts.total,
  });

  const tabs = view.lines.map((l) => ({
    id: l.lineId,
    name: lineName(l),
    pct: l.pace.pct === null ? "—" : formatPercent(l.achieved, l.target),
  }));

  // Category subtotals (the sum of each category's lines; computed, never stored): today and the month.
  const daily = view.lines.filter(isDailyLine);
  const todayAmounts = new Map(daily.map((l) => [l.lineId, l.days.find((d) => d.date === today)?.amount ?? 0]));
  const monthGroups = groupTotals(daily, new Map(daily.map((l) => [l.lineId, l.achieved])), new Map(daily.map((l) => [l.lineId, l.target])));
  const todayGroups = new Map(groupTotals(daily, todayAmounts).map((g) => [g.groupCode, g.total]));
  const groupRows = monthGroups.map((g) => {
    const label = labelFor((k) => tRoot(k as never), g.unit, prefs.currency);
    return {
      code: g.groupCode,
      name: groupName(g.groupCode, locale as Locale),
      month: t("groupMonth", { achieved: formatAmount(g.total, g.unit), target: formatAmount(g.target, g.unit), unit: label, pct: formatPercent(g.total, g.target) }),
      today: t("groupToday", { amount: formatAmount(todayGroups.get(g.groupCode) ?? 0, g.unit), unit: label }),
    };
  });
  const groupsCard =
    groupRows.length > 0 ? (
      <section aria-label={t("groupsLabel")} className="flex flex-col gap-1.5">
        <h2 className="m-0 px-1 text-[15px] font-bold">{t("groupsLabel")}</h2>
        <ul className="m-0 flex list-none flex-col rounded-[14px] border border-line bg-white p-0 px-4">
          {groupRows.map((g) => (
            <li key={g.code} className="flex min-h-11 flex-col justify-center border-t border-line-soft py-2 first:border-t-0">
              <span className="text-[14.5px] font-bold">{g.name}</span>
              <span className="text-[13px] text-ink-2">
                {g.today} · {g.month}
              </span>
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  const focusRows = view.focus.map((f) => {
    const remaining = Math.max(0, f.target - f.achieved);
    const rem = formatAmount(remaining, f.unit);
    const detail =
      remaining === 0
        ? t("focusDone")
        : f.perDay === null
          ? t("focusRemaining", { remaining: rem })
          : t.rich("focusRow", {
              perDay: formatAmount(f.perDay, f.unit),
              remaining: rem,
              b: (chunks) => <strong className="font-extrabold text-ink">{chunks}</strong>,
            });
    return { id: f.id, name: focusName(f, locale as Locale), detail };
  });

  if (!line) {
    return (
      <>
        <AppHeader greeting={greeting} dateLine={dateLine} notificationsLabel={t("notifications")} settingsLabel={tSettings("open")} />
        <main className="flex flex-1 flex-col gap-4 px-5 pb-4 pt-[18px]">
          <InstallCard />
          <p className="m-0 text-base text-ink-2">{t("noLines")}</p>
          <PrimaryLink href="/app/close">{t("close")}</PrimaryLink>
          <MslLink label={t("mslLink")} />
        </main>
      </>
    );
  }

  if (line.kind === "coverage") {
    const tiers = coverageTiers(await loadScheme(ctx, year, month), line.lineId);
    const info = line.coverage;
    const tc = await getTranslations("coverage");
    const need = info ? coverageNeed(info, tiers) : null;
    const summary = info
      ? coverageSummary(tc, info, fmt({ day: "numeric", month: "long" }).format(new Date(`${info.asOf}T00:00:00Z`)))
      : null;
    return (
      <>
        <AppHeader greeting={greeting} dateLine={dateLine} notificationsLabel={t("notifications")} settingsLabel={tSettings("open")}>
          <LineTabs lines={tabs} selectedId={line.lineId} label={t("tabsLabel")} />
        </AppHeader>
        <main className="flex flex-1 flex-col gap-4 px-5 pb-4 pt-[18px]">
          <InstallCard />
          <CoveragePanel
            label={t("lineLabel", { line: lineName(line) })}
            figures={summary?.figures ?? null}
            pct={info ? (coveragePct(info) ?? 0) : 0}
            lastUpdate={summary?.lastUpdate ?? null}
            need={info ? (need ? coverageNeedText(tc, need) : tiers.length > 0 ? tc("tiersDone") : null) : null}
            empty={tc("none")}
            updateHref="/app/coverage"
            updateLabel={tc("update")}
          />
          <FocusList title={t("focusTitle")} rows={focusRows} />
          <PrimaryLink href="/app/close">{t("close")}</PrimaryLink>
          <MslLink label={t("mslLink")} />
        </main>
      </>
    );
  }

  const unit: Unit = line.unit;
  const unitLabel = labelFor((k) => tRoot(k as never), unit, prefs.currency);
  const amt = (n: number) => formatAmount(n, unit);
  const { pace } = line;

  // Weekday header: catalog short names (Sunday 0) starting at the company's week start.
  const shortNames = t.raw("weekdaysShort") as string[];
  const weekdays: string[] = [];
  const fridayIndexes: number[] = [];
  for (let i = 0; i < 7; i++) {
    const wd = (view.weekStartsOn + i) % 7;
    weekdays.push(shortNames[wd] ?? "");
    if (wd === 5) fridayIndexes.push(i);
  }

  const cells = calendarCells(line, view.weekStartsOn);
  const hasMissing = line.days.some((d) => d.mark === "missing");
  const hasRecorded = line.days.some((d) => d.mark === "recorded");
  const need = todayNeed({
    isSellingDay: view.todaySelling,
    hasClosedToday: view.hasClosedToday,
    requiredDaily: pace.requiredDaily,
    nextDayRequired: line.nextDayRequired,
    noTarget: pace.status === "no_target",
  });
  const sum = calendarSummary(line);
  const summary =
    t(sum.key, { ...sum.values, month: fmt({ month: "long" }).format(todayDate), day: todayDate.getUTCDate() }) +
    (need.kind === "need" && need.amount !== null
      ? t("calendarSummaryRequired", { required: amt(need.amount), unit: unitLabel })
      : "");

  let panel: React.ReactNode = null;
  if (need.kind === "done") {
    panel = (
      <TodayPanel
        label={t("needLabel")}
        title={t("doneTitle")}
        sub={need.amount === null ? t("doneLast") : t("doneSub")}
        amount={need.amount === null ? null : amt(need.amount)}
        unitLabel={unitLabel}
      />
    );
  } else if (need.kind === "off") {
    panel = (
      <TodayPanel
        label={t("needLabel")}
        title={t("offTitle")}
        sub={need.amount === null ? null : t("offSub")}
        amount={need.amount === null ? null : amt(need.amount)}
        unitLabel={unitLabel}
      />
    );
  } else if (need.kind === "need" && need.amount !== null) {
    panel = (
      <TodayPanel
        label={t("needLabel")}
        title={t("needTitle")}
        sub={t("needSub", { remaining: amt(pace.remaining), left: view.counts.left })}
        amount={amt(need.amount)}
        unitLabel={unitLabel}
      />
    );
  }

  return (
    <>
      <AppHeader greeting={greeting} dateLine={dateLine} notificationsLabel={t("notifications")} settingsLabel={tSettings("open")}>
        <LineTabs lines={tabs} selectedId={line.lineId} label={t("tabsLabel")} />
      </AppHeader>
      <main className="flex flex-1 flex-col gap-4 px-5 pb-4 pt-[18px]">
          <InstallCard />
        {view.targetsFrom && (
          <p role="note" className="m-0 text-[13px] text-ink-2">
            {t("targetsCarried", { month: fmt({ month: "long" }).format(new Date(Date.UTC(view.targetsFrom.year, view.targetsFrom.month - 1, 1))) })}
          </p>
        )}
        <section aria-label={t("lineLabel", { line: lineName(line) })} className="flex flex-col gap-1.5">
          <div className="flex items-baseline gap-2.5">
            <span className="text-[46px] font-extrabold leading-none tracking-[-0.02em]">{amt(line.achieved)}</span>
            {line.target > 0 && (
              <span className="text-[14.5px] text-ink-2">
                {t("ofTarget", { target: amt(line.target), unit: unitLabel })}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip
              status={pace.status}
              behindText={t("behind", { gap: amt(Math.max(0, pace.gap)), unit: unitLabel })}
              aheadText={t("ahead")}
              noTargetText={t("noTarget")}
            />
            {pace.status !== "no_target" && (
              <span className="text-[13px] text-ink-2">{t("expected", { expected: amt(pace.expected) })}</span>
            )}
          </div>
        </section>

        {groupsCard}

        <MonthCalendar
          cells={cells}
          today={today}
          unit={unit}
          weekdays={weekdays}
          fridayIndexes={fridayIndexes}
          ariaLabel={summary}
          sectionLabel={t("daysLabel")}
          todayLabel={t("today")}
          missingLabel={(day) => t("missingLink", { day })}
          legend={{
            hit: t("legendHit"),
            below: t("legendBelow"),
            missing: hasMissing ? t("legendMissing") : null,
            recorded: hasRecorded ? t("legendRecorded") : null,
          }}
        />

        {panel}
        <FocusList title={t("focusTitle")} rows={focusRows} />
        <PrimaryLink href="/app/close">{t("close")}</PrimaryLink>
          <MslLink label={t("mslLink")} />
      </main>
    </>
  );
}
