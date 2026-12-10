// Numbers as a rep says them in a voice note: digit tokens and Arabic (Egyptian, Gulf, MSA) or
// English number words. Pure, integer arithmetic only, one linear pass over the tokens. A run of
// number words that is not a clean number gives no token (never a guess).
import { stripInvisible } from "./aliases";
import { normaliseArabic } from "./normalise";

/** One number read from the tokens; `start`..`end` are token indexes, `end` exclusive. */
export type NumberToken = { start: number; end: number; value: number; half: boolean; digits: boolean };
/** A run that looked like a number but is not a clean one (token indexes, `end` exclusive). */
export type BadRun = { start: number; end: number };

/** Words for a unit between a number and a label (normalised). */
export const UNIT_WORDS: ReadonlySet<string> = new Set(
  ["كرتونة", "كراتين", "كرتون", "كرتونات", "ريال", "ريالات", "جنيه", "جنيهات", "case", "cases", "sar", "riyal", "riyals"].map(
    (w) => normaliseArabic(w),
  ),
);

/**
 * Words that may stand between a label and its number, or right after the number, without lowering
 * its confidence (R77): the unit words, `و`, the `ب`/`ال` prefixes alone, a few neutral verbs and
 * English glue. Any other word there lowers the field to 0.5. Approximators (`حوالي`, `تقريبا`, `about`)
 * and comparators are deliberately not here.
 */
export const FILLER_WORDS: ReadonlySet<string> = new Set([
  ...UNIT_WORDS,
  ...["و", "ب", "ال", "كان", "كانت", "يعني", "النهارده", "اليوم", "طلع", "طلعت", "بعت", "كتبت", "معايا", "عندي"].map((w) => normaliseArabic(w)),
  "and",
  "is",
  "was",
  "the",
  "a",
  "of",
]);

/** Words for millilitres after a package size (normalised): `مل`, `ملي`, `ml`. */
export const ML_WORDS: ReadonlySet<string> = new Set(["مل", "ملي", "ملل", "ml", "مللي"].map((w) => normaliseArabic(w)));

const INVISIBLE_OR_JOINER = /\p{C}/u;
const ZW_JOINERS = /[\u200C\u200D]/g;
const WHITESPACE = /[\s\u0085]+/gu;
const LEADING_DOT = /(^|[^0-9\u0660-\u0669\u06F0-\u06F9])[.\u066B](?=[0-9\u0660-\u0669\u06F0-\u06F9])/gu;

function isLatin(c: string | undefined): boolean {
  return c !== undefined && c >= "a" && c <= "z";
}

/**
 * The transcript (or a label) as tokens: whitespace made spaces, invisible characters removed
 * (`stripInvisible`, then the joiners too, so a word matches its plain spelling), `normaliseArabic`,
 * split on spaces; a hyphen between two Latin letters splits (`twenty-five`); a minus sign before
 * digits stays.
 */
export function spokenTokens(text: string): string[] {
  if (typeof text !== "string" || text === "") return [];
  let clean = text.toWellFormed();
  // Whitespace (a newline or tab included) becomes a space before control characters are removed,
  // so removing them never glues two words together. `normaliseArabic` applies NFKC.
  if (INVISIBLE_OR_JOINER.test(clean)) clean = stripInvisible(clean.replace(WHITESPACE, " ")).replace(ZW_JOINERS, "");
  // A decimal mark with no digit before it (`.5`, `٫٥`) would vanish in `normaliseArabic`; it
  // becomes `#` so the token stays unreadable instead of turning into 5 (R76).
  if (clean.includes(".") || clean.includes("\u066B")) clean = clean.replace(LEADING_DOT, "$1#");
  let norm = normaliseArabic(clean);
  if (norm.includes("-")) {
    let out = "";
    for (let i = 0; i < norm.length; i++) {
      const c = norm[i]!;
      out += c === "-" && isLatin(norm[i - 1]) && isLatin(norm[i + 1]) ? " " : c;
    }
    norm = out;
  }
  if (norm === "") return [];
  const tokens = norm.split(" ");
  return tokens.includes("") ? tokens.filter((t) => t !== "") : tokens;
}

// ---------------------------------------------------------------------------------------------
// Words

type Kind = "unit" | "ten" | "teen" | "tens" | "hundreds" | "hundredWord" | "teenSuffix" | "scale" | "thousands";
type Lang = "ar" | "en";
type Form = "one" | "dual" | "plural" | "en" | "acc";
/**
 * `short`: a short unit (`خمس`, `تلات`) counts only before what it counts (plural scale, `مية`,
 * `عشر`, a unit word), and is unreadable at the end of the speech; `third` is `تلت`, which before
 * `ألف`, `مليون` or a hundred word may mean a third, so it is unreadable there; `preTeen` (`احد`,
 * `اثنا`) only before `عشر`; `ashar` is `عشر`, `ashara` is `عشرة`; `construct` is `ميت` (and
 * `خمسميت`…), read only before `ألف`/`مليون`; `article` is English `a` before hundred, thousand or
 * million.
 */
