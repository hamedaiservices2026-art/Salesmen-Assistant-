"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleCheck, Download, FileSearch, TriangleAlert, Upload } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { MslCounts, MslMeta, MslRowError } from "@/domain/msl/import";
import { formatHundredths } from "@/domain/msl/tdp";
import { Card } from "@/ui/admin/Card";
import { fieldInput, fieldLabel, primaryButton, secondaryButton } from "@/ui/admin/form-styles";
import { REQUESTED_WITH } from "@/server/admin/upload-request-shared";

type Reply = {
  mode?: "preview" | "apply";
  failure?: "forbidden" | "bad_request" | "too_large" | "no_file" | "busy" | "failed";
  result?: { ok: boolean; applied: boolean; readError?: "not_xlsx" | "empty" | "too_large" | "no_header"; missing?: string[]; meta?: MslMeta; counts?: MslCounts; errorCount: number; errors: MslRowError[] };
};

const SHOWN = 100;

/** The "TDP by SKU" upload: check the file first (counts and every row problem), then apply it. */
export function MslUploadCard() {
  const t = useTranslations("admin.msl.upload");
  const locale = useLocale();
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<Reply>({});
  const [pending, setPending] = useState<null | "preview" | "apply">(null);

  async function send(mode: "preview" | "apply") {
    const file = fileInput.current?.files?.[0];
    if (!file) {
      setState({ failure: "no_file" });
      return;
    }
    setPending(mode);
    try {
      const body = new FormData();
      body.set("mode", mode);
      body.set("file", file);
      const res = await fetch("/admin/msl/upload", { method: "POST", body, headers: { "X-Requested-With": REQUESTED_WITH }, credentials: "same-origin" });
      if (res.status === 413) return setState({ failure: "too_large" });
      if (!(res.headers.get("content-type") ?? "").includes("application/json")) return setState({ failure: "failed" });
      const reply = (await res.json()) as Reply;
      setState(reply);
      if (reply.result?.applied) router.refresh();
    } catch {
      setState({ failure: "failed" });
    } finally {
      setPending(null);
    }
  }

  const r = state.result;
  const list = (names: string[] | undefined) => new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names ?? []);
  return (
    <Card title={t("title")} className="flex flex-col">
      <div className="flex flex-col gap-4 px-5 pb-5" data-testid="msl-upload">
        <p className="m-0 text-[14px] leading-relaxed text-ink-2">{t("hint")}</p>
        <div>
          <a href="/admin/msl/template" download className={secondaryButton}>
            <Download size={18} strokeWidth={1.8} aria-hidden />
            {t("template")}
          </a>
        </div>
        <div>
          <label htmlFor="msl-file" className={fieldLabel}>
            {t("file")}
          </label>
          <input id="msl-file" ref={fileInput} name="file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className={`${fieldInput} py-2`} onChange={() => setState({})} />
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => send("preview")} disabled={pending !== null} className={secondaryButton}>
            <FileSearch size={18} strokeWidth={1.8} aria-hidden />
            {pending === "preview" ? t("checking") : t("check")}
          </button>
          <button type="button" onClick={() => send("apply")} disabled={pending !== null || !(r?.ok && !r.applied && state.mode === "preview")} className={primaryButton}>
            <Upload size={18} strokeWidth={1.8} aria-hidden />
            {pending === "apply" ? t("applying") : t("apply")}
          </button>
        </div>
        <div aria-live="polite" className="flex flex-col gap-3">
          {state.failure && (
            <p role="alert" className="m-0 flex items-center gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[14px] font-bold text-alert">
              <TriangleAlert size={18} strokeWidth={2} aria-hidden className="shrink-0" />
              {t(`failures.${state.failure}`)}
            </p>
          )}
          {r?.counts && (
            <div className="rounded-xl border border-line px-3.5 py-2.5 text-[14px]" data-testid="msl-preview">
              <p className="m-0 font-bold">{t("preview", { ...r.counts })}</p>
              {r.meta?.from && r.meta.to && <p className="m-0 text-ink-2">{t("period", { from: r.meta.from, to: r.meta.to })}</p>}
              {r.meta?.fileTdpH != null && <p className="m-0 text-ink-2">{t("fileTdp", { pct: formatHundredths(r.meta.fileTdpH) })}</p>}
            </div>
          )}
          {r?.applied && (
            <p className="m-0 flex items-center gap-2 rounded-xl bg-brand-tint px-3.5 py-2.5 text-[14.5px] font-bold text-brand">
              <CircleCheck size={18} strokeWidth={2} aria-hidden className="shrink-0" />
              {t("applied")}
            </p>
          )}
          {r && r.ok && !r.applied && <p className="m-0 text-[14px] font-semibold text-brand">{t("ok")}</p>}
          {r && !r.ok && (
            <div role="alert" className="flex flex-col gap-1 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[14px] text-alert">
              {r.readError ? (
                <p className="m-0 font-bold">{r.readError === "no_header" && r.missing ? t("missingCols", { columns: list(r.missing.map((m) => (t.has(`columns.${m}`) ? t(`columns.${m}` as never) : m))) }) : t(`readErrors.${r.readError}`)}</p>
              ) : (
                <p className="m-0 font-bold">{t("hasErrors", { count: r.errorCount })}</p>
              )}
            </div>
          )}
          {r && r.errors.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label={t("reason")}>
              <table className="w-full border-collapse text-[14px]">
                <thead>
                  <tr className="border-b border-line bg-canvas text-[13px] text-ink-2">
                    <th scope="col" className="px-3 py-2 text-start font-semibold">{t("row")}</th>
                    <th scope="col" className="px-3 py-2 text-start font-semibold">{t("column")}</th>
                    <th scope="col" className="px-3 py-2 text-start font-semibold">{t("reason")}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.errors.slice(0, SHOWN).map((e, i) => (
                    <tr key={i} className="border-b border-line last:border-b-0">
                      <td className="px-3 py-2 font-semibold tabular-nums">{e.row}</td>
                      <td className="px-3 py-2 text-ink-2" dir="ltr">{e.column && t.has(`columns.${e.column}`) ? t(`columns.${e.column}` as never) : "–"}</td>
                      <td className="px-3 py-2">{t(`reasons.${e.code}`)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {r && r.errorCount > Math.min(SHOWN, r.errors.length) && <p className="m-0 text-[13.5px] font-semibold text-ink-2">{t("more", { count: r.errorCount - Math.min(SHOWN, r.errors.length) })}</p>}
        </div>
      </div>
    </Card>
  );
}
