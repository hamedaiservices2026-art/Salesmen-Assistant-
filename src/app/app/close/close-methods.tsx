"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Camera, CloudOff, Images, LoaderCircle, Mic, Pencil, ScanText, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { DraftRead } from "@/domain/ai/draft-session";
import type { CloseDraft } from "@/domain/ai/draft";
import { combinePhotoDrafts } from "@/domain/ai/photo-merge";
import { MAX_PHOTOS, type MatchLine } from "@/domain/ai/report-rows";
import { AiNoticeSheet } from "@/ui/components/AiNotice";
import { AiUnavailable, type AiUnavailableReason } from "@/ui/components/AiUnavailable";
import { VoiceRecorder } from "@/ui/components/VoiceRecorder";
import { readErrorKey, readFromAi, type CutReason, type ReadKind } from "@/ui/ai-client";
import { downscalePhoto } from "@/ui/photo-client";
import { westernDigits } from "@/domain/digits";
import type { QueuedClose } from "@/domain/offline/queue";
import { isOffline, queuePhotos } from "@/ui/offline-queue";

export type AiStatus = { available: boolean; reason: AiUnavailableReason | null };

type Mode = "type" | "photo" | "voice";

/** A refusal that would refuse every other photo too: stop reading the rest. */
const STOP_ALL: ReadonlySet<string> = new Set(["unauthorized", "quota", "rate_limited", "disabled", "company_off", "no_provider", "bad_date", "not_selling_day", "busy", "bad_request"]);
const altButton =
  "inline-flex min-h-11 items-center justify-center rounded-[10px] border border-alert bg-white px-4 text-[14px] font-bold text-alert focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const trayButton =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-brand bg-brand-tint px-3 text-[14px] font-bold text-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";
const base = "flex min-h-16 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";
const pressed = `${base} border-2 border-brand bg-brand-tint font-bold text-brand disabled:opacity-60`;
const idle = `${base} border border-line bg-white font-medium text-ink disabled:opacity-60`;

/**
 * The three ways to record the day: the report photo, a voice note, typing. Reading is offered only
 * when the rep's status allows it; otherwise the button stays visible, says why, and typing stays
 * selected. A button that needs the one-time notice opens the notice first. A request can be
 * abandoned at any time by choosing typing; a draft arrives through `onRead` and is never saved.
 */
