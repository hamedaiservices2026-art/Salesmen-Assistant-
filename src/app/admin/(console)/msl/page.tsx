import { getTranslations } from "next-intl/server";
import { MSL_CATEGORIES } from "@/domain/msl/category";
import { formatHundredths } from "@/domain/msl/tdp";
import { requireRole } from "@/server/auth/guard";
import { getMslSettings } from "@/server/msl/catalog";
import { mslOverview, type Ratio } from "@/server/msl/dashboard";
import { currentDay } from "@/server/today";
import { Card } from "@/ui/admin/Card";
import { PageHeader } from "@/ui/admin/PageHeader";
import { fieldInput, fieldLabel, primaryButton, secondaryButton } from "@/ui/admin/form-styles";
import { saveMslSettingsAction, setSkuCategoryAction } from "./actions";
import { MslUploadCard } from "./msl-upload-card";

const th = "whitespace-nowrap px-4 py-2.5 text-start font-semibold";
const td = "px-4 py-2.5";
const bpText = (bp: number | null) => (bp === null ? "" : formatHundredths(bp).replace("%", ""));

export default async function AdminMslPage({ searchParams }: { searchParams: Promise<{ settings?: string; map?: string }> }) {
  const ctx = await requireRole(["admin"]);
  const today = currentDay(ctx.timeZone);
  const [t, tm, tt, params, o, settings] = await Promise.all([getTranslations("admin.msl"), getTranslations("msl"), getTranslations("team.msl"), searchParams, mslOverview(ctx, { today }), getMslSettings(ctx)]);
  const pct = (h: number | null) => (h === null ? "—" : formatHundredths(h));
  const ratio = (r: Ratio) => t("ratio", { actual: r.actual, target: r.target, pct: pct(r.pctH) });
  const cat = (c: string | null) => (c ? tm(`cat.${c}` as never) : tm("cat.other"));

  const trendBatches = [...new Map(o.routeTrend.map((p) => [p.batchId, p])).values()];
  const trendRoutes = [...new Set(o.routeTrend.map((p) => p.route))];

  return (
    <main className="flex flex-col gap-5">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      {!o.batch && <p className="m-0 rounded-xl border border-line bg-white px-5 py-4 text-[14.5px] text-ink-2">{t("noFile")}</p>}
      {o.batch && o.overall && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card title={t("overall")} aside={t("file", { name: o.batch.fileName })}>
            <div className="flex flex-col gap-1 px-5 pb-5" data-testid="msl-overall">
              <p className="m-0 text-[34px] font-extrabold tabular-nums">{pct(o.overall.pctH)}</p>
              <p className="m-0 text-[14px] text-ink-2">{ratio(o.overall)}</p>
              {o.uncategorised > 0 && <p className="m-0 text-[13.5px] text-alert">{t("uncategorised", { count: o.uncategorised })}</p>}
            </div>
          </Card>
          <Card title={t("byCategory")}>
            <ul className="m-0 flex list-none flex-col gap-2 px-5 pb-5">
              {o.byCategory.map((c) => (
                <li key={c.category} className="flex justify-between text-[14.5px]">
                  <span className="font-semibold">{cat(c.category)}</span>
                  <span className="tabular-nums text-ink-2">{ratio(c.ratio)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <MslUploadCard />
        <Card title={t("settingsTitle")}>
          <form action={saveMslSettingsAction} className="flex flex-col gap-3 px-5 pb-5">
            <div>
              <label htmlFor="msl-required" className={fieldLabel}>
                {t("required")}
              </label>
              <input id="msl-required" name="required" defaultValue={bpText(settings.requiredBp)} inputMode="decimal" className={`${fieldInput} border-line`} dir="ltr" />
            </div>
            <p className="m-0 text-[13px] text-ink-2">{t("perCategory")}</p>
            <div className="grid grid-cols-3 gap-2">
              {(["csd", "water", "lrb"] as const).map((c) => (
                <div key={c}>
                  <label htmlFor={`msl-${c}`} className={fieldLabel}>
                    {cat(c)}
                  </label>
                  <input id={`msl-${c}`} name={c} defaultValue={bpText(settings[`${c}Bp`])} inputMode="decimal" className={`${fieldInput} border-line`} dir="ltr" />
                </div>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <button type="submit" className={primaryButton}>
                {t("save")}
              </button>
              {params.settings === "saved" && <span role="status" className="text-[14px] font-semibold text-brand">{t("saved")}</span>}
              {params.settings === "invalid" && <span role="alert" className="text-[14px] font-semibold text-alert">{t("invalid")}</span>}
            </div>
          </form>
        </Card>
      </div>

      <Card title={t("repsTitle")}>
        <div className="flex flex-col gap-2 px-5 pb-5">
          <p className="m-0 text-[14.5px] font-semibold" data-testid="msl-today">
            {tt("today", { visits: o.today.visits, sold: o.today.soldMsl, gained: formatHundredths(o.today.gainedH).replace("%", "") })}
          </p>
          {o.reps.length === 0 ? (
            <p className="m-0 text-[14px] text-ink-2">{t("repsEmpty")}</p>
          ) : (
            <RepsTable reps={o.reps} pct={pct} />
          )}
        </div>
      </Card>

      {o.batch && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card title={t("missingTitle")} className="overflow-hidden">
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("missingTitle")}>
              <table className="w-full border-collapse text-[14px]">
                <thead>
                  <tr className="border-y border-line text-[13px] text-ink-2">
                    <th scope="col" className={th}>{t("missingCols.sku")}</th>
                    <th scope="col" className={th}>{t("missingCols.category")}</th>
                    <th scope="col" className={th}>{t("missingCols.missing")}</th>
                  </tr>
                </thead>
                <tbody>
                  {o.mostMissing.map((k) => (
                    <tr key={k.code} className="border-b border-line last:border-b-0">
                      <td className={td} dir="ltr">
                        <span className="font-semibold">{k.code}</span> <span className="text-ink-2">{k.description}</span>
                      </td>
                      <td className={td}>{cat(k.category)}</td>
                      <td className={`${td} tabular-nums`}>
                        {k.missing} / {k.outlets}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card title={t("trendTitle")} className="overflow-hidden">
            {trendBatches.length === 0 ? (
              <p className="m-0 px-5 pb-5 text-[14px] text-ink-2">{t("trendEmpty")}</p>
            ) : (
              <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("trendTitle")}>
                <table className="w-full border-collapse text-[14px]">
                  <thead>
                    <tr className="border-y border-line text-[13px] text-ink-2">
                      <th scope="col" className={th}>{t("cols.route")}</th>
                      {trendBatches.map((b) => (
                        <th key={b.batchId} scope="col" className={th} dir="ltr">
                          {b.periodTo ?? b.createdAt.toISOString().slice(0, 10)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {trendRoutes.map((route) => (
                      <tr key={route} className="border-b border-line last:border-b-0">
                        <td className={`${td} font-semibold`} dir="ltr">{route}</td>
                        {trendBatches.map((b) => (
                          <td key={b.batchId} className={`${td} tabular-nums`}>
                            {pct(o.routeTrend.find((p) => p.batchId === b.batchId && p.route === route)?.pctH ?? null)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {o.batch && (
        <Card title={t("outletsTitle")} className="overflow-hidden">
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("outletsTitle")}>
            <table className="w-full border-collapse text-[14px]">
              <thead>
                <tr className="border-y border-line text-[13px] text-ink-2">
                  {(["outlet", "route", "compliant", "tdp"] as const).map((c) => (
                    <th key={c} scope="col" className={th}>
                      {t(`cols.${c}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {o.outlets.map((r) => (
                  <tr key={r.outletId} className="border-b border-line last:border-b-0">
                    <td className={td}>
                      <bdi>{r.name ?? "—"}</bdi> <span className="text-ink-2" dir="ltr">{r.outletId}</span>
                    </td>
                    <td className={td} dir="ltr">{r.route ?? "—"}</td>
                    <td className={`${td} tabular-nums`}>
                      {r.compliant} / {r.msl}
                    </td>
                    <td className={`${td} font-semibold tabular-nums`}>{pct(r.pctH)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {o.batch && (
        <Card title={t("mapTitle")} className="overflow-hidden">
          <div id="map" className="flex flex-col gap-3 px-5 pb-5">
            <p className="m-0 text-[14px] text-ink-2">{t("mapHint")}</p>
            {params.map === "saved" && <p role="status" className="m-0 text-[14px] font-semibold text-brand">{t("saved")}</p>}
            {o.unmapped.length === 0 ? (
              <p className="m-0 text-[14px] text-ink-2">{t("mapNone")}</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {o.unmapped.map((k) => (
                  <li key={k.code}>
                    <form action={setSkuCategoryAction} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2">
                      <input type="hidden" name="code" value={k.code} />
                      <span className="min-w-48 flex-1 text-[14px]" dir="ltr">
                        <span className="font-semibold">{k.code}</span> {k.description}
                      </span>
                      <span className="text-[13px] text-ink-2">{t(`mapSource.${k.source ?? "none"}` as never)}</span>
                      <select name="category" defaultValue={k.category ?? ""} aria-label={`${k.code} ${t("missingCols.category")}`} className={`${fieldInput} w-auto border-line`}>
                        <option value="">{t("mapUnset")}</option>
                        {MSL_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {cat(c)}
                          </option>
                        ))}
                      </select>
                      <button type="submit" className={secondaryButton}>
                        {t("mapSave")}
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}
    </main>
  );
}

async function RepsTable({ reps, pct }: { reps: { userId: string; name: string; visits: number; avgBeforeH: number | null; soldToday: number; gainedTodayH: number }[]; pct: (h: number | null) => string }) {
  const t = await getTranslations("team.msl");
  return (
    <div className="overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label={t("title")}>
      <table className="w-full border-collapse text-[14px]">
        <thead>
          <tr className="border-b border-line text-[13px] text-ink-2">
            {(["rep", "visits", "avg", "soldToday", "gainedToday"] as const).map((c) => (
              <th key={c} scope="col" className={th}>
                {t(`cols.${c}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {reps.map((r) => (
            <tr key={r.userId} className="border-b border-line last:border-b-0">
              <td className={`${td} font-semibold`}>
                <bdi>{r.name}</bdi>
              </td>
              <td className={`${td} tabular-nums`}>{r.visits}</td>
              <td className={`${td} tabular-nums`}>{pct(r.avgBeforeH)}</td>
              <td className={`${td} tabular-nums`}>{r.soldToday}</td>
              <td className={`${td} tabular-nums`}>+{formatHundredths(r.gainedTodayH).replace("%", "")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

