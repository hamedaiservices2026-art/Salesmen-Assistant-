import { getTranslations } from "next-intl/server";
import { aiStatus } from "@/server/ai/consent";
import { AI_NOTICE_VERSION } from "@/server/ai/availability";
import { requireCtx } from "@/server/auth/guard";
import { getMslSettings, loadCatalogSkus } from "@/server/msl/catalog";
import { AppHeader } from "@/ui/components/AppHeader";
import { MslReview } from "./msl-review";

/**
 * The rep's MSL coaching: a photo of the handheld's MSI Review screen (or the customer picked from
 * the company's TDP file), checked by him, then what to sell first to reach the required TDP.
 */
export default async function MslPage() {
  const ctx = await requireCtx();
  const [t, home, vision, skus, settings] = await Promise.all([getTranslations("msl"), getTranslations("home"), aiStatus(ctx, "vision"), loadCatalogSkus(ctx), getMslSettings(ctx)]);
  return (
    <>
      <AppHeader greeting={t("title")} dateLine={t("subtitle")} notificationsLabel={home("notifications")} />
      <main className="flex flex-1 flex-col gap-4 px-5 pb-4 pt-[18px]">
        <MslReview vision={vision} noticeVersion={AI_NOTICE_VERSION} mslCodes={skus.map((k) => k.code)} requiredBp={settings.requiredBp} />
      </main>
    </>
  );
}
