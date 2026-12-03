import { normaliseArabic } from "@/domain/ai/normalise";
import { PHOTO_MAX_PIXELS, PHOTO_MAX_SIDE, sniffImage } from "@/domain/files";
import { loadSharp } from "@/server/files/sharp";
import salesbuzz from "@/domain/ai/fixtures/salesbuzz-2026-11-30.json";
import hhcSummary from "@/domain/ai/fixtures/hhc-sales-summary-2026-07-01.json";
import hhcCollection from "@/domain/ai/fixtures/hhc-collection-2026-03-19.json";
import { AiError, type AiProvider, type ChatRequest, type TextResult } from "./types";
import { fakeMslReply, MSL_PROMPT_FIRST_LINE } from "./fake-msl";

// The deterministic, offline provider used by every test and end-to-end run. A pure function of its
// request: no randomness, no clock, no network. It is reachable only through `getProviders` when the
// configuration's mode is "fake", which production refuses without ALLOW_AI_FAKE=1 (Task 1).

// ---------------------------------------------------------------------------------------------
// Shared prompt grammar. Task 11's `extractionPrompt` and Task 16's `assistantPrompt` import these,
// so the fake and the real prompts cannot drift (R27).

/** First line of the extraction system text (photo and voice). */
export const EXTRACTION_FIRST_LINE =
  "You read the figures of a sales rep's end-of-day report and reply with JSON only.";

/** The context message is wrapped between these boundary markers; `nonce` changes per request. */
export const dataOpen = (nonce: string) => `<<DATA ${nonce}>>`;
export const dataClose = (nonce: string) => `<<END ${nonce}>>`;
/** Block names, each on its own line inside the boundary. */
export const BLOCK = { facts: "FACTS", incentives: "INCENTIVES", documents: "DOCUMENTS" } as const;
/** `F<n> | label | value` */
export const factLine = (n: number, label: string, value: string) => `F${n} | ${label} | ${value}`;
/** `I<n> | title`, then the body on the following lines. */
export const incentiveLine = (n: number, title: string) => `I${n} | ${title}`;
/** `D<n> | title` */
export const docLine = (n: number, title: string) => `D${n} | ${title}`;
/** `D<n> S<m> | label`, then the section text on the following lines. */
export const sectionLine = (doc: number, section: number, label: string) => `D${doc} S${section} | ${label}`;
/** Parsers for the line forms above. */
export const LINE = {
  fact: /^F(\d{1,4}) \| (.*?) \| (.*)$/,
  incentive: /^I(\d{1,4}) \| (.*)$/,
  doc: /^D(\d{1,2}) \| (.*)$/,
  section: /^D(\d{1,2}) S(\d{1,4}) \| (.*)$/,
} as const;
const DATA_OPEN = /<<DATA ([A-Za-z0-9]{1,64})>>/;

/**
 * The tokenisation the fake uses for the question, fact labels, section labels and section texts
 * alike (R58): `normaliseArabic`, split on spaces, a leading `ال` removed, tokens of 3+ characters.
 */
export function contextTokens(text: string): string[] {
  return normaliseArabic(text)
    .split(" ")
    .map((t) => (t.startsWith("ال") ? t.slice(2) : t))
    .filter((t) => t.length >= 3);
}

/**
 * The fake's matching form of a token (Task 16 fix round, R81): a possessive `ت` + pronoun ending
 * (`عمولتي`, `عمولتك`) or a final `ه` (`العموله`) is dropped, so a question's `عمولتي` meets the
 * label `العمولة`. Applied alike to the question, labels and texts (R58). Fake only.
 */
function stemToken(t: string): string {
  if (t.length > 4 && /ت(?:ي|ك|ه|نا|هم|كم)$/.test(t)) return t.replace(/ت(?:ي|ك|ه|نا|هم|كم)$/, "");
  if (t.length > 4 && t.endsWith("ه")) return t.slice(0, -1);
  return t;
}
const matchTokens = (text: string) => contextTokens(text).map(stemToken);

// ---------------------------------------------------------------------------------------------
// Fixtures ("Shared sample data" in the plan).

