/**
 * Web push (plan 4 C3) is on only when all three VAPID values are set: VAPID_PUBLIC_KEY and
 * VAPID_PRIVATE_KEY (a pair from `pnpm push:keys`) and VAPID_SUBJECT, the app's contact as a
 * `mailto:` or `https://` address (from the environment, never written in the code). Anything
 * missing or malformed: the feature is off and nothing about it is shown.
 */
export type PushConfig = { publicKey: string; privateKey: string; subject: string };

const B64URL = /^[A-Za-z0-9_-]+$/;

export function pushConfig(env: Record<string, string | undefined> = process.env): PushConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = env.VAPID_SUBJECT?.trim() ?? "";
  // A P-256 public key is 65 bytes (87 base64url characters); the private key 32 bytes (43).
  if (publicKey.length !== 87 || !B64URL.test(publicKey)) return null;
  if (privateKey.length !== 43 || !B64URL.test(privateKey)) return null;
  if (!/^mailto:[^\s@]+@[^\s@]+$/.test(subject) && !/^https:\/\/[^\s]+$/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}
