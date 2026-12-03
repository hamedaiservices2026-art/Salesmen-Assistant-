"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleCheck, CloudOff, Images, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { visibleItems, type QueuedClose } from "@/domain/offline/queue";
import { dayMonth, type INTL_TAG } from "@/ui/intl-tag";
import { idbStore, resumeOffline, setMeta } from "@/ui/offline-store";
import { isOffline, removeQueued, runSync } from "@/ui/offline-queue";
import { QUEUE_EVENT } from "@/ui/offline-sync";

const link =
  "inline-flex min-h-11 items-center rounded-[10px] px-1 text-[13.5px] font-bold text-brand underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

/**
 * The offline queue on every rep screen (plan 4 C2): "Waiting to send (n)", the closes the server
 * sent back for the rep's check, and photos waiting to be read. It also sends the queue: when the
 * page opens, when the signal returns, and when the app comes back to the front (iPhone has no
 * background sync); the service worker sends it in the background where the browser can.
 */
export function OfflineBanner({ userKey }: { userKey: string }) {
  const t = useTranslations("offline");
  const locale = useLocale() as keyof typeof INTL_TAG;
  const [items, setItems] = useState<QueuedClose[]>([]);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string[]>([]);
  const router = useRouter();

  const read = useCallback(async () => {
    setItems(visibleItems(await idbStore.all(), userKey, Date.now()));
  }, [userKey]);

  const sync = useCallback(async () => {
    if (isOffline()) return;
    const waiting = visibleItems(await idbStore.all(), userKey, Date.now()).some((i) => i.kind === "manual" && i.status === "pending");
    if (!waiting) return;
    setSending(true);
    const report = await runSync(userKey);
    setSending(false);
    if (report.synced.length > 0) {
      setSent((s) => [...new Set([...s, ...report.synced])]);
      // The screen's figures now include what was sent.
      router.refresh();
    }
  }, [userKey, router]);

  useEffect(() => {
    // Who is signed in on this phone, for the offline page and the service worker (a hash, never the id).
    resumeOffline();
    void setMeta("session", { userKey });
    const onChange = () => void read();
    const onBack = () => {
      if (document.visibilityState === "visible") void sync();
    };
    const onOnline = () => void sync();
    const onWorker = (e: MessageEvent) => {
      if (e.data && typeof e.data === "object" && (e.data as { type?: unknown }).type === "queue-changed") void read();
    };
    window.addEventListener(QUEUE_EVENT, onChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onOnline);
    document.addEventListener("visibilitychange", onBack);
    navigator.serviceWorker?.addEventListener("message", onWorker);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the queue lives in the browser's storage, read after mount.
    void read().then(sync);
    return () => {
      window.removeEventListener(QUEUE_EVENT, onChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onOnline);
      document.removeEventListener("visibilitychange", onBack);
      navigator.serviceWorker?.removeEventListener("message", onWorker);
    };
  }, [userKey, read, sync]);

  const waiting = items.filter((i) => i.kind === "manual" && i.status === "pending");
  const photos = items.filter((i) => i.kind === "photos" && i.status === "pending");
  // `items` are already this rep's, within 14 days (`visibleItems` when read).
  const attention = items.filter((i) => i.status === "attention");
  const count = waiting.length + photos.length;
  const date = (d: string) => dayMonth(d, locale);
  const href = (i: QueuedClose) => `/app/close?date=${encodeURIComponent(i.date)}&queued=${encodeURIComponent(i.id)}`;

  return (
    <div role="status" aria-live="polite" className="no-print px-5 empty:hidden">
      {(count > 0 || attention.length > 0 || sent.length > 0) && (
        <div data-testid="offline-banner" className="mt-3 flex flex-col gap-1.5 rounded-[14px] border border-line bg-brand-tint px-4 py-3 text-[13.5px] text-ink">
          {count > 0 && (
            <div className="flex flex-col gap-0.5">
              <p data-testid="offline-waiting" className="m-0 flex items-center gap-2 font-bold">
                <CloudOff aria-hidden="true" size={18} strokeWidth={2} className="shrink-0 text-brand" />
                {sending ? t("sending") : t("waiting", { n: count })}
              </p>
              {waiting.length > 0 && <p className="m-0 text-[13px] text-ink-2">{t("waitingSub")}</p>}
            </div>
          )}
          {photos.map((i) => (
            <p key={i.id} className="m-0 flex flex-wrap items-center gap-x-2">
              <Images aria-hidden="true" size={18} strokeWidth={2} className="shrink-0 text-brand" />
              <span>{t("photosWaiting", { date: date(i.date) })}</span>
              {!isOffline() && (
                <a href={href(i)} className={link}>
                  {t("photosOpen")}
                </a>
              )}
            </p>
          ))}
          {attention.map((i) => (
            <p key={i.id} data-testid="offline-attention" className="m-0 flex flex-wrap items-center gap-x-2 font-semibold text-alert">
              <TriangleAlert aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
              <span>
                {t("attention", { date: date(i.date) })} ({t(`reasons.${i.errors.stale ? "stale" : i.errors.date ? "date" : "other"}`)})
              </span>
              <a href={href(i)} className={link}>
                {t("attentionOpen")}
              </a>
              <button type="button" onClick={() => void removeQueued(i.id)} className={link}>
                {t("discard")}
              </button>
            </p>
          ))}
          {sent.length > 0 && count === 0 && (
            <p data-testid="offline-sent" className="m-0 flex items-center gap-2 font-semibold text-brand">
              <CircleCheck aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
              {t("sent", { dates: sent.map(date).join(locale === "en" ? ", " : "، ") })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