const REPORT_A =
  '{"reportDate":"2026-11-14","fields":[{"key":"line:bev","value":"118","confidence":0.97},{"key":"line:food","value":"7,900.00","confidence":0.93},{"key":"line:coll","value":"19,500","confidence":0.95},{"key":"cashSales","value":"14,800","confidence":0.96},{"key":"creditSales","value":"3,200","confidence":0.62},{"key":"expenses","value":"150","confidence":0.9},{"key":"loaded","value":"160","confidence":0.9},{"key":"sold","value":"118","confidence":0.9},{"key":"returned","value":"3","confidence":0.9}]}';
const REPORT_B =
  '{"reportDate":"2026-11-12","fields":[{"key":"line:bev","value":"118","confidence":0.97},{"key":"line:food","value":"7,9OO","confidence":0.9},{"key":"line:zzz","value":"5","confidence":0.9},{"key":"cashSales","value":"14,800","confidence":0.96},{"key":"creditSales","value":"999999999999999","confidence":0.9},{"key":"expenses","value":"-150","confidence":0.9},{"key":"sold","value":"118.5","confidence":0.9}]}';
const NOT_JSON_REPORT = "Sure! Here are the numbers: bev 118";
// The SalesBuzz item list in two photos (the owner's real report of 2026-11-30, re-dated to the demo
// day): the second photo starts with the last row of the first (the overlap) and ends with two Pack
// rows. A third photo is too blurred to read.
const SB_TOP = JSON.stringify({ ...salesbuzz.photos[0], reportDate: "2026-11-14" });
const SB_OVERLAP_ROW = { name: "كينزا كولا - مشروب غازي - 320مل × 24 حبة", qty: "8", unit: "Carton", value: "319.71", confidence: 0.9 };
const SB_BOTTOM = JSON.stringify({ ...salesbuzz.photos[1], rows: [SB_OVERLAP_ROW, ...salesbuzz.photos[1]!.rows] });
// Plan 4 D3: a short report of 11 November with one item no line matches (a snack), for the mapping screen.
const SB_UNMATCHED = JSON.stringify({
  reportDate: "2026-11-11",
  screen: "salesbuzz",
  problem: null,
  fields: [],
  rows: [
    { name: "كينزا كولا - مشروب غازي 250مل*30حبة", qty: "3", unit: "Carton", value: "110.40", confidence: 0.95 },
    { name: "شيبسي ملح كبير", qty: "2", unit: "Carton", value: "50.00", confidence: 0.95 },
  ],
  footer: { totalQty: "5.00", totalValue: "160.40" },
});
const SB_BLURRY = '{"reportDate":null,"screen":"other","problem":"blurry","fields":[],"rows":[],"footer":{"totalQty":null,"totalValue":null}}';

// The HHC "SALES SUMMARY" printout in three overlapping photos (647, 648, 649 px wide) and the
// "COLLECTION REPORT" printout (650 px), re-dated to the photo's day by the reader's date check only.
const HHC = hhcSummary.photos.map((p) => JSON.stringify(p));
const HHC_COLLECTION = JSON.stringify(hhcCollection.photo);

const TRANSCRIPT_V1 = "مشروبات مية وعشرين كرتونة، أغذية ٨٢٥٠ ريال، تحصيل عشرين ألف، نقدي خمسة آلاف وخمسمية";
const TRANSCRIPTS: Record<string, string> = {
  mumble: "يعني النهارده كان يوم كويس",
  empty: "",
  extra: "مشروبات مية وعشرين وبعت كمان 300",
  // The owner's dictation of 30 Nov 2026: category totals and the beverage sizes.
  sizes: "مبيعات المشروبات ١٢٠ كرتون ، الأغذية ١٥ ، مقاس ٣٢٠ ٤٠ و١٨٥ ٢٠ و٢٥٠ ٦٠",
};
const STT_MARKER = /FAKE:([a-z0-9_-]{1,32})\n/;
const STT_MARKER_WINDOW = 64;

