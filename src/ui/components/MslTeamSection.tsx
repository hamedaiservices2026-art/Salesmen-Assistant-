import { getTranslations } from "next-intl/server";
import { formatHundredths } from "@/domain/msl/tdp";
import type { RepTdp } from "@/server/msl/dashboard";

/** The supervisor's MSL / TDP section on /app/team: his reps' MSI reviews this month, lowest TDP first. */
export async function MslTeamSection({ reps, today }: { reps: RepTdp[]; today: { visits: number; soldMsl: number; gainedH: number } }) {
  const t = await getTranslations("team.msl");
  const pct = (h: number | null) => (h === null ? "—" : formatHundredths(h));
  const pts = (h: number) => formatHundredths(h).replace("%", "");
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2" data-testid="team-msl">
      <h2 className="m-0 text-[17px] font-bold">{t("title")}</h2>
      <p className="m-0 text-[14px] text-ink-2">{t("today", { visits: today.visits, sold: today.soldMsl, gained: pts(today.gainedH) })}</p>
      {reps.length === 0 ? (
        <p className="m-0 text-[14px] text-ink-2">{t("empty")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col rounded-[14px] border border-line bg-white p-0 px-4">
          {reps.map((r) => (
            <li key={r.userId} className="flex min-h-11 flex-col justify-center border-t border-line-soft py-2 first:border-t-0">
              <span className="text-[14.5px] font-bold">
                <bdi>{r.name}</bdi>
              </span>
              <span className="text-[13px] text-ink-2">
                {t("cols.visits")}: {r.visits} · {t("cols.avg")}: {pct(r.avgBeforeH)} · {t("cols.soldToday")}: {r.soldToday} · {t("cols.gainedToday")}: +{pts(r.gainedTodayH)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
