import { getLocale, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { requireRole } from "@/server/auth/guard";
import { listAccess, recentAudit } from "@/server/ops/access";
import { Card } from "@/ui/admin/Card";
import { PageHeader } from "@/ui/admin/PageHeader";
import { secondaryButton } from "@/ui/admin/form-styles";
import { INTL_TAG } from "@/ui/intl-tag";
import { setAccountActiveAction, signOutEverywhereAction } from "./actions";
import { AdminLinkButton } from "./link-button";

export const dynamic = "force-dynamic";

const th = "whitespace-nowrap px-2 py-2.5 text-start text-[13px] font-semibold text-ink-2 first:ps-5 last:pe-5";
const td = "px-2 py-2.5 align-top text-[14px] first:ps-5 last:pe-5";
const DONE = ["signedOut", "disabled", "enabled"] as const;
const ERRORS = ["not_found", "self", "last_admin", "last_owner", "erased"] as const;

/**
 * The access review (plan 4 F). An admin: his company's reps, supervisors and admins. The owner:
 * every company admin and platform owner. Each row: role, last sign-in, signed-in devices, and
 * "sign out everywhere" and "turn off / on" (reversible), with the rules of `@/server/ops/access`.
 */
export default async function AccessPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireRole(["admin", "owner"]);
  const [t, tu, locale, rows, audit, sp] = await Promise.all([
    getTranslations("admin.access"),
    getTranslations("admin.users"),
    getLocale() as Promise<Locale>,
    listAccess(ctx),
    recentAudit(ctx),
    searchParams,
  ]);
  const tag = `${INTL_TAG[locale]}-u-nu-latn`;
  const when = new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.timeZone });
  const nf = new Intl.NumberFormat(tag);
  const done = DONE.find((d) => d === sp.done);
  const error = ERRORS.find((e) => e === sp.error);
  const owner = ctx.role === "owner";
  const lead = locale === "ur" ? "leading-[2.2]" : "";
  return (
    <main className="flex flex-col gap-5">
      <PageHeader title={t("title")} subtitle={owner ? t("ownerSubtitle") : t("subtitle")} />
      {done && (
        <p role="status" className="m-0 rounded-lg bg-brand-tint px-4 py-3 text-[14.5px] text-brand">{t(`done.${done}`)}</p>
      )}
      {error && (
        <p role="alert" className="m-0 rounded-lg bg-alert-tint px-4 py-3 text-[14.5px] text-alert">{t(`errors.${error}`)}</p>
      )}
      <Card title={t("listTitle")} aside={nf.format(rows.length)} className="overflow-hidden">
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("listTitle")}>
          <table className={`w-full min-w-[860px] border-collapse ${lead}`}>
            <thead>
              <tr className="bg-canvas">
                <th scope="col" className={th}>{t("cols.name")}</th>
                <th scope="col" className={th}>{t("cols.role")}</th>
                {owner && <th scope="col" className={th}>{t("cols.company")}</th>}
                <th scope="col" className={th}>{t("cols.lastSignIn")}</th>
                <th scope="col" className={th}>{t("cols.devices")}</th>
                <th scope="col" className={th}>{t("cols.status")}</th>
                <th scope="col" className={th}>{t("cols.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line-soft" data-login={r.login}>
                  <th scope="row" className={`${td} text-start font-semibold text-ink`}>
                    <bdi>{r.name}</bdi>
                    {r.self && <span className="ms-2 text-[12px] font-normal text-ink-2">({t("you")})</span>}
                    <span className="block text-[12.5px] font-normal text-ink-2" dir="ltr">{r.login}</span>
                  </th>
                  <td className={td}>{tu(`roles.${r.role}`)}</td>
                  {owner && <td className={td}><bdi>{r.companyName}</bdi></td>}
                  <td className={`${td} whitespace-nowrap`}>{r.lastSignInAt ? when.format(r.lastSignInAt) : t("never")}</td>
                  <td className={`${td} tabular-nums`}>{nf.format(r.sessions)}</td>
                  <td className={td}>{r.erased ? t("erased") : r.active ? t("active") : t("disabled")}</td>
                  <td className={td}>
                    {!r.self && !r.erased && (
                      <div className="flex flex-wrap gap-2">
                        {r.sessions > 0 && (
                          <form action={signOutEverywhereAction}>
                            <input type="hidden" name="userId" value={r.id} />
                            <button type="submit" className={secondaryButton}>{t("signOut")}</button>
                          </form>
                        )}
                        <form action={setAccountActiveAction}>
                          <input type="hidden" name="userId" value={r.id} />
                          <input type="hidden" name="active" value={r.active ? "false" : "true"} />
                          <button type="submit" className={secondaryButton}>{r.active ? t("disable") : t("enable")}</button>
                        </form>
                        {owner && r.role === "admin" && r.active && <AdminLinkButton userId={r.id} name={r.name} />}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title={t("audit.title")}>
        {audit.length === 0 ? (
          <p className={`m-0 px-5 pb-5 text-[14.5px] text-ink-2 ${lead}`}>{t("audit.none")}</p>
        ) : (
          <ul className={`m-0 flex list-none flex-col px-5 pb-4 ${lead}`}>
            {audit.map((a, i) => (
              <li key={i} className="flex min-h-10 flex-wrap items-center justify-between gap-3 border-t border-line-soft py-2 text-[14px]">
                <span>
                  {t(`audit.actions.${a.action}`)} · {tu(`roles.${a.actorRole}`)}
                </span>
                <span className="whitespace-nowrap text-ink-2">{when.format(a.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </main>
  );
}
