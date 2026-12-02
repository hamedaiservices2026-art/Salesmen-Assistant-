import { installPlatform, isStandalone } from "./install";

// Web push on the phone (plan 4 C3): whether it can be offered, and the VAPID key as bytes. No React.

export type PushSupport = "ok" | "unsupported" | "ios_install" | "denied";

type PushWindow = {
  navigator: { userAgent: string; maxTouchPoints?: number; standalone?: boolean; serviceWorker?: unknown };
  matchMedia?: (query: string) => { matches: boolean };
  PushManager?: unknown;
  Notification?: { permission: string };
};

/**
 * - `ios_install`: an iPhone or iPad not opened from the Home Screen (Safari offers push only to an
 *   installed web app, iOS 16.4 and later);
 * - `unsupported`: no service worker, PushManager or Notification;
 * - `denied`: the user blocked notifications for the site;
 * - `ok`: it can be turned on (the permission is asked on the user's tap only).
 */
export function pushSupport(w: PushWindow): PushSupport {
  const ios = installPlatform(w.navigator.userAgent, w.navigator.maxTouchPoints ?? 0) === "ios";
  if (ios && !isStandalone(w)) return "ios_install";
  if (!w.navigator.serviceWorker || !w.PushManager || !w.Notification) return "unsupported";
  if (w.Notification.permission === "denied") return "denied";
  return "ok";
}

/** A base64url VAPID public key as the bytes `pushManager.subscribe` takes. */
export function vapidKeyBytes(key: string): Uint8Array<ArrayBuffer> {
  const b64 = (key + "=".repeat((4 - (key.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
