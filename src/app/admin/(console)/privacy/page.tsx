import { getLocale, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { requireRole } from "@/server/auth/guard";
import { erasableUsers } from "@/server/ops/erase";
import { getRetention, RETENTION_RANGE, type Retention } from "@/server/ops/retention";
import { Card } from "@/ui/admin/Card";
import { PageHeader } from "@/ui/admin/PageHeader";
import { fieldInput, fieldLabel, fieldOk, primaryButton } from "@/ui/admin/form-styles";
import { eraseAction, setRetentionAction } from "./actions";

export const dynamic = "force-dynamic";

const FIELDS: { key: keyof Retention; help: string }[] = [
  { key: "draftDays", help: "draftHelp" },
  { key: "usageDays", help: "usageHelp" },
  { key: "errorDays", help: "errorHelp" },
];
const ERASE_ERRORS = ["not_found", "confirm", "self"] as const;
const dangerButton =
  "inline-flex min-h-11 items-center justify-center rounded-[10px] bg-alert px-5 text-[14.5px] font-semibold text-white hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-alert";

/** The admin's privacy page (plan 4 F): retention choices, deleting a person's data on request, who sees what. */
export default async function PrivacyPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireRole(["admin"]);
  const [t, tu, locale, retention, people, sp] = await Promise.all([
    getTranslations("admin.privacy"),
    getTranslations("admin.users"),
    getLocale() as Promise<Locale>,
    getRetention(ctx),
    erasableUsers(ctx),
    searchParams,
  ]);
  const lead = locale === "ur" ? "leading-[2.2]" : "";
  const eraseError = ERASE_ERRORS.find((e) => e === sp.eraseError);
  return (
    <main className="flex flex-col gap-5">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <Card title={t("retention.title")}>
        <form action={setRetentionAction} className={`flex flex-col gap-4 px-5 pb-5 ${lead}`}>
          {sp.saved && <p role="status" className="m-0 rounded-lg bg-brand-tint px-4 py-3 text-[14.5px] text-brand">{t("retention.saved")}</p>}
          {sp.invalid && <p role="alert" className="m-0 rounded-lg bg-alert-tint px-4 py-3 text-[14.5px] text-alert">{t("retention.invalid")}</p>}
          <div className="grid grid-cols-3 items-start gap-4 max-[1100px]:grid-cols-1">
            {FIELDS.map(({ key, help }) => (
              <label key={key} className="block">
                <span className={fieldLabel}>{t(`retention.${key}`)}</span>
                <input
                  name={key}
                  type="number"
                  inputMode="numeric"
                  required
                  min={RETENTION_RANGE[key][0]}
                  max={RETENTION_RANGE[key][1]}
                  defaultValue={retention[key]}
                  aria-describedby={`${key}-help`}
                  className={`${fieldInput} ${fieldOk}`}
                />
                <span id={`${key}-help`} className="mt-1 block text-[12.5px] text-ink-2">{t(`retention.${help}`)}</span>
              </label>
            ))}
          </div>
          <div>
            <button type="submit" className={primaryButton}>{t("retention.save")}</button>
          </div>
        </form>
      </Card>
      <Card title={t("erase.title")}>
        <div className={`flex flex-col gap-4 px-5 pb-5 ${lead}`}>
          <p className="m-0 text-[14.5px] text-ink-2">{t("erase.body")}</p>
          {sp.erased && <p role="status" className="m-0 rounded-lg bg-brand-tint px-4 py-3 text-[14.5px] text-brand">{t("erase.done")}</p>}
          {eraseError && <p role="alert" className="m-0 rounded-lg bg-alert-tint px-4 py-3 text-[14.5px] text-alert">{t(`erase.errors.${eraseError}`)}</p>}
          {people.length === 0 ? (
            <p className="m-0 text-[14.5px] text-ink-2">{t("erase.none")}</p>
          ) : (
            <form action={eraseAction} className="grid grid-cols-[1fr_1fr_auto] items-end gap-4 max-[900px]:grid-cols-1">
              <label className="block">
                <span className={fieldLabel}>{t("erase.person")}</span>
                <select name="userId" required className={`${fieldInput} ${fieldOk}`}>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {`${p.name} (${p.login}) · ${tu(`roles.${p.role}`)}`}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className={fieldLabel}>{t("erase.confirm")}</span>
                <input name="confirm" required autoComplete="off" dir="ltr" className={`${fieldInput} ${fieldOk}`} />
              </label>
              <button type="submit" className={dangerButton}>{t("erase.submit")}</button>
            </form>
          )}
        </div>
      </Card>
      <Card title={t("who.title")}>
        <ul className={`m-0 flex list-none flex-col gap-2 px-5 pb-5 text-[14.5px] ${lead}`}>
          {(["rep", "supervisor", "admin", "owner"] as const).map((k) => (
            <li key={k}>{t(`who.${k}`)}</li>
          ))}
        </ul>
      </Card>
    </main>
  );
}