export function CloseMethods({
  date,
  vision,
  stt,
  noticeVersion,
  photoLines,
  onRead,
  onBusy,
  userKey,
  queuedPhotos,
  onDiscardQueued,
}: {
  date: string;
  vision: AiStatus;
  stt: AiStatus;
  noticeVersion: number;
  /** The daily lines as the report-row matcher knows them (to merge several photos into one draft). */
  photoLines: MatchLine[];
  onRead: (read: DraftRead) => void;
  /** Whether a read is in flight (the form holds its confirm button meanwhile). */
  onBusy?: (reading: boolean) => void;
  /** The signed-in rep's hash: photos taken with no signal are kept on the phone under it (plan 4 C2). */
  userKey: string;
  /** Report photos kept on the phone, opened here to be read now (the rep taps Read himself). */
  queuedPhotos: QueuedClose | null;
  onDiscardQueued: () => void;
}) {
  const t = useTranslations("close");
  const tOff = useTranslations("offline");
  // No signal: the tray's button keeps the photos on the phone instead of reading them.
  const [offline, setOffline] = useState(false);
  const [offlineNote, setOfflineNote] = useState<"saved" | "too_large" | "storage" | "full" | null>(null);
  useEffect(() => {
    const update = () => setOffline(isOffline());
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const tRoot = useTranslations();
  const [mode, setMode] = useState<Mode>("type");
  const [busy, setBusy] = useState<ReadKind | null>(null);
  const [failure, setFailure] = useState<{ kind: ReadKind; reason: string; transcript?: string } | null>(null);
  const [unavailable, setUnavailable] = useState<AiUnavailableReason | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  // The last recording, kept until it has been read (so a failed send can be tried again without recording again).
  const [lastAudio, setLastAudio] = useState<{ blob: Blob; cut?: CutReason } | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  // The photos chosen so far (camera shots and gallery picks, in order), read together on "analyse".
  // On a phone the camera gives one photo per shot, so the rep shoots the top of the list, scrolls,
  // shoots again, and so on, then sends them all as one report.
  const [tray, setTray] = useState<{ id: number; file: File; url: string }[]>([]);
  const trayId = useRef(0);
  const trayRef = useRef(tray);
  useEffect(() => {
    trayRef.current = tray;
  });
  useEffect(
    () => () => {
      for (const p of trayRef.current) URL.revokeObjectURL(p.url);
    },
    [],
  );
  // Several photos: which one is being read, how many could not be, and whether some were left out.
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);
  const [photoNote, setPhotoNote] = useState<{ failed: number; tooMany: boolean } | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      request.current?.abort();
    },
    [],
  );

  const reportBusy = useRef(onBusy);
  useEffect(() => {
    reportBusy.current = onBusy;
  });
  useEffect(() => {
    reportBusy.current?.(busy !== null);
  }, [busy]);

  function cancelRequest() {
    request.current?.abort();
    request.current = null;
    setBusy(null);
  }

  /** The status gate shared by both buttons; true when the action may go on. */
  function allowed(status: AiStatus): boolean {
    setFailure(null);
    if (status.available) {
      setUnavailable(null);
      return true;
    }
    cancelRequest();
    setMode("type");
    if (status.reason === "no_notice") setNoticeOpen(true);
    else setUnavailable(status.reason ?? "failed");
    return false;
  }

  async function send(kind: ReadKind, blob: () => Promise<Blob>, cut?: CutReason) {
    cancelRequest();
    const ctl = new AbortController();
    request.current = ctl;
    setBusy(kind);
    setFailure(null);
    let body: Blob;
    try {
      body = await blob();
    } catch {
      if (request.current !== ctl) return;
      request.current = null;
      setBusy(null);
      setFailure({ kind, reason: "unreadable" });
      return;
    }
    if (ctl.signal.aborted) return;
    const r = await readFromAi(kind, date, body, { signal: ctl.signal, ...(cut ? { cut } : {}) });
    if (request.current !== ctl) return;
    request.current = null;
    setBusy(null);
    if (r.ok) {
      if (kind === "voice") setLastAudio(null);
      onRead({ draft: r.draft, draftId: r.draftId, ...(r.transcript ? { transcript: r.transcript } : {}), ...(r.cut ? { cut: r.cut } : {}) });
    }
    else if (r.reason === "no_notice") {
      // the notice was withdrawn or changed since the page loaded: show it again
      setMode("type");
      setNoticeOpen(true);
    } else if (r.reason !== "cancelled") setFailure({ kind, reason: r.reason, ...(r.transcript ? { transcript: r.transcript } : {}) });
  }

  /**
   * Reads 1 to 6 photos of the report, one request each (each counts once against the AI quota),
   * in the order chosen, then merges them into ONE draft (`combinePhotoDrafts`: an overlapping row
   * kept once, Pack rows converted, sums per line). A photo that cannot be read is left out and
   * said so; a refusal that would refuse the others too (quota, sign-in, the day) stops at once.
   */
  async function sendPhotos(files: File[]) {
    cancelRequest();
    const ctl = new AbortController();
    request.current = ctl;
    const chosen = files.slice(0, MAX_PHOTOS);
    setBusy("photo");
    setFailure(null);
    setPhotoNote(null);
    const drafts: CloseDraft[] = [];
    let draftId: string | null = null;
    const failed: string[] = [];
    for (const [i, file] of chosen.entries()) {
      setProgress({ at: i + 1, of: chosen.length });
      let body: Blob;
      try {
        body = await downscalePhoto(file);
      } catch {
        failed.push("unreadable");
        continue;
      }
      if (ctl.signal.aborted || request.current !== ctl) return;
      const r = await readFromAi("photo", date, body, { signal: ctl.signal });
      if (request.current !== ctl) return;
      if (r.ok) {
        drafts.push(r.draft);
        draftId = r.draftId;
        continue;
      }
      if (r.reason === "cancelled") return;
      if (r.reason === "no_notice") {
        request.current = null;
        setBusy(null);
        setProgress(null);
        setMode("type");
        setNoticeOpen(true);
        return;
      }
      failed.push(r.reason);
      if (STOP_ALL.has(r.reason)) break;
    }
    request.current = null;
    setBusy(null);
    setProgress(null);
    const combined = combinePhotoDrafts(drafts, photoLines);
    if (!combined || draftId === null) {
      setFailure({ kind: "photo", reason: failed[0] ?? "unreadable" });
      return;
    }
    const missed = chosen.length - drafts.length;
    if (missed > 0 || files.length > MAX_PHOTOS) setPhotoNote({ failed: missed, tooMany: files.length > MAX_PHOTOS });
    onRead({ draft: combined, draftId });
  }

  function onPhoto() {
    if (!allowed(vision)) return;
    setMode("photo");
  }

  /** Adds camera shots or gallery picks to the tray, up to `MAX_PHOTOS`; the rest are left out and said so. */
  function addToTray(files: File[]) {
    if (files.length === 0) return;
    setFailure(null);
    const room = MAX_PHOTOS - trayRef.current.length;
    const kept = files.slice(0, Math.max(0, room));
    setPhotoNote(files.length > kept.length ? { failed: 0, tooMany: true } : null);
    const added = kept.map((file) => ({ id: ++trayId.current, file, url: URL.createObjectURL(file) }));
    setTray((t) => [...t, ...added]);
  }

  function removeFromTray(id: number) {
    setTray((t) => {
      const gone = t.find((p) => p.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return t.filter((p) => p.id !== id);
    });
    setPhotoNote(null);
  }

  // Photos kept on the phone go into the tray; reading them waits for the rep's tap (the draft is
  // then checked and confirmed like any other).
  useEffect(() => {
    if (!queuedPhotos) return;
    const files = queuedPhotos.photos
      .filter((p): p is Blob => p instanceof Blob)
      .map((b, i) => new File([b], `photo-${i + 1}.jpg`, { type: b.type || "image/jpeg" }));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the photos come from the phone's storage after mount.
    setMode("photo");
    addToTray(files);
    // Only when another queued item is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queuedPhotos?.id]);

  /** No signal: the tray's photos (downscaled) are kept on the phone to be read later. */
  async function keepPhotos(files: File[]) {
    const photos: Blob[] = [];
    for (const f of files) {
      try {
        photos.push(await downscalePhoto(f));
      } catch {
        // an unreadable file is left out, as when reading
      }
    }
    if (photos.length === 0) return;
    const r = await queuePhotos({ userKey, date, photos });
    if (r === "ok") {
      for (const p of trayRef.current) URL.revokeObjectURL(p.url);
      setTray([]);
      setOfflineNote("saved");
    } else setOfflineNote(r === "too_many" ? "too_large" : r);
  }

  function analyse() {
    const files = trayRef.current.map((p) => p.file);
    if (files.length === 0) return;
    if (isOffline()) {
      void keepPhotos(files);
      return;
    }
    setOfflineNote(null);
    for (const p of trayRef.current) URL.revokeObjectURL(p.url);
    setTray([]);
    void sendPhotos(files);
  }

  function onVoice() {
    if (mode === "voice") {
      cancelRequest();
      setMode("type");
      return;
    }
    if (!allowed(stt)) return;
    setMode("voice");
  }

  function onType() {
    cancelRequest();
    setLastAudio(null);
    setFailure(null);
    setPhotoNote(null);
    setUnavailable(null);
    setMode("type");
  }

  return (
    <div className="flex flex-col gap-3 px-5 pt-[18px]">
      <div role="group" aria-label={t("methodLabel")} className="grid grid-cols-3 gap-2">
        <button type="button" aria-pressed={mode === "photo"} disabled={busy !== null} onClick={onPhoto} className={mode === "photo" ? pressed : idle}>
          <Camera aria-hidden="true" size={24} strokeWidth={1.8} />
          {t("methodPhoto")}
        </button>
        <button type="button" aria-pressed={mode === "voice"} disabled={busy !== null} onClick={onVoice} className={mode === "voice" ? pressed : idle}>
          <Mic aria-hidden="true" size={24} strokeWidth={1.8} />
          {t("methodVoice")}
        </button>
        <button type="button" aria-pressed={mode === "type"} onClick={onType} className={mode === "type" ? pressed : idle}>
          <Pencil aria-hidden="true" size={24} strokeWidth={1.8} />
          {t("methodType")}
        </button>
      </div>

      {/* Two ways in, one tray: the camera (one shot each time, as a phone gives it) and the gallery
          (several at once, a screenshot of the report too; R56). Both add to the same tray. */}
      <input
        ref={cameraInput}
        type="file"
        accept="image/*"
        capture="environment"
        data-photo="camera"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          addToTray(files);
        }}
      />
      <input
        ref={galleryInput}
        type="file"
        accept="image/*"
        multiple
        data-photo="gallery"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          addToTray(files);
        }}
      />
      {mode === "photo" && busy === null && (
        <section aria-label={t("tray.label")} className="flex flex-col gap-2.5 rounded-xl border border-line bg-white p-3">
          <div className="grid grid-cols-2 gap-2">
            <button type="button" disabled={tray.length >= MAX_PHOTOS} onClick={() => cameraInput.current?.click()} className={trayButton}>
              <Camera aria-hidden="true" size={20} strokeWidth={1.8} />
              {tray.length === 0 ? t("tray.camera") : t("tray.cameraAgain")}
            </button>
            <button type="button" disabled={tray.length >= MAX_PHOTOS} onClick={() => galleryInput.current?.click()} className={trayButton}>
              <Images aria-hidden="true" size={20} strokeWidth={1.8} />
              {t("tray.gallery")}
            </button>
          </div>
          {tray.length === 0 ? (
            <p className="m-0 text-[13px] text-ink-2">{t("tray.empty", { max: MAX_PHOTOS })}</p>
          ) : (
            <>
              <ul aria-label={t("tray.count", { n: tray.length, max: MAX_PHOTOS })} className="m-0 flex list-none flex-wrap gap-2 p-0">
                {tray.map((p, i) => (
                  <li key={p.id} className="relative size-16 overflow-hidden rounded-lg border border-line">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview */}
                    <img src={p.url} alt={t("tray.thumb", { n: i + 1 })} className="size-full object-cover" />
                    <button
                      type="button"
                      onClick={() => removeFromTray(p.id)}
                      aria-label={t("tray.remove", { n: i + 1 })}
                      className="absolute end-0 top-0 inline-flex size-11 items-start justify-end p-1 focus-visible:outline-2 focus-visible:outline-brand"
                    >
                      <span className="inline-flex size-6 items-center justify-center rounded-full bg-ink/80 text-white">
                        <X aria-hidden="true" size={14} strokeWidth={2.4} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="m-0 text-[13px] text-ink-2">{t("tray.count", { n: tray.length, max: MAX_PHOTOS })}</p>
              <button type="button" onClick={analyse} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-[15px] font-bold text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
                {offline ? <CloudOff aria-hidden="true" size={20} strokeWidth={2} /> : <ScanText aria-hidden="true" size={20} strokeWidth={2} />}
                {offline ? tOff("savePhotos") : t("tray.analyse", { n: tray.length })}
              </button>
            </>
          )}
        </section>
      )}

      {queuedPhotos && (
        <div role="status" data-testid="photos-from-queue" className="flex flex-col gap-2 rounded-xl border border-line bg-brand-tint px-3.5 py-2.5 text-[13.5px] font-semibold">
          <p className="m-0">{tOff("photosFromQueue")}</p>
          <button type="button" onClick={onDiscardQueued} className="inline-flex min-h-11 w-fit items-center rounded-[10px] border border-line bg-white px-4 text-[14px] font-bold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
            {tOff("discard")}
          </button>
        </div>
      )}
      {offlineNote && (
        <p role="status" data-testid="photos-kept" className={`m-0 rounded-xl px-3.5 py-2.5 text-[13.5px] font-semibold ${offlineNote === "saved" ? "bg-brand-tint text-brand" : "bg-alert-tint text-alert"}`}>
          {tOff(offlineNote === "saved" ? "photosSaved" : offlineNote === "too_large" ? "photosTooLarge" : offlineNote === "full" ? "queueFull" : "queueStorage")}
        </p>
      )}
      <AiUnavailable reason={unavailable} />
      {vision.available && mode !== "voice" && <p className="m-0 text-[13px] text-ink-2">{t("photoHint")}</p>}
      {photoNote && (
        <div role="status" className="rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">
          {photoNote.failed > 0 && <p className="m-0">{t("read.partial", { count: photoNote.failed })}</p>}
          {photoNote.tooMany && <p className="m-0">{t("read.tooMany")}</p>}
        </div>
      )}

      {mode === "voice" && busy !== "voice" && <VoiceRecorder
          disabled={busy !== null}
          onRecorded={(audio, cut) => {
            setLastAudio({ blob: audio, ...(cut ? { cut } : {}) });
            void send("voice", async () => audio, cut);
          }}
        />}

      {/* Always mounted, so a screen reader announces the text when it appears. */}
      <div role="status">
        {busy && (
          <p className="m-0 flex items-center gap-2.5 rounded-xl border border-line bg-white px-4 py-3 text-[14px] font-medium text-ink">
            <LoaderCircle aria-hidden="true" size={20} strokeWidth={2} className="shrink-0 animate-spin text-brand" />
            {busy === "photo" ? (progress && progress.of > 1 ? t("draft.readingOf", progress) : t("draft.reading")) : t("draft.listening")}
          </p>
        )}
      </div>

      {failure && (
        <div role="alert" className="flex flex-col gap-1.5 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">
          <p className="m-0">{tRoot(readErrorKey(failure.kind, failure.reason) as never)}</p>
          {failure.kind === "voice" && lastAudio && failure.reason !== "unauthorized" && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void send("voice", async () => lastAudio.blob, lastAudio.cut)}
              className="inline-flex min-h-11 items-center justify-center self-start rounded-[10px] border border-alert bg-white px-4 text-[14px] font-bold text-alert focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-60"
            >
              {t("voice.retry")}
            </button>
          )}
          {failure.kind === "photo" && !STOP_ALL.has(failure.reason) && (
            <div className="flex flex-wrap gap-2">
              {stt.available && (
                <button type="button" onClick={onVoice} className={altButton}>
                  {t("read.useVoice")}
                </button>
              )}
              <button type="button" onClick={onType} className={altButton}>
                {t("read.useType")}
              </button>
            </div>
          )}
          {failure.reason === "unauthorized" && (
            <Link href="/signin" className="inline-flex min-h-11 items-center self-start text-[14px] font-bold text-alert underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
              {t("read.signIn")}
            </Link>
          )}
          {failure.transcript && (
            <p className="m-0 font-normal text-ink">
              <span className="font-semibold">{t("draft.heard")}: </span>
              <bdi dir="auto">{westernDigits(failure.transcript)}</bdi>
            </p>
          )}
        </div>
      )}

      {/* Mounted only while open, so its buttons are not part of the page otherwise. */}
      {noticeOpen && <AiNoticeSheet open onClose={() => setNoticeOpen(false)} version={noticeVersion} />}
    </div>
  );
}
