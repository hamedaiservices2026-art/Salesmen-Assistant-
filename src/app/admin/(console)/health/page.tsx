import { getLocale, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { requireRole } from "@/server/auth/guard";
import { getHealth, type AiHealth, type ErrorGroup } from "@/server/ops/health";
import { Card } from "@/ui/admin/Card";
import { PageHeader } from "@/ui/admin/PageHeader";
import { INTL_TAG } from "@/ui/intl-tag";

export const dynamic = "force-dynamic";

const th = "whitespace-nowrap px-2 py-2.5 text-start text-[13px] font-semibold text-ink-2 first:ps-5 last:pe-5";
const td = "px-2 py-2.5 align-top text-[14px] first:ps-5 last:pe-5";
const AI_ROWS = ["ok", "fallback", "rateLimited", "providerError", "timeout", "invalid", "rejected"] as const;

/** The platform owner's health page (plan 4 F). A company admin is sent to his own home: it shows platform-wide rows. */
export default async function HealthPage() {
  const ctx = await requireRole(["owner"]);
  const [t, locale] = await Promise.all([getTranslations("admin.health"), getLocale() as Promise<Locale>]);
  const h = await getHealth(ctx);
  const tag = `${INTL_TAG[locale]}-u-nu-latn`;
  const nf = new Intl.NumberFormat(tag);
  const when = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone });
  const lead = locale === "ur" ? "leading-[2.2]" : "";
  const pct = (n: number, of: number) => t("ai.rate", { pct: of > 0 ? nf.format(Math.round((n / of) * 1000) / 10) : "0" });

  const errorTable = (title: string, groups: ErrorGroup[], total: number) => (
    <Card title={title} aside={t("errors.total", { count: nf.format(total) })} className="overflow-hidden">
      {groups.length === 0 ? (
        <p className={`m-0 px-5 pb-5 text-[14.5px] text-ink-2 ${lead}`}>{t("errors.none")}</p>
      ) : (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={title}>
          <table className="w-full min-w-[720px] border-collapse">
            <thead>
              <tr className="bg-canvas">
                <th scope="col" className={th}>{t("errors.cols.what")}</th>
                <th scope="col" className={th}>{t("errors.cols.where")}</th>
                <th scope="col" className={th}>{t("errors.cols.company")}</th>
                <th scope="col" className={th}>{t("errors.cols.count")}</th>
                <th scope="col" className={th}>{t("errors.cols.last")}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g, i) => (
                <tr key={i} className="border-t border-line-soft">
                  <td className={td}>
                    <span className="font-semibold text-ink" dir="ltr">{g.errorClass}</span>
                    {g.message && (
                      <span className="block break-all text-[13px] text-ink-2" dir="ltr">
                        {g.message}
                      </span>
                    )}
                  </td>
                  <td className={td}>
                    <span dir="ltr" className="break-all">{g.route}</span>
                    <span className="block text-[12px] text-ink-2">{g.source}</span>
                  </td>
                  <td className={td}><bdi>{g.companyName ?? t("errors.platform")}</bdi></td>
                  <td className={`${td} tabular-nums font-semibold`}>{nf.format(g.count)}</td>
                  <td className={`${td} whitespace-nowrap`}>{when.format(g.lastSeenAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );

  const aiList = (title: string, a: AiHealth) => (
    <div className="flex flex-col gap-2 rounded-[12px] border border-line p-4">
      <span className="text-[14px] font-semibold text-ink">{title}</span>
      <span className="text-[13px] text-ink-2">
        {t("ai.total")}: <b className="tabular-nums text-ink">{nf.format(a.total)}</b>
      </span>
      <ul className={`m-0 flex list-none flex-col gap-1 p-0 text-[13.5px] ${lead}`}>
        {AI_ROWS.map((k) => (
          <li key={k} className="flex justify-between gap-3">
            <span>{t(`ai.${k}`)}</span>
            <span className={`tabular-nums ${k !== "ok" && a[k] > 0 ? "font-semibold text-alert" : ""}`}>
              {nf.format(a[k])} · {pct(a[k], a.total)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );

  const line = (ok: boolean, text: string) => (
    <li className="flex items-start gap-2 text-[14.5px]">
      <span aria-hidden="true" className={`mt-1.5 inline-block size-2.5 shrink-0 rounded-full ${ok ? "bg-brand" : "bg-alert"}`} />
      <span>{text}</span>
    </li>
  );

  return (
    <main className="flex flex-col gap-5">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <p className={`m-0 text-[13px] text-ink-2 ${lead}`}>{t("errors.note")}</p>
      {errorTable(t("errors.day"), h.errors.day, h.errors.dayTotal)}
      {errorTable(t("errors.week"), h.errors.week, h.errors.weekTotal)}
      <Card title={t("ai.title")}>
        <div className="grid grid-cols-2 gap-4 px-5 pb-5 max-[900px]:grid-cols-1">
          {aiList(t("ai.day"), h.ai.day)}
          {aiList(t("ai.week"), h.ai.week)}
        </div>
      </Card>
      <div className="grid grid-cols-2 gap-5 max-[900px]:grid-cols-1">
        <Card title={t("db.title")}>
          <ul className={`m-0 flex list-none flex-col gap-2 px-5 pb-5 ${lead}`}>
            {line(h.database.ok, h.database.ok ? t("db.ok", { ms: nf.format(h.database.latencyMs ?? 0) }) : t("db.down"))}
            {line(
              h.database.migrationsApplied !== null && h.database.migrationsApplied === h.database.migrationsExpected,
              t("db.migrations", {
                applied: h.database.migrationsApplied === null ? t("db.unknown") : nf.format(h.database.migrationsApplied),
                expected: h.database.migrationsExpected === null ? t("db.unknown") : nf.format(h.database.migrationsExpected),
                latest: h.database.latestMigration ?? t("db.unknown"),
              }),
            )}
            {line(true, t(`db.${h.database.driver}`))}
          </ul>
        </Card>
        <Card title={t("cron.title")}>
          <ul className={`m-0 flex list-none flex-col gap-2 px-5 pb-5 ${lead}`}>
            {h.cron.lastAt ? line(h.cron.ok !== false, `${t("cron.last", { when: when.format(h.cron.lastAt) })} · ${h.cron.ok === false ? t("cron.failed") : t("cron.ok")}`) : line(false, t("cron.never"))}
            {!h.cron.configured && line(false, t("cron.noSecret"))}
          </ul>
        </Card>
        <Card title={t("alert.title")}>
          <p className={`m-0 px-5 pb-5 text-[14.5px] ${h.alert ? "text-ink" : "text-ink-2"} ${lead}`}>{h.alert ? t("alert.on") : t("alert.off")}</p>
        </Card>
        <Card title={t("push.title")}>
          <ul className={`m-0 flex list-none flex-col gap-2 px-5 pb-5 ${lead}`}>
            {line(h.push, h.push ? t("push.on") : t("push.off"))}
            {line(h.storage.ok, t(h.storage.ok ? "storage.ok" : "storage.bad", { driver: h.storage.driver }))}
          </ul>
        </Card>
      </div>
      <Card title={t("settings.title")} aside={t("settings.note")}>
        <ul className={`m-0 grid list-none grid-cols-2 gap-x-6 gap-y-2 px-5 pb-5 max-[900px]:grid-cols-1 ${lead}`}>
          {h.keys.map((k) => (
            <li key={k.name} className="flex items-center justify-between gap-3 border-t border-line-soft py-2 text-[14px]">
              <span dir="ltr">{k.name}</span>
              <span className={`font-semibold ${k.good ? "text-ink" : "text-alert"}`}>
                {k.set ? t("settings.set") : t("settings.notSet")}
                {!k.good && ` · ${t("settings.warn")}`}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </main>
  );
}
