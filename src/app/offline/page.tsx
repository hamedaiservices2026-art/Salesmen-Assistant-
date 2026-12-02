import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { OfflineClose } from "@/ui/components/OfflineClose";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("offline");
  return { title: t("pageTitle"), robots: { index: false } };
}

/**
 * The page the service worker shows when an app page cannot load with no signal (plan 4 C2). It
 * holds no personal data and reads no session: the service worker keeps a copy of it. Everything
 * the rep sees here (the queue, the close form's layout) comes from the phone's own storage.
 */
export default async function OfflinePage() {
  const t = await getTranslations("offline");
  return (
    <div className="mx-auto flex min-h-dvh max-w-[480px] flex-col bg-white">
      <header className="flex flex-col gap-0.5 bg-brand px-5 py-4 text-white">
        <h1 className="m-0 text-[18px] font-bold">{t("pageTitle")}</h1>
      </header>
      <OfflineClose />
    </div>
  );
}
