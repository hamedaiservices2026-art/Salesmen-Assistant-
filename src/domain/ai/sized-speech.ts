// Package sizes and category totals in a spoken day summary: "مقاس 320 40 و185 20 و250 60" gives
// the 320 ml line 40, the 185 ml line 20 and the 250 ml line 60 (a size is never a quantity), and
// "المشروبات 120 ، الأغذية 15" gives the food line 15 (the only line of its group) and a check of the
// beverage total against the sum of its sizes. Runs before `parseSpokenClose`, which reads what is
// left (money, stock, other lines). Pure; integer arithmetic; ambiguous speech gives nothing.
import { GROUP_WORDS, type LineKind } from "@/domain/lines";
import type { Unit } from "@/domain/money";
import { lineKey, type DraftKey } from "./draft";
import { normaliseArabic } from "./normalise";
import { FILLER_WORDS, isNumberToken, ML_WORDS, scanNumbers, spokenTokens, UNIT_WORDS } from "./spoken-numbers";
import { BEFORE_CONFIDENCE } from "./transcript";

export type SizedLine = { code: string; unit: Unit; kind: LineKind; groupCode: string | null; sizeMl: number | null };
/** A stated category total that differs from the sum of its lines' figures (the parts are kept). */
export type GroupCheck = { group: string; stated: number; parts: number };

const SIZE_WORDS: ReadonlySet<string> = new Set(
  ["مقاس", "المقاس", "مقاسات", "حجم", "الحجم", "عبوة", "العبوة", "عبوات", "علب", "علبة", "size", "sizes", "كينزا", "kinza"].map(normaliseArabic),
);
const JOIN: ReadonlySet<string> = new Set(["و", "and"].map(normaliseArabic));
const MAX_GAP = 3;

/** True when every token in `tokens[from..to)` is filler, an ml word or a joiner. */
function softGap(tokens: string[], from: number, to: number): boolean {
  if (to - from > MAX_GAP) return false;
  for (let k = from; k < to; k++) {
    const t = tokens[k]!;
    if (!FILLER_WORDS.has(t) && !ML_WORDS.has(t) && !JOIN.has(t) && !SIZE_WORDS.has(t)) return false;
  }
  return true;
}

const hasAny = (tokens: string[], from: number, to: number, set: ReadonlySet<string>) => {
  for (let k = Math.max(0, from); k < to; k++) if (set.has(tokens[k]!)) return true;
  return false;
};

const WAW = normaliseArabic("و");
/** How far back from an ml word a size is looked for, and how much of an unreadable run is tried as a size. */
const SIZE_SPAN = 8;

/** The single clean number `tokens` read as, spanning all of them, or null. */
function wholeNumber(tokens: string[]): number | null {
  if (tokens.length === 0) return null;
  const { numbers, bad } = scanNumbers(tokens, 0, tokens.length);
  const n = numbers[0];
  return bad.length === 0 && numbers.length === 1 && n!.start === 0 && n!.end === tokens.length && !n!.half ? n!.value : null;
}

/**
 * Where a size marked by an ml word starts a number of its own after a quantity joined to it with
 * `و` (`ستين كرتون وتلتمية وعشرين مل أربعين`): the scan restarts there, with the `و` dropped. The
 * size is a run of number words right before the ml word that reads as one of the company's sizes;
 * when the whole run is a size, or what stands before it is neither a number nor a unit word,
 * nothing changes. Returns the tokens to scan (only that `و` removed) and the restart indexes.
 */
function splitBeforeSizes(tokens: string[], sizes: ReadonlySet<number>): { scan: string[]; starts: number[] } {
  const scan = tokens.slice();
  const starts: number[] = [];
  for (let m = 1; m < tokens.length; m++) {
    if (!ML_WORDS.has(tokens[m]!)) continue;
    let runStart = m;
    while (runStart > 0 && m - runStart < SIZE_SPAN && isNumberToken(tokens[runStart - 1]!)) runStart--;
    const whole = wholeNumber(tokens.slice(runStart, m));
    if (runStart === 0 || runStart === m || (whole !== null && sizes.has(whole))) continue;
    for (let s = runStart; s < m; s++) {
      const t = tokens[s]!;
      if (!t.startsWith(WAW) || s === 0) continue;
      const bare = t === WAW;
      if (bare && s + 1 >= m) continue;
      const v = wholeNumber(bare ? tokens.slice(s + 1, m) : [t.slice(WAW.length), ...tokens.slice(s + 1, m)]);
      if (v === null || !sizes.has(v)) continue;
      const before = tokens[s - 1]!;
      if (!isNumberToken(before) && !UNIT_WORDS.has(before)) break;
      if (bare) starts.push(s + 1);
      else {
        scan[s] = t.slice(WAW.length);
        starts.push(s);
      }
      break;
    }
  }
  return { scan, starts };
}