type Cond = "short" | "third" | "preTeen" | "ashar" | "ashara" | "construct" | "article";
type Word = { kind: Kind; value: number; lang: Lang; form?: Form; cond?: Cond };

const WORDS = new Map<string, Word>();
function add(spellings: string[], word: Word): void {
  for (const s of spellings) WORDS.set(normaliseArabic(s), word);
}
/** Generated spellings never replace a listed word. */
function addNew(spellings: string[], word: Word): void {
  for (const s of spellings) {
    const k = normaliseArabic(s);
    if (!WORDS.has(k)) WORDS.set(k, word);
  }
}

const AR_UNITS: [string[], number][] = [
  [["واحد", "واحدة"], 1],
  [["اتنين", "اثنين", "اثنان", "تنين", "ثنين"], 2],
  [["تلاتة", "ثلاثة"], 3],
  [["أربعة"], 4],
  [["خمسة"], 5],
  [["ستة"], 6],
  [["سبعة"], 7],
  [["تمانية", "ثمانية", "تمنية", "ثمنية"], 8],
  [["تسعة"], 9],
];
for (const [s, v] of AR_UNITS) add(s, { kind: "unit", value: v, lang: "ar" });
const AR_SHORT: [string[], number][] = [
  [["ثلاث", "تلات"], 3],
  [["أربع"], 4],
  [["خمس"], 5],
  [["ست"], 6],
  [["سبع"], 7],
  [["ثمان", "تمان", "تمن", "ثمن", "ثماني", "تماني"], 8],
  [["تسع"], 9],
];
for (const [s, v] of AR_SHORT) add(s, { kind: "unit", value: v, lang: "ar", cond: "short" });
add(["تلت"], { kind: "unit", value: 3, lang: "ar", cond: "third" });
add(["أحد", "إحدى"], { kind: "unit", value: 1, lang: "ar", cond: "preTeen" });
add(["اثنا", "اثني", "اثنتا", "اثنتي"], { kind: "unit", value: 2, lang: "ar", cond: "preTeen" });
add(["عشر"], { kind: "ten", value: 10, lang: "ar", cond: "ashar" });
add(["عشرة"], { kind: "ten", value: 10, lang: "ar", cond: "ashara" });

// Teens: the listed spellings, then each stem with each Egyptian, Gulf and MSA ending.
const AR_TEENS: [string[], number][] = [
  [["حداشر", "احداشر", "احدعشر", "إحدعشر", "حدعش", "احدعش"], 11],
  [["اتناشر", "اطناشر", "اثناعشر", "اثنعش", "ثنعش"], 12],
  [["تلاتاشر", "تلتاشر", "ثلاثطعش", "ثلطعش", "ثلاثتعش"], 13],
  [["أربعتاشر", "اربعطعش", "اربعتعش"], 14],
  [["خمستاشر", "خمسطعش", "خمستعش"], 15],
  [["ستاشر", "سطاشر", "ستطعش", "سطعش"], 16],
  [["سبعتاشر", "سبعطعش", "سبعتعش"], 17],
  [["تمنتاشر", "تمانتاشر", "ثمنطعش", "ثمانطعش", "ثمنتعش"], 18],
  [["تسعتاشر", "تسعطعش", "تسعتعش"], 19],
];
for (const [s, v] of AR_TEENS) add(s, { kind: "teen", value: v, lang: "ar" });
const TEEN_ENDINGS = ["تاشر", "طاشر", "تعشر", "طعشر", "تعش", "طعش"];
const ELEVEN_TWELVE_ENDINGS = ["اشر", "عشر", "عش"];
const TEEN_STEMS: [string[], number][] = [
  [["حد", "احد"], 11],
  [["اتن", "اطن", "اثن", "ثن", "اتنا", "اثنا"], 12],
  [["تلا", "تل", "تلات", "تلت", "ثلاث", "ثلث", "ثل"], 13],
  [["اربع", "ربع"], 14],
  [["خمس"], 15],
  [["ست", "س"], 16],
  [["سبع"], 17],
  [["تمن", "تمان", "ثمن", "ثمان"], 18],
  [["تسع"], 19],
];
for (const [stems, v] of TEEN_STEMS) {
  const endings = v <= 12 ? ELEVEN_TWELVE_ENDINGS : TEEN_ENDINGS;
  addNew(stems.flatMap((st) => endings.map((e) => st + e)), { kind: "teen", value: v, lang: "ar" });
}

