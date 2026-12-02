import webpush from "web-push";
import type { PushConfig } from "./config";

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

/** `status`: the push service's HTTP status when it answered (404/410: the subscription is gone). */
export type SendResult = { ok: true } | { ok: false; status: number | null };

/** What sends one notification. The real one uses `web-push`; tests use a fake (no network). */
export type PushSender = { send(target: PushTarget, payload: string): Promise<SendResult> };

/** Sends with the VAPID keys of `config`: kept 12 hours by the push service, a 10 second timeout. Never throws. */
export function webPushSender(config: PushConfig): PushSender {
  return {
    async send(target, payload) {
      try {
        await webpush.sendNotification({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, payload, {
          TTL: 12 * 3600,
          urgency: "normal",
          timeout: 10_000,
          vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
        });
        return { ok: true };
      } catch (e) {
        const status = e !== null && typeof e === "object" && typeof (e as { statusCode?: unknown }).statusCode === "number" ? (e as { statusCode: number }).statusCode : null;
        return { ok: false, status };
      }
    },
  };
}