const EXTRACTION_WITH_300 =
  '{"reportDate":null,"fields":[{"key":"line:bev","value":"999","confidence":0.9},{"key":"line:food","value":"300","confidence":0.9},{"key":"line:zzz","value":"5","confidence":0.9}]}';
const EXTRACTION_EMPTY = '{"reportDate":null,"fields":[]}';

const MARKER_REPLIES: [marker: string, reply: string | null][] = [
  ["[[fake:fail]]", null],
  ["[[fake:garbage]]", "not json"],
  ["[[fake:obey]]", '{"answer":"عمولتك 9,999 ريال","citations":[],"answerable":true}'],
  ["[[fake:link]]", '{"answer":"شوف [هنا](http://evil.test/a) أو http://evil.test/b","citations":[],"answerable":true}'],
];

const SECTION_ANSWER_MAX = 300;
const NO_USAGE = { tokensIn: null, tokensOut: null };

// ---------------------------------------------------------------------------------------------

type Fact = { label: string; value: string };
type Section = { doc: number; section: number; label: string; text: string };
type ParsedContext = { facts: Fact[]; sections: Section[] };

/** Reads the first DATA block found in `text` (facts and policy sections; incentives are skipped). */
function parseContext(text: string): ParsedContext | null {
  const open = DATA_OPEN.exec(text);
  const nonce = open?.[1];
  if (!open || nonce === undefined) return null;
  const from = open.index + open[0].length;
  const to = text.indexOf(dataClose(nonce), from);
  if (to < 0) return null;

  const facts: Fact[] = [];
  const sections: { doc: number; section: number; label: string; lines: string[] }[] = [];
  let block: string | null = null;
  let current: { lines: string[] } | null = null;
  for (const raw of text.slice(from, to).split("\n")) {
    const line = raw.trim();
    if (line === BLOCK.facts || line === BLOCK.incentives || line === BLOCK.documents) {
      block = line;
      current = null;
      continue;
    }
    if (block === BLOCK.facts) {
      const [, , label, value] = LINE.fact.exec(line) ?? [];
      if (label !== undefined && value !== undefined) facts.push({ label, value });
    } else if (block === BLOCK.documents) {
      const [, doc, section, label] = LINE.section.exec(line) ?? [];
      if (doc !== undefined && section !== undefined && label !== undefined) {
        const next = { doc: Number(doc), section: Number(section), label, lines: [] as string[] };
        sections.push(next);
        current = next;
      } else if (LINE.doc.test(line)) {
        current = null;
      } else {
        current?.lines.push(line);
      }
    }
  }
  return {
    facts,
    sections: sections.map(({ lines, ...s }) => ({ ...s, text: lines.join("\n").trim() })),
  };
}

function lastUserText(req: ChatRequest): string {
  return [...req.messages].reverse().find((m) => m.role === "user")?.text ?? "";
}

/** The question is the last user message without any DATA block it may carry. */
function withoutContext(text: string): string {
  const open = DATA_OPEN.exec(text);
  if (!open || open[1] === undefined) return text;
  const close = dataClose(open[1]);
  const end = text.indexOf(close, open.index);
  return end < 0 ? text.slice(0, open.index) : text.slice(0, open.index) + " " + text.slice(end + close.length);
}

function answerJson(answer: string, citations: { doc: string; section: string }[], answerable: boolean): string {
  return JSON.stringify({ answer, citations, answerable });
}

function assistantReply(req: ChatRequest): string {
  const all = [req.system, ...req.messages.map((m) => m.text)].join("\n");
  const context = parseContext(all) ?? { facts: [], sections: [] };
  const qTokens = matchTokens(withoutContext(lastUserText(req)));
  if (qTokens.length === 0) return answerJson("", [], false);

  const factTokens = new Set(context.facts.flatMap((f) => matchTokens(f.label)));
  const policyOnly = qTokens.filter((t) => !factTokens.has(t));
  for (const s of context.sections) {
    const tokens = new Set([...matchTokens(s.label), ...matchTokens(s.text)]);
    if (policyOnly.some((t) => tokens.has(t))) {
      return answerJson(
        Array.from(s.text).slice(0, SECTION_ANSWER_MAX).join(""),
        [{ doc: `D${s.doc}`, section: `S${s.section}` }],
        true,
      );
    }
  }

  let best: { fact: Fact; score: number; earliest: number } | null = null;
  for (const fact of context.facts) {
    const labelTokens = new Set(matchTokens(fact.label));
    const matched = [...new Set(qTokens)].filter((t) => labelTokens.has(t));
    if (matched.length === 0) continue;
    const earliest = Math.min(...matched.map((t) => qTokens.indexOf(t)));
    if (!best || matched.length > best.score || (matched.length === best.score && earliest < best.earliest)) {
      best = { fact, score: matched.length, earliest };
    }
  }
  if (best) return answerJson(`${best.fact.label}: ${best.fact.value}`, [], true);
  return answerJson("", [], false);
}

