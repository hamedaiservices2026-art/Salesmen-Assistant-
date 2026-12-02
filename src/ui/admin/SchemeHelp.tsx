"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { evaluateScheme, type Component, type Evaluation } from "@/domain/commission";
import { formatAmount, type Unit } from "@/domain/money";
import { explainResult } from "@/ui/commission-copy";
import { fieldBad, fieldInput, fieldOk, secondaryButton } from "./form-styles";
import { describeComponents, fillAt, testInput, testRefs, type TestRow } from "./scheme-describe";

/**
 * Under the editor's cards: the plan in plain words, and a box where the admin types a target and an
 * achieved figure per line and sees what the engine pays. Computed in the browser with
 * `evaluateScheme`; nothing is saved or sent. Bonus dates are not applied (a met bonus pays).
 */
export function SchemeHelp({
  components,
  names,
  units,
  currencyLabel,
  unitLabels,
}: {
  /** The plan as built from the cards; null while a card has a missing or unreadable field. */
  components: Component[] | null;
  /** Lines, categories, focus items and cards by id. */
  names: Record<string, string>;
  units: Record<string, Unit>;
  currencyLabel: string;
  unitLabels: Record<Unit, string>;
}) {
  const td = useTranslations("admin.schemes.describe");
  const tt = useTranslations("admin.schemes.test");
  const tc = useTranslations("commission");
  const [rows, setRows] = useState<Record<string, TestRow>>({});

  const words = useMemo(
    () =>
      components === null
        ? null
        : describeComponents(components, (k, v) => td(k as never, v as never), { names, units, currency: currencyLabel }),
    [components, names, units, currencyLabel, td],
  );
  const refs = useMemo(() => testRefs(components ?? []), [components]);
  const outcome = useMemo((): { kind: "ok"; e: Evaluation } | { kind: "bad"; ids: string[] } | { kind: "tooLarge" } | null => {
    if (components === null) return null;
    const read = testInput(refs, rows, units);
    if (!read.ok) return { kind: "bad", ids: read.bad };
    try {
      return { kind: "ok", e: evaluateScheme({ id: "test", name: "test", components }, read.input) };
    } catch (e) {
      if (e instanceof RangeError) return { kind: "tooLarge" };
      throw e;
    }
  }, [components, refs, rows, units]);

  const set = (id: string, field: keyof TestRow, value: string) =>
    setRows((r) => ({ ...r, [id]: { target: r[id]?.target ?? "", achieved: r[id]?.achieved ?? "", [field]: value } }));
  const name = (id: string) => names[id] ?? td("unnamed");
  const bad = new Set(outcome?.kind === "bad" ? outcome.ids : []);
  const fmt = (n: number, id?: string) => formatAmount(n, (id && units[id]) || "cases");

  return (
    <>
      <section aria-labelledby="scheme-words" className="flex flex-col gap-2 rounded-[14px] border border-line bg-white p-5">
        <h2 id="scheme-words" className="m-0 text-[16px] font-bold text-ink">
          {td("title")}
        </h2>
        {words === null ? (
          <p className="m-0 text-[14px] text-ink-2">{tt("incomplete")}</p>
        ) : words.length === 0 ? (
          <p className="m-0 text-[14px] text-ink-2">{td("empty")}</p>
        ) : (
          <>
            <ul data-testid="scheme-words" className="m-0 flex list-disc flex-col gap-1 ps-5 text-[14px] text-ink">
              {words.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
            <p className="m-0 text-[13px] text-ink-2">{td("order")}</p>
          </>
        )}
      </section>

      <section aria-labelledby="scheme-test" className="flex flex-col gap-3 rounded-[14px] border border-line bg-white p-5">
        <div className="flex flex-col gap-0.5">
          <h2 id="scheme-test" className="m-0 text-[16px] font-bold text-ink">
            {tt("title")}
          </h2>
          <p className="m-0 text-[13.5px] text-ink-2">{tt("hint")}</p>
        </div>
        {components === null ? (
          <p className="m-0 text-[14px] text-ink-2">{tt("incomplete")}</p>
        ) : refs.lines.length + refs.focus.length === 0 ? (
          <p className="m-0 text-[14px] text-ink-2">{tt("empty")}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              {([100, 110] as const).map((pct) => (
                <button key={pct} type="button" onClick={() => setRows((r) => fillAt(refs, r, units, pct))} className={secondaryButton}>
                  {tt(pct === 100 ? "at100" : "at110")}
                </button>
              ))}
            </div>
            <table className="w-full border-collapse text-[14px]">
              <thead>
                <tr className="text-start text-[13px] text-ink-2">
                  <th scope="col" className="py-1 text-start font-semibold">
                    {tt("line")}
                  </th>
                  <th scope="col" className="py-1 text-start font-semibold">
                    {tt("target")}
                  </th>
                  <th scope="col" className="py-1 text-start font-semibold">
                    {tt("achieved")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...refs.lines, ...refs.focus].map((id) => {
                  const isFocus = refs.focus.includes(id);
                  const unit = unitLabels[units[id] ?? "cases"];
                  return (
                    <tr key={id} className="border-t border-line">
                      <th scope="row" className="py-1.5 pe-2 text-start font-semibold text-ink">
                        {name(id)} <span className="text-[12.5px] font-normal text-ink-2">({unit})</span>
                      </th>
                      <td className="py-1.5 pe-2">
                        {!isFocus && (
                          <input
                            value={rows[id]?.target ?? ""}
                            onChange={(e) => set(id, "target", e.target.value)}
                            aria-label={`${tt("target")} ${name(id)}`}
                            data-testid={`test-target-${id}`}
                            inputMode="decimal"
                            dir="ltr"
                            autoComplete="off"
                            className={`${fieldInput} min-w-24 text-end tabular-nums ${bad.has(id) ? fieldBad : fieldOk}`}
                          />
                        )}
                      </td>
                      <td className="py-1.5">
                        <input
                          value={rows[id]?.achieved ?? ""}
                          onChange={(e) => set(id, "achieved", e.target.value)}
                          aria-label={`${tt("achieved")} ${name(id)}`}
                          data-testid={`test-achieved-${id}`}
                          inputMode="decimal"
                          dir="ltr"
                          autoComplete="off"
                          className={`${fieldInput} min-w-24 text-end tabular-nums ${bad.has(id) ? fieldBad : fieldOk}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {outcome?.kind === "bad" && <p role="alert" className="m-0 text-[13.5px] font-semibold text-alert">{tt("invalid")}</p>}
            {outcome?.kind === "tooLarge" && <p role="alert" className="m-0 text-[13.5px] font-semibold text-alert">{tt("tooLarge")}</p>}
            {outcome?.kind === "ok" && (
              <div aria-live="polite" className="flex flex-col gap-1.5 rounded-lg bg-canvas px-3 py-3">
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {outcome.e.results.map((r) => (
                    <li key={r.componentId} className="flex items-start justify-between gap-3 text-[13.5px]">
                      <span className="flex min-w-0 flex-col">
                        <span className="font-semibold text-ink">{names[r.componentId] ?? r.label}</span>
                        <span className="text-ink-2">{explainResult(r, (k, v) => tc(k as never, v as never), names, fmt)}</span>
                      </span>
                      <bdi dir="ltr" className={`shrink-0 font-semibold tabular-nums ${r.amount < 0 ? "text-alert" : "text-ink"}`}>
                        {formatAmount(r.amount, "value")}
                      </bdi>
                    </li>
                  ))}
                </ul>
                <p className="m-0 flex items-center justify-between gap-3 border-t border-line pt-2 text-[15px] font-bold text-ink">
                  <span>{tt("total")}</span>
                  <span>
                    <bdi dir="ltr" data-testid="test-total" className="tabular-nums">
                      {formatAmount(outcome.e.total, "value")}
                    </bdi>{" "}
                    {currencyLabel}
                  </span>
                </p>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
