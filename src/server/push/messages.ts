import ar from "@/i18n/messages/ar.json";
import en from "@/i18n/messages/en.json";
import ur from "@/i18n/messages/ur.json";
import type { Locale } from "@/i18n/config";

export type PushKind = "morningBrief" | "closeMissed" | "teamAlert" | "closeReminder";

const CATALOGS = { ar, en, ur } as const;

/** A notification's generic title and body in the user's language (no name, figure or customer). */
export function pushMessage(kind: PushKind, locale: Locale): { title: string; body: string } {
  const m = (CATALOGS[locale] ?? CATALOGS.ar).push[kind];
  return { title: m.title, body: m.body };
}
