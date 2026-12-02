import { describe, expect, it } from "vitest";
import { pushSupport, vapidKeyBytes } from "./push-client";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
const full = { serviceWorker: {}, maxTouchPoints: 5 };

describe("pushSupport", () => {
  it("an iPhone in Safari must install the app first; from the Home Screen it can turn push on", () => {
    expect(pushSupport({ navigator: { userAgent: IPHONE, ...full }, PushManager: {}, Notification: { permission: "default" } })).toBe("ios_install");
    expect(pushSupport({ navigator: { userAgent: IPHONE, ...full, standalone: true }, PushManager: {}, Notification: { permission: "default" } })).toBe("ok");
  });
  it("Android Chrome: ok, unless blocked; a browser without push: unsupported", () => {
    expect(pushSupport({ navigator: { userAgent: ANDROID, ...full }, PushManager: {}, Notification: { permission: "default" } })).toBe("ok");
    expect(pushSupport({ navigator: { userAgent: ANDROID, ...full }, PushManager: {}, Notification: { permission: "denied" } })).toBe("denied");
    expect(pushSupport({ navigator: { userAgent: ANDROID, maxTouchPoints: 5 }, PushManager: {}, Notification: { permission: "default" } })).toBe("unsupported");
    expect(pushSupport({ navigator: { userAgent: ANDROID, ...full } })).toBe("unsupported");
  });
});

describe("vapidKeyBytes", () => {
  it("decodes base64url", () => {
    expect([...vapidKeyBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
  });
});
