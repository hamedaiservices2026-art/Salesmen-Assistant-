"use client";

import { useEffect, useState } from "react";
import { CloudOff } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { OfflineTemplate } from "@/app/app/close/close-form";
import { AmountField } from "@/ui/components/AmountField";
import { OfflineBanner } from "@/ui/components/OfflineBanner";
import { PrimaryButton } from "@/ui/components/PrimaryButton";
import { dayMonth, type INTL_TAG } from "@/ui/intl-tag";
import { getMeta } from "@/ui/offline-store";
import { queueManualClose } from "@/ui/offline-queue";

const card = "rounded-[14px] border border-line bg-white px-4 py-1";

/** Today in the company's time zone, by the phone's clock (the server checks the date again on arrival). */
function todayIn(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function isTemplate(x: unknown): x is OfflineTemplate {
  const t = x as OfflineTemplate | null;
  return !!t && t.v === 1 && typeof t.timeZone === "string" && typeof t.currencyLabel === "string" && Array.isArray(t.lines) && t.lines.every((l) => typeof l.name === "string" && typeof l.label === "string");
}

/**
 * Today's close with no signal: the sales lines (as the close screen last showed them on this
 * phone) and the money, kept on the phone and sent when the signal returns. Shown only to the rep
 * whose session note is on this phone; without one it only explains.
 */
export function OfflineClose() {
  const t = useTranslations("offline");
  const tc = useTranslations("close");
  const locale = useLocale() as keyof typeof INTL_TAG;
  const [userKey, setUserKey] = useState<string | null>(null);
  const [template, setTemplate] = useState<OfflineTemplate | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<"ok" | "full" | "storage" | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const session = await getMeta("session");
      const key = typeof session?.userKey === "string" && /^[0-9a-f]{24}$/.test(session.userKey) ? session.userKey : null;
      const tpl = key ? await getMeta(`template:${key}`) : null;
      setUserKey(key);
      setTemplate(isTemplate(tpl) ? tpl : null);
      setLoaded(true);
    })();
  }, []);

  const date = template ? todayIn(template.timeZone) : null;
  const sales = template?.lines.filter((l) => !l.collection) ?? [];
  const collections = template?.lines.filter((l) => l.collection) ?? [];
  const money = (name: string) => ({ name, label: tc(name), unitLabel: template?.currencyLabel ?? "", mode: "decimal" as const });
  const collected = ["collectedCash", "collectedPos", "collectedTransfer"].map(money);
  const moneyItems =
    collections.length > 0
      ? [money("cashSales"), money("creditSales"), ...collections, ...collected, money("expenses")]
      : [money("cashSales"), money("creditSales"), money("collections"), ...collected, money("expenses")];

  return (
    <main className="flex flex-1 flex-col gap-3 pb-6">
      {userKey && <OfflineBanner userKey={userKey} />}
      <section className="flex flex-col gap-1.5 px-5 pt-3">
        <p className="m-0 flex items-center gap-2 text-[15px] font-bold">
          <CloudOff aria-hidden="true" size={20} strokeWidth={2} className="shrink-0 text-brand" />
          {t("noSignal")}
        </p>
        <p className="m-0 text-[13.5px] text-ink-2">{loaded && (!userKey || !template) ? t("noTemplate") : t("noSignalSub")}</p>
      </section>
      {userKey && template && date && result !== "ok" && (
        <form
          noValidate
          className="flex flex-col gap-3 px-5"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            setSaving(true);
            void queueManualClose({ userKey, date, base: null, data }).then((r) => {
              setSaving(false);
              setResult(r);
            });
          }}
        >
          <input type="hidden" name="date" value={date} />
          <h2 className="m-0 px-1 text-[15px] font-bold">
            {tc("linesTitle")} · {dayMonth(date, locale)}
          </h2>
          <div className={card}>
            {sales.map((l) => (
              <AmountField
                key={l.name}
                name={l.name}
                label={l.group && l.sizeLabel && !l.label.includes(l.sizeLabel.split(" ")[0]!) ? `${l.label} · ${l.sizeLabel}` : l.label}
                unitLabel={l.unitLabel}
                mode={l.mode}
                value={values[l.name] ?? ""}
                onChange={(v) => setValues((s) => ({ ...s, [l.name]: v }))}
              />
            ))}
          </div>
          <h2 className="m-0 px-1 text-[15px] font-bold">{tc("moneyTitle")}</h2>
          <div className={card}>
            {moneyItems.map((l) => (
              <AmountField key={l.name} name={l.name} label={l.label} unitLabel={l.unitLabel} mode={l.mode} value={values[l.name] ?? ""} onChange={(v) => setValues((s) => ({ ...s, [l.name]: v }))} />
            ))}
          </div>
          {result && (
            <p role="alert" className="m-0 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-bold text-alert">
              {t(result === "full" ? "queueFull" : "queueStorage")}
            </p>
          )}
          <PrimaryButton disabled={saving}>{t("save")}</PrimaryButton>
        </form>
      )}
      {result === "ok" && (
        <p role="status" data-testid="offline-saved" className="mx-5 m-0 rounded-[14px] border border-brand bg-brand-tint px-4 py-3 text-[14.5px] font-bold text-brand">
          {t("queued")}
        </p>
      )}
    </main>
  );
}
