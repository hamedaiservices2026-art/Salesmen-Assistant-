import { getTranslations } from "next-intl/server";
import { requireCtx } from "@/server/auth/guard";
import { InstallGuide } from "@/ui/components/InstallGuide";

export default async function InstallPage() {
  await requireCtx();
  const t = await getTranslations("install");
  return (
    <>
      <header className="bg-brand px-5 py-4 text-white">
        <h1 className="m-0 text-[18px] font-bold">{t("pageTitle")}</h1>
      </header>
      <main className="flex flex-1 flex-col gap-4 px-5 pb-4 pt-[18px]">
        <p className="m-0 text-[14.5px] text-ink-2">{t("body")}</p>
        <InstallGuide />
      </main>
    </>
  );
}
