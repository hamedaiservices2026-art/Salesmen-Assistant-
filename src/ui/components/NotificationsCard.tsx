"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bell, BellOff } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PushPrefs } from "@/server/push/subscriptions";
import { pushSupport, vapidKeyBytes, type PushSupport } from "@/ui/push-client";

type Actions = {
  save: (subscription: unknown) => Promise<{ ok: boolean }>;
  remove: (endpoint: unknown) => Promise<void>;
  savePrefs: (prefs: unknown) => Promise<{ ok: boolean }>;
};

async function registration(): Promise<ServiceWorkerRegistration | null> {
  try {
    return (await navigator.serviceWorker.getRegistration("/")) ?? null;
  } catch {
    return null;
  }
}

const row = "flex min-h-[52px] items-center justify-between gap-3 border-b border-line-soft px-4 last:border-b-0";

/**
 * Settings, "Notifications" (plan 4 C3; shown only when web push is configured). The switch asks
 * the phone's permission on the user's tap only. On an iPhone that has not added the app to the
 * Home Screen it explains that first (iOS 16.4+). Per-type switches follow the role.
 */
export function NotificationsCard({ publicKey, role, initialPrefs, actions }: { publicKey: string; role: "rep" | "supervisor"; initialPrefs: PushPrefs; actions: Actions }) {
  const t = useTranslations("settings.notifications");
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"failed" | "denied" | null>(null);
  const [prefs, setPrefs] = useState(initialPrefs);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void (async () => {
      const s = pushSupport(window as unknown as Parameters<typeof pushSupport>[0]);
      setSupport(s);
      if (s !== "ok") return;
      const sub = await (await registration())?.pushManager.getSubscription().catch(() => null);
      setOn(!!sub);
    })();
  }, []);

  async function turnOn() {
    setBusy(true);
    setProblem(null);
    try {
      // Asked here, on the user's tap, never on page load.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setProblem(permission === "denied" ? "denied" : "failed");
        return;
      }
      const reg = await registration();
      if (!reg) throw new Error("no service worker");
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(publicKey) }));
      const r = await actions.save(sub.toJSON());
      if (!r.ok) throw new Error("not saved");
      setOn(true);
    } catch {
      setProblem("failed");
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setProblem(null);
    try {
      const sub = await (await registration())?.pushManager.getSubscription();
      if (sub) {
        await actions.remove(sub.endpoint);
        await sub.unsubscribe();
      }
      setOn(false);
    } catch {
      setProblem("failed");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(key: keyof PushPrefs) {
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    setSaved(false);
    const r = await actions.savePrefs(next).catch(() => ({ ok: false }));
    if (r.ok) setSaved(true);
    else setPrefs(prefs);
  }

  // Close reminders go to reps only; the team alert to supervisors only.
  const types: (keyof PushPrefs)[] = role === "supervisor" ? ["teamAlert", "morningBrief"] : ["closeReminder", "morningBrief"];

  return (
    <div data-testid="notifications-card" className="flex flex-col gap-2.5">
      {support === "ios_install" && (
        <div className="flex flex-col gap-1 rounded-xl border border-line bg-brand-tint px-4 py-3 text-[13.5px]">
          <p className="m-0">{t("iphone")}</p>
          <Link href="/app/install" className="flex min-h-11 w-fit items-center font-bold text-brand underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
            {t("iphoneLink")}
          </Link>
        </div>
      )}
      {support === "unsupported" && <p className="m-0 text-[13.5px] text-ink-2">{t("unsupported")}</p>}
      {(support === "denied" || problem === "denied") && <p role="alert" className="m-0 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">{t("denied")}</p>}
      {support === "ok" && (
        <>
          <button
            type="button"
            role="switch"
            aria-checked={on}
            disabled={busy}
            onClick={() => void (on ? turnOff() : turnOn())}
            className="flex min-h-[52px] items-center justify-between gap-3 rounded-xl border border-line bg-white px-4 text-start text-base font-bold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60"
          >
            <span className="flex items-center gap-3">
              {on ? <Bell aria-hidden size={22} strokeWidth={1.9} className="text-brand" /> : <BellOff aria-hidden size={22} strokeWidth={1.9} className="text-ink-2" />}
              {t("toggle")}
            </span>
            <span className={`rounded-md px-2.5 py-1 text-[13px] ${on ? "bg-brand-tint text-brand" : "bg-white text-ink-2"}`}>{on ? t("on") : t("off")}</span>
          </button>
          {!on && <p className="m-0 text-[13px] text-ink-2">{t("hint")}</p>}
          {problem === "failed" && <p role="alert" className="m-0 rounded-xl bg-alert-tint px-3.5 py-2.5 text-[13.5px] font-semibold text-alert">{t("failed")}</p>}
          {on && (
            <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
              <legend className="mb-1.5 p-0 text-[14px] font-bold">{t("types")}</legend>
              <div className="overflow-hidden rounded-xl border border-line">
                {types.map((k) => (
                  <label key={k} className={row}>
                    <span className="text-[15px]">{t(k)}</span>
                    <input type="checkbox" checked={prefs[k]} onChange={() => void toggle(k)} className="size-5 accent-brand" />
                  </label>
                ))}
              </div>
              <p role="status" className="m-0 min-h-5 text-[13px] text-ink-2">{saved ? t("saved") : ""}</p>
            </fieldset>
          )}
        </>
      )}
    </div>
  );
}
