// A spoken day summary read without a model: sizes and category totals first (`parseSizedSpeech`),
// then the company's labels over what is left (`readSpokenLabels`). The one place both run, for the
// voice route and its tests. Pure.
import type { Unit } from "@/domain/money";
import type { DraftKey } from "./draft";
import { parseSizedSpeech, type GroupCheck, type SizedLine } from "./sized-speech";
import { readSpokenLabels, SHAKY_CONFIDENCE } from "./transcript";

export type SpokenCloseRead = {
  fields: { key: DraftKey; value: string; confidence: number }[];
  /** Category totals that differ from the sum of their sizes. */
  checks: GroupCheck[];
  /** Numbers and labels left over: the model may be asked about them. */
  unassigned: number;
  /** Keys said with something that is not a clean number (a fraction, a half on cases, a range, two different numbers): the rep enters them; nothing is guessed. */
  unclear: DraftKey[];
};

export function readSpokenClose(
  transcript: string,
  lines: readonly SizedLine[],
  vocab: { key: DraftKey; unit: Unit; labels: string[] }[],
  opts: { cut?: boolean } = {},
): SpokenCloseRead {
  const sized = parseSizedSpeech(transcript, lines);
  const spoken = readSpokenLabels(sized.rest, vocab, opts);
  const sizedKeys = new Set<string>(sized.fields.map((f) => f.key));
  const unclear = new Set<DraftKey>([...sized.unclear, ...spoken.unclear]);
  const fields = [...sized.fields, ...spoken.fields.filter((f) => !sizedKeys.has(f.key))].map((f) =>
    // Heard clearly once and unclearly elsewhere: kept, but the rep must check it.
    unclear.has(f.key) ? { ...f, confidence: Math.min(f.confidence, SHAKY_CONFIDENCE) } : f,
  );
  return { fields, checks: sized.checks, unassigned: spoken.unassigned, unclear: [...unclear] };
}