const AR_TENS: [string[], number][] = [
  [["عشرين", "عشرون"], 20],
  [["تلاتين", "ثلاثين", "ثلاثون"], 30],
  [["أربعين", "أربعون"], 40],
  [["خمسين", "خمسون"], 50],
  [["ستين", "ستون"], 60],
  [["سبعين", "سبعون"], 70],
  [["تمانين", "ثمانين", "ثمانون"], 80],
  [["تسعين", "تسعون"], 90],
];
for (const [s, v] of AR_TENS) add(s, { kind: "tens", value: v, lang: "ar" });
const HUNDRED_SUFFIXES = ["مية", "مائة", "مئة", "ماية"];
add(HUNDRED_SUFFIXES, { kind: "hundredWord", value: 100, lang: "ar" });
add(["ميت"], { kind: "hundredWord", value: 100, lang: "ar", cond: "construct" });
add(["ميتين", "مائتين", "مئتين", "مايتين", "متين", "مائتان", "مئتان"], { kind: "hundreds", value: 200, lang: "ar" });
const HUNDRED_PREFIXES: [string[], number][] = [
  [["تلت", "تلات", "ثلاث", "ثلث"], 3],
  [["ربع", "أربع"], 4],
  [["خمس"], 5],
  [["ست"], 6],
  [["سبع"], 7],
  [["تمن", "تمان", "ثمان", "ثمن", "ثماني", "تماني"], 8],
  [["تسع"], 9],
];
for (const [prefixes, v] of HUNDRED_PREFIXES) {
  add(prefixes.flatMap((p) => HUNDRED_SUFFIXES.map((s) => p + s)), { kind: "hundreds", value: v * 100, lang: "ar" });
  addNew(prefixes.map((p) => p + "ميت"), { kind: "hundreds", value: v * 100, lang: "ar", cond: "construct" });
}
add(["ألف"], { kind: "scale", value: 1000, lang: "ar", form: "one" });
// Accusative `ألفا`/`ألفاً`: the count is always in front of it (`خمسين ألفا`), never alone.
add(["ألفا", "ألفاً"], { kind: "scale", value: 1000, lang: "ar", form: "acc" });
add(["آلافا", "آلافاً"], { kind: "scale", value: 1000, lang: "ar", form: "plural" });
add(["ألفين", "ألفان"], { kind: "scale", value: 1000, lang: "ar", form: "dual" });
add(["آلاف", "تلاف", "ألاف"], { kind: "scale", value: 1000, lang: "ar", form: "plural" });
add(["مليون"], { kind: "scale", value: 1_000_000, lang: "ar", form: "one" });
add(["مليونين", "مليونان"], { kind: "scale", value: 1_000_000, lang: "ar", form: "dual" });
add(["ملايين"], { kind: "scale", value: 1_000_000, lang: "ar", form: "plural" });
// Glued thousands (`خمستلاف`, `تلاتلاف`, `عشرتلاف`): a whole group of n × 1000.
const THOUSAND_STEMS: [string[], number][] = [
  [["تلت", "تلات", "ثلاث", "ثلث"], 3],
  [["اربع"], 4],
  [["خمس"], 5],
  [["ست"], 6],
  [["سبع"], 7],
  [["تمن", "تمان", "ثمان", "ثمن"], 8],
  [["تسع"], 9],
  [["عشر"], 10],
];
for (const [stems, v] of THOUSAND_STEMS) {
  const forms = stems.flatMap((st) => [st + "تلاف", st + "تالاف", st + "الاف", ...(st.endsWith("ت") ? [st + "لاف"] : [])]);
  addNew(forms, { kind: "thousands", value: v * 1000, lang: "ar" });
}

