import { describe, expect, it } from "vitest";
import { pushConfig } from "./config";

// A synthetic pair of the right shape (not a real key).
const PUB = "B" + "A".repeat(86);
const PRIV = "c".repeat(43);

describe("pushConfig", () => {
  it("is on only with all three values well formed", () => {
    expect(pushConfig({ VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: PRIV, VAPID_SUBJECT: "mailto:ops@example.test" })).toEqual({
      publicKey: PUB,
      privateKey: PRIV,
      subject: "mailto:ops@example.test",
    });
    expect(pushConfig({ VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: PRIV, VAPID_SUBJECT: "https://app.example.test" })).not.toBeNull();
  });
  it("is off when anything is missing or malformed", () => {
    expect(pushConfig({})).toBeNull();
    expect(pushConfig({ VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: PRIV })).toBeNull();
    expect(pushConfig({ VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: PRIV, VAPID_SUBJECT: "ops@example.test" })).toBeNull();
    expect(pushConfig({ VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: PRIV, VAPID_SUBJECT: "http://app.example.test" })).toBeNull();
    expect(pushConfig({ VAPID_PUBLIC_KEY: "short", VAPID_PRIVATE_KEY: PRIV, VAPID_SUBJECT: "mailto:a@b.c" })).toBeNull();
    expect(pushConfig({ VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: "c".repeat(42) + "=", VAPID_SUBJECT: "mailto:a@b.c" })).toBeNull();
  });
});
