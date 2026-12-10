import { Secret } from "./secret";

export type AiKind = "vision" | "stt" | "chat";
export type ProviderName = "gemini" | "groq" | "openrouter" | "fake";

export type AiConfig = {
  mode: "live" | "fake" | "off";
  gemini: { key: Secret | null; visionModel: string; chatModel: string; audioModel: string; fallbackModel: string | null; thinking: string };
  groq: { key: Secret | null; sttModel: string };
  openrouter: { key: Secret | null; visionModel: string | null; chatModel: string | null };
  globalDay: Record<AiKind, number>;
  globalMinute: Record<AiKind, number | null>;
  /** Characters of context the assistant may send in one request (`AI_CONTEXT_MAX`, 5 000–60 000; R81). */
  contextMax: number;
  /**
   * The provider order per job set by `AI_VISION_ORDER`, `AI_STT_ORDER`, `AI_CHAT_ORDER` (plan 4 E3):
   * the providers listed come first, the others of the job keep their default order after them.
   * Left out (or nothing valid listed): the default order.
   */
  order?: Partial<Record<AiKind, ProviderName[]>>;
};

type Env = Record<string, string | undefined>;

// Defaults follow docs/ai-providers.md. `gemini-4-hydrogen` (the design's id) was verified live in
// the Gemini model list on 2026-11-26; it answered HTTP 503 (high demand) that day, so a
// same-provider fallback model is used when the primary is overloaded. The OpenRouter defaults are
// free, image-capable models (free tier: rate limited, and prompts may be logged or trained on).
// Provider model ids are configuration, not coding-agent identifiers (R46).
const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";
const DEFAULT_GEMINI_FALLBACK_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_OPENROUTER_MODEL = "google/gemma-4-31b-it:free";
const DEFAULT_GROQ_STT_MODEL = "whisper-large-v3";

const DEFAULT_GLOBAL_DAY: Record<AiKind, number> = { vision: 400, stt: 600, chat: 800 };

/** The plan's context limit; an operator may lower it for a provider with a small tokens-per-minute limit. */
export const CONTEXT_MAX_DEFAULT = 60_000;
const CONTEXT_MAX_MIN = 5_000;

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

function modelId(raw: string | undefined, fallback: string): string {
  if (raw !== undefined && MODEL_ID.test(raw) && !raw.includes("..")) return raw;
  return fallback;
}

function intIn(raw: string | undefined, min: number, max: number): number | null {
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

/**
 * `AI_GEMINI_THINKING`: "low" (default) | "off" (the minimal level; Gemini 3.x and 4 reject a budget
 * of 0) | "default" (send nothing) | a whole token budget; anything else is "low".
 */
function thinking(raw: string | undefined): string {
  return raw !== undefined && /^(off|low|default|\d{1,6})$/.test(raw) ? raw : "low";
}

/** `AI_GEMINI_FALLBACK_MODEL`: a model id, or "none" for no model fallback; an invalid id keeps the default. */
function fallbackModel(raw: string | undefined): string | null {
  if (raw === "none") return null;
  return modelId(raw, DEFAULT_GEMINI_FALLBACK_MODEL);
}

function key(raw: string | undefined): Secret | null {
  return raw ? new Secret(raw) : null;
}

export function readAiConfig(env: Env): AiConfig {
  let mode: AiConfig["mode"] = "live";
  if (env.AI_DISABLED === "1") mode = "off";
  else if (env.AI_PROVIDER === "fake") {
    mode = env.NODE_ENV === "production" && env.ALLOW_AI_FAKE !== "1" ? "off" : "fake";
  }

  const kinds: [AiKind, string][] = [
    ["vision", "VISION"],
    ["stt", "STT"],
    ["chat", "CHAT"],
  ];
  const globalDay = { ...DEFAULT_GLOBAL_DAY };
  // No verified per-minute limit yet (UNVERIFIED in docs/ai-providers.md): no deployment-wide
  // minute counter unless the operator sets one (R65).
  const globalMinute: Record<AiKind, number | null> = { vision: null, stt: null, chat: null };
  for (const [kind, suffix] of kinds) {
    globalDay[kind] = intIn(env[`AI_GLOBAL_DAY_${suffix}`], 0, 100_000) ?? globalDay[kind];
    globalMinute[kind] = intIn(env[`AI_GLOBAL_MINUTE_${suffix}`], 1, 100_000);
  }

  const order: Partial<Record<AiKind, ProviderName[]>> = {};
  for (const [kind, suffix] of kinds) {
    const listed = parseOrder(kind, env[`AI_${suffix}_ORDER`]);
    if (listed.length > 0) order[kind] = listed;
  }

  return {
    mode,
    ...(Object.keys(order).length > 0 ? { order } : {}),
    gemini: {
      key: key(env.GEMINI_API_KEY),
      visionModel: modelId(env.AI_GEMINI_VISION_MODEL, DEFAULT_GEMINI_MODEL),
      chatModel: modelId(env.AI_GEMINI_CHAT_MODEL, DEFAULT_GEMINI_MODEL),
      audioModel: modelId(env.AI_GEMINI_AUDIO_MODEL, DEFAULT_GEMINI_MODEL),
      fallbackModel: fallbackModel(env.AI_GEMINI_FALLBACK_MODEL),
      thinking: thinking(env.AI_GEMINI_THINKING),
    },
    groq: {
      key: key(env.GROQ_API_KEY),
      sttModel: modelId(env.AI_GROQ_STT_MODEL, DEFAULT_GROQ_STT_MODEL),
    },
    openrouter: {
      key: key(env.OPENROUTER_API_KEY),
      visionModel: modelId(env.AI_OPENROUTER_VISION_MODEL, DEFAULT_OPENROUTER_MODEL),
      chatModel: modelId(env.AI_OPENROUTER_CHAT_MODEL, DEFAULT_OPENROUTER_MODEL),
    },
    globalDay,
    globalMinute,
    contextMax: intIn(env.AI_CONTEXT_MAX, CONTEXT_MAX_MIN, CONTEXT_MAX_DEFAULT) ?? CONTEXT_MAX_DEFAULT,
  };
}

const DEFAULT_ORDER: Record<AiKind, readonly ProviderName[]> = {
  vision: ["gemini", "openrouter"],
  stt: ["groq", "gemini"],
  chat: ["gemini", "openrouter"],
};

/**
 * `AI_<JOB>_ORDER`: provider names separated by commas (`openrouter,gemini`), case and spaces
 * ignored. Only the job's own providers count; an unknown or repeated name is dropped, never an error.
 */
export function parseOrder(kind: AiKind, raw: string | undefined): ProviderName[] {
  if (raw === undefined || raw.length > 100) return [];
  const out: ProviderName[] = [];
  for (const part of raw.split(",")) {
    const name = part.trim().toLowerCase() as ProviderName;
    if (DEFAULT_ORDER[kind].includes(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

/** The job's providers in fallback order: the configured ones first (`AiConfig.order`), then the rest in the default order. */
export function providerOrder(kind: AiKind, order?: AiConfig["order"]): ProviderName[] {
  const first = order?.[kind] ?? [];
  return [...first, ...DEFAULT_ORDER[kind].filter((p) => !first.includes(p))];
}
