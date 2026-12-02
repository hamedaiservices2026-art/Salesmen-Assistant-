import Link from "next/link";
import { ChevronLeft, CircleCheck, Clock } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { formatAmount, type Currency, type Unit } from "@/domain/money";
import type { TeamBoard as Board } from "@/server/repos/team-board";
import { StatusChip } from "@/ui/components/StatusChip";
import { unitLabel } from "@/ui/unit-label";

/**
 * The supervisor's "today" board: who has closed today (not closed first), each category's sales
 * today against what was needed, the month against the expected pace, and days closed without
 * money. Each rep opens his monthly statement (read only).
 */
export async function TeamBoard({
  board,
  entryName,
  currency,
  formatDate,
}: {
  board: Board;
  /** The category's or line's name in the reader's language. */
  entryName: (e: { groupCode: string | null; lineId: string | null }) => string;
  currency: Currency;
  formatDate: (date: string) => string;
}) {
  const [t, tRoot, home] = await Promise.all([getTranslations("team.board"), getTranslations(), getTranslations("home")]);
  const unit = (u: Unit) => unitLabel((k) => tRoot(k as never), u, currency);
  const amt = (n: number, u: Unit) => <bdi dir="ltr">{formatAmount(n, u)}</bdi>;

  return (
    <section aria-labelledby="h-board" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="h-board" className="m-0 text-[17px] font-bold">
          {t("title")}
        </h2>
        <p data-testid="board-summary" className="m-0 text-[14px] font-semibold text-ink-2">
          {t("summary", { closed: board.summary.closed, total: board.summary.total })}
        </p>
      </div>
      {!board.todaySelling && <p className="m-0 text-[14px] text-ink-2">{t("dayOff")}</p>}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {board.reps.map((rep) => (
          <li key={rep.repId}>
            <article
              aria-label={t("repLabel", { name: rep.name })}
              data-testid="board-rep"
              data-rep={rep.repId}
              data-closed={rep.closedToday ? "yes" : "no"}
              className="flex flex-col gap-2.5 rounded-[14px] border border-line px-4 py-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="m-0 text-[16px] font-bold">
                  <bdi>{rep.name}</bdi>
                </h3>
                {rep.closedToday ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-brand-tint px-2.5 py-1 text-[13px] font-bold text-brand">
                    <CircleCheck aria-hidden="true" size={15} strokeWidth={2} />
                    {t("closed")}
                  </span>
                ) : (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] font-bold ${board.todaySelling ? "bg-alert-tint text-alert" : "bg-brand-tint text-ink-2"}`}
                  >
                    <Clock aria-hidden="true" size={15} strokeWidth={2} />
                    {t("notClosed")}
                  </span>
                )}
              </div>
              {!rep.closedToday && (
                <p className="m-0 text-[13px] text-ink-2">{rep.lastClose ? t("lastClose", { date: formatDate(rep.lastClose) }) : t("neverClosed")}</p>
              )}
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {rep.entries.map((e) => (
                  <li key={e.key} className="flex flex-col gap-1 border-t border-line-soft pt-2 first:border-t-0 first:pt-0">
                    <p className="m-0 flex flex-wrap items-baseline justify-between gap-x-3 text-[14.5px] font-semibold">
                      <span>{entryName(e)}</span>
                      <span className="text-[13.5px] tabular-nums">
                        {e.today !== null ? t.rich("todayAmount", { amount: () => amt(e.today!, e.unit), unit: unit(e.unit) }) : t("todayNone")}
                        {e.needToday !== null && (
                          <span className="text-ink-2"> · {t.rich("need", { amount: () => amt(e.needToday!, e.unit), unit: unit(e.unit) })}</span>
                        )}
                      </span>
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ink-2 tabular-nums">
                      <span>
                        {e.target > 0
                          ? t.rich("month", { achieved: () => amt(e.achieved, e.unit), target: () => amt(e.target, e.unit), unit: unit(e.unit), pct: e.pct ?? 0 })
                          : t.rich("monthNoTarget", { achieved: () => amt(e.achieved, e.unit), unit: unit(e.unit) })}
                        {e.target > 0 && <> · {t.rich("expected", { amount: () => amt(e.expected, e.unit) })}</>}
                      </span>
                      <StatusChip
                        status={e.status}
                        behindText={home("behind", { gap: formatAmount(Math.max(0, e.expected - e.achieved), e.unit), unit: unit(e.unit) })}
                        aheadText={home("ahead")}
                        noTargetText=""
                      />
                    </div>
                  </li>
                ))}
              </ul>
              {rep.daysWithoutMoney > 0 && <p className="m-0 text-[13px] text-ink-2">{t("noMoney", { n: rep.daysWithoutMoney })}</p>}
              <Link
                href={`/app/statement?rep=${encodeURIComponent(rep.repId)}`}
                className="flex min-h-11 items-center justify-between gap-2 border-t border-line-soft pt-1 text-[14px] font-semibold text-brand no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
              >
                {tRoot("statement.open")}
                <ChevronLeft aria-hidden="true" size={18} strokeWidth={1.8} className="ltr:rotate-180" />
              </Link>
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
