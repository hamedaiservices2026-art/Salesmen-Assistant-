import { getTranslations } from "next-intl/server";
import { componentLabel } from "@/domain/commission";
import { focusName } from "@/domain/focus";
import { categoryRefs, groupName, lineName, sizeLabel } from "@/domain/lines";
import { formatAmount, type Currency, type Unit } from "@/domain/money";
import type { Locale } from "@/i18n/config";
import type { Statement } from "@/server/repos/statement";
import { explainResult } from "@/ui/commission-copy";
import { INTL_TAG } from "@/ui/intl-tag";
import { unitLabel } from "@/ui/unit-label";

const card = "flex flex-col gap-2 rounded-[14px] border border-line bg-white px-4 py-3.5 break-inside-avoid print:border-ink-2";
const th = "border-b border-line px-2 py-2 text-start text-[12.5px] font-semibold text-ink-2";
const td = "border-b border-line-soft px-2 py-2 text-[14px] tabular-nums";

/**
 * The monthly statement of one rep, shared by the rep app and the admin console: sales against
 * target by category, the days, the money entered, the commission item by item as the engine
 * computed it, and the day-by-day table. Laid out for a phone and for print.
 */
export async function StatementView({ st, locale, currency }: { st: Statement; locale: Locale; currency: Currency }) {
  const [t, tRoot] = await Promise.all([getTranslations("statement"), getTranslations()]);
  const tag = INTL_TAG[locale] ?? "ar-EG";
  const monthText = (y: number, m: number) =>
    new Intl.DateTimeFormat(tag, { month: "long", year: "numeric", numberingSystem: "latn", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
  const dayFmt = new Intl.DateTimeFormat(tag, { weekday: "short", day: "numeric", numberingSystem: "latn", timeZone: "UTC" });
  const unit = (u: Unit) => unitLabel((k) => tRoot(k as never), u, currency);
  const lineOf = new Map(st.lines.map((l) => [l.lineId, l]));
  const nameOf = (id: string) => {
    const l = lineOf.get(id);
    if (!l) return "";
    const name = lineName(l, locale);
    const size = sizeLabel(l.sizeMl);
    return size && !name.includes(String(l.sizeMl)) ? `${name} ${size}` : name;
  };
  const amount = (n: number, u: Unit) => (
    <>
      <bdi dir="ltr">{formatAmount(n, u)}</bdi> <span className="text-[12px] font-medium text-ink-2">{unit(u)}</span>
    </>
  );
  const pct = (p: number | null) => <bdi dir="ltr">{p === null ? "—" : `${p}%`}</bdi>;

  // Commission sentences, with the names the rep knows.
  const names: Record<string, string> = {};
  const units: Record<string, Unit> = {};
  for (const l of st.lines) {
    names[l.lineId] = nameOf(l.lineId);
    units[l.lineId] = l.unit;
  }
  for (const f of st.focus) {
    names[f.id] = focusName(f, locale);
    units[f.id] = f.unit;
  }
  for (const g of categoryRefs(st.lines, locale)) {
    names[g.id] = g.name;
    units[g.id] = g.unit;
  }
  const labels = new Map((st.scheme?.components ?? []).map((c) => [c.id, componentLabel(c, locale)]));
  for (const c of st.scheme?.components ?? []) if (c.type === "gate") names[c.id] = labels.get(c.id)!;
  const fmt = (n: number, id?: string) => formatAmount(n, (id && units[id]) || "cases");
  const carried = st.scheme && (st.scheme.from.year !== st.year || st.scheme.from.month !== st.month);
  const dailyGroups = st.groups;
  const ungroupedDaily = st.lines.filter((l) => l.kind === "sales" && !l.groupCode && !(l.sumOfGroup && dailyGroups.some((g) => g.groupCode === l.sumOfGroup)));

  return (
    <div className="statement flex flex-col gap-4">
      <section aria-label={t("title")} className="flex flex-col gap-1 rounded-[14px] bg-brand-tint px-4 py-3.5 print:bg-white">
        <h2 className="m-0 text-[17px] font-bold">
          {t("sub", { name: st.rep.name, month: monthText(st.year, st.month) })}
        </h2>
        <p className="m-0 text-[13px] text-ink-2">{st.current ? t("soFar") : t("final")}</p>
        <p className="m-0 text-[13px] text-ink-2">
          {st.scheme
            ? carried
              ? t("schemeCarried", { name: st.scheme.name, month: monthText(st.scheme.from.year, st.scheme.from.month) })
              : t("scheme", { name: st.scheme.name })
            : t("noScheme")}
        </p>
        {st.targetsFrom && <p className="m-0 text-[13px] text-ink-2">{t("targetsCarried", { month: monthText(st.targetsFrom.year, st.targetsFrom.month) })}</p>}
        <div className="mt-1.5 flex items-baseline justify-between gap-3 border-t border-line pt-2.5">
          <span className="text-[14px] font-medium text-ink-2">{st.current ? t("commissionSoFar") : t("commissionTotal")}</span>
          <span className="text-[22px] font-extrabold text-brand" data-testid="statement-total">
            {st.tooLarge ? <span className="text-[13px] text-alert">{t("tooLarge")}</span> : st.commission ? amount(st.commission.total, "value") : "—"}
          </span>
        </div>
      </section>

      <section aria-label={t("salesTitle")} className={card}>
        <h2 className="m-0 text-base font-bold">{t("salesTitle")}</h2>
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th scope="col" className={th}>{t("colLine")}</th>
                <th scope="col" className={th}>{t("colTarget")}</th>
                <th scope="col" className={th}>{t("colAchieved")}</th>
                <th scope="col" className={th}>{t("colPct")}</th>
              </tr>
            </thead>
            {st.sections.map((sec) => {
              const cat = sec.groupCode ? groupName(sec.groupCode, locale) : t("other");
              return (
                <tbody key={sec.groupCode ?? "-"}>
                  {(sec.groupCode !== null || st.sections.length > 1) && (
                    <tr>
                    <th scope="rowgroup" colSpan={4} className="px-2 pb-1 pt-3 text-start text-[13px] font-bold text-brand">
                      {cat}
                    </th>
                  </tr>
                  )}
                  {sec.lines.map((r) => {
                    const l = lineOf.get(r.lineId)!;
                    return (
                      <tr key={r.lineId}>
                        <th scope="row" className={`${td} text-start font-medium`}>
                          {nameOf(r.lineId)}
                          {l.sumOfGroup && sec.groupCode === l.sumOfGroup && <span className="block text-[12px] font-normal text-ink-2">{t("totalLine")}</span>}
                          {!l.active && <span className="block text-[12px] font-normal text-ink-2">{t("inactive")}</span>}
                        </th>
                        <td className={td}>{amount(r.target, l.unit)}</td>
                        <td className={td}>{amount(r.achieved, l.unit)}</td>
                        <td className={`${td} font-bold`}>{pct(r.pct)}</td>
                      </tr>
                    );
                  })}
                  {sec.subtotal && (
                    <tr className="bg-canvas print:bg-white">
                      <th scope="row" className={`${td} text-start font-bold`}>
                        {t("subtotal", { group: cat })}
                        {sec.subtotal.targetSet && (
                          <span className="block text-[12px] font-normal text-ink-2">
                            {t("categoryTargetSet", { sum: formatAmount(sec.subtotal.targetSum, sec.subtotal.unit) })}
                          </span>
                        )}
                      </th>
                      <td className={`${td} font-bold`}>{amount(sec.subtotal.target, sec.subtotal.unit)}</td>
                      <td className={`${td} font-bold`}>{amount(sec.subtotal.achieved, sec.subtotal.unit)}</td>
                      <td className={`${td} font-bold`}>{pct(sec.subtotal.pct)}</td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      </section>

      <section aria-label={t("daysTitle")} className={card}>
        <h2 className="m-0 text-base font-bold">{t("daysTitle")}</h2>
        <dl className="m-0 grid grid-cols-2 gap-2">
          {(
            [
              ["daysSelling", st.days.counts.selling],
              ["daysClosed", st.days.counts.closed],
              ["daysMissing", st.days.counts.missing],
              ["daysOpen", st.days.counts.open],
            ] as const
          ).map(([k, n]) => (
            <div key={k} className="flex flex-col gap-px rounded-[10px] bg-canvas px-3 py-2 print:bg-white">
              <dt className="text-[12.5px] text-ink-2">{t(k)}</dt>
              <dd className="m-0 text-[17px] font-bold tabular-nums" data-testid={`statement-${k}`}>
                <bdi dir="ltr">{n}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-label={t("moneyTitle")} className={card}>
        <h2 className="m-0 text-base font-bold">{t("moneyTitle")}</h2>
        {st.money.daysEntered === 0 ? (
          <p className="m-0 text-[14px] text-ink-2" data-testid="statement-money-none">{t("moneyNone")}</p>
        ) : (
          <>
            <dl className="m-0 flex flex-col gap-1.5">
              {(
                [
                  ["moneyCash", st.money.cashSales],
                  ["moneyCredit", st.money.creditSales],
                  ["moneyCollections", st.money.collections],
                  ...(st.money.collectedCash + st.money.collectedPos + st.money.collectedTransfer > 0
                    ? ([
                        ["moneyCollectedCash", st.money.collectedCash],
                        ["moneyCollectedPos", st.money.collectedPos],
                        ["moneyCollectedTransfer", st.money.collectedTransfer],
                      ] as const)
                    : []),
                  ["moneyExpenses", st.money.expenses],
                  ["moneyHandOver", st.money.cashToHandOver],
                ] as const
              ).map(([k, n]) => (
                <div key={k} className="flex items-baseline justify-between gap-3">
                  <dt className="text-[14px] text-ink-2">{t(k)}</dt>
                  <dd className="m-0 text-[15px] font-bold tabular-nums">{amount(n, "value")}</dd>
                </div>
              ))}
            </dl>
            {st.money.daysNotEntered > 0 && <p className="m-0 text-[13px] text-ink-2">{t("moneySome", { n: st.money.daysNotEntered })}</p>}
          </>
        )}
      </section>

      <section aria-label={t("commissionTitle")} className={card}>
        <h2 className="m-0 text-base font-bold">{t("commissionTitle")}</h2>
        {st.tooLarge ? (
          <p className="m-0 text-[14px] text-alert">{t("tooLarge")}</p>
        ) : !st.commission ? (
          <p className="m-0 text-[14px] text-ink-2">{t("noScheme")}</p>
        ) : (
          <ul className="m-0 list-none p-0" data-testid="statement-commission">
            {st.commission.results.map((r) => (
              <li key={r.componentId} className="flex items-center justify-between gap-3 border-b border-line-soft py-2.5 break-inside-avoid">
                <div className="flex min-w-0 flex-col gap-px">
                  <span className="text-[14.5px] font-semibold">{labels.get(r.componentId) ?? r.label}</span>
                  <span className="text-[13px] text-ink-2">{explainResult(r, (k, v) => t(k as never, v as never), names, fmt)}</span>
                </div>
                <span className="whitespace-nowrap text-[15px] font-bold">{amount(r.amount, "value")}</span>
              </li>
            ))}
            <li className="flex items-center justify-between gap-3 pt-2.5">
              <span className="text-[15px] font-bold">{st.current ? t("commissionSoFar") : t("commissionTotal")}</span>
              <span className="whitespace-nowrap text-[17px] font-extrabold text-brand">{amount(st.commission.total, "value")}</span>
            </li>
          </ul>
        )}
      </section>

      <section aria-label={t("dailyTitle")} className={card}>
        <h2 className="m-0 text-base font-bold">{t("dailyTitle")}</h2>
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full border-collapse" data-testid="statement-daily">
            <thead>
              <tr>
                <th scope="col" className={th}>{t("colDate")}</th>
                {dailyGroups.map((g) => (
                  <th key={g.groupCode} scope="col" className={th}>{groupName(g.groupCode, locale)}</th>
                ))}
                {ungroupedDaily.map((l) => (
                  <th key={l.lineId} scope="col" className={th}>{nameOf(l.lineId)}</th>
                ))}
                <th scope="col" className={th}>{t("colStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {st.days.rows.map((d) => {
                const has = d.status === "closed" || d.status === "open";
                return (
                  <tr key={d.date} className={d.status === "missing" ? "bg-alert-tint print:bg-white" : d.selling ? "" : "text-ink-2"}>
                    <th scope="row" className={`${td} whitespace-nowrap text-start font-medium`}>{dayFmt.format(new Date(`${d.date}T00:00:00Z`))}</th>
                    {dailyGroups.map((g) => (
                      <td key={g.groupCode} className={td}>
                        <bdi dir="ltr">{has ? formatAmount(d.groups[g.groupCode] ?? 0, g.unit) : ""}</bdi>
                      </td>
                    ))}
                    {ungroupedDaily.map((l) => (
                      <td key={l.lineId} className={td}>
                        <bdi dir="ltr">{d.lines[l.lineId] === undefined ? "" : formatAmount(d.lines[l.lineId]!, l.unit)}</bdi>
                      </td>
                    ))}
                    <td className={`${td} whitespace-nowrap ${d.status === "missing" ? "font-semibold text-alert" : ""}`}>
                      {t(`status.${d.status}`)}
                      {has && d.moneyEntered === false && <span className="block text-[12px] text-ink-2">{t("moneyNo")}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
