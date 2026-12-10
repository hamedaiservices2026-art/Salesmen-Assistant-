import type { AiKind, ProviderName } from "@/server/ai/config";

// Plan 4 E3: the AI quota watch on /admin/ai/usage. Pure: turns counts into warnings.

/** A deployment day limit is "near" from this share of it used. */
export const DAY_WARN_PCT = 80;
/** Busy answers (429, 503 and other provider errors, or the primary model's fallback) above this share of the hour's requests warn. */
export const BUSY_WARN_PCT = 20;
/** Fewer requests than this in the hour are too few to judge a rate (one failure of two is not a trend). */
export const BUSY_MIN_REQUESTS = 5;

export type AiWarning =
  | { kind: AiKind; type: "day"; pct: number }
  | { kind: AiKind; type: "busy"; pct: number; requests: number; provider: ProviderName | null };

/**
 * Warnings per job: the deployment's day counter at or above 80% of its own limit
 * (`AI_GLOBAL_DAY_*`; a limit of 0 means the job is switched off, no warning), and busy answers
 * above 20% of the last hour's requests that reached a provider (at least 5 of them). `provider`
 * names the job's first provider in the order in force, the one the rate is mostly about.
 */
export function aiWarnings(i: {
  globalUsed: Record<AiKind, number>;
  globalDay: Record<AiKind, number>;
  hour: Record<AiKind, { requests: number; busy: number }>;
  firstProvider: Record<AiKind, ProviderName | null>;
}): AiWarning[] {
  const out: AiWarning[] = [];
  for (const kind of ["vision", "stt", "chat"] as const) {
    const limit = i.globalDay[kind];
    const used = i.globalUsed[kind];
    if (limit > 0 && used * 100 >= DAY_WARN_PCT * limit) out.push({ kind, type: "day", pct: Math.min(100, Math.floor((used * 100) / limit)) });
    const h = i.hour[kind];
    if (h.requests >= BUSY_MIN_REQUESTS && h.busy * 100 > BUSY_WARN_PCT * h.requests) {
      out.push({ kind, type: "busy", pct: Math.floor((h.busy * 100) / h.requests), requests: h.requests, provider: i.firstProvider[kind] });
    }
  }
  return out;
}