const EN_UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
EN_UNITS.forEach((w, i) => add([w], { kind: "unit", value: i + 1, lang: "en" }));
add(["ten"], { kind: "ten", value: 10, lang: "en" });
const EN_TEENS = ["eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
EN_TEENS.forEach((w, i) => add([w], { kind: "teen", value: i + 11, lang: "en" }));
const EN_TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
EN_TENS.forEach((w, i) => add([w], { kind: "tens", value: (i + 2) * 10, lang: "en" }));
add(["hundred"], { kind: "hundredWord", value: 100, lang: "en" });
add(["thousand"], { kind: "scale", value: 1000, lang: "en", form: "en" });
add(["million"], { kind: "scale", value: 1_000_000, lang: "en", form: "en" });
add(["a"], { kind: "unit", value: 1, lang: "en", cond: "article" });

const W = (s: string) => normaliseArabic(s);
const WAW = W("و");
const HALF_WORDS = new Set([W("نص"), W("نصف")]);
const AND = "and";
const SHORT_NEXT = new Set([...["آلاف", "آلافا", "تلاف", "ألاف", "ملايين", "عشر", "عشرة", "ميت", ...HUNDRED_SUFFIXES].map(W), ...UNIT_WORDS]);
const TEEN_NEXT = new Set([W("عشر"), W("عشرة")]);
const ASHAR_TEN_NEXT = new Set([...["آلاف", "آلافا", "تلاف", "ألاف", "ملايين"].map(W), ...UNIT_WORDS]);
const ARTICLE_NEXT = new Set(["hundred", "thousand", "million"]);
const SINGULAR_SCALES = new Set([W("ألف"), W("ألفا"), W("مليون")]);
const HUNDRED_WORDS = new Set([...HUNDRED_SUFFIXES, "ميت"].map(W));
/** Scale and hundred words: a fraction word (`نص`, `ربع`) before one is a part of it, not a count. */
const SCALE_OR_HUNDRED = new Set([
  ...["ألف", "ألفا", "ألفين", "آلاف", "آلافا", "تلاف", "ألاف", "مليون", "مليونين", "ملايين", "ميت", ...HUNDRED_SUFFIXES].map(W),
  "hundred",
  "thousand",
  "million",
]);
/** A fraction word anywhere makes its run unreadable (R77): a half or quarter before a scale or after a number is never a clean value. */
const FRACTION_WORDS = new Set([...["نص", "نصف", "ربع", "ربعين", "ارباع", "ثلث", "ثلثين", "تلتين"].map(W), "half", "quarter", "quarters", "third", "thirds"]);

// Number-like tokens the tables do not read (R76): a known count stem with a hundred, thousand or
// teen ending. They are unreadable atoms, never filler, so they claim their label and are counted.
const COUNT_STEMS = new Set(
  [
    ...AR_UNITS.flatMap(([s]) => s),
    ...AR_SHORT.flatMap(([s]) => s),
    ...TEEN_STEMS.flatMap(([s]) => s),
    "تلت",
    "عشر",
    "عشرة",
    "",
  ].map(W),
);
const NUMBER_ENDINGS = [...HUNDRED_SUFFIXES, "ميت", "تلاف", "تالاف", "الاف", "لاف", ...TEEN_ENDINGS, ...ELEVEN_TWELVE_ENDINGS].map(W);

function looksLikeNumber(base: string): boolean {
  for (const e of NUMBER_ENDINGS) {
    if (base.length > e.length && base.endsWith(e) && COUNT_STEMS.has(base.slice(0, base.length - e.length))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Atoms: one number word or digit token, or a half, with whether a `و`/`and` joins it to the one before.

type WordAtom = { kind: Kind; value: number; lang: Lang; form?: Form; joined: boolean; start: number; end: number };
type DigitAtom = {
  kind: "digits";
  value: number;
  fraction: "none" | "half";
  /** Exactly three digits, no separator, no fraction: the tail of a spaced thousands group. */
  three: boolean;
  lang: "d";
  joined: boolean;
  start: number;
  end: number;
};
type Atom = WordAtom | DigitAtom | { kind: "half" | "bad"; value: 0; lang: "x"; joined: boolean; start: number; end: number };

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= "0" && c <= "9";
}
function allDigits(s: string): boolean {
  if (s === "") return false;
  for (let i = 0; i < s.length; i++) if (!isDigit(s[i])) return false;
  return true;
}

/**
 * A digit token: plain digits, or groups of three after a first group of 1 to 3 (the grouping
 * rule of `parseAmount`), then an optional fraction `.0`, `.00` (none) or `.5`, `.50` (a half).
 * Null when the token holds no digit; `bad` when it holds one but is not such a number (`5.000`,
 * `1.25`, `8250,50`), or is beyond `Number.MAX_SAFE_INTEGER`.
 */
function readDigitToken(t: string): { value: number; fraction: "none" | "half"; three: boolean } | "bad" | null {
  let any = false;
  for (let i = 0; i < t.length && !any; i++) any = isDigit(t[i]);
  if (!any) return null;
  const dot = t.indexOf(".");
  if (dot !== t.lastIndexOf(".")) return "bad";
  const whole = dot < 0 ? t : t.slice(0, dot);
  const fraction = dot < 0 ? "" : t.slice(dot + 1);
  let digits: string;
  if (whole.includes(",")) {
    const groups = whole.split(",");
    const head = groups[0]!;
    if (!allDigits(head) || head.length > 3 || head[0] === "0") return "bad";
    for (let g = 1; g < groups.length; g++) if (groups[g]!.length !== 3 || !allDigits(groups[g]!)) return "bad";
    digits = groups.join("");
  } else {
    if (!allDigits(whole)) return "bad";
    digits = whole;
  }
  let half: boolean;
  if (dot < 0 || fraction === "0" || fraction === "00") half = false;
  else if (fraction === "5" || fraction === "50") half = true;
  else return "bad";
  let start = 0;
  while (start < digits.length - 1 && digits[start] === "0") start++;
  const significant = digits.slice(start);
  if (significant.length > 16 || BigInt(significant) > MAX_SAFE) return "bad";
  return { value: Number(significant), fraction: half ? "half" : "none", three: dot < 0 && whole.length === 3 && !whole.includes(",") };
}

/** A token that may stand in front of a bare `عشر`/`عشرة` without making it unreadable: a joiner, a unit or filler word, a number. */
function isGlue(t: string): boolean {
  return t === WAW || t === AND || FILLER_WORDS.has(t) || ML_WORDS.has(t) || lookup(t) !== null;
}

/** The word a token names, with a leading `و` taken as a joiner when the whole token is not a word. */
function lookup(t: string | undefined): { word: Word; joined: boolean } | null {
  if (t === undefined) return null;
  const whole = WORDS.get(t);
  if (whole) return { word: whole, joined: false };
  if (t.length > 1 && t.startsWith(WAW)) {
    const rest = WORDS.get(t.slice(WAW.length));
    if (rest) return { word: rest, joined: true };
  }
  return null;
}

/** The half at token `k` (`ونص`, `و نص`, `and a half`, `and half`) and how many tokens it spans. */
function halfAt(tokens: string[], k: number, to: number): number {
  const t = tokens[k]!;
  if (t.startsWith(WAW) && HALF_WORDS.has(t.slice(WAW.length))) return 1;
  if (t === WAW && k + 1 < to && HALF_WORDS.has(tokens[k + 1]!)) return 2;
  if (t === AND && k + 1 < to && tokens[k + 1] === "half") return 2;
  if (t === AND && k + 2 < to && tokens[k + 1] === "a" && tokens[k + 2] === "half") return 3;
  return 0;
}

/** The tokens a fraction word takes at `k` (`ربع`, `وربع`, `و ربع`, `and a quarter`, `a half`), or 0. */
function fractionAt(tokens: string[], k: number, to: number): number {
  const isFraction = (i: number) => {
    if (i >= to) return false;
    const t = tokens[i]!;
    return FRACTION_WORDS.has(t) || (t.length > 1 && t.startsWith(WAW) && FRACTION_WORDS.has(t.slice(WAW.length)));
  };
  const t = tokens[k]!;
  if (isFraction(k)) return 1;
  if ((t === WAW || t === AND) && isFraction(k + 1)) return 2;
  if (t === AND && k + 2 < to && tokens[k + 1] === "a" && isFraction(k + 2)) return 3;
  if (t === "a" && isFraction(k + 1)) return 2;
  return 0;
}

function badAt(k: number): Atom {
  return { kind: "bad", value: 0, lang: "x", joined: false, start: k, end: k + 1 };
}

function atomAt(tokens: string[], k: number, from: number, to: number): Atom | null {
  const t = tokens[k]!;
  const joinedDigits = t.length > 1 && t.startsWith(WAW) && isDigit(t[WAW.length]);
  const d = readDigitToken(joinedDigits ? t.slice(WAW.length) : t);
  if (d === "bad") return badAt(k);
  if (d !== null) return { kind: "digits", value: d.value, fraction: d.fraction, three: d.three, lang: "d", joined: joinedDigits, start: k, end: k + 1 };

  const next = k + 1 < to ? tokens[k + 1]! : undefined;
  const found = lookup(t);
  if (!found) {
    const base = t.length > 1 && t.startsWith(WAW) ? t.slice(WAW.length) : t;
    if (FRACTION_WORDS.has(base) && next !== undefined && SCALE_OR_HUNDRED.has(next)) return badAt(k);
    if (looksLikeNumber(base) || looksLikeNumber(t)) return badAt(k);
    return null;
  }
  const { word, joined } = found;
  let kind: Kind = word.kind;
  switch (word.cond) {
    case "short":
      if (next === undefined) return badAt(k);
      if (!SHORT_NEXT.has(next)) return null;
      break;
    case "third":
      if (next === undefined || SINGULAR_SCALES.has(next) || HUNDRED_WORDS.has(next)) return badAt(k);
      if (!SHORT_NEXT.has(next)) return null;
      break;
    case "preTeen":
      if (next === undefined || !TEEN_NEXT.has(next)) return null;
      break;
    case "article":
      if (joined || next === undefined || !ARTICLE_NEXT.has(next)) return null;
      break;
    case "construct":
      if (next === undefined || !SINGULAR_SCALES.has(next)) return badAt(k);
      break;
    case "ashar":
    case "ashara": {
      const prev = k - 1 >= from ? lookup(tokens[k - 1]) : null;
      if (!joined && prev !== null && prev.word.kind === "unit" && prev.word.lang === "ar") kind = "teenSuffix";
      else if (!joined && prev === null && k - 1 >= from && !isGlue(tokens[k - 1]!)) return badAt(k); // `اثنتان عشرة`: an unread word before it (R77)
      else if (word.cond === "ashar" && !joined && (next === undefined || !ASHAR_TEN_NEXT.has(next))) return badAt(k);
      break;
    }
  }
  return { kind, value: word.value, lang: word.lang, form: word.form, joined, start: k, end: k + 1 };
}

/** True when a token reads as a number (a word, a digit token or a number-like token) or joins one. */
export function isNumberToken(t: string): boolean {
  if (t === WAW || t === AND) return true;
  const base = t.length > 1 && t.startsWith(WAW) ? t.slice(WAW.length) : t;
  return lookup(t) !== null || readDigitToken(base) !== null || looksLikeNumber(base) || HALF_WORDS.has(base);
}

// ---------------------------------------------------------------------------------------------
// Grammar over one run of atoms

type Parsed = { value: number; half: boolean; next: number; pureDigits: boolean; digits: boolean };
type Part = { value: number; next: number };

/** A half after a round hundred or a scale (`ألف ونص` is 1500 in speech, `مية ونص` 150) is ambiguous (R75). */
function ambiguousHalf(value: number): boolean {
  return value >= 100 && value % 100 === 0;
}

function wordAtom(a: Atom | undefined, lang: Lang): WordAtom | null {
  return a !== undefined && a.lang === lang ? (a as WordAtom) : null;
}

/** 1 to 99: Arabic `خمسة وعشرين` (units before tens), `خمس عشر`, a teen, tens, ten; English `twenty five`. */
function below100(run: Atom[], p: number, lang: Lang): Part | null {
  const a = wordAtom(run[p], lang);
  if (a === null) return null;
  const b = wordAtom(run[p + 1], lang);
  if (a.kind === "teen" || a.kind === "ten") return { value: a.value, next: p + 1 };
  if (lang === "ar") {
    if (a.kind === "unit") {
      if (b !== null && b.kind === "teenSuffix" && !b.joined) return { value: 10 + a.value, next: p + 2 };
      if (b !== null && b.kind === "tens" && b.joined) return { value: a.value + b.value, next: p + 2 };
      return { value: a.value, next: p + 1 };
    }
    if (a.kind === "tens") return { value: a.value, next: p + 1 };
    return null;
  }
  if (a.kind === "unit") return { value: a.value, next: p + 1 };
  if (a.kind === "tens") {
    if (b !== null && b.kind === "unit" && !b.joined) return { value: a.value + b.value, next: p + 2 };
    return { value: a.value, next: p + 1 };
  }
  return null;
}

/** After a hundreds part ending at `j`: the part below 100 (joined by `و`; in English `and` is optional). */
function withBelow100(run: Atom[], hundreds: number, j: number, lang: Lang): Part {
  const rest = wordAtom(run[j], lang);
  if (rest !== null && (lang === "en" || rest.joined)) {
    const r = below100(run, j, lang);
    if (r !== null) return { value: hundreds + r.value, next: r.next };
  }
  return { value: hundreds, next: j };
}

/** 1 to 999: hundreds, then the part below 100. */
function small(run: Atom[], p: number, lang: Lang): Part | null {
  const a = wordAtom(run[p], lang);
  if (a === null) return null;
  const b = wordAtom(run[p + 1], lang);
  if (a.kind === "hundreds") return withBelow100(run, a.value, p + 1, lang);
  if (a.kind === "unit" && b !== null && b.kind === "hundredWord" && !b.joined && (lang === "en" || a.value >= 3)) {
    return withBelow100(run, a.value * 100, p + 2, lang);
  }
  if (a.kind === "hundredWord") return withBelow100(run, 100, p + 1, lang);
  return below100(run, p, lang);
}

/**
 * The value of `count` (or no count) of a scale word. Arabic agreement: `ألف`/`مليون` alone or after
 * 11 to 999, `ألفين` alone, `آلاف`/`ملايين` after 3 to 10. English: alone or after 1 to 999.
 */
function scaled(count: number | null, scale: WordAtom): number | null {
  const s = scale.value;
  switch (scale.form) {
    case "en":
      return count === null ? s : count >= 1 && count <= 999 ? count * s : null;
    case "dual":
      return count === null ? 2 * s : null;
    case "one":
      return count === null ? s : count >= 11 && count <= 999 ? count * s : null;
    case "acc":
      return count !== null && count >= 11 && count <= 999 ? count * s : null;
    case "plural":
      return count !== null && count >= 3 && count <= 10 ? count * s : null;
    default:
      return null;
  }
}

/**
 * Digits times a scale, exactly in integers: `2 مليون`, `5 ألف` (any 1 to 999 before the singular),
 * `5 آلاف` (3 to 10 before the plural), `1.5 مليون` = 1 500 000. Never with the dual.
 */
function scaledDigits(a: DigitAtom, scale: WordAtom): number | null {
  const s = scale.value;
  if (scale.form === "dual") return null;
  if (scale.form === "plural") return a.fraction === "none" && a.value >= 3 && a.value <= 10 ? a.value * s : null;
  if (a.value > 999) return null;
  if (a.fraction === "half") return a.value * s + s / 2;
  return a.value >= 1 ? a.value * s : null;
}

/** One group: `[count] scale`, a glued thousands word, or a small number (scale 1), below `lastScale`. */
function group(run: Atom[], p: number, lang: Lang, lastScale: number): { value: number; scale: number; next: number; digits: boolean } | null {
  const a = run[p];
  if (a === undefined) return null;
  if (a.kind === "thousands") {
    if (a.lang !== lang || 1000 >= lastScale) return null;
    return { value: a.value, scale: 1000, next: p + 1, digits: false };
  }
  let count: Part | null = null;
  let digits = false;
  if (a.kind === "digits") {
    const nx = wordAtom(run[p + 1], lang);
    if (nx !== null && !nx.joined && nx.kind === "scale") {
      if (nx.value >= lastScale) return null;
      const v = scaledDigits(a, nx);
      return v === null ? null : { value: v, scale: nx.value, next: p + 2, digits: true };
    }
    if (a.fraction !== "none") return null;
    if (nx !== null && !nx.joined && nx.kind === "hundredWord") {
      // `3 مية` is 300; any other number before a hundred word is not a clean number.
      if (a.value < 1 || a.value > 9) return null;
      count = withBelow100(run, a.value * 100, p + 2, lang);
    } else {
      count = { value: a.value, next: p + 1 };
    }
    digits = true;
  } else {
    count = small(run, p, lang);
  }
  const sAt = count === null ? p : count.next;
  const s = wordAtom(run[sAt], lang);
  if (s !== null && s.kind === "scale" && (count === null || !s.joined)) {
    if (s.value >= lastScale) return null;
    const v = scaled(count?.value ?? null, s);
    return v === null ? null : { value: v, scale: s.value, next: sAt + 1, digits };
  }
  if (count === null || lastScale <= 1) return null;
  if (digits && (count.value < 1 || count.value > 999)) return null;
  return { value: count.value, scale: 1, next: count.next, digits };
}

/** The groups after the first, each of a smaller scale (in Arabic each joined by `و`), then a half. */
function rest(run: Atom[], idx: number, total: number, lastScale: number, lang: Lang, digits: boolean): Parsed | null {
  while (idx < run.length && lastScale > 1) {
    const a = run[idx]!;
    if (a.kind === "half" || a.kind === "bad") break;
    if (lang === "ar" && !a.joined) break;
    const g = group(run, idx, lang, lastScale);
    if (g === null) break;
    total += g.value;
    lastScale = g.scale;
    idx = g.next;
    digits ||= g.digits;
  }
  if (!Number.isSafeInteger(total)) return null;
  if (run[idx]?.kind === "half") {
    if (ambiguousHalf(total)) return null;
    return { value: total, half: true, next: idx + 1, pureDigits: false, digits };
  }
  return { value: total, half: false, next: idx, pureDigits: false, digits };
}

function parseNumber(run: Atom[], i: number): Parsed | null {
  const first = run[i]!;
  if (first.lang === "x") return null; // a half or an unreadable token cannot start a number
  if (first.lang === "d") {
    const nx = run[i + 1];
    if (nx !== undefined && !nx.joined && (nx.kind === "scale" || nx.kind === "hundredWord") && (nx.lang === "ar" || nx.lang === "en")) {
      const g = group(run, i, nx.lang, Infinity);
      return g === null ? null : rest(run, g.next, g.value, g.scale, nx.lang, true);
    }
    // `20 000`, `1 200 000`: a thousands group split by a space is not two numbers (R76).
    if (nx !== undefined && nx.kind === "digits" && !nx.joined && nx.three) return null;
    let half = first.fraction === "half";
    let next = i + 1;
    if (run[next]?.kind === "half") {
      if (half || ambiguousHalf(first.value)) return null;
      half = true;
      next += 1;
    }
    return { value: first.value, half, next, pureDigits: true, digits: true };
  }
  const lang = first.lang;
  const g = group(run, i, lang, Infinity);
  return g === null ? null : rest(run, g.next, g.value, g.scale, lang, g.digits);
}

/**
 * Two number-word groups said back to back without `و` (`ميتين وخمسين ستين`: a package size, then
 * its quantity). The second starts a new number only in that shape: the first is 101 to 999 and
 * not a round hundred, the second is smaller than the first, and it cannot be the rest of the first
 * with the `و` dropped (`مية وخمسة عشرين` may be 125). Never after a half or across languages.
 * Everything else said back to back stays one unreadable run (never a guess): a range
 * (`عشرين تلاتين`, `مية ميتين`), `two fifty` (250), `ألفين خمسمية`, `مية عشرين`.
 */
function backToBack(run: Atom[], p: Parsed, lang: Atom["lang"]): boolean {
  if (p.half || p.pureDigits || (lang !== "ar" && lang !== "en")) return false;
  if (p.value < 100 || p.value > 999 || p.value % 100 === 0) return false;
  const nx = run[p.next];
  if (nx === undefined || nx.joined || nx.lang !== lang) return false;
  const q = parseNumber(run, p.next);
  if (q === null || q.value >= p.value) return false;
  return !couldContinue(p.value, q.value, lang);
}

/** True when `b` could be the lower part of `a` said without its `و` (see `backToBack`). */
export function couldContinue(a: number, b: number, lang: "ar" | "en"): boolean {
  if (a < 10) return true;
  let r = 1;
  while (r <= a && a % (r * 10) === 0) r *= 10;
  if (b < r) return true;
  return lang === "ar" && a % 10 !== 0 && a % 100 < 10 && b % 10 === 0 && b < 100;
}

/**
 * A run becomes numbers left to right. After a complete digit number, or before a digit token, the
 * next number starts (`300 و 500` is two numbers). Anything else left over makes the rest of the run
 * one bad run. The whole run is bad when it starts with a joined atom (`ومية`), when it starts with a
 * bare `ألف`/`مليون` that does not follow a label, a unit word or the start of the gap (an unread
 * count may be in front of it), or when `bad` is set.
 */
function parseRun(run: Atom[], afterBoundary: boolean, bad: boolean, numbers: NumberToken[], bads: BadRun[]): void {
  const first = run[0]!;
  const bareScale = first.kind === "scale" && ((first as WordAtom).form === "one" || (first as WordAtom).form === "en");
  if (bad || first.joined || (bareScale && !afterBoundary)) {
    bads.push({ start: first.start, end: run[run.length - 1]!.end });
    return;
  }
  let i = 0;
  while (i < run.length) {
    const p = parseNumber(run, i);
    const ok = p !== null && (p.next === run.length || p.pureDigits || run[p.next]!.kind === "digits" || backToBack(run, p, first.lang));
    if (!ok) {
      bads.push({ start: run[i]!.start, end: run[run.length - 1]!.end });
      return;
    }
    numbers.push({ start: run[i]!.start, end: run[p.next - 1]!.end, value: p.value, half: p.half, digits: p.digits });
    i = p.next;
  }
}

/**
 * Numbers and bad runs in `tokens[from..to)`. A run is a sequence of number atoms side by side or
 * joined by a `و`/`and` token, with a half at its end (a unit word just before the half is skipped).
 * A unit word followed by a joined number (`ألف ريال وخمسمية`) keeps the run going and makes it bad.
 */
export function scanNumbers(tokens: string[], from = 0, to = tokens.length): { numbers: NumberToken[]; bad: BadRun[] } {
  const numbers: NumberToken[] = [];
  const bad: BadRun[] = [];
  let run: Atom[] = [];
  let pendingJoin = false;
  let afterBoundary = false;
  let runBad = false;
  const flush = () => {
    if (run.length > 0) parseRun(run, afterBoundary, runBad, numbers, bad);
    run = [];
    pendingJoin = false;
    runBad = false;
  };
  const push = (a: Atom, k: number) => {
    if (run.length === 0) afterBoundary = k === from || UNIT_WORDS.has(tokens[k - 1]!);
    run.push(a);
  };
  let k = from;
  while (k < to) {
    const h = halfAt(tokens, k, to);
    if (h > 0) {
      push({ kind: "half", value: 0, lang: "x", joined: true, start: k, end: k + h }, k);
      pendingJoin = false;
      k += h;
      continue;
    }
    // A fraction (`وربع`, `ثلاثة أرباع`, `half a million`, a lone `نص`) is never a clean value: it
    // spoils the run it sits in, or stands as an unreadable run of its own (R77).
    const f = fractionAt(tokens, k, to);
    if (f > 0) {
      push({ kind: "bad", value: 0, lang: "x", joined: false, start: k, end: k + f }, k);
      pendingJoin = false;
      runBad = true;
      k += f;
      continue;
    }
    const a = atomAt(tokens, k, from, to);
    if (a !== null) {
      if (pendingJoin) a.joined = true;
      pendingJoin = false;
      push(a, k);
      k += 1;
      continue;
    }
    const t = tokens[k]!;
    if ((t === WAW || t === AND) && k + 1 < to && atomAt(tokens, k + 1, from, to) !== null) {
      pendingJoin = true;
      k += 1;
      continue;
    }
    if (run.length > 0 && UNIT_WORDS.has(t) && k + 1 < to) {
      if (halfAt(tokens, k + 1, to) > 0) {
        k += 1;
        continue;
      }
      const n = tokens[k + 1]!;
      const joinedNext = fractionAt(tokens, k + 1, to) > 0 || atomAt(tokens, k + 1, from, to)?.joined === true || ((n === WAW || n === AND) && k + 2 < to && atomAt(tokens, k + 2, from, to) !== null);
      if (joinedNext) {
        runBad = true;
        k += 1;
        continue;
      }
    }
    flush();
    k += 1;
  }
  flush();
  return { numbers, bad };
}

/** Every clean number in `tokens` (from `spokenTokens`). A run that is not a clean number gives none. */
export function readNumbers(tokens: string[]): NumberToken[] {
  return scanNumbers(tokens).numbers;
}
