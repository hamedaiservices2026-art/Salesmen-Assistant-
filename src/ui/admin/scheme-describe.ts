import { factorText, type Component, type Condition, type SchemeInput } from "@/domain/commission";
import { formatAmount, parseAmount, type Unit } from "@/domain/money";

/**
 * The editor's plain-language summary of a scheme and the "test with numbers" box: pure helpers,
 * no React. The box feeds `evaluateScheme` directly; nothing is saved or sent.
 */

type Translator = (key: string, values?: Record<string, string | number>) => string;

/** Basis points as a percent: 50 gives "0.5", 125 gives "1.25", 100 gives "1". */
export function bpsText(bps: number): string {
  return formatAmount(bps, "value").replace(/,/g, "").replace(/(\.\d)0$/, "$1");
}

export type DescribeContext = {
  /** Line, category (`group:<code>`), focus item and component ids to the words shown. */
  names: Record<string, string>;
  /** Units of lines, categories and focus items (cases when unknown). */
  units: Record<string, Unit>;
  currency: string;
};

/** One sentence per component, in the scheme's order, from the `admin.schemes.describe` copy. */
export function describeComponents(components: Component[], t: Translator, ctx: DescribeContext): string[] {
  const name = (id: string) => ctx.names[id] ?? t("unnamed");
  const money = (n: number) => formatAmount(n, "value");
  const list = (ids: string[]) => ids.map(name).join(t("list"));
  const conditions = (c: Condition) =>
    (c.kind === "all" ? c.conditions : [c])
      .map((l) =>
        l.kind === "line_pct_at_least"
          ? t("leafLine", { line: name(l.lineId), pct: l.minPct })
          : t("leafFocus", { item: name(l.focusItemId), min: formatAmount(l.min, ctx.units[l.focusItemId] ?? "cases") }),
      )
      .join(t("and"));
  const currency = ctx.currency;

  return components.flatMap((c): string[] => {
    const label = c.label;
    switch (c.type) {
      case "tiered":
        return [...c.tiers]
          .sort((a, b) => a.minPct - b.minPct)
          .map((tier) =>
            tier.pay.kind === "fixed"
              ? t("tierFixed", { name: label, line: name(c.lineId), pct: tier.minPct, amount: money(tier.pay.amount), currency })
              : t("tierPct", { name: label, line: name(c.lineId), pct: tier.minPct, rate: bpsText(tier.pay.bps) }),
          );
      case "per_unit": {
        const above = c.abovePct !== undefined;
        if (c.rate.kind === "per_case")
          return [t(above ? "perCaseAbove" : "perCase", { name: label, line: name(c.lineId), amount: money(c.rate.amount), currency, pct: c.abovePct ?? 0 })];
        return [t(above ? "pctValueAbove" : "pctValue", { name: label, line: name(c.lineId), rate: bpsText(c.rate.bps), pct: c.abovePct ?? 0 })];
      }
      case "bonus":
        return [t("bonus", { name: label, amount: money(c.amount), currency, conditions: conditions(c.condition) })];
      case "gate":
        return [t("gate", { name: label, targets: list(c.appliesTo), conditions: conditions(c.condition) })];
      case "multiplier":
        return [t("multiplier", { name: label, targets: list(c.appliesTo), conditions: conditions(c.condition), factor: factorText(c.factorTenths) })];
      case "cap":
        return c.appliesTo === undefined
          ? [t("capScheme", { name: label, amount: money(c.amount), currency })]
          : [t("capParts", { name: label, targets: list(c.appliesTo), amount: money(c.amount), currency })];
    }
  });
}

/** The lines and categories, then the focus items, that the components name, each once, in order of first mention. */
export function testRefs(components: Component[]): { lines: string[]; focus: string[] } {
  const lines: string[] = [];
  const focus: string[] = [];
  const addLine = (id: string) => void (lines.includes(id) || lines.push(id));
  const addFocus = (id: string) => void (focus.includes(id) || focus.push(id));
  const fromCondition = (c: Condition) => {
    for (const l of c.kind === "all" ? c.conditions : [c]) {
      if (l.kind === "line_pct_at_least") addLine(l.lineId);
      else addFocus(l.focusItemId);
    }
  };
  for (const c of components) {
    if (c.type === "tiered" || c.type === "per_unit") addLine(c.lineId);
    else if (c.type === "bonus" || c.type === "gate" || c.type === "multiplier") fromCondition(c.condition);
  }
  return { lines, focus };
}

export type TestRow = { target: string; achieved: string };

/**
 * The engine input for the typed figures (a category is typed as one row and stored under its own
 * reference, which `metricOf` reads before its lines), or the ids of the rows that cannot be read.
 * An empty field counts as 0.
 */
export function testInput(
  refs: { lines: string[]; focus: string[] },
  rows: Record<string, TestRow>,
  units: Record<string, Unit>,
): { ok: true; input: SchemeInput } | { ok: false; bad: string[] } {
  const bad: string[] = [];
  const read = (id: string, s: string | undefined) => {
    if (s === undefined || s.trim() === "") return 0;
    const n = parseAmount(s, units[id] ?? "cases");
    if (n === null) bad.push(id);
    return n ?? 0;
  };
  const lines: SchemeInput["lines"] = {};
  for (const id of refs.lines) lines[id] = { target: read(id, rows[id]?.target), achieved: read(id, rows[id]?.achieved) };
  const focus: SchemeInput["focus"] = {};
  for (const id of refs.focus) focus[id] = { achieved: read(id, rows[id]?.achieved) };
  return bad.length > 0 ? { ok: false, bad: [...new Set(bad)] } : { ok: true, input: { lines, focus } };
}

/** Each line's achieved set to `pct`% of its typed target (rounded up to the whole unit); unreadable targets are left alone. */
export function fillAt(refs: { lines: string[] }, rows: Record<string, TestRow>, units: Record<string, Unit>, pct: number): Record<string, TestRow> {
  const next = { ...rows };
  for (const id of refs.lines) {
    const unit = units[id] ?? "cases";
    const target = parseAmount(rows[id]?.target ?? "", unit);
    if (target === null) continue;
    const achieved = Math.ceil((target * pct) / 100);
    next[id] = { target: rows[id]!.target, achieved: formatAmount(achieved, unit).replace(/,/g, "") };
  }
  return next;
}