/** `scanNumbers` over `tokens`, restarting at each of `starts` (ascending). */
function scanFrom(tokens: string[], starts: number[]): ReturnType<typeof scanNumbers> {
  const out: ReturnType<typeof scanNumbers> = { numbers: [], bad: [] };
  const cuts = [0, ...starts, tokens.length];
  for (let c = 0; c + 1 < cuts.length; c++) {
    const r = scanNumbers(tokens, cuts[c]!, cuts[c + 1]!);
    for (const n of r.numbers) out.numbers.push(n);
    for (const b of r.bad) out.bad.push(b);
  }
  return out;
}

/** Group words as token lists (normalised), longest first. */
function groupLabels(groups: Set<string>): { group: string; tokens: string[] }[] {
  const out: { group: string; tokens: string[] }[] = [];
  for (const g of groups) {
    const words = Object.hasOwn(GROUP_WORDS, g) ? GROUP_WORDS[g]! : [g];
    for (const w of words) {
      const tokens = spokenTokens(w);
      if (tokens.length > 0) out.push({ group: g, tokens });
    }
  }
  return out.sort((a, b) => b.tokens.length - a.tokens.length);
}

/**
 * Reads sized quantities and category totals. Returns the fields found (`line:<code>`, value as
 * text, confidence), the category checks that disagree, and the transcript without what was used
 * (for `parseSpokenClose`). A number equal to a line's size is read as a size only when another
 * number follows it closely AND it is marked as a size (a size word before it, `مل` after it, or
 * it continues a run of size-quantity pairs). Two different quantities for one size give nothing.
 */
