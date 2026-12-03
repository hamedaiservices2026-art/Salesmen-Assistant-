"use client";

import { useMemo, useRef, useState } from "react";
import { Camera, Images, ScanText, Search, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { AI_REQUESTED_WITH } from "@/domain/ai/draft";
import type { MslCategory } from "@/domain/msl/category";
import { recommendationLines, tdpAfter, type Analysis } from "@/domain/msl/recommend";
import { cleanReview, emptyReview, mergeReviews, reviewWarnings, type MsiReview } from "@/domain/msl/review";
import { formatHundredths, tdpHundredths } from "@/domain/msl/tdp";
import { AiNoticeSheet } from "@/ui/components/AiNotice";
import { downscalePhoto } from "@/ui/photo-client";
import { confirmReviewAction, markSoldAction, outletReviewAction, searchOutletsAction } from "./actions";

const MAX_PHOTOS = 3;
const TIMEOUT_MS = 55_000;

type Tray = { id: number; file: File; url: string }[];
type Hit = { outletId: string; name: string | null; nameAr: string | null; route: string | null };
type Draft = MsiReview & { customerMismatch?: boolean };

const btn =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-[15px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50";
const primary = `${btn} bg-brand text-white hover:bg-brand-hover`;
const secondary = `${btn} border border-line bg-white text-ink`;
const input = "min-h-11 w-full rounded-[10px] border border-line bg-white px-3 text-[15px] text-ink focus-visible:outline-2 focus-visible:outline-brand";
const small = "min-h-11 w-full rounded-[10px] border border-line bg-white px-2 text-[14px] tabular-nums text-ink focus-visible:outline-2 focus-visible:outline-brand";

const numOrNull = (s: string): number | null => (/^\d{1,6}$/.test(s.trim()) ? Number(s.trim()) : null);

/** The rep's MSI Review screen: photo or customer → draft he checks → analysis and what to sell first. */
export function MslReview({
  vision,
  noticeVersion,
  mslCodes,
  requiredBp,
}: {
  vision: { available: boolean; reason: string | null };
  noticeVersion: number;
  mslCodes: string[];
  requiredBp: number;
}) {
  const t = useTranslations("msl");
  const codes = useMemo(() => new Set(mslCodes), [mslCodes]);
  const [step, setStep] = useState<"start" | "draft" | "result">("start");
  const [tray, setTray] = useState<Tray>([]);
  const [busy, setBusy] = useState<null | "reading" | "confirming" | "saving">(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyReview());
  const [source, setSource] = useState<"photo" | "manual">("photo");
  const [notice, setNotice] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [result, setResult] = useState<{ visitId: string; analysis: Analysis } | null>(null);
  const [sold, setSold] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<{ beforeH: number | null; afterH: number | null } | null>(null);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);

  const catName = (c: MslCategory | null, label: string) => (c ? t(`cat.${c}`) : label || t("cat.other"));

  function addFiles(files: File[]) {
    setError(null);
    setTray((cur) => {
      const room = MAX_PHOTOS - cur.length;
      const add = files.slice(0, Math.max(0, room)).map((file) => ({ id: nextId.current++, file, url: URL.createObjectURL(file) }));
      if (files.length > room) setError(t("maxPhotos", { max: MAX_PHOTOS }));
      return [...cur, ...add];
    });
  }
  function removeFromTray(id: number) {
    setTray((cur) => {
      const gone = cur.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return cur.filter((p) => p.id !== id);
    });
  }
  function openPicker(which: "camera" | "gallery") {
    if (!vision.available && vision.reason === "no_notice") {
      setNotice(true);
      return;
    }
    (which === "camera" ? camera : gallery).current?.click();
  }

  async function readOne(file: File): Promise<{ ok: true; review: MsiReview } | { ok: false; reason: string }> {
    let blob: Blob;
    try {
      blob = await downscalePhoto(file);
    } catch {
      return { ok: false, reason: "unsupported_type" };
    }
    const body = new FormData();
    body.set("file", blob, "msi.jpg");
    let res: Response;
    try {
      res = await fetch("/app/ai/msl-photo", { method: "POST", body, credentials: "same-origin", headers: { "x-requested-with": AI_REQUESTED_WITH }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      return { ok: false, reason: "failed" };
    }
    if (res.status === 413) return { ok: false, reason: "too_large" };
    let reply: { review?: unknown; reason?: unknown };
    try {
      reply = (await res.json()) as typeof reply;
    } catch {
      return { ok: false, reason: "failed" };
    }
    const review = res.ok ? cleanReview(reply.review) : null;
    if (review) return { ok: true, review };
    return { ok: false, reason: typeof reply.reason === "string" ? reply.reason : "failed" };
  }

  async function readTray() {
    setBusy("reading");
    setError(null);
    const reads: MsiReview[] = [];
    let lastFail: string | null = null;
    for (const p of tray) {
      const r = await readOne(p.file);
      if (r.ok) reads.push(r.review);
      else lastFail = r.reason;
    }
    setBusy(null);
    if (reads.length === 0) {
      setError(t.has(`errors.${lastFail}`) ? t(`errors.${lastFail}` as never) : t("errors.failed"));
      return;
    }
    if (lastFail) setError(t("somePhotosFailed"));
    for (const p of tray) URL.revokeObjectURL(p.url);
    setTray([]);
    setSource("photo");
    setDraft((cur) => (step === "draft" ? mergeReviews([cur, ...reads]) : mergeReviews(reads)));
    setStep("draft");
  }

  async function search() {
    setError(null);
    setHits(await searchOutletsAction(q));
  }
  async function pick(outletId: string) {
    const r = await outletReviewAction(outletId);
    if (!r) {
      setError(t("errors.notInFile"));
      return;
    }
    setSource("manual");
    setDraft(r);
    setStep("draft");
  }

  async function confirm() {
    setBusy("confirming");
    setError(null);
    const r = await confirmReviewAction(draft, source);
    setBusy(null);
    if (!r.ok) {
      setError(t(`errors.${r.error}`));
      return;
    }
    setResult({ visitId: r.visitId, analysis: r.analysis });
    setSold(new Set());
    setSaved(null);
    setStep("result");
  }

  async function saveSold() {
    if (!result) return;
    setBusy("saving");
    const r = await markSoldAction(result.visitId, [...sold]);
    setBusy(null);
    if (!r.ok) {
      setError(t("errors.failed"));
      return;
    }
    const after = tdpAfter(result.analysis, [...sold]);
    setSaved({ beforeH: after?.beforeH ?? null, afterH: after?.afterH ?? null });
  }

  function restart() {
    setStep("start");
    setDraft(emptyReview());
    setResult(null);
    setError(null);
    setHits(null);
  }

  const warnings = step === "draft" ? reviewWarnings(draft, codes) : [];
  const setCat = (i: number, patch: Partial<MsiReview["categories"][number]>) =>
    setDraft((d) => ({ ...d, categories: d.categories.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
  const setItem = (i: number, patch: Partial<MsiReview["items"][number]>) => setDraft((d) => ({ ...d, items: d.items.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));

  const hidden = (
    <>
      <input ref={camera} type="file" accept="image/*" capture="environment" data-photo="msl-camera" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; addFiles(f); }} />
      <input ref={gallery} type="file" accept="image/*" multiple data-photo="msl-gallery" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; addFiles(f); }} />
      <AiNoticeSheet open={notice} onClose={() => setNotice(false)} version={noticeVersion} />
    </>
  );

  const trayBox = (
    <section aria-label={t("trayLabel")} className="flex flex-col gap-2.5 rounded-xl border border-line bg-white p-3">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={tray.length >= MAX_PHOTOS || busy !== null || (!vision.available && vision.reason !== "no_notice")} onClick={() => openPicker("camera")} className={secondary}>
          <Camera aria-hidden size={20} strokeWidth={1.8} />
          {t("camera")}
        </button>
        <button type="button" disabled={tray.length >= MAX_PHOTOS || busy !== null || (!vision.available && vision.reason !== "no_notice")} onClick={() => openPicker("gallery")} className={secondary}>
          <Images aria-hidden size={20} strokeWidth={1.8} />
          {t("gallery")}
        </button>
      </div>
      {!vision.available && vision.reason !== "no_notice" && <p className="m-0 text-[13px] text-ink-2">{t("aiOff")}</p>}
      {tray.length === 0 ? (
        <p className="m-0 text-[13px] text-ink-2">{t("trayEmpty", { max: MAX_PHOTOS })}</p>
      ) : (
        <>
          <ul aria-label={t("trayCount", { n: tray.length, max: MAX_PHOTOS })} className="m-0 flex list-none flex-wrap gap-2 p-0">
            {tray.map((p, i) => (
              <li key={p.id} className="relative size-16 overflow-hidden rounded-lg border border-line">
                {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview */}
                <img src={p.url} alt={t("thumb", { n: i + 1 })} className="size-full object-cover" />
                <button type="button" onClick={() => removeFromTray(p.id)} aria-label={t("removePhoto", { n: i + 1 })} className="absolute end-0 top-0 inline-flex size-11 items-start justify-end p-1">
                  <span className="inline-flex size-6 items-center justify-center rounded-full bg-ink/80 text-white">
                    <X aria-hidden size={14} strokeWidth={2.4} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={readTray} disabled={busy !== null} className={primary}>
            <ScanText aria-hidden size={20} strokeWidth={2} />
            {busy === "reading" ? t("reading") : t("read", { n: tray.length })}
          </button>
        </>
      )}
    </section>
  );

  const errorBox = error && (
    <p role="alert" className="m-0 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[14px] font-bold text-alert">
      {error}
    </p>
  );

  if (step === "start") {
    return (
      <div className="flex flex-col gap-4">
        {hidden}
        <h2 className="m-0 text-[17px] font-bold">{t("photoTitle")}</h2>
        <p className="m-0 text-[14px] text-ink-2">{t("photoHint")}</p>
        {trayBox}
        {errorBox}
        <h2 className="m-0 mt-2 text-[17px] font-bold">{t("manualTitle")}</h2>
        <div className="flex gap-2">
          <label htmlFor="msl-q" className="sr-only">
            {t("searchLabel")}
          </label>
          <input id="msl-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchLabel")} className={input} dir="auto" onKeyDown={(e) => e.key === "Enter" && search()} />
          <button type="button" onClick={search} className={secondary} aria-label={t("search")}>
            <Search aria-hidden size={20} />
          </button>
        </div>
        {hits && hits.length === 0 && <p className="m-0 text-[14px] text-ink-2">{t("noOutlets")}</p>}
        {hits && hits.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {hits.map((h) => (
              <li key={h.outletId}>
                <button type="button" onClick={() => pick(h.outletId)} className={`${secondary} w-full justify-between`}>
                  <bdi>{h.name ?? h.nameAr ?? h.outletId}</bdi>
                  <span className="text-[13px] font-medium text-ink-2" dir="ltr">
                    {h.outletId}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" onClick={() => { setSource("manual"); setDraft({ ...emptyReview(), categories: (["csd", "water", "lrb"] as const).map((c) => ({ label: t(`cat.${c}`), category: c, target: null, actual: null, shownH: null })) }); setStep("draft"); }} className={secondary}>
          {t("typeManually")}
        </button>
      </div>
    );
  }

  if (step === "draft") {
    return (
      <div className="flex flex-col gap-4" data-testid="msl-draft">
        {hidden}
        <h2 className="m-0 text-[17px] font-bold">{t("draftTitle")}</h2>
        <p className="m-0 text-[14px] text-ink-2">{t("draftHint")}</p>
        {warnings.length > 0 && (
          <ul role="status" className="m-0 flex list-none flex-col gap-1.5 rounded-xl border border-line bg-brand-tint p-3 text-[14px]">
            {warnings.map((w, i) => (
              <li key={i} data-warning={w.kind}>
                {w.kind === "list_cut" && t("warn.listCut", { read: w.read, remaining: w.remaining })}
                {w.kind === "pct_mismatch" && t("warn.pctMismatch", { label: w.label, shown: formatHundredths(w.shownH), computed: formatHundredths(w.computedH) })}
                {w.kind === "total_mismatch" && t("warn.totalMismatch")}
                {w.kind === "unknown_items" && t("warn.unknownItems", { codes: w.codes.join(", ") })}
                {w.kind === "unreadable_items" && t("warn.unreadableItems", { count: w.count })}
                {w.kind === "missing_count" && t("warn.missingCount", { label: w.label })}
                {w.kind === "no_categories" && t("warn.noCategories")}
                {w.kind === "customer_mismatch" && t("warn.customerMismatch")}
              </li>
            ))}
          </ul>
        )}
        {warnings.some((w) => w.kind === "list_cut") && trayBox}
        {codes.size === 0 && <p className="m-0 text-[13.5px] text-ink-2">{t("noCatalog")}</p>}

        <div className="grid grid-cols-1 gap-3">
          <label className="flex flex-col gap-1 text-[14px] font-semibold">
            {t("customerCode")}
            <input name="customerCode" value={draft.customerCode ?? ""} onChange={(e) => setDraft((d) => ({ ...d, customerCode: e.target.value.trim() || null }))} className={input} dir="ltr" inputMode="numeric" />
          </label>
          <label className="flex flex-col gap-1 text-[14px] font-semibold">
            {t("customerName")}
            <input name="customerName" value={draft.customerName ?? ""} onChange={(e) => setDraft((d) => ({ ...d, customerName: e.target.value || null }))} className={input} dir="auto" />
          </label>
        </div>

        <section aria-label={t("categoriesTitle")} className="flex flex-col gap-2">
          <h3 className="m-0 text-[15px] font-bold">{t("categoriesTitle")}</h3>
          <div className="grid grid-cols-[1.4fr_1fr_1fr_1fr] items-center gap-2 text-[13px] text-ink-2">
            <span>{t("category")}</span>
            <span>{t("target")}</span>
            <span>{t("actual")}</span>
            <span>{t("tdp")}</span>
          </div>
          {draft.categories.map((c, i) => (
            <div key={i} className="grid grid-cols-[1.4fr_1fr_1fr_1fr] items-center gap-2" data-category={c.category ?? "other"}>
              <span className="text-[14.5px] font-semibold">{catName(c.category, c.label)}</span>
              <input aria-label={`${catName(c.category, c.label)} ${t("target")}`} name={`target.${c.category ?? i}`} value={c.target ?? ""} onChange={(e) => setCat(i, { target: numOrNull(e.target.value) })} className={small} inputMode="numeric" dir="ltr" />
              <input aria-label={`${catName(c.category, c.label)} ${t("actual")}`} name={`actual.${c.category ?? i}`} value={c.actual ?? ""} onChange={(e) => setCat(i, { actual: numOrNull(e.target.value) })} className={small} inputMode="numeric" dir="ltr" />
              <span className="text-[14px] tabular-nums" dir="ltr">
                {c.target !== null && c.actual !== null && tdpHundredths(c.actual, c.target) !== null ? formatHundredths(tdpHundredths(c.actual, c.target)!) : "—"}
              </span>
            </div>
          ))}
          {draft.categories.length === 0 && (
            <button type="button" className={secondary} onClick={() => setDraft((d) => ({ ...d, categories: (["csd", "water", "lrb"] as const).map((c) => ({ label: t(`cat.${c}`), category: c, target: null, actual: null, shownH: null })) }))}>
              {t("addCategories")}
            </button>
          )}
        </section>

        <section aria-label={t("itemsTitle")} className="flex flex-col gap-2">
          <h3 className="m-0 text-[15px] font-bold">
            {t("itemsTitle")} {draft.remainingCount !== null && <span className="text-[13px] font-medium text-ink-2">{t("remainingOnScreen", { n: draft.remainingCount })}</span>}
          </h3>
          {draft.items.map((it, i) => (
            <div key={i} className="flex flex-col gap-1.5 rounded-xl border border-line p-2.5" data-item={it.code}>
              <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
                <input aria-label={t("itemCode")} value={it.code} onChange={(e) => setItem(i, { code: e.target.value.replace(/\D/g, "").slice(0, 12) })} className={small} inputMode="numeric" dir="ltr" />
                <input aria-label={t("qty")} value={it.qty ?? ""} onChange={(e) => setItem(i, { qty: numOrNull(e.target.value) })} placeholder={t("qty")} className={small} inputMode="numeric" dir="ltr" />
                <button type="button" aria-label={t("removeItem", { code: it.code })} onClick={() => setDraft((d) => ({ ...d, items: d.items.filter((_, j) => j !== i) }))} className="inline-flex size-11 items-center justify-center rounded-[10px] border border-line">
                  <Trash2 aria-hidden size={18} />
                </button>
              </div>
              <p className="m-0 text-[13px] text-ink-2" dir="ltr">
                {it.description || "—"}
                {it.lastInvoiceDate ? ` · ${it.lastInvoiceDate}` : ""}
              </p>
              {codes.size > 0 && it.code !== "" && !codes.has(it.code) && <p className="m-0 text-[13px] font-bold text-alert">{t("notOnList")}</p>}
            </div>
          ))}
          <button type="button" className={secondary} onClick={() => setDraft((d) => ({ ...d, items: [...d.items, { code: "", description: "", lastInvoiceDate: null, qty: null }] }))}>
            {t("addItem")}
          </button>
        </section>
        {errorBox}
        <button type="button" onClick={confirm} disabled={busy !== null} className={primary}>
          {busy === "confirming" ? t("confirming") : t("confirm")}
        </button>
        <button type="button" onClick={restart} className={secondary}>
          {t("startOver")}
        </button>
      </div>
    );
  }

  // Result.
  const a = result!.analysis;
  const lines = recommendationLines(a);
  const pct = (bp: number) => formatHundredths(bp);
  return (
    <div className="flex flex-col gap-4" data-testid="msl-result">
      <h2 className="m-0 text-[17px] font-bold">{t("result.title")}</h2>
      <ul data-testid="msl-advice" className="m-0 flex list-none flex-col gap-2 rounded-xl border border-line bg-brand-tint p-3.5 text-[15px] font-semibold">
        {lines.map((l, i) => (
          <li key={i} data-line={l.kind} data-category={l.category ?? "other"}>
            {l.kind === "sell" &&
              (l.codes.length > 0
                ? t("result.sell", { count: l.count, category: catName(l.category, l.label), pct: pct(l.requiredBp), items: l.codes.join("، ") })
                : t("result.sellNoItems", { count: l.count, category: catName(l.category, l.label), pct: pct(l.requiredBp) }))}
            {l.kind === "reached" && t("result.reached", { category: catName(l.category, l.label) })}
            {l.kind === "short" && t("result.short", { category: catName(l.category, l.label), short: l.short })}
            {l.kind === "no_target" && t("result.noTarget", { category: catName(l.category, l.label) })}
          </li>
        ))}
        {a.total && a.total.status === "need" && <li data-line="total">{t("result.total", { count: a.total.needed, pct: pct(a.total.requiredBp) })}</li>}
        {a.total && a.total.status === "reached" && <li data-line="total">{t("result.totalReached", { pct: pct(a.total.requiredBp) })}</li>}
      </ul>
      {a.listCut && <p role="note" className="m-0 text-[14px] text-ink-2">{t("result.listCut", { read: a.listCut.read, remaining: a.listCut.remaining })}</p>}
      {a.noCatalog && <p role="note" className="m-0 text-[14px] text-ink-2">{t("noCatalog")}</p>}

      <div className="overflow-x-auto rounded-xl border border-line" role="region" aria-label={t("result.tableLabel")} tabIndex={0}>
        <table className="w-full border-collapse text-[14px]">
          <thead>
            <tr className="border-b border-line text-[13px] text-ink-2">
              {(["category", "current", "required", "needed"] as const).map((c) => (
                <th key={c} scope="col" className="px-3 py-2 text-start font-semibold">
                  {t(`result.cols.${c}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...a.categories, ...(a.total ? [a.total] : [])].map((c, i) => (
              <tr key={i} className="border-b border-line last:border-b-0" data-row={c === a.total ? "total" : (c.category ?? "other")}>
                <td className="px-3 py-2 font-semibold">{c === a.total ? t("result.totalLabel") : catName(c.category, c.label)}</td>
                <td className="px-3 py-2 tabular-nums" dir="ltr">
                  {c.actual ?? "—"}/{c.target ?? "—"} {c.pctH !== null ? `(${formatHundredths(c.pctH)})` : ""}
                </td>
                <td className="px-3 py-2 tabular-nums" dir="ltr">
                  {pct(c.requiredBp)} → {c.requiredCount}
                </td>
                <td className="px-3 py-2 font-bold" data-needed={c.needed}>
                  {c.status === "reached" ? t("result.done") : c.status === "need" ? `+${c.needed}` : c.status === "no_target" ? t("result.noTargetShort") : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {a.picks.length > 0 && (
        <section aria-label={t("result.picksTitle")} className="flex flex-col gap-2">
          <h3 className="m-0 text-[15px] font-bold">{t("result.picksTitle")}</h3>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {a.picks.map((p, i) => (
              <li key={p.code} className="flex items-center gap-3 rounded-xl border border-line p-2.5" data-pick={p.code} data-reason={p.reason}>
                <span className="w-6 text-center text-[15px] font-extrabold text-ink-2">{i + 1}</span>
                <span className="flex flex-1 flex-col">
                  <span className="text-[14.5px] font-bold" dir="ltr">
                    {p.code} {p.description}
                  </span>
                  <span className="text-[13px] text-ink-2">
                    {catName(p.category, "")} · {t("result.qty", { qty: p.qty })}
                    {p.qtyFromHistory ? ` ${t("result.lastTime")}` : ""} · {p.reason === "needed" ? t("result.needed") : t("result.extra")}
                  </span>
                </span>
                <label className="flex min-h-11 items-center gap-1.5 text-[13.5px] font-semibold">
                  <input type="checkbox" className="size-5" checked={sold.has(p.code)} onChange={(e) => setSold((cur) => { const n = new Set(cur); if (e.target.checked) n.add(p.code); else n.delete(p.code); return n; })} />
                  {t("result.sold")}
                </label>
              </li>
            ))}
          </ol>
          <button type="button" onClick={saveSold} disabled={busy !== null} className={primary}>
            {t("result.saveSold")}
          </button>
          {saved && (
            <p role="status" className="m-0 rounded-xl bg-brand-tint px-3.5 py-2.5 text-[14.5px] font-bold text-brand">
              {saved.beforeH !== null && saved.afterH !== null ? t("result.saved", { before: formatHundredths(saved.beforeH), after: formatHundredths(saved.afterH) }) : t("result.savedPlain")}
            </p>
          )}
        </section>
      )}
      {a.unknownItems.length > 0 && <p className="m-0 text-[14px] text-alert">{t("result.unknown", { codes: a.unknownItems.map((i) => i.code).join(", ") })}</p>}
      {a.uncategorised.length > 0 && <p className="m-0 text-[14px] text-ink-2">{t("result.uncategorised", { codes: a.uncategorised.map((i) => i.code).join(", ") })}</p>}
      {errorBox}
      <p className="m-0 text-[13px] text-ink-2">{t("requiredNote", { pct: pct(requiredBp) })}</p>
      <button type="button" onClick={restart} className={secondary}>
        {t("nextCustomer")}
      </button>
    </div>
  );
}
