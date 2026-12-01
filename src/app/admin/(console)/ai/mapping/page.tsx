import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { getFieldMap } from "@/server/ai/field-map";
import { requireRole } from "@/server/auth/guard";
import { Card } from "@/ui/admin/Card";
import { PageHeader } from "@/ui/admin/PageHeader";
import { secondaryButton } from "@/ui/admin/form-styles";
import { lineName, sizeLabel } from "@/domain/lines";
import { listUnmatched } from "@/server/ai/unmatched";
import { loadLines } from "@/server/repos/month-data";
import { INTL_TAG } from "@/ui/intl-tag";
import { MappingForm } from "./mapping-form";
import { isUnmatchedNotice, UnmatchedList } from "./unmatched-list";

export default async function AiMappingPage({ searchParams }: { searchParams: Promise<{ saved?: string; unmatched?: string }> }) {
  const ctx = await requireRole(["admin"]);
  const locale = (await getLocale()) as Locale;
  const [t, { saved, unmatched: notice }, map, items, allLines] = await Promise.all([
    getTranslations("admin.ai.mapping"),
    searchParams,
    getFieldMap(ctx, locale),
    listUnmatched(ctx),
    loadLines(ctx),
  ]);
  // The lines a report row can go to: the company's active sales lines, with their size when the name lacks it.
  const lines = allLines
    .filter((l) => l.kind === "sales")
    .map((l) => {
      const name = lineName(l, locale);
      const size = sizeLabel(l.sizeMl);
      return { code: l.code, name: size && !name.includes(String(l.sizeMl)) ? `${name} ${size}` : name };
    });
  const stamp = new Intl.DateTimeFormat(`${INTL_TAG[locale]}-u-nu-latn`, { dateStyle: "medium", timeZone: ctx.timeZone });
  return (
    <main className="flex flex-col gap-5">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <Link href="/admin/ai" className={secondaryButton}>
            <ArrowRight aria-hidden="true" size={18} strokeWidth={2} className="rtl:rotate-0 ltr:rotate-180" />
            {t("back")}
          </Link>
        }
      />
      <Card title={t("unmatched.title")} aside={t("unmatched.aside")}>
        <UnmatchedList items={items} lines={lines} notice={isUnmatchedNotice(notice) ? notice : null} dateText={(d) => stamp.format(d)} />
      </Card>
      <Card title={t("cardTitle")}>
        <MappingForm key={map.version} version={map.version} fields={map.keys} aliases={map.aliases} justSaved={saved === "1"} />
      </Card>
    </main>
  );
}
