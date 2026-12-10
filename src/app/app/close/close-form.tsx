"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CloudOff, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { applyRead, clearReading, restoreSession, toStored, type DraftRead, type SessionState } from "@/domain/ai/draft-session";
import { fieldReview, reviewState } from "@/domain/ai/review";
import type { LineKind } from "@/domain/lines";
import { AmountField } from "@/ui/components/AmountField";
import { DraftBanner } from "@/ui/components/DraftBanner";
import { PrimaryButton } from "@/ui/components/PrimaryButton";
import { ReconciliationPanel } from "@/ui/components/ReconciliationPanel";
import { ReturnsEditor, type ReturnRow } from "@/ui/components/ReturnsEditor";
import { formatAmount, parseAmount, type Unit } from "@/domain/money";
import { assignRow } from "@/domain/ai/photo-merge";
import { lineFigures, reportWarnings, type MatchLine } from "@/domain/ai/report-rows";
import { unmatchedNames } from "@/domain/ai/unmatched";
import { ReportRows } from "@/ui/components/ReportRows";
import { saveCloseAction, type CloseState } from "./actions";
import { CloseMethods, type AiStatus } from "./close-methods";
import { clearDraft, loadDraft, saveDraft } from "@/ui/draft-store";
import { queuedReturns, queuedValues, type QueuedClose } from "@/domain/offline/queue";
import { setMeta } from "@/ui/offline-store";
import { isOffline, loadQueued, queueManualClose, removeQueued } from "@/ui/offline-queue";

/** The close form's layout kept on the phone (no figures), so the offline page can show it without signal. */
export type OfflineTemplate = {
  v: 1;
  timeZone: string;
  lines: Pick<FormItem, "name" | "label" | "unitLabel" | "mode" | "collection" | "group" | "sizeLabel">[];
  currencyLabel: string;
};

export type FormItem = {
  name: string;
  label: string;
  unitLabel: string;
  mode: "decimal" | "numeric";
  collection?: boolean;
  /** The line was created after this day, so it may be left empty. */
  optional?: boolean;
  /** What the admin's upload recorded for this line, shown under the field. */
  notes?: string[];
  /** The admin's stored amount (minor units) for a line an upload set; it, not the typed value, counts. */
  adminAmount?: number;
  /** A daily line: what a draft is matched against (the code) and read in (the unit), and how report rows reach it. */
  line?: { lineId: string; code: string; unit: Unit; kind: LineKind; groupCode: string | null; sizeMl: number | null; packsPerCase: number | null };
  /** The line's category, for the grouped list and its live subtotal. */
  group?: { code: string; label: string };
  /** `250 ml`, shown with the line's name. */
  sizeLabel?: string;
  /**
   * A total that is the sum of a group (the Kinza total = 185 + 250 + 320 ml): never an input. It is
   * shown read-only as that group's headline, live as the sizes are typed, and the server stores the sum.
   */
  derived?: { group: string };
};

const STOCK = ["loaded", "sold", "returned"];

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const card = "rounded-[14px] border border-line bg-white px-4 py-1";
const heading = "m-0 px-1 text-[15px] font-bold";