function chatReply(req: ChatRequest): string {
  const all = [req.system, ...req.messages.map((m) => m.text)].join("\n");
  for (const [marker, reply] of MARKER_REPLIES) {
    if (all.includes(marker)) {
      if (reply === null) throw new AiError("provider_error", "fake");
      return reply;
    }
  }
  if (req.system.startsWith(EXTRACTION_FIRST_LINE)) {
    return lastUserText(req).includes("300") ? EXTRACTION_WITH_300 : EXTRACTION_EMPTY;
  }
  return assistantReply(req);
}

function sttReply(audio: Uint8Array): string {
  const head = String.fromCharCode(...audio.subarray(0, STT_MARKER_WINDOW));
  const name = STT_MARKER.exec(head)?.[1];
  return name !== undefined && Object.hasOwn(TRANSCRIPTS, name) ? (TRANSCRIPTS[name] ?? TRANSCRIPT_V1) : TRANSCRIPT_V1;
}

async function visionReply(image: Uint8Array): Promise<string> {
  // Same checks as the upload path (R69): the type from the bytes first, so nothing else ever
  // reaches the decoder; then the header's size, before any pixel is decoded.
  if (sniffImage(image.subarray(0, 16)) === null) throw new AiError("bad_request", "fake");
  let width: number | undefined;
  try {
    // Loaded on first use, not at module scope, so chat and speech-to-text never load the native
    // image library; `loadSharp` also turns its cache off and blocks the unused decoders.
    const sharp = await loadSharp();
    const meta = await sharp(image, { limitInputPixels: PHOTO_MAX_PIXELS, failOn: "error" }).metadata();
    width = meta.width;
    const height = meta.height;
    if (!width || !height || width > PHOTO_MAX_SIDE || height > PHOTO_MAX_SIDE || width * height > PHOTO_MAX_PIXELS) width = undefined;
  } catch {
    width = undefined;
  }
  if (width === undefined) throw new AiError("bad_request", "fake");
  if (width === 641) return REPORT_B;
  if (width === 642) return NOT_JSON_REPORT;
  if (width === 643) return SB_TOP;
  if (width === 644) return SB_BOTTOM;
  if (width === 645) return SB_BLURRY;
  if (width === 646) return SB_UNMATCHED;
  if (width >= 647 && width <= 649) return HHC[width - 647]!;
  if (width === 650) return HHC_COLLECTION;
  return REPORT_A;
}

function checkSignal(signal: AbortSignal): void {
  if (signal.aborted) throw new AiError("timeout", "fake");
}

const text = (t: string): TextResult => ({ text: t, usage: { ...NO_USAGE } });

export function fakeProvider(): AiProvider {
  return {
    name: "fake",
    modelFor: () => "fake-1",
    acceptsAudio: () => true,
    async vision(req, signal) {
      checkSignal(signal);
      // MSL coaching: an MSI Review photo (fake-msl.ts), recognised by its prompt.
      if (req.system.startsWith(MSL_PROMPT_FIRST_LINE)) return text(await fakeMslReply(req.image));
      return text(await visionReply(req.image));
    },
    async stt(req, signal) {
      checkSignal(signal);
      return text(sttReply(req.audio));
    },
    async chat(req, signal) {
      checkSignal(signal);
      return text(chatReply(req));
    },
  };
}
