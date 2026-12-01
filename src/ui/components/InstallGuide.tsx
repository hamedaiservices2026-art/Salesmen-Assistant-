"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check, Download, EllipsisVertical, Globe, Share, SquarePlus, X, type LucideIcon } from "lucide-react";
import { installPlatform, isStandalone, readDismissed, writeDismissed, type InstallPlatform } from "@/ui/install";

type Step = { icon: LucideIcon; key: "s1" | "s2" | "s3" | "s4" };
const STEPS: Record<"ios" | "android", Step[]> = {
  ios: [
    { icon: Globe, key: "s1" },
    { icon: Share, key: "s2" },
    { icon: SquarePlus, key: "s3" },
    { icon: Check, key: "s4" },
  ],
  android: [
    { icon: Globe, key: "s1" },
    { icon: EllipsisVertical, key: "s2" },
    { icon: Download, key: "s3" },
    { icon: Check, key: "s4" },
  ],
};

/** Chrome's own install prompt (Android, desktop), when it offers one. */
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

type Env = { platform: InstallPlatform; standalone: boolean };
const SERVER_ENV: Env | null = null;
let clientEnv: Env | null = null;
function readEnv(): Env {
  clientEnv ??= {
    platform: installPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0),
    standalone: isStandalone(window as unknown as Parameters<typeof isStandalone>[0]),
  };
  return clientEnv;
}
const noSubscribe = () => () => {};

/** The phone's platform and whether the app runs from the Home Screen; null while rendering on the server. */
function useEnv(): Env | null {
  return useSyncExternalStore(noSubscribe, readEnv, () => SERVER_ENV);
}

function useInstallPrompt(): InstallPromptEvent | null {
  const [event, setEvent] = useState<InstallPromptEvent | null>(null);
  useEffect(() => {
    const keep = (e: Event) => {
      e.preventDefault();
      setEvent(e as InstallPromptEvent);
    };
    const done = () => setEvent(null);
    window.addEventListener("beforeinstallprompt", keep);
    window.addEventListener("appinstalled", done);
    return () => {
      window.removeEventListener("beforeinstallprompt", keep);
      window.removeEventListener("appinstalled", done);
    };
  }, []);
  return event;
}

function StepList({ platform }: { platform: "ios" | "android" }) {
  const t = useTranslations("install");
  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0">
      {STEPS[platform].map(({ icon: Icon, key }, i) => (
        <li key={key} className="flex items-center gap-3">
          <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-brand-tint text-brand">
            <Icon size={22} strokeWidth={1.9} />
          </span>
          <span className="flex flex-col">
            <span className="text-[12px] text-ink-2">{t("step", { n: i + 1 })}</span>
            <span className="text-[14.5px] font-medium text-ink">{t(`${platform}.${key}`)}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function PlatformSteps({ platform }: { platform: "ios" | "android" }) {
  const t = useTranslations("install");
  return (
    <section aria-labelledby={`install-${platform}`} className="flex flex-col gap-2.5">
      <h3 id={`install-${platform}`} className="m-0 text-[14.5px] font-bold text-ink">
        {t(`${platform}.title`)}
      </h3>
      <StepList platform={platform} />
    </section>
  );
}

function InstallNow({ event }: { event: InstallPromptEvent }) {
  const t = useTranslations("install");
  return (
    <button
      type="button"
      onClick={() => void event.prompt().catch(() => {})}
      className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-[15px] font-bold text-white hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
    >
      <Download aria-hidden size={18} strokeWidth={2} />
      {t("installNow")}
    </button>
  );
}

const subscribeStorage = (cb: () => void) => {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
};
function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The one-time card on the home screen: how to put the app on the Home Screen, until the rep
 * closes it (remembered on the phone) or opens the app from the Home Screen. Renders nothing on the
 * server and when already installed.
 */
export function InstallCard() {
  const t = useTranslations("install");
  const env = useEnv();
  const prompt = useInstallPrompt();
  const storedDismissed = useSyncExternalStore(subscribeStorage, () => readDismissed(safeLocalStorage()), () => true);
  const [closed, setClosed] = useState(false);
  if (!env || env.standalone || storedDismissed || closed) return null;
  const dismiss = () => {
    writeDismissed(safeLocalStorage());
    setClosed(true);
  };
  return (
    <section aria-labelledby="install-card-title" data-testid="install-card" className="flex flex-col gap-3 rounded-[14px] border border-line bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 id="install-card-title" className="m-0 text-base font-bold text-ink">
            {t("title")}
          </h2>
          <p className="m-0 text-[13.5px] text-ink-2">{t("body")}</p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("dismiss")}
          className="-me-2 -mt-2 flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-brand-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          <X aria-hidden size={20} strokeWidth={2} />
        </button>
      </div>
      {prompt ? <InstallNow event={prompt} /> : env.platform === "other" ? null : <StepList platform={env.platform} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Link href="/app/install" className="inline-flex min-h-11 items-center text-[14px] font-semibold text-brand underline-offset-4 hover:underline">
          {t("more")}
        </Link>
        <button type="button" onClick={dismiss} className="inline-flex min-h-11 items-center text-[14px] font-medium text-ink-2 underline-offset-4 hover:underline">
          {t("later")}
        </button>
      </div>
    </section>
  );
}

/** The full guide (`/app/install`): the phone's own steps first, then the other platform's. */
export function InstallGuide() {
  const t = useTranslations("install");
  const env = useEnv();
  const prompt = useInstallPrompt();
  if (!env) return null;
  if (env.standalone) {
    return (
      <p role="status" data-testid="install-installed" className="m-0 flex items-center gap-2 rounded-xl bg-brand-tint px-4 py-3 text-[14.5px] font-medium text-brand">
        <Check aria-hidden size={20} strokeWidth={2} />
        {t("installed")}
      </p>
    );
  }
  const order: ("ios" | "android")[] = env.platform === "android" ? ["android", "ios"] : ["ios", "android"];
  return (
    <div className="flex flex-col gap-5">
      {prompt && <InstallNow event={prompt} />}
      {order.map((p) => (
        <PlatformSteps key={p} platform={p} />
      ))}
      <p className="m-0 text-[13px] text-ink-2">{t("note")}</p>
    </div>
  );
}