export function parseSizedSpeech(
  transcript: string,
  lines: readonly SizedLine[],
): { fields: { key: DraftKey; value: string; confidence: number }[]; checks: GroupCheck[]; rest: string; unclear: DraftKey[] } {
  const tokens = spokenTokens(transcript);
  const sales = lines.filter((l) => l.kind === "sales");
  const bySize = new Map<number, SizedLine[]>();
  for (const l of sales) if (l.sizeMl !== null && l.unit === "cases") bySize.set(l.sizeMl, [...(bySize.get(l.sizeMl) ?? []), l]);
  const used = new Array<boolean>(tokens.length).fill(false);
  const { scan, starts } = bySize.size > 0 ? splitBeforeSizes(tokens, new Set(bySize.keys())) : { scan: tokens, starts: [] };
  const { numbers, bad } = scanFrom(scan, starts);
  /** Sizes heard with a quantity that is not a clean number (a half, `نص كرتونة`, a range), or on two lines of one size. */
  const unclear = new Set<string>();
  const markedAt = (start: number, end: number, next: number) =>
    hasAny(tokens, start - 2, start, SIZE_WORDS) || hasAny(tokens, end, next, ML_WORDS);

  // 1. size-quantity pairs
  const sized = new Map<string, number[]>();
  let chainEnd = -1; // token index where the last pair ended
  for (let i = 0; i + 1 < numbers.length; i++) {
    const a = numbers[i]!;
    const b = numbers[i + 1]!;
    const candidates = bySize.get(a.value);
    if (!candidates || a.half || b.half) continue;
    if (!softGap(tokens, a.end, b.start)) continue;
    const marked = hasAny(tokens, a.start - 2, a.start, SIZE_WORDS) || hasAny(tokens, a.end, b.start, ML_WORDS) || (chainEnd >= 0 && softGap(tokens, chainEnd, a.start));
    if (!marked) continue;
    if (candidates.length === 1) {
      const code = candidates[0]!.code;
      sized.set(code, [...(sized.get(code) ?? []), b.value]);
    } else {
      for (const c of candidates) unclear.add(c.code);
    }
    for (let k = a.start; k < b.end; k++) used[k] = true;
    for (let k = Math.max(0, a.start - 2); k < a.start; k++) if (SIZE_WORDS.has(tokens[k]!) || JOIN.has(tokens[k]!)) used[k] = true;
    chainEnd = b.end;
    i += 1;
  }

  // 1b. a marked size whose quantity is not a clean number: a half (`عشرة ونص`), a fraction or an
  // unreadable run right after it. Never read; the rep enters it.
  for (let i = 0; i < numbers.length; i++) {
    const a = numbers[i]!;
    if (used[a.start] || a.half) continue;
    const candidates = bySize.get(a.value);
    if (!candidates) continue;
    const nextNumber = numbers[i + 1];
    const nextBad = bad.find((r) => r.start >= a.end);
    const next =
      nextBad !== undefined && (nextNumber === undefined || nextBad.start < nextNumber.start)
        ? { start: nextBad.start, end: nextBad.end, clean: false }
        : nextNumber !== undefined
          ? { start: nextNumber.start, end: nextNumber.end, clean: !nextNumber.half }
          : null;
    if (next === null || next.clean || used[next.start] || !softGap(tokens, a.end, next.start)) continue;
    if (!markedAt(a.start, a.end, next.start)) continue;
    for (const c of candidates) unclear.add(c.code);
    for (let k = a.start; k < next.end; k++) used[k] = true;
  }
  // 1c. an unreadable run that starts with a marked size (`مقاس ميتين وخمسين نص كرتونة`).
  for (const r of bad) {
    if (used[r.start]) continue;
    const sizeWordBefore = hasAny(tokens, r.start - 2, r.start, SIZE_WORDS);
    for (let j = Math.min(r.end - 1, r.start + SIZE_SPAN); j > r.start; j--) {
      const v = wholeNumber(scan.slice(r.start, j));
      const candidates = v === null ? undefined : bySize.get(v);
      if (!candidates || !(sizeWordBefore || hasAny(tokens, j, r.end, ML_WORDS))) continue;
      for (const c of candidates) unclear.add(c.code);
      for (let k = r.start; k < r.end; k++) used[k] = true;
      break;
    }
  }

  const fields: { key: DraftKey; value: string; confidence: number }[] = [];
  const got = new Map<string, number>();
  for (const [code, values] of sized) {
    if (unclear.has(code)) continue;
    if (!values.every((v) => v === values[0])) {
      unclear.add(code); // said twice, differently: nothing, and the rep is asked
      continue;
    }
    got.set(code, values[0]!);
    fields.push({ key: lineKey(code), value: String(values[0]), confidence: BEFORE_CONFIDENCE });
  }

  // 2. category totals: a group word, then a number (filler only between)
  const groups = new Set(sales.map((l) => l.groupCode).filter((g): g is string => g !== null));
  const labels = groupLabels(groups);
  const stated = new Map<string, number[]>();
  for (let k = 0; k < tokens.length; k++) {
    if (used[k]) continue;
    const hit = labels.find((l) => l.tokens.every((t, j) => tokens[k + j] === t || (j === 0 && (tokens[k + j] === `و${t}` || tokens[k + j] === `ال${t}` || tokens[k + j] === `وال${t}`))));
    if (!hit) continue;
    // A group whose only line is counted in money: its number is money, the label parser's to read.
    const members = sales.filter((l) => l.groupCode === hit.group);
    if (members.length === 1 && members[0]!.unit !== "cases") continue;
    const after = k + hit.tokens.length;
    const n = numbers.find((x) => x.start >= after && !used[x.start]);
    if (!n || n.half || !softGap(tokens, after, n.start)) continue;
    stated.set(hit.group, [...(stated.get(hit.group) ?? []), n.value]);
    for (let j = k; j < n.end; j++) used[j] = true;
    k = n.end - 1;
  }

  const checks: GroupCheck[] = [];
  for (const [group, values] of stated) {
    if (!values.every((v) => v === values[0])) continue;
    const total = values[0]!;
    const members = sales.filter((l) => l.groupCode === group);
    const filled = members.filter((l) => got.has(l.code));
    if (members.length === 1 && filled.length === 0 && members[0]!.unit === "cases") {
      // The group's only line: the total is that line's figure.
      fields.push({ key: lineKey(members[0]!.code), value: String(total), confidence: BEFORE_CONFIDENCE });
      continue;
    }
    const parts = filled.reduce((s, l) => s + got.get(l.code)!, 0);
    if (filled.length === 0 || parts !== total) checks.push({ group, stated: total, parts });
  }

  // Sizes whose stated total disagrees stay, but below the review threshold: the rep checks them.
  const doubtful = new Set(checks.flatMap((c) => sales.filter((l) => l.groupCode === c.group).map((l) => lineKey(l.code) as string)));
  for (const f of fields) if (doubtful.has(f.key)) f.confidence = Math.min(f.confidence, 0.6);

  const rest = tokens.filter((_, k) => !used[k]).join(" ");
  return { fields, checks, rest, unclear: [...unclear].map(lineKey) };
}
