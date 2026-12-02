import Link from "next/link";
import { Check, ChevronLeft, Smartphone } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { LOCALES, LOCALE_ENDONYM } from "@/i18n/config";
import { SignOutForm } from "@/ui/components/SignOutForm";
import { signOutAction } from "@/app/(auth-actions)/actions";
import { AI_NOTICE_VERSION } from "@/server/ai/availability";
import { aiNoticeAccepted } from "@/server/ai/consent";
import { requireCtx } from "@/server/auth/guard";
import { AiNotice } from "@/ui/components/AiNotice";
import { ClearConversation } from "@/app/app/assistant/clear-conversation";
import { getLogin } from "@/server/repos/profile";
import { removePushSubscriptionAction, savePushPrefsAction, savePushSubscriptionAction, setLocaleAction } from "./actions";
import { pushConfig } from "@/server/push/config";
import { getPushPrefs } from "@/server/push/subscriptions";
import { NotificationsCard } from "@/ui/components/NotificationsCard";
import { ChangePinForm } from "./change-pin-form";


export default async function SettingsPage() {
  const ctx = await requireCtx();
  // Web push is invisible until the owner sets the VAPID keys (plan 4 C3).
  const push = pushConfig();
  const [t, locale, login, aiAccepted, pushPrefs] = await Promise.all([
    getTranslations("settings"),
    getLocale(),
    getLogin(ctx),
    aiNoticeAccepted(ctx),
    push ? getPushPrefs(ctx) : null,
  ]);
  return (
    <>
      <header className="bg-brand px-5 py-4 text-white">
        <h1 className="m-0 text-[18px] font-bold">{t("title")}</h1>
      </header>
      <main className="flex flex-1 flex-col gap-6 px-5 pb-4 pt-[18px]">
        <section aria-labelledby="lang-title" className="flex flex-col gap-2.5">
          <h2 id="lang-title" className="m-0 text-[15px] font-bold">
            {t("languageTitle")}
          </h2>
          <form action={setLocaleAction}>
            <ul
              aria-label={t("languageLabel")}
              className="m-0 flex list-none flex-col overflow-hidden rounded-xl border border-line p-0"
            >
              {LOCALES.map((code) => {
                const current = code === locale;
                return (
                  <li
                    key={code}
                    className="border-b border-line-soft last:border-b-0"
                  >
                    <button
                      type="submit"
                      name="locale"
                      value={code}
                      lang={code}
                      aria-current={current ? "true" : undefined}
                      className={
                        "flex min-h-[52px] w-full items-center justify-between gap-3 border-0 px-4 text-start text-base focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink " +
                        (current
                          ? "bg-brand-tint font-bold text-brand"
                          : "bg-white font-medium text-ink")
                      }
                    >
                      {LOCALE_ENDONYM[code]}
                      {current && (
                        <Check aria-hidden="true" size={22} strokeWidth={2} />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </form>
        </section>
        <section aria-labelledby="install-title" className="flex flex-col gap-2.5">
          <h2 id="install-title" className={`m-0 text-[15px] font-bold ${locale === "ur" ? "leading-[2.2]" : ""}`}>
            {t("install.title")}
          </h2>
          <Link
            href="/app/install"
            className="flex min-h-[52px] items-center gap-3 rounded-xl border border-line bg-white px-4 text-start text-ink hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            <Smartphone aria-hidden size={22} strokeWidth={1.9} className="shrink-0 text-brand" />
            <span className="flex flex-1 flex-col py-2">
              <span className="text-base font-bold">{t("install.link")}</span>
              <span className="text-[13px] text-ink-2">{t("install.hint")}</span>
            </span>
            <ChevronLeft aria-hidden size={20} strokeWidth={1.9} className="shrink-0 text-ink-2 ltr:-scale-x-100" />
          </Link>
        </section>
        {push && pushPrefs && (
          <section aria-labelledby="push-title" className="flex flex-col gap-2.5">
            <h2 id="push-title" className={`m-0 text-[15px] font-bold ${locale === "ur" ? "leading-[2.2]" : ""}`}>
              {t("notifications.title")}
            </h2>
            <NotificationsCard
              publicKey={push.publicKey}
              role={ctx.role === "supervisor" ? "supervisor" : "rep"}
              initialPrefs={pushPrefs}
              actions={{ save: savePushSubscriptionAction, remove: removePushSubscriptionAction, savePrefs: savePushPrefsAction }}
            />
          </section>
        )}
        <section aria-labelledby="pin-title" className="flex flex-col gap-2.5">
          <h2 id="pin-title" className="m-0 text-[15px] font-bold">
            {t("pin.title")}
          </h2>
          <ChangePinForm />
        </section>
        <section aria-labelledby="ai-title" className="flex flex-col gap-2.5">
          <h2 id="ai-title" className={`m-0 text-[15px] font-bold ${locale === "ur" ? "leading-[2.2]" : ""}`}>
            {t("ai.title")}
          </h2>
          <AiNotice accepted={aiAccepted} version={AI_NOTICE_VERSION} />
        </section>
        <section aria-labelledby="assistant-title" className="flex flex-col gap-2.5">
          <h2 id="assistant-title" className={`m-0 text-[15px] font-bold ${locale === "ur" ? "leading-[2.2]" : ""}`}>
            {t("assistant.title")}
          </h2>
          <ClearConversation label={t("assistant.clear")} showRetention />
        </section>
        <SignOutForm action={signOutAction} className="flex flex-col gap-2">
          <p className="m-0 flex flex-wrap items-baseline gap-2 text-[15px]">
            <span className="text-ink-2">{t("loginLabel")}</span>
            <strong dir="ltr" className="select-all text-[18px]">
              {login}
            </strong>
          </p>
          <button
            type="submit"
            className="flex min-h-[52px] items-center justify-center rounded-xl border border-line bg-white text-base font-bold text-ink hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            {t("signOut")}
          </button>
          <p className="m-0 text-[13px] text-ink-2">{t("signOutNote")}</p>
        </SignOutForm>
      </main>
    </>
  );
}