/** The day close: typed, or filled from a photo or voice note and then reviewed. Everything the rep types lives in state, so an error never clears it. */
export function CloseForm({
  date,
  lineItems,
  focusItems,
  initial,
  initialReturns,
  currencyLabel,
  stockUnitLabel,
  vision,
  stt,
  noticeVersion,
  userKey,
  contextKey,
  pastSellingDays,
  base,
  timeZone,
  queuedId,
}: {
  date: string;
  lineItems: FormItem[];
  focusItems: FormItem[];
  initial: Record<string, string>;
  initialReturns: ReturnRow[];
  currencyLabel: string;
  stockUnitLabel: string;
  vision: AiStatus;
  stt: AiStatus;
  noticeVersion: number;
  /** A hash of the signed-in user, so two reps on one phone never share a stored draft. */
  userKey: string;
  /** `draftContextKey(lines, date)`: a stored draft read against other lines is dropped. */
  contextKey: string;
  /** Past selling days a report's date may point to ("open that day's close"). */
  pastSellingDays: string[];
  /** The `updated_at` of the day's close as this page shows it (null: none): sent with a close queued on the phone. */
  base: string | null;
  /** The company's time zone: the offline page works out "today" with it. */
  timeZone: string;
  /** A close or photos kept on the phone (plan 4 C2) to open on this screen. */
  queuedId: string | null;
}) {
  const t = useTranslations("close");
  const tOff = useTranslations("offline");
  // With no signal the close is kept on the phone and sent later (plan 4 C2); the server checks it then.
  const [state, action, pending] = useActionState<CloseState, FormData>(async (prev, data) => {
    const keep = async (): Promise<CloseState> => {
      const r = await queueManualClose({ userKey, date, base, data });
      return r === "ok" ? { errors: {}, queued: true } : { errors: { queue: r } };
    };
    if (isOffline()) return keep();
    try {
      return await saveCloseAction(prev, data);
    } catch (e) {
      // The request never reached the server (the signal dropped on the way).
      if (isOffline() || e instanceof TypeError) return keep();
      throw e;
    }
  }, { errors: {} });
  // The queued close opened on this screen (needs the rep's check, or photos to read).
  const [queued, setQueued] = useState<QueuedClose | null>(null);
  const [rows, setRows] = useState(initialReturns);
  // Photos still uploading, per return row: the close waits for them (a confirm now would drop them; R71).
  const [busy, setBusy] = useState<Record<number, number>>({});
  const uploading = Object.values(busy).some((n) => n > 0);

  // The draft being reviewed and what the rep has done with it (see `draft-session.ts`).
  const [session, setSession] = useState<SessionState>({ values: initial, review: null, acked: new Set() });
  // The page was reloaded and the stored draft came back without the rep's own changes.
  const [changesLost, setChangesLost] = useState(false);
  // The draft whose report date the rep said is right (a report dated another day waits for it).
  const [dateOkFor, setDateOkFor] = useState<string | null>(null);
  // A read is in flight: the confirm button waits for it.
  const [reading, setReading] = useState(false);
  const stockEl = useRef<HTMLDetailsElement>(null);
  // Fields the rep typed in since the page loaded: a draft never fills them.
  const touched = useRef(new Set<string>());
  const latest = useRef(session);
  const dateOkRef = useRef(dateOkFor);
  const formEl = useRef<HTMLFormElement>(null);
  const focusNext = useRef(false);
  const router = useRouter();
  const { values, review, acked } = session;
  useEffect(() => {
    latest.current = session;
    dateOkRef.current = dateOkFor;
  });
  const setValues = (update: (v: Record<string, string>) => Record<string, string>) => setSession((s) => ({ ...s, values: update(s.values) }));

  useEffect(() => {
    if (Object.keys(state.errors).length > 0) document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [state]);

  // A confirmed close: the stored draft goes (only now that the save really succeeded) and the rep goes home.
  useEffect(() => {
    if (!state.saved) return;
    const storage = sessionStore();
    if (storage) clearDraft(storage, userKey, date);
    // The phone's copy it came from is done with too.
    if (queued) void removeQueued(queued.id);
    router.push("/app");
  }, [state, userKey, date, router, queued]);

  // The form's layout (labels and units, no figures) for the offline page.
  useEffect(() => {
    const template: OfflineTemplate = {
      v: 1,
      timeZone,
      currencyLabel,
      lines: lineItems.filter((it) => !it.derived).map((it) => ({ name: it.name, label: it.label, unitLabel: it.unitLabel, mode: it.mode, collection: it.collection, group: it.group, sizeLabel: it.sizeLabel })),
    };
    void setMeta(`template:${userKey}`, template);
  }, [userKey, timeZone, currencyLabel, lineItems]);

  // A queued typed close opened for a check: its figures fill the form (the rep confirms them).
  useEffect(() => {
    if (!queuedId) return;
    let live = true;
    void loadQueued(queuedId, userKey).then((item) => {
      if (!live || !item || item.date !== date) return;
      setQueued(item);
      if (item.kind !== "manual") return;
      const filled = queuedValues(item.fields);
      for (const k of Object.keys(filled)) touched.current.add(k);
      setSession((st) => ({ ...st, values: { ...st.values, ...filled } }));
      const back = queuedReturns(item.fields);
      if (back.length > 0) setRows(back.map((r, key) => ({ key, ...r })));
    });
    return () => {
      live = false;
    };
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lines = lineItems.flatMap((it) => (it.line ? [{ ...it.line, field: it.name, optional: it.optional === true, adminAmount: it.adminAmount, derived: it.derived !== undefined }] : []));
  const photoLines: MatchLine[] = lineItems.flatMap((it) =>
    it.line ? [{ code: it.line.code, unit: it.line.unit, kind: it.line.kind, groupCode: it.line.groupCode, sizeMl: it.line.sizeMl, packsPerCase: it.line.packsPerCase }] : [],
  );
  const groupLabel = (code: string) => lineItems.find((it) => it.group?.code === code)?.group?.label ?? code;
  const labelOfCode = (code: string) => lineItems.find((it) => it.line?.code === code)?.label ?? code;
  const rowLineOptions = lineItems.flatMap((it) => (it.line && it.line.kind === "sales" ? [{ code: it.line.code, label: it.sizeLabel && !it.label.includes(String(it.line.sizeMl)) ? `${it.label} · ${it.sizeLabel}` : it.label, packs: it.line.unit === "value" || (it.line.packsPerCase ?? 0) > 0 }] : []));

  /** Puts a draft into the form: only fields the rep has not touched or acknowledged are filled, and the rest of the form stays as it is. */
  function apply(read: DraftRead) {
    const shown = latest.current.review;
    // An earlier report dated another day keeps the gate until the rep said its date is right (R84).
    const next = applyRead(latest.current, read, { lines, touched: touched.current, initial, dateAcknowledged: shown !== null && dateOkRef.current === shown.draftId });
    latest.current = next;
    setSession(next);
    setChangesLost(false);
  }

  // A reload keeps the review: the stored draft comes back (validated, same day, same lines, not
  // expired) together with the rep's own work, which is not overwritten by the draft again (R79).
  useEffect(() => {
    const storage = sessionStore();
    const stored = storage ? loadDraft(storage, userKey, date, Date.now(), contextKey) : null;
    if (!stored) return;
    // sessionStorage exists only in the browser, so the stored draft is read after mount.
    const back = restoreSession({ draft: stored.draft, draftId: stored.draftId, ...(stored.transcript ? { transcript: stored.transcript } : {}), ...(stored.cut ? { cut: stored.cut } : {}) }, initial, lines, stored.session);
    touched.current = back.touched;
    latest.current = back.state;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the stored draft exists only in the browser, so it is restored after mount.
    setSession(back.state);
    setChangesLost(!back.keptChanges);
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What the rep sees and does with a draft is kept with it, so a reload brings it back (not once the close is saved).
  useEffect(() => {
    const r = session.review;
    if (!r || state.saved) return;
    const storage = sessionStore();
    if (!storage) return;
    saveDraft(storage, userKey, {
      draft: r.draft,
      draftId: r.draftId,
      savedAt: Date.now(),
      contextKey,
      ...(r.transcript ? { transcript: r.transcript } : {}),
      ...(r.cut ? { cut: r.cut } : {}),
      session: toStored(session, touched.current),
    });
  }, [session, state.saved, userKey, contextKey]);

  // A field inside the closed stock section that holds something to check opens it.
  useEffect(() => {
    const r = session.review;
    if (r && STOCK.some((n) => Object.hasOwn(r.marks, n)) && stockEl.current) stockEl.current.open = true;
  }, [session.review]);

  /** Throws the reading away: fields still as the draft read them go back to what they held before. */
  function clearAll() {
    const next = clearReading(latest.current, initial);
    latest.current = next;
    setSession(next);
    const storage = sessionStore();
    if (storage) clearDraft(storage, userKey, date);
  }

  // Errors the server sent back, minus the fields the rep has changed since: a field he fixed (or
  // looked at and changed) loses its red line at once, and the banner goes once none is left.
  const [edited, setEdited] = useState<{ for: CloseState; names: ReadonlySet<string> }>({ for: state, names: new Set() });
  const editedNow = edited.for === state ? edited.names : new Set<string>();
  const markEdited = (name: string) => {
    if (state.errors[name] === undefined || editedNow.has(name)) return;
    setEdited({ for: state, names: new Set(editedNow).add(name) });
  };
  const openErrors = Object.keys(state.errors).filter((k) => !editedNow.has(k));

  const err = (name: string) => {
    if (editedNow.has(name)) return undefined;
    const code = state.errors[name];
    if (!code) return undefined;
    if (name === "queue") return tOff(code === "full" ? "queueFull" : "queueStorage");
    // Photo problems have their own copy (a return's photos field, or one photo by id).
    return name.startsWith("photo.") || name.endsWith(".photos") ? t(`photo.errors.${code}` as never) : t(`errors.${code}` as never);
  };
  const errorMap: Record<string, string | undefined> = Object.fromEntries(
    Object.keys(state.errors).map((k) => [k, err(k)]),
  );

  const money = (name: string): FormItem => ({ name, label: t(name), unitLabel: currencyLabel, mode: "decimal" });
  const stock = (name: string): FormItem => ({ name, label: t(name), unitLabel: stockUnitLabel, mode: "numeric" });
  const v = (name: string) => values[name] ?? "";
  const collectionItems = lineItems.filter((it) => it.collection);
  // A collection target line is the collections figure; only without one is it asked separately.
  // Without a collection line, a blank collections figure is the sum of collected by type (as the server saves it).
  const splitTyped = ["collectedCash", "collectedPos", "collectedTransfer"].filter((n) => v(n).trim() !== "");
  const collections =
    collectionItems.length > 0
      ? collectionItems.reduce((sum, it) => sum + (it.adminAmount ?? parseAmount(v(it.name), "value") ?? 0), 0)
      : v("collections").trim() === "" && splitTyped.length > 0
        ? splitTyped.reduce((sum, n) => sum + (parseAmount(v(n), "value") ?? 0), 0)
        : (parseAmount(v("collections"), "value") ?? 0);
  const salesItems = lineItems.filter((it) => !it.collection);
  const derivedItems = salesItems.filter((it) => it.derived);
  // Sales lines in screen order, a category's lines kept together under its name with a live
  // subtotal (the sum of what its lines hold now; none when its lines use different units).
  const salesSegments: { group?: { code: string; label: string }; items: FormItem[]; total: string | null }[] = [];
  for (const it of salesItems) {
    if (it.derived) continue;
    const seg = it.group ? salesSegments.find((g) => g.group?.code === it.group!.code) : salesSegments.at(-1)?.group === undefined ? salesSegments.at(-1) : undefined;
    if (seg) seg.items.push(it);
    else salesSegments.push({ ...(it.group ? { group: it.group } : {}), items: [it], total: null });
  }
  for (const seg of salesSegments) {
    if (!seg.group) continue;
    const units = new Set(seg.items.map((it) => it.line?.unit));
    const unit = seg.items[0]?.line?.unit;
    if (units.size !== 1 || !unit) continue;
    const sum = seg.items.reduce((n, it) => n + (it.adminAmount ?? parseAmount(v(it.name), unit) ?? 0), 0);
    seg.total = formatAmount(sum, unit);
  }
  // Collection lines sit among the money fields (cash, credit, collected, expenses), not under "sell today".
  // Collected by type (cash, POS, transfer) follow the collections figure they break down.
  const collectedItems = ["collectedCash", "collectedPos", "collectedTransfer"].map(money);
  const moneyItems: FormItem[] =
    collectionItems.length > 0
      ? [money("cashSales"), money("creditSales"), ...collectionItems, ...collectedItems, money("expenses")]
      : [money("cashSales"), money("creditSales"), money("collections"), ...collectedItems, money("expenses")];
  const stockOpen = STOCK.some((n) => (initial[n] ?? "") !== "" || state.errors[n] !== undefined);

  // What the rep still has to check, in the order the fields appear on screen.
  const order = [...salesItems.filter((it) => !it.derived), ...moneyItems, ...focusItems, ...STOCK.map(stock)].map((it) => it.name);
  const marks = review?.marks ?? {};
  const reviewInput = { marks, filled: review?.filled ?? {}, current: values, acknowledged: acked, order };
  const dateMismatch = review?.dateMismatch === true;
  const { pending: toCheck, canConfirm: reviewed } = reviewState({ ...reviewInput, dateMismatch, dateAcknowledged: review !== null && dateOkFor === review.draftId });
  // A read in flight or a saved close holds the confirm button too.
  const canConfirm = reviewed && !reading && !state.saved && !state.queued;

  function acknowledge(name: string) {
    focusNext.current = true;
    setSession((st) => ({ ...st, acked: new Set(st.acked).add(name) }));
  }
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    // The button that was pressed is gone: go to the next field to check, or to the confirm button.
    const next = formEl.current?.querySelector<HTMLElement>('[data-ack="pending"]') ?? formEl.current?.querySelector<HTMLElement>('button[type="submit"]:not(:disabled)');
    // the next field to check may sit in the closed stock section
    const section = next?.closest("details");
    if (section && !section.open) section.open = true;
    next?.focus();
  }, [acked]);

  const field = (it: FormItem, unitLabel: string | undefined = it.unitLabel, shownLabel: string = it.label) => {
    const shown = fieldReview(it.name, reviewInput);
    const was = review && shown !== null ? review.replaced[it.name] : undefined;
    const read = review?.skippedAdmin[it.name];
    const label = it.optional ? t("optionalLabel", { label: shownLabel }) : shownLabel;
    const notes = [...(it.notes ?? []), ...(was !== undefined ? [t("draft.was", { value: was })] : []), ...(read !== undefined ? [t(review?.draft.source === "voice" ? "draft.voiceRead" : "draft.photoRead", { amount: `${read} ${it.unitLabel}` })] : [])];
    return (
      <AmountField
        key={it.name}
        name={it.name}
        label={label}
        unitLabel={unitLabel}
        mode={it.mode}
        value={values[it.name] ?? ""}
        onChange={(val) => {
          touched.current.add(it.name);
          markEdited(it.name);
          setValues((s) => ({ ...s, [it.name]: val }));
        }}
        error={err(it.name)}
        notes={notes.length > 0 ? notes : undefined}
        mark={shown ?? undefined}
        markNote={shown === "low" ? t("draft.check") : shown === "ai" ? t("draft.readMark") : undefined}
        ackLabel={t("draft.ok")}
        ackAria={t("draft.okFor", { label: it.label })}
        onAcknowledge={() => acknowledge(it.name)}
        missingNote={review?.missing.includes(it.name) && (values[it.name] ?? "").trim() === "" ? t(review.draft.report ? "draft.notInReport" : "draft.notRead") : undefined}
      />
    );
  };

  // The report dated another day (an earlier read's, while its gate stands; R84).
  const mismatchDate = review?.mismatchDate ?? null;

  return (
    <>
      <CloseMethods
        date={date}
        vision={vision}
        stt={stt}
        noticeVersion={noticeVersion}
        photoLines={photoLines}
        onRead={apply}
        onBusy={setReading}
        userKey={userKey}
        queuedPhotos={queued?.kind === "photos" ? queued : null}
        onDiscardQueued={() => {
          if (queued) void removeQueued(queued.id);
          setQueued(null);
        }}
      />
      <main className="flex flex-1 flex-col gap-3 px-5 pb-4 pt-3">
        {state.queued && (
          <div role="status" data-testid="close-queued" className="flex flex-col gap-2 rounded-[14px] border border-brand bg-brand-tint px-4 py-3">
            <p className="m-0 flex items-center gap-2 text-[14.5px] font-bold text-brand">
              <CloudOff aria-hidden="true" size={20} strokeWidth={2} className="shrink-0" />
              {tOff("queued")}
            </p>
            <Link href="/app" className="flex min-h-11 items-center text-[14px] font-semibold text-brand underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
              {tOff("queuedHome")}
            </Link>
          </div>
        )}
        {queued?.kind === "manual" && !state.queued && (
          <div role="status" data-testid="close-from-queue" className="flex flex-col gap-2 rounded-[14px] border border-line bg-brand-tint px-4 py-3 text-[13.5px]">
            <p className="m-0 font-semibold">{queued.errors.stale ? tOff("fromQueueStale") : tOff("fromQueue")}</p>
            <button
              type="button"
              onClick={() => {
                // A full reload, so the form starts again from the server's figures.
                void removeQueued(queued.id).then(() => window.location.replace(new URL(`/app/close?date=${encodeURIComponent(date)}`, window.location.href).href));
              }}
              className="inline-flex min-h-11 w-fit items-center rounded-[10px] border border-line bg-white px-4 text-[14px] font-bold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {tOff("discard")}
            </button>
          </div>
        )}
        {review && (
          <DraftBanner
            source={review.draft.source}
            transcript={review.transcript}
            problems={review.draft.problems.length}
            reportDate={mismatchDate}
            dateMismatch={review.dateMismatch}
            openDayHref={mismatchDate && pastSellingDays.includes(mismatchDate) ? `/app/close?date=${mismatchDate}` : null}
            onClear={clearAll}
            cut={review.cut}
            changesLost={changesLost}
            dateAcknowledged={dateOkFor === review.draftId}
            onAcknowledgeDate={() => setDateOkFor(review.draftId)}
          />
        )}
        {review?.draft.groupChecks && review.draft.groupChecks.length > 0 && (
          <ul role="status" className="m-0 flex list-none flex-col gap-1.5 p-0">
            {review.draft.groupChecks.map((c) => (
              <li key={c.group} className="flex items-start gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">
                <TriangleAlert aria-hidden="true" size={18} strokeWidth={2.2} className="mt-px shrink-0" />
                <span>{c.parts === 0 ? t("groupCheckUnsplit", { group: groupLabel(c.group), stated: c.stated }) : t("groupCheck", { group: groupLabel(c.group), stated: c.stated, parts: c.parts })}</span>
              </li>
            ))}
          </ul>
        )}
        {review?.draft.unclear && review.draft.unclear.length > 0 && (
          <p role="status" className="m-0 flex items-start gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">
            <TriangleAlert aria-hidden="true" size={18} strokeWidth={2.2} className="mt-px shrink-0" />
            <span>{t("voiceUnclear", { fields: review.draft.unclear.map((k) => (k.startsWith("line:") ? labelOfCode(k.slice(5)) : t(k))).join(t("listJoin")) })}</span>
          </p>
        )}
        {review?.draft.collectionCheck && review.draft.collectionCheck.stated !== review.draft.collectionCheck.parts && (
          <p role="status" className="m-0 flex items-start gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">
            <TriangleAlert aria-hidden="true" size={18} strokeWidth={2.2} className="mt-px shrink-0" />
            <span>
              {t("collectionCheck", { stated: formatAmount(review.draft.collectionCheck.stated, "value"), parts: formatAmount(review.draft.collectionCheck.parts, "value") })}
            </span>
          </p>
        )}
        {review?.draft.report && (
          <ReportRows
            report={review.draft.report}
            warnings={reportWarnings(review.draft.report, lineFigures(review.draft.report.rows, photoLines))}
            lines={rowLineOptions}
            lineLabel={labelOfCode}
            onAssign={(index, code) => {
              const r = latest.current.review;
              if (!r) return;
              apply({ draft: assignRow(r.draft, index, code, photoLines), draftId: r.draftId, ...(r.transcript ? { transcript: r.transcript } : {}) });
            }}
          />
        )}
        <form
          ref={formEl}
          action={action}
          noValidate
          onSubmit={(e) => {
            // Doubtful fields must be checked first; the server checks everything again either way.
            if (uploading || !canConfirm) {
              e.preventDefault();
              return;
            }
          }}
          className="flex flex-col gap-3"
        >
          <input type="hidden" name="date" value={date} />
          {review && <input type="hidden" name="draftId" value={review.draftId} />}
          {/* The report item names the reader could not place (names only), for the admin's mapping screen. */}
          {review?.draft.report && unmatchedNames(review.draft.report).map((name) => <input key={name} type="hidden" name="unmatched" value={name} />)}

          {openErrors.length > 0 && (
            <p role="alert" className="m-0 flex items-center gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-bold text-alert">
              <TriangleAlert aria-hidden="true" size={18} strokeWidth={2.2} className="shrink-0" />
              {err("queue") ?? err("date") ?? t("fixErrors")}
            </p>
          )}

          {salesItems.length > 0 && (
            <section aria-labelledby="h-lines" className="flex flex-col gap-1.5">
              <h2 id="h-lines" className={heading}>
                {t("linesTitle")}
              </h2>
              <p className="m-0 px-1 text-[13px] text-ink-2">{t("linesHint")}</p>
              {salesSegments.map((seg) => {
                const total = seg.group ? derivedItems.find((it) => it.derived!.group === seg.group!.code) : undefined;
                return seg.group ? (
                  <div key={seg.group.code} className={card} role="group" aria-labelledby={`g-${seg.group.code}`}>
                    {total ? (
                      // The total line (the Kinza total) is this group's sum: shown here, read-only, never typed.
                      <div id={`g-${seg.group.code}`} className="flex min-h-12 flex-col justify-center gap-0.5 border-b border-line-soft py-2">
                        <p className="m-0 flex flex-wrap items-baseline justify-between gap-x-3 text-[15px] font-bold">
                          <span>{total.label}</span>
                          <span role="status" data-total={total.name} className="text-[16px] font-bold text-brand tabular-nums">
                            <bdi dir="ltr">{total.adminAmount !== undefined ? formatAmount(total.adminAmount, total.line?.unit ?? "cases") : (seg.total ?? "0")}</bdi>{" "}
                            <span className="text-[13px] font-medium">{total.unitLabel}</span>
                          </span>
                        </p>
                        <p className="m-0 text-[12.5px] text-ink-2">
                          {total.adminAmount !== undefined ? (total.notes ?? []).join(" · ") : t("derivedTotalNote", { group: seg.group.label })}
                        </p>
                      </div>
                    ) : (
                    <p id={`g-${seg.group.code}`} className="m-0 flex min-h-11 flex-wrap items-center justify-between gap-x-3 border-b border-line-soft py-2 text-[14px] font-bold">
                      <span>{seg.group.label}</span>
                      {seg.total !== null && (
                        <span role="status" className="text-[13.5px] font-semibold text-ink-2">
                          {t("groupTotal", { group: seg.group.label, amount: seg.total, unit: seg.items[0]!.unitLabel })}
                        </span>
                      )}
                    </p>
                    )}
                    {seg.items.map((it) => field(it, undefined, it.sizeLabel && !it.label.includes(String(it.line?.sizeMl)) ? `${it.label} · ${it.sizeLabel}` : undefined))}
                  </div>
                ) : (
                  <div key={`plain-${seg.items[0]!.name}`} className={card}>
                    {seg.items.map((it) => field(it))}
                  </div>
                );
              })}
            </section>
          )}

          <section aria-labelledby="h-money" className="flex flex-col gap-1.5">
            <h2 id="h-money" className={heading}>
              {t("moneyTitle")}
            </h2>
            <p className="m-0 px-1 text-[13px] text-ink-2">{t("moneyHint")}</p>
            <div className={card}>{moneyItems.map((it) => field(it))}</div>
          </section>

          {focusItems.length > 0 && (
            <section aria-labelledby="h-focus" className="flex flex-col gap-1.5">
              <h2 id="h-focus" className={heading}>
                {t("focusTitle")}
              </h2>
              <p className="m-0 px-1 text-[13px] text-ink-2">{t("focusHint")}</p>
              <div className={card}>{focusItems.map((it) => field(it))}</div>
            </section>
          )}

          <details ref={stockEl} open={stockOpen || undefined} className="rounded-[14px] border border-line bg-white px-4">
            <summary className="flex min-h-12 cursor-pointer items-center text-[15px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
              {t("stockSummary")}
            </summary>
            {STOCK.map((n) => field(stock(n)))}
          </details>

          <ReturnsEditor
            date={date}
            rows={rows}
            onChange={setRows}
            onBusy={(key, n) => setBusy((b) => (b[key] === n ? b : { ...b, [key]: n }))}
            errors={errorMap}
          />

          <ReconciliationPanel
            cashSales={v("cashSales")}
            collections={collections}
            collectedPos={v("collectedPos")}
            collectedTransfer={v("collectedTransfer")}
            expenses={v("expenses")}
            loaded={v("loaded")}
            sold={v("sold")}
            returned={v("returned")}
            currencyLabel={currencyLabel}
            stockUnitLabel={stockUnitLabel}
            collectionsNote={collectionItems.some((it) => it.adminAmount !== undefined) ? t("collectionsByAdmin") : undefined}
            moneyEntered={moneyItems.some((it) => it.adminAmount !== undefined || v(it.name).trim() !== "")}
          />

          {/* Always mounted, so a screen reader announces the text when it appears. */}
          <div role="status">
            {(toCheck.length > 0 || (dateMismatch && dateOkFor !== review?.draftId)) && (
              <p className="m-0 flex items-center gap-2 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-bold text-alert">
                <TriangleAlert aria-hidden="true" size={18} strokeWidth={2.2} className="shrink-0" />
                {toCheck.length > 0 ? t("draft.needsReview") : t("draft.dateNeedsOk")}
              </p>
            )}
          </div>
          <PrimaryButton disabled={pending || uploading || !canConfirm}>
            {pending ? t("submitting") : uploading ? t("photo.uploading") : t("submit")}
          </PrimaryButton>
        </form>
      </main>
    </>
  );
}
