import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { INTL_TAG } from "@/ui/intl-tag";

const select =
  "block min-h-11 w-full rounded-lg border border-line bg-white px-3 text-[15px] text-ink focus:border-brand focus:outline-2 focus:outline-brand";

/**
 * Which statement to show: a plain GET form (works without JavaScript), a rep list for a supervisor
 * or an admin, and the months. Hidden on paper.
 */
export async function StatementPicker({
  action,
  locale,
  reps,
  repId,
  selfId,
  months,
  ym,
}: {
  action: string;
  locale: Locale;
  reps: { id: string; name: string; active: boolean }[] | null;
  repId: string;
  selfId: string;
  months: { year: number; month: number }[];
  ym: string;
}) {
  const t = await getTranslations("statement");
  const fmt = new Intl.DateTimeFormat(INTL_TAG[locale] ?? "ar-EG", { month: "long", year: "numeric", numberingSystem: "latn", timeZone: "UTC" });
  const key = (m: { year: number; month: number }) => `${m.year}-${String(m.month).padStart(2, "0")}`;
  return (
    <form method="get" action={action} aria-label={t("pickLabel")} className="no-print flex flex-wrap items-end gap-3 print:hidden">
      {reps && (
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-[13px] font-medium text-ink-2">
          {t("pickRep")}
          <select name="rep" defaultValue={repId} className={select}>
            {reps.map((r) => (
              <option key={r.id} value={r.id}>
                {r.id === selfId ? t("pickSelf", { name: r.name }) : r.active ? r.name : t("pickInactive", { name: r.name })}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex min-w-[10rem] flex-1 flex-col gap-1 text-[13px] font-medium text-ink-2">
        {t("pickMonth")}
        <select name="ym" defaultValue={ym} className={select}>
          {months.map((m) => (
            <option key={key(m)} value={key(m)}>
              {fmt.format(new Date(Date.UTC(m.year, m.month - 1, 1)))}
            </option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        className="inline-flex min-h-11 items-center justify-center rounded-[10px] bg-brand px-5 text-[14.5px] font-semibold text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        {t("pickShow")}
      </button>
    </form>
  );
}
