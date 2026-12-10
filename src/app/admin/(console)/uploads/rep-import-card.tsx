"use client";

import { useRef, useState } from "react";
import { CircleCheck, Download, TriangleAlert, Upload, Users } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Card } from "@/ui/admin/Card";
import { fieldInput, fieldLabel, primaryButton, secondaryButton } from "@/ui/admin/form-styles";
import { REQUESTED_WITH, replyKind } from "@/server/admin/upload-request-shared";
import type { RepImportResponse } from "@/server/admin/rep-import-request";
import type { RepImportCreated, RepImportOutcome } from "@/server/admin/rep-import";

/** A CSV cell: quoted, inner quotes doubled, and a leading formula sign escaped so a spreadsheet never evaluates it. */
function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * The one-time sheet of the new accounts' invite links, built in the browser from the reply (the
 * links are never stored in clear on the server). UTF-8 with a byte-order mark so Excel reads Arabic.
 */
function downloadSheet(created: RepImportCreated[], origin: string, header: string[]) {
  const lines = [header, ...created.map((c) => [c.name, c.login, c.role, `${origin}/invite/${c.inviteToken}`])].map((r) => r.map(csvCell).join(","));
  const blob = new Blob(["﻿" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "new-accounts-invite-links.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function RepImportCard() {
  const t = useTranslations("admin.uploads.reps");
  const tu = useTranslations("admin.uploads");
  const locale = useLocale();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<RepImportOutcome | null>(null);
  // "Create the accounts" is offered only after a clean check of the file now chosen.
  const [checked, setChecked] = useState(false);

  async function send(mode: "preview" | "apply") {
    const form = formRef.current;
    if (!form) return;
    const data = new FormData(form);
    data.set("mode", mode);
    const file = data.get("file");
    if (!(file instanceof File) || file.name === "") {
      setFailure(tu("failures.no_file"));
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      const res = await fetch("/admin/uploads/reps", { method: "POST", body: data, headers: { "X-Requested-With": REQUESTED_WITH }, credentials: "same-origin" });
      const reply = replyKind(res.status, res.headers.get("content-type"));
      if (reply !== "json") {
        setFailure(tu(`failures.${reply}`));
        return;
      }
      const body = (await res.json()) as RepImportResponse;
      if ("failure" in body) {
        setFailure(tu(`failures.${body.failure}`));
        return;
      }
      setOutcome(body.outcome);
      setChecked(body.outcome.ok && body.outcome.mode === "preview" && body.outcome.rows.length > 0);
      if (body.outcome.ok && body.outcome.mode === "apply") form.reset();
    } catch {
      setFailure(tu("failures.failed"));
    } finally {
      setPending(false);
    }
  }

  const listFormat = (names: string[] | undefined) => new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names ?? []);
  const created = outcome?.ok && outcome.mode === "apply" ? outcome.created : null;
  const rows = outcome?.ok && outcome.mode === "preview" ? outcome.rows : null;
  const errors = outcome && !outcome.ok && "errors" in outcome ? outcome.errors : null;
  const readError = outcome && !outcome.ok && "readError" in outcome ? outcome : null;
  const roleText = (r: "rep" | "supervisor") => t(`roles.${r}`);
  const th = "whitespace-nowrap px-3 py-2 text-start font-semibold";
  const td = "px-3 py-2";

  return (
    <Card title={t("title")} className="flex flex-col">
      <form ref={formRef} onSubmit={(e) => e.preventDefault()} className="flex flex-col gap-4 px-5 pb-5">
        <p className="m-0 text-[14px] leading-relaxed text-ink-2">{t("hint")}</p>
        <p className="m-0 text-[13.5px] text-ink-2">
          {tu("columnsLabel")}:{" "}
          <bdi dir="ltr" className="font-semibold text-ink">
            name, login, role, supervisor, language
          </bdi>
        </p>
        <div>
          <a href="/admin/uploads/reps/template" download className={secondaryButton}>
            <Download size={18} strokeWidth={1.8} aria-hidden />
            {tu("template")}
          </a>
        </div>
        <div>
          <label htmlFor="file-reps" className={fieldLabel}>
            {tu("fileLabel")}
          </label>
          <input
            id="file-reps"
            name="file"
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            required
            onChange={() => {
              setChecked(false);
              setOutcome(null);
            }}
            className={`${fieldInput} py-2`}
          />
          <p className="m-0 mt-1.5 text-[13px] text-ink-2">{t("limits")}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={pending} onClick={() => send("preview")} className={secondaryButton}>
            <Upload size={18} strokeWidth={1.8} aria-hidden />
            {pending ? tu("submitting") : t("check")}
          </button>
          <button type="button" disabled={pending || !checked} onClick={() => send("apply")} className={primaryButton}>
            <Users size={18} strokeWidth={1.8} aria-hidden />
            {t("create")}
          </button>
        </div>

        <div aria-live="polite" className="flex flex-col gap-3">
          {failure && (
            <p role="alert" className="m-0 flex items-center gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[14px] font-bold text-alert">
              <TriangleAlert size={18} strokeWidth={2} aria-hidden className="shrink-0" />
              {failure}
            </p>
          )}
          {readError && (
            <p role="alert" className="m-0 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[14px] font-bold text-alert">
              {tu(`readErrors.${readError.readError}`, { columns: listFormat(readError.columns) })}
            </p>
          )}
          {errors && (
            <div role="alert" className="flex flex-col gap-2">
              <p className="m-0 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[14.5px] font-bold text-alert">{t("refused", { count: errors.length })}</p>
              <div className="overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label={tu("result.tableLabel")}>
                <table className="w-full border-collapse text-[14px]">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-[13px] text-ink-2">
                      <th scope="col" className={th}>{tu("result.row")}</th>
                      <th scope="col" className={th}>{tu("result.column")}</th>
                      <th scope="col" className={th}>{tu("result.reason")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {errors.slice(0, 100).map((e, i) => (
                      <tr key={i} className="border-b border-line last:border-b-0 align-top">
                        <td className={`${td} font-semibold tabular-nums`}>{e.row > 0 ? e.row : "–"}</td>
                        <td className={`${td} text-ink-2`} dir="ltr">{e.column ?? tu("result.noColumn")}</td>
                        <td className={td}>{t(`reasons.${e.code}`)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {rows && (
            <div className="flex flex-col gap-2">
              <p className="m-0 flex items-center gap-2 rounded-xl bg-brand-tint px-3.5 py-2.5 text-[14.5px] font-bold text-brand">
                <CircleCheck size={18} strokeWidth={2} aria-hidden className="shrink-0" />
                {t("ready", { count: rows.length })}
              </p>
              <div className="overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label={t("previewLabel")}>
                <table className="w-full border-collapse text-[14px]">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-[13px] text-ink-2">
                      {(["name", "login", "role", "supervisor", "language"] as const).map((c) => (
                        <th key={c} scope="col" className={th}>{t(`cols.${c}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.login} className="border-b border-line last:border-b-0">
                        <td className={`${td} font-semibold`}><bdi>{r.name}</bdi></td>
                        <td className={td} dir="ltr">{r.login}</td>
                        <td className={td}>{roleText(r.role)}</td>
                        <td className={td} dir="ltr">{r.supervisorLogin ?? "—"}</td>
                        <td className={td}>{r.locale ?? t("companyLanguage")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {created && (
            <div className="flex flex-col gap-2" data-created={created.length}>
              <p className="m-0 flex items-center gap-2 rounded-xl bg-brand-tint px-3.5 py-2.5 text-[14.5px] font-bold text-brand">
                <CircleCheck size={18} strokeWidth={2} aria-hidden className="shrink-0" />
                {t("created", { count: created.length })}
              </p>
              <p role="note" className="m-0 rounded-xl bg-canvas px-3.5 py-2.5 text-[14px] font-semibold text-ink">{t("once")}</p>
              <div>
                <button
                  type="button"
                  className={primaryButton}
                  onClick={() => downloadSheet(created, window.location.origin, [t("cols.name"), t("cols.login"), t("cols.role"), t("cols.link")])}
                >
                  <Download size={18} strokeWidth={1.8} aria-hidden />
                  {t("download")}
                </button>
              </div>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {created.map((c) => (
                  <li key={c.login} className="flex flex-col rounded-lg border border-line px-3 py-2">
                    <span className="text-[14px] font-semibold">
                      <bdi>{c.name}</bdi> · <bdi dir="ltr">{c.login}</bdi> · {roleText(c.role)}
                    </span>
                    <code dir="ltr" className="break-all text-[12.5px] text-ink-2" data-invite-link>
                      {`/invite/${c.inviteToken}`}
                    </code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </form>
    </Card>
  );
}
