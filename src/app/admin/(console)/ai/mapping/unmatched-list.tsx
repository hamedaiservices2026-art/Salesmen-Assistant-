import { getTranslations } from "next-intl/server";
import { EyeOff } from "lucide-react";
import type { UnmatchedItem } from "@/server/ai/unmatched";
import { secondaryButton } from "@/ui/admin/form-styles";
import { ignoreUnmatchedAction, mapUnmatchedAction } from "./actions";

export type UnmatchedLine = { code: string; name: string };

const NOTICES = ["mapped", "ignored", "too_many", "not_found", "stale"] as const;
export type UnmatchedNotice = (typeof NOTICES)[number];
export const isUnmatchedNotice = (v: unknown): v is UnmatchedNotice => typeof v === "string" && (NOTICES as readonly string[]).includes(v);

/**
 * The report item names the photo reader could not place, most seen first, each with one button per
 * line (map it: the name becomes that line's label) and one to ignore it. Names and counts only.
 */
export async function UnmatchedList({
  items,
  lines,
  notice,
  dateText,
}: {
  items: UnmatchedItem[];
  lines: UnmatchedLine[];
  notice: UnmatchedNotice | null;
  dateText: (d: Date) => string;
}) {
  const t = await getTranslations("admin.ai.mapping.unmatched");
  const ok = notice === "mapped" || notice === "ignored";
  return (
    <div className="flex flex-col gap-4 px-5 pb-5">
      <p className="m-0 text-[15px] text-ink-2">{t("intro")}</p>
      {notice && (
        <p role={ok ? "status" : "alert"} className={`m-0 rounded-lg px-4 py-3 text-[14.5px] ${ok ? "bg-brand-tint text-brand" : "bg-alert-tint text-alert"}`}>
          {t(`notice.${notice}`)}
        </p>
      )}
      {items.length === 0 ? (
        <p data-testid="unmatched-empty" className="m-0 rounded-lg bg-canvas px-4 py-3 text-[14.5px] text-ink-2">
          {t("empty")}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" aria-label={t("listLabel")}>
          {items.map((item) => (
            <li key={item.id} data-testid="unmatched-item" className="flex flex-col gap-2.5 rounded-lg border border-line px-4 py-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="m-0 text-[15px] font-bold text-ink">
                  <bdi>{item.name}</bdi>
                </h3>
                <span className="text-[13px] text-ink-2 tabular-nums">
                  {t("seen", { count: item.seenCount })} · {t("lastSeen", { date: dateText(item.lastSeenAt) })}
                </span>
              </div>
              <form action={mapUnmatchedAction} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="id" value={item.id} />
                <span className="text-[13.5px] font-medium text-ink-2">{t("mapTo")}</span>
                {lines.map((l) => (
                  <button key={l.code} type="submit" name="lineCode" value={l.code} className={secondaryButton} aria-label={t("mapButton", { name: item.name, line: l.name })}>
                    <bdi>{l.name}</bdi>
                  </button>
                ))}
                <button type="submit" formAction={ignoreUnmatchedAction} className={`${secondaryButton} text-ink-2`} aria-label={t("ignoreButton", { name: item.name })}>
                  <EyeOff aria-hidden="true" size={17} strokeWidth={2} />
                  {t("ignore")}
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
