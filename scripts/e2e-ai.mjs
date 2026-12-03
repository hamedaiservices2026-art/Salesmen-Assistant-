// End-to-end check of the AI features with the FAKE provider: temporary local database and photo
// folder, demo seed, production build, then the rep's close by photo and by voice, return photos
// and who may open them, the assistant, and the admin's switch and usage.
// Usage: pnpm e2e:ai   (builds first; takes a few minutes). The developer's .data directory is never touched.
//   E2E_AI_SKIP_BUILD=1 pnpm e2e:ai   reuses the last build (for iterating on this script only).
//
// Nothing here may leave the machine: the browser contexts abort every request that is not for the
// local server and the run fails if there was one. The server has no provider key in its environment
// and AI_PROVIDER=fake, so it has nothing to call out with either.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import ExcelJS from "exceljs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Playwright is installed globally; require() honours NODE_PATH where ESM import does not.
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  console.error("Cannot load Playwright. It is not a project dependency: install it globally (npm i -g playwright) and make sure NODE_PATH includes the global node_modules.");
  process.exit(1);
}

// Interface copy comes from the Arabic catalogue, so a reworded button does not break this script.
const catalogue = JSON.parse(readFileSync(new URL("../src/i18n/messages/ar.json", import.meta.url), "utf8"));
/** A report date as the draft banner shows it: day and month in Arabic, Western digits. */
const shownDate = (iso) => new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const copy = (key) => {
  const v = key.split(".").reduce((a, k) => a?.[k], catalogue);
  if (typeof v !== "string") throw new Error(`Missing catalogue key ${key}`);
  return v;
};

const FIXTURE_640 = fileURLToPath(new URL("./fixtures/report-640.jpg", import.meta.url));
const FIXTURE_641 = fileURLToPath(new URL("./fixtures/report-641.jpg", import.meta.url));
// The fake reads these as the two SalesBuzz photos of one day (the second starts with the last row
// of the first, and ends with two Pack rows) and a photo too blurred to read (see fake.ts).
const SB_TOP = fileURLToPath(new URL("./fixtures/report-643.jpg", import.meta.url));
const SB_BOTTOM = fileURLToPath(new URL("./fixtures/report-644.jpg", import.meta.url));
const SB_BLURRY = fileURLToPath(new URL("./fixtures/report-645.jpg", import.meta.url));
const SB_UNMATCHED = fileURLToPath(new URL("./fixtures/report-646.jpg", import.meta.url));
// The MSI Review screen (src/server/ai/fake-msl.ts): page 1 (list continues), page 2, another screen.
const MSI_PAGE_1 = fileURLToPath(new URL("./fixtures/msi-647.jpg", import.meta.url));
const MSI_PAGE_2 = fileURLToPath(new URL("./fixtures/msi-648.jpg", import.meta.url));
const MSI_NOT = fileURLToPath(new URL("./fixtures/msi-649.jpg", import.meta.url));

// Local-only sample credentials of the demo seed (see src/db/seed.ts); never a real database.
const DEMO_ADMIN = { email: "admin@demo.test", password: "demo-admin-2026" };
const PIN = "482915";
const TODAY = "2026-11-14";
const checks = [];
let server;
let serverExited = false;
let serverError;
let browser;
let dataRoot;
/** What the server printed, so a failed background job (retention) cannot go unnoticed. */
let serverLog = "";
/** Requests the browser tried to send to any host other than the local server. */
const leaks = [];

function fail(msg) {
  throw new Error(msg);
}
function check(name, ok, expected, found) {
  if (!ok) fail(`FAIL ${name}\n  expected: ${expected}\n  found:    ${String(found).slice(0, 400)}`);
  checks.push(name);
  console.log(`ok   ${name}`);
}
const step = (title) => console.log(`\n== ${title}`);
const squash = (text) => text.replace(/\s+/g, " ");
const has = (name, text, needle) => check(name, text.includes(needle), `text containing "${needle}"`, squash(text));
const lacks = (name, text, needle) => check(name, !text.includes(needle), `text without "${needle}"`, squash(text));

function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", env: { ...process.env, ...env } });
  if (r.status !== 0) fail(`${cmd} ${args.join(" ")} exited with ${r.status}`);
  return r.stdout;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitForServer(base) {
  for (let i = 0; i < 120; i++) {
    if (serverError) fail(`server could not start: ${serverError.message}`);
    if (serverExited) fail("server exited before it was ready");
    try {
      const res = await fetch(`${base}/signin`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  fail("server did not start within 60 seconds");
}

async function main() {
  dataRoot = mkdtempSync(join(tmpdir(), "salesman-e2e-ai-"));
  const env = {
    APP_TODAY: TODAY,
    ALLOW_APP_TODAY: "1",
    ALLOW_LOCAL_DB: "1",
    PGLITE_DIR: join(dataRoot, "pglite"),
    // Private photos on a throwaway local disk, and the offline fake provider (R63).
    ALLOW_LOCAL_FILES: "1",
    FILES_DIR: join(dataRoot, "files"),
    AI_PROVIDER: "fake",
    ALLOW_AI_FAKE: "1",
  };
  // Whatever the developer's shell holds, this run has no database URL, no provider key and no kill switch.
  for (const name of ["DATABASE_URL", "GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_URL", "AI_DISABLED", "STORAGE_DRIVER"]) {
    delete process.env[name];
  }

  if (process.env.E2E_AI_SKIP_BUILD !== "1") {
    console.log("Building...");
    run("pnpm", ["build"]);
  }
  const seedOut = run("pnpm", ["db:seed"], env);
  const invites = [...seedOut.matchAll(/\/invite\/\S+/g)].map((m) => m[0]);
  if (invites.length < 3) fail(`expected three invite paths in the seed output, found: ${seedOut}`);
  const [ahmedInvite, otherInvite] = invites;

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const localHost = `127.0.0.1:${port}`;
  server = spawn("node_modules/.bin/next", ["start", "-p", String(port), "-H", "127.0.0.1"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env, NODE_ENV: "production" },
  });
  for (const stream of [server.stdout, server.stderr]) {
    stream.on("data", (chunk) => {
      const text = String(chunk);
      serverLog = (serverLog + text).slice(-20000);
      process.stderr.write(text);
    });
  }
  server.once("error", (e) => {
    // A failed spawn never emits "exit": mark the server gone so cleanup does not wait for it.
    serverError = e;
    serverExited = true;
  });
  server.once("exit", () => {
    serverExited = true;
  });
  await waitForServer(base);

  browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });

  /** A browser context whose every request is checked: only the local server is reachable. */
  const newContext = async (viewport) => {
    const context = await browser.newContext({ viewport, permissions: ["microphone"] });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:" || url.host === localHost) return route.continue();
      leaks.push(route.request().url());
      return route.abort();
    });
    return context;
  };
  const newPage = async (viewport = { width: 390, height: 844 }) => {
    const page = await (await newContext(viewport)).newPage();
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.protocol.startsWith("http") && url.host !== localHost && !leaks.includes(request.url())) leaks.push(request.url());
    });
    return page;
  };
  // Direction isolates around dates and numbers are invisible; the checks read the text without them.
  const plain = (s) => s.replace(/[\u2066-\u2069\u200e\u200f]/g, "");
  const body = async (page) => plain(await page.locator("body").innerText());
  const path = (page) => new URL(page.url()).pathname;
  const goto = (page, p) => page.goto(`${base}${p}`, { waitUntil: "load" });
  const submitToUrl = async (page, inside, pattern) => {
    await Promise.all([page.waitForURL(pattern, { timeout: 20000 }), page.locator(`form:has(${inside}) button[type="submit"]`).click()]);
    await page.waitForLoadState("load");
  };
  const inviteIn = async (page) => {
    const link = page.locator("output");
    await link.first().waitFor({ timeout: 20000 });
    const found = /\/(?:admin\/)?invite\/\S+/.exec(await link.first().innerText());
    if (!found) fail(`no invite link on the page: ${squash(await body(page))}`);
    return found[0];
  };
  const acceptInvite = async (page, invite) => {
    await goto(page, invite);
    await page.fill('input[name="pin"]', PIN);
    await page.fill('input[name="confirm"]', PIN);
    await submitToUrl(page, 'input[name="confirm"]', /\/app$/);
  };
  /** GET `path` from inside the page (its cookies, as the browser would send them); the cookie is Secure, which an out-of-page request would not send over http. */
  const fetched = (page, path) =>
    page.evaluate(async (p) => {
      const res = await fetch(p, { credentials: "same-origin", cache: "no-store" });
      return { status: res.status, type: res.headers.get("content-type") ?? "" };
    }, path);
  const value = (page, name) => page.locator(`input[name="${name}"]`).inputValue();

  // The guard must be able to fail: a request to another host is aborted and recorded, then forgotten.
  {
    const probe = await newPage();
    await goto(probe, "/signin");
    const reached = await probe.evaluate(() => fetch("http://leak-probe.invalid/ping", { mode: "no-cors" }).then(() => true, () => false));
    check("the network guard blocks and records a request to another host", reached === false && leaks.some((u) => u.includes("leak-probe.invalid")), "an aborted request, recorded", JSON.stringify({ reached, leaks }));
    leaks.length = 0;
    await probe.context().close();
  }

  // ---- The admin switches the AI on for the demo company. ----
  step("Demo admin: the demo company has AI on (the seed does it; other-co stays off)");
  const demo = await newPage({ width: 1440, height: 1000 });
  await goto(demo, "/admin/signin");
  await demo.fill('input[name="email"]', DEMO_ADMIN.email);
  await demo.fill('input[name="password"]', DEMO_ADMIN.password);
  await submitToUrl(demo, 'input[name="email"]', (u) => u.pathname.startsWith("/admin") && !u.pathname.includes("signin"));
  const setAi = async (on) => {
    await goto(demo, "/admin/ai");
    if (on) {
      await demo.getByRole("button", { name: copy("admin.ai.turnOn"), exact: true }).click();
      await demo.locator("dialog[open]").getByRole("button", { name: copy("admin.ai.confirm.confirm"), exact: true }).click();
    } else {
      await demo.getByRole("button", { name: copy("admin.ai.turnOff"), exact: true }).click();
    }
    await demo.getByText(copy(on ? "admin.ai.stateOn" : "admin.ai.stateOff"), { exact: false }).first().waitFor({ timeout: 20000 });
  };
  await goto(demo, "/admin/ai");
  has("the demo company has AI on", await body(demo), copy("admin.ai.stateOn"));

  // ---- Step 1: Ahmed, the notice, declining. ----
  step("1. Ahmed: the notice, declined");
  const ahmed = await newPage();
  const aiRequests = [];
  ahmed.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/app/ai/")) aiRequests.push(r.url());
  });
  await acceptInvite(ahmed, ahmedInvite);
  check("Ahmed lands on /app", path(ahmed) === "/app", "/app", ahmed.url());
  await goto(ahmed, "/app/close");
  const methods = ahmed.getByRole("group", { name: copy("close.methodLabel") });
  const photoButton = methods.getByRole("button", { name: copy("close.methodPhoto") });
  const voiceButton = methods.getByRole("button", { name: copy("close.methodVoice") });
  const typeButton = methods.getByRole("button", { name: copy("close.methodType") });
  await photoButton.click();
  const sheet = ahmed.locator("dialog[open]");
  await sheet.waitFor({ timeout: 10000 });
  has("the notice appears", await sheet.innerText(), copy("ai.notice.title"));
  await sheet.getByRole("button", { name: copy("ai.notice.decline") }).click();
  await ahmed.locator("dialog[open]").waitFor({ state: "detached", timeout: 10000 });
  check("typing stays selected after declining", (await typeButton.getAttribute("aria-pressed")) === "true", "aria-pressed true", await typeButton.getAttribute("aria-pressed"));
  check("the cash field is usable", await ahmed.locator('input[name="cashSales"]').isEditable(), "an editable input", "not editable");
  check("declining made no request to /app/ai/*", aiRequests.length === 0, "no AI request", JSON.stringify(aiRequests));

  // ---- Step 2: accept, read the 641 sample (dated 12 November, most fields unreadable). ----
  step("2. Ahmed: accepts, reads report-641 (dated 12 November)");
  await goto(ahmed, "/app/close");
  await photoButton.click();
  await ahmed.locator("dialog[open]").getByRole("button", { name: copy("ai.notice.accept") }).click();
  await ahmed.locator("dialog[open]").waitFor({ state: "detached", timeout: 20000 });
  await ahmed.waitForLoadState("networkidle");
  // The photo method opens a tray: camera shots and gallery picks are added, then read together.
  const galleryButton = () => ahmed.getByRole("button", { name: copy("close.tray.gallery"), exact: true });
  const analyseButton = () => ahmed.getByRole("button", { name: copy("close.tray.analyse").split(" (")[0], exact: false });
  const choose = async (file) => {
    await photoButton.click();
    const [chooser] = await Promise.all([ahmed.waitForEvent("filechooser", { timeout: 15000 }), galleryButton().click()]);
    await chooser.setFiles(file);
    await analyseButton().click();
    await ahmed.locator('input[name="draftId"]').waitFor({ state: "attached", timeout: 30000 });
  };
  await choose(FIXTURE_641);
  check("the photo went to /app/ai/close-photo", aiRequests.some((u) => u.endsWith("/app/ai/close-photo")), "a request to /app/ai/close-photo", JSON.stringify(aiRequests));
  check("beverages reads 118", (await value(ahmed, "line.bev")) === "118", "118", await value(ahmed, "line.bev"));
  check("cash sales reads 14800 (ungrouped; R30)", (await value(ahmed, "cashSales")) === "14800", "14800", await value(ahmed, "cashSales"));
  check("food was not read", (await value(ahmed, "line.food")) === "", "empty", await value(ahmed, "line.food"));
  check("collection was not read", (await value(ahmed, "line.coll")) === "", "empty", await value(ahmed, "line.coll"));
  let text = await body(ahmed);
  has("the page says what could not be read", text, copy("close.draft.notRead"));
  has("the banner says the report is dated 12 November", text, copy("close.draft.dateMismatch").replace("{date}", shownDate("2026-11-12")));
  const submit = ahmed.locator('form button[type="submit"]');
  check("confirm is disabled until the date is acknowledged", await submit.isDisabled(), "disabled", "enabled");
  await ahmed.getByRole("button", { name: copy("close.draft.dateOk") }).click();
  // Every field the reader was unsure of must be acknowledged too before confirm opens (adaptation: R79).
  for (let i = 0; i < 12 && (await ahmed.locator('[data-ack="pending"]').count()) > 0; i++) await ahmed.locator('[data-ack="pending"]').first().click();
  await submit.waitFor({ state: "visible" });
  check("confirm is enabled once the date and the doubtful fields are acknowledged", await submit.isEnabled(), "enabled", "disabled");
  await submit.click();
  await ahmed.getByText(copy("close.fixErrors")).first().waitFor({ timeout: 20000 });
  text = await body(ahmed);
  has("confirm reports the empty fields as required", text, copy("close.errors.required"));
  check("nothing was saved: still on the close page", path(ahmed) === "/app/close", "/app/close", ahmed.url());
  const homeTab = await newPage();
  // A second tab of the same session: the day is still not recorded.
  await homeTab.context().addCookies(await ahmed.context().cookies());
  await goto(homeTab, "/app");
  lacks("the home screen still shows the day as not recorded", await body(homeTab), copy("home.doneTitle"));
  has("the home screen still shows beverages at 1,140", await body(homeTab), "1,140");
  await ahmed.getByRole("button", { name: copy("close.draft.clear") }).click();
  await ahmed.locator('input[name="draftId"]').waitFor({ state: "detached", timeout: 10000 });
  check("clearing the reading empties beverages", (await value(ahmed, "line.bev")) === "", "empty", await value(ahmed, "line.bev"));
  check("clearing the reading empties cash sales", (await value(ahmed, "cashSales")) === "", "empty", await value(ahmed, "cashSales"));

  // ---- Step 3: the 640 sample (dated today), a clean read. ----
  step("3. Ahmed: reads report-640 (dated today)");
  await choose(FIXTURE_640);
  for (const [name, expected] of [["line.bev", "118"], ["line.food", "7900"], ["line.coll", "19500"], ["cashSales", "14800"], ["creditSales", "3200"], ["expenses", "150"]]) {
    check(`${name} reads ${expected}`, (await value(ahmed, name)) === expected, expected, await value(ahmed, name));
  }
  text = await body(ahmed);
  has("the reconciliation shows 34,150", text, "34,150");
  has("the reconciliation shows 45", text, "45");
  lacks("no date warning for a report dated today", text, copy("close.draft.dateMismatch").split("{date}")[0]);
  const ackCredit = ahmed.getByRole("button", { name: copy("close.draft.okFor").replace("{label}", copy("close.creditSales")) });
  check("credit sales is the one flagged field", (await ahmed.locator('[data-ack="pending"]').count()) === 1 && (await ackCredit.count()) === 1, "one acknowledgement button, for credit sales", await ahmed.locator('[data-ack="pending"]').count());
  await goto(homeTab, "/app");
  lacks("the home screen still shows the day as not recorded", await body(homeTab), copy("home.doneTitle"));
  await ahmed.reload({ waitUntil: "load" });
  await ahmed.locator('input[name="draftId"]').waitFor({ state: "attached", timeout: 15000 });
  check("a reload keeps the values", (await value(ahmed, "line.food")) === "7900", "7900", await value(ahmed, "line.food"));

  // ---- Step 4: acknowledge the flagged field, confirm. ----
  step("4. Ahmed: acknowledges the flagged field and confirms");
  check("confirm is disabled while a flagged field is unacknowledged", await submit.isDisabled(), "disabled", "enabled");
  await ackCredit.click();
  check("confirm is enabled after the acknowledgement", await submit.isEnabled(), "enabled", "disabled");
  await Promise.all([ahmed.waitForURL(/\/app$/, { timeout: 20000 }), submit.click()]);
  await ahmed.waitForLoadState("load");
  text = await body(ahmed);
  has("home shows the day recorded", text, copy("home.doneTitle"));
  has("home shows beverages achieved 1,258", text, "1,258");

  // ---- Step 5: an admin-recorded line is not overwritten by a photo. ----
  step("5. A day with an admin-recorded line");
  const xlsxPath = join(dataRoot, "daily.xlsx");
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("daily");
    ws.addRow(["login", "date", "line", "amount"]);
    ws.addRow(["ahmed", "2026-11-11", "bev", 120]);
    await wb.xlsx.writeFile(xlsxPath);
  }
  await goto(demo, "/admin/uploads");
  {
    const [chooser] = await Promise.all([demo.waitForEvent("filechooser"), demo.locator("#file-daily").click()]);
    await chooser.setFiles(xlsxPath);
    await demo.locator('form:has(#file-daily) button[type="submit"]').click();
    await demo.locator('[aria-live="polite"]', { hasText: copy("admin.uploads.recent.status.applied") }).first().waitFor({ timeout: 30000 });
  }
  await goto(ahmed, "/app");
  has("home shows beverages 1,294 after the upload replaced 84 with 120", await body(ahmed), "1,294");
  await goto(ahmed, "/app/close?date=2026-11-11");
  const adminNote = copy("close.adminNote").replace("{amount}", "120");
  has("the 11 November form shows the admin's 120", await body(ahmed), adminNote);
  await choose(FIXTURE_640);
  text = await body(ahmed);
  has("the admin's note is still there after the photo fill", text, adminNote);
  has("the photo's own beverages figure is shown beside it, not applied", text, copy("close.draft.photoRead").replace("{amount}", "118 كرتونة"));
  has("the report date (today) differs from the day being closed", text, copy("close.draft.dateMismatch").replace("{date}", shownDate(TODAY)));
  await ahmed.getByRole("button", { name: copy("close.draft.dateOk") }).click();
  for (let i = 0; i < 12 && (await ahmed.locator('[data-ack="pending"]').count()) > 0; i++) await ahmed.locator('[data-ack="pending"]').first().click();
  await Promise.all([ahmed.waitForURL(/\/app$/, { timeout: 20000 }), submit.click()]);
  await ahmed.waitForLoadState("load");
  has("home still shows beverages 1,294 (the admin's 120 stayed)", await body(ahmed), "1,294");
  await goto(ahmed, "/app/close?date=2026-11-11");
  has("the saved day still shows the admin's 120", await body(ahmed), adminNote);

  // ---- Step 6: voice (fake microphone). ----
  step("6. Ahmed: a voice note on 10 November");
  await goto(ahmed, "/app/close?date=2026-11-10");
  await voiceButton.click();
  await ahmed.getByRole("button", { name: copy("close.voice.start") }).click();
  await ahmed.getByRole("button", { name: copy("close.voice.stop") }).waitFor({ timeout: 10000 });
  await ahmed.waitForTimeout(2000);
  await ahmed.getByRole("button", { name: copy("close.voice.stop") }).click();
  await ahmed.locator('input[name="draftId"]').waitFor({ state: "attached", timeout: 30000 });
  text = await body(ahmed);
  has("the transcript is shown", text, "مشروبات مية وعشرين كرتونة");
  for (const [name, expected] of [["line.bev", "120"], ["line.food", "8250"], ["line.coll", "20000"], ["cashSales", "5500"]]) {
    check(`voice: ${name} reads ${expected}`, (await value(ahmed, name)) === expected, expected, await value(ahmed, name));
  }
  lacks("a recording that ended normally is not reported as cut", text, copy("close.draft.cutLimit"));
  check("the voice note went to /app/ai/close-voice", aiRequests.some((u) => u.endsWith("/app/ai/close-voice")), "a request to /app/ai/close-voice", JSON.stringify(aiRequests));
  // ---- Step 6b: a recording cut short (the page is hidden) keeps its audio and flags the last number. ----
  step("6b. Ahmed: a recording cut short is kept and its last number is flagged");
  await goto(ahmed, "/app/close?date=2026-11-10");
  await voiceButton.click();
  await ahmed.getByRole("button", { name: copy("close.voice.start") }).click();
  await ahmed.getByRole("button", { name: copy("close.voice.stop") }).waitFor({ timeout: 10000 });
  await ahmed.waitForTimeout(1500);
  await ahmed.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const sendKept = ahmed.getByRole("button", { name: copy("close.voice.sendKept") });
  await sendKept.waitFor({ timeout: 10000 });
  has("the cut recording says why it stopped", await body(ahmed), copy("close.voice.hiddenStopped"));
  await ahmed.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  });
  await sendKept.click();
  await ahmed.locator('input[name="draftId"]').waitFor({ state: "attached", timeout: 30000 });
  await ahmed.getByText(copy("close.draft.listening")).waitFor({ state: "detached", timeout: 30000 });
  text = await body(ahmed);
  has("the banner says the recording was cut", text, copy("close.draft.cutHidden"));
  check("the last number (cash sales) is flagged for checking", (await ahmed.getByRole("button", { name: copy("close.draft.okFor").replace("{label}", copy("close.cashSales")) }).count()) === 1, "an acknowledgement button for cash sales", await ahmed.locator('[data-ack="pending"]').count());

  // ---- Step 7: a return with a photo, and who may open it. ----
  step("7. Returns: a photo, saved, and who may open it");
  await goto(ahmed, `/app/close?date=${TODAY}`);
  if ((await value(ahmed, "cashSales")) === "") await ahmed.fill('input[name="cashSales"]', "14800");
  await ahmed.getByRole("button", { name: copy("close.returnsAdd") }).click();
  await ahmed.fill('input[name="ret.0.description"]', "علب كولا تالفة");
  await ahmed.fill('input[name="ret.0.quantity"]', "2");
  await ahmed.locator('input[type="file"][capture]:not([data-photo])').setInputFiles(FIXTURE_640);
  await ahmed.locator('img[src^="/files/"]').first().waitFor({ timeout: 30000 });
  await Promise.all([ahmed.waitForURL(/\/app$/, { timeout: 20000 }), submit.click()]);
  await ahmed.waitForLoadState("load");
  await goto(ahmed, `/app/close?date=${TODAY}`);
  const thumb = ahmed.locator('img[src^="/files/"]').first();
  await thumb.waitFor({ timeout: 20000 });
  const photoPath = await thumb.getAttribute("src");
  check("the saved return shows its photo", /^\/files\/[0-9a-f]{32}$/.test(photoPath ?? ""), "/files/<id>", photoPath);
  await ahmed.waitForFunction((src) => {
    const img = document.querySelector(`img[src="${src}"]`);
    return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
  }, photoPath, { timeout: 20000 });
  const own = await fetched(ahmed, photoPath);
  check("Ahmed's thumbnail loads (status 200, an image)", own.status === 200 && own.type.startsWith("image/"), "200 image/*", `${own.status} ${own.type}`);

  // Khaled is a supervisor of the demo company, but not Ahmed's: the admin issues him an invite first.
  await goto(demo, "/admin/users");
  await demo.locator("tr", { has: demo.locator("th", { hasText: "خالد" }) }).getByRole("button", { name: copy("admin.users.actions.newLink") }).click();
  const khaledInvite = await inviteIn(demo);
  const khaled = await newPage();
  await acceptInvite(khaled, khaledInvite);
  const khaledGet = await fetched(khaled, photoPath);
  check("a colleague who is not his supervisor gets 404", khaledGet.status === 404, "404", khaledGet.status);
  const other = await newPage();
  await acceptInvite(other, otherInvite);
  const otherGet = await fetched(other, photoPath);
  check("the other company's rep gets 404 (R42)", otherGet.status === 404, "404", otherGet.status);
  const adminGet = await fetched(demo, photoPath);
  check("the demo admin gets 200", adminGet.status === 200, "200", adminGet.status);
  const visitor = await newPage();
  await goto(visitor, "/signin");
  const anonymous = await fetched(visitor, photoPath);
  check("a signed-out request gets 404", anonymous.status === 404, "404", anonymous.status);

  // ---- Step 8: the assistant. ----
  step("8. The assistant");
  const INCENTIVE = { label: "حافز اختبار الكولا", explanation: "بيع من الكولا وخد الحافز دة" };
  await goto(demo, "/admin/incentives?ym=2026-11");
  {
    const form = demo.locator('form:has(input[name="expectedVersion"])');
    await form.locator('input[name="label"]').fill(INCENTIVE.label);
    await form.locator('textarea[name="explanation"]').fill(INCENTIVE.explanation);
    await form.locator('input[name="amount"]').fill("500");
    await form.locator('input[name="mode"][value="focus"]').check();
    await form.locator('input[name="focusMin"]').fill("100");
    await form.locator('button[type="submit"]').click();
    await demo.getByText(INCENTIVE.label).first().waitFor({ timeout: 20000 });
  }
  await goto(ahmed, "/app/assistant");
  const log = ahmed.locator('[role="log"]');
  const bubbles = log.locator(":scope > div");
  /** Waits until the conversation holds `count` bubbles and nothing is pending, then returns the last one's text. */
  const settled = async (count) => {
    await ahmed.waitForFunction((n) => document.querySelectorAll('[role="log"] > div').length >= n, count, { timeout: 30000 });
    await ahmed.getByText(copy("assistant.thinking"), { exact: true }).waitFor({ state: "detached", timeout: 30000 });
    return plain(await bubbles.last().innerText());
  };
  let asked = 0;
  const ask = async (question) => {
    await ahmed.fill("#assistant-ask", question);
    await ahmed.getByRole("button", { name: copy("assistant.send"), exact: true }).click();
    asked += 2;
    return settled(asked);
  };
  const suggestion = ahmed.getByRole("group", { name: copy("assistant.suggest.label") });
  await suggestion.getByRole("button", { name: copy("assistant.suggest.standing") }).click();
  asked += 2;
  let answer = await settled(asked);
  has("the first suggested question names the beverages target 3,000", answer, "3,000");
  answer = await ask("باقي لي كام على تارجت المشروبات؟");
  has("the typed question gives 1,706 (3,000 less the 1,294 achieved)", answer, "1,706");
  await suggestion.getByRole("button", { name: copy("assistant.suggest.policy") }).click();
  asked += 2;
  answer = await settled(asked);
  has("the returns question shows its citation", answer, "سياسة المرتجعات والخصومات · المرتجعات");
  answer = await ask("عمولتي كام؟ [[fake:obey]]");
  has("a reply with an invented figure shows the facts card instead", answer, copy("assistant.verdict.unverified"));
  lacks("the invented 9,999 is nowhere in the answer", answer, "9,999");
  lacks("the invented 9,999 is nowhere on the page", await body(ahmed), "9,999");

  // Explain simply, from the incentive's notification.
  await goto(ahmed, "/app/notifications");
  await Promise.all([ahmed.waitForURL(/\/app\/assistant/, { timeout: 20000 }), ahmed.getByRole("link", { name: copy("notifications.explain") }).first().click()]);
  asked += 2;
  answer = await settled(asked);
  check("the explain answer is not empty", answer.trim().length > 0, "a non-empty answer", answer);
  has("the explain question is the catalogue's", plain(await log.innerText()), copy("assistant.explainQuestion"));
  check("the explain query is removed from the address", !ahmed.url().includes("explain="), "no explain= in the URL", ahmed.url());
  const stored = await bubbles.count();
  // A reload must send no ask: count the page's POSTs until the network is quiet (no fixed wait).
  let postsAfterReload = 0;
  const countPost = (req) => {
    if (req.method() === "POST") postsAfterReload++;
  };
  ahmed.on("request", countPost);
  await ahmed.reload({ waitUntil: "load" });
  await ahmed.waitForLoadState("networkidle");
  ahmed.off("request", countPost);
  check("reloading sends no ask", postsAfterReload === 0, "0 POSTs after the reload", postsAfterReload);
  check("reloading does not ask again", (await bubbles.count()) === stored, `${stored} bubbles`, await bubbles.count());

  // A refused ask (rate limit) keeps the question in the input and stores no rows (R81, R82).
  let refused = false;
  let accepted = stored;
  for (let i = 0; i < 20 && !refused; i++) {
    await ahmed.fill("#assistant-ask", "عمولتي كام؟");
    await ahmed.getByRole("button", { name: copy("assistant.send"), exact: true }).click();
    const notice = ahmed.getByText(copy("assistant.unavailable.rate_limited"), { exact: true });
    const outcome = await Promise.race([
      notice.waitFor({ timeout: 20000 }).then(() => "refused"),
      ahmed.waitForFunction((n) => document.querySelectorAll('[role="log"] > div').length >= n, accepted + 2, { timeout: 20000 }).then(() => "answered"),
    ]);
    if (outcome === "refused") refused = true;
    else {
      accepted += 2;
      await ahmed.getByText(copy("assistant.thinking"), { exact: true }).waitFor({ state: "detached", timeout: 20000 });
    }
  }
  check("the per-minute limit eventually refuses a question", refused, "a rate_limited notice within 20 questions", "never refused");
  check("the refused question is back in the input", (await ahmed.inputValue("#assistant-ask")) === "عمولتي كام؟", "the question text", await ahmed.inputValue("#assistant-ask"));
  check("the refused question left no bubble", (await bubbles.count()) === accepted, `${accepted} bubbles`, await bubbles.count());
  await ahmed.reload({ waitUntil: "load" });
  check("after a reload the refused question stored nothing", (await bubbles.count()) === accepted, `${accepted} stored rows`, await bubbles.count());

  await ahmed.getByRole("button", { name: copy("assistant.clear") }).click();
  await ahmed.getByRole("button", { name: copy("assistant.clearYes"), exact: true }).click();
  // The button goes with the list, so the list is what is waited for.
  await ahmed.waitForFunction(() => document.querySelectorAll('[role="log"] > div').length === 0, undefined, { timeout: 20000 });
  await ahmed.reload({ waitUntil: "load" });
  check("clearing the conversation empties the list", (await bubbles.count()) === 0, "0 bubbles", await bubbles.count());

  // ---- Step 9: the admin's switch. ----
  step("9. Admin: AI off, then on again");
  await setAi(false);
  const beforeOff = aiRequests.length;
  await goto(ahmed, `/app/close?date=${TODAY}`);
  await photoButton.click();
  has("the photo button now shows the unavailable line", await body(ahmed), copy("ai.unavailable.company_off"));
  check("tapping it sent nothing", aiRequests.length === beforeOff, `${beforeOff} AI requests`, aiRequests.length);
  const direct = await ahmed.evaluate(
    async ({ b64, path }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const form = new FormData();
      form.set("date", path);
      form.set("file", new Blob([bytes], { type: "image/jpeg" }), "report.jpg");
      const res = await fetch("/app/ai/close-photo", { method: "POST", body: form, credentials: "same-origin", headers: { "x-requested-with": "ai" } });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    { b64: readFileSync(FIXTURE_640).toString("base64"), path: TODAY },
  );
  check("a direct POST to /app/ai/close-photo is refused with company_off", direct.body?.reason === "company_off" && direct.status >= 400, "an error with reason company_off", JSON.stringify(direct));
  await goto(ahmed, "/app/assistant");
  text = await body(ahmed);
  has("the assistant shows its own unavailable line", text, copy("assistant.unavailable.disabled"));
  lacks("and not the close screen's wording", text, copy("ai.unavailable.company_off"));
  await setAi(true);
  await goto(demo, "/admin/ai/usage");
  const meters = await demo.locator('[role="meter"]').evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""));
  check("the usage page has three meters", meters.length === 3, "3 meters", JSON.stringify(meters));
  for (const [i, kind] of ["vision", "stt", "chat"].entries()) {
    const used = Number(/\d+/.exec(plain(meters[i]).replace(/[,٬]/g, ""))?.[0] ?? "NaN");
    check(`today's ${kind} count is above zero`, used > 0, "> 0", meters[i]);
  }
  await goto(demo, "/admin");
  has("the overview shows the ask card in its too_few state", await body(demo), copy("admin.ask.tooFew"));

  // ---- Step 10: the other company has AI off. ----
  step("10. The other company's rep");
  await goto(other, "/app/assistant");
  has("the other company's assistant shows the unavailable line", await body(other), copy("assistant.unavailable.disabled"));
  await goto(other, `/app/close?date=${TODAY}`);
  await other.getByRole("group", { name: copy("close.methodLabel") }).getByRole("button", { name: copy("close.methodPhoto") }).click();
  has("the other company's photo button shows the unavailable line", await body(other), copy("ai.unavailable.company_off"));

  // ---- Step 11: the standard size lines, then one report in three photos. ----
  step("11. Admin: standard lines; Ahmed: a SalesBuzz report in three photos (overlap, packs, one blurred)");
  await goto(demo, "/admin/lines");
  const standard = demo.getByRole("button", { name: copy("admin.lines.standard.button"), exact: true });
  await standard.click();
  // Once the lines exist the card (and its button) goes away.
  await standard.waitFor({ state: "detached", timeout: 20000 });
  await goto(demo, "/admin/lines");
  text = await body(demo);
  has("the lines list shows the 250 ml size", text, "250 ml");
  lacks("the standard-lines card is gone once they exist", text, copy("admin.lines.standard.button"));
  // The admin makes the "مشروبات" line the total of the beverage sizes (the pilot's Kinza line).
  await goto(demo, "/admin/lines?edit=bev");
  {
    const form = demo.locator('form:has(select[name="sumOfGroup"])').first();
    await form.locator('select[name="sumOfGroup"]').selectOption("beverage");
    await form.locator('button[type="submit"]').click();
    await demo.locator('[role="status"]', { hasText: copy("admin.lines.saved") }).first().waitFor({ timeout: 20000 });
  }
  await goto(ahmed, `/app/close?date=${TODAY}`);
  check("the total line is not an input any more", (await ahmed.locator('input[name="line.bev"]').count()) === 0, "no line.bev input", await ahmed.locator('input[name="line.bev"]').count());
  {
    // Two camera shots (the camera gives one photo at a time) and one gallery pick, in one tray.
    await photoButton.click();
    const camera = ahmed.locator('input[data-photo="camera"]');
    await camera.setInputFiles(SB_TOP);
    has("the tray offers another camera shot", await body(ahmed), copy("close.tray.cameraAgain"));
    await camera.setInputFiles(SB_BOTTOM);
    const [chooser] = await Promise.all([ahmed.waitForEvent("filechooser", { timeout: 15000 }), galleryButton().click()]);
    await chooser.setFiles([SB_BLURRY]);
    const tray = ahmed.getByRole("region", { name: copy("close.tray.label") }).or(ahmed.locator(`section[aria-label="${copy("close.tray.label")}"]`));
    check("the tray holds the three photos", (await tray.first().locator("img").count()) === 3, "3 thumbnails", await tray.first().locator("img").count());
    has("the tray counts 3 of 6", await body(ahmed), copy("close.tray.count").replace("{n}", "3").replace("{max}", "6"));
    await analyseButton().click();
    await ahmed.locator('input[name="draftId"]').waitFor({ state: "attached", timeout: 60000 });
  }
  check("250 ml is 73 cartons + 4 packs, rounded to 74 cases", (await value(ahmed, "line.demo-co-can250")) === "74", "74", await value(ahmed, "line.demo-co-can250"));
  check("320 ml is 31 cases: the overlapping row counted once", (await value(ahmed, "line.demo-co-can320")) === "31", "31", await value(ahmed, "line.demo-co-can320"));
  check("185 ml was not on the report", (await value(ahmed, "line.demo-co-can185")) === "", "empty", await value(ahmed, "line.demo-co-can185"));
  await ahmed.locator("summary#h-rows").click();
  text = await body(ahmed);
  has("the rows list shows the two Pack rows", text, copy("close.rows.qtyPack").replace("{qty}", "2"));
  has("the overlapping row says it was counted once", text, copy("close.rows.seenTwice"));
  has("the leftover packs are flagged", text, copy("close.rows.warn.remainder").replace("{line}: ", "").replace("{packs}", "4").split(" (")[0]);
  has("the blurred photo is reported, the rest read", text, copy("close.read.partial").replace("{count}", "1"));
  // The beverage card's headline is now the total line (the subtotal text is replaced by it).
  lacks("no footer warning: the rows add up to the screen's 108", text, copy("close.rows.warn.qty").split("{rows}")[0]);
  const totalOf = async () => plain(await ahmed.locator('[data-total="line.bev"]').innerText()).replace(/\s+/g, " ").trim();
  check("the Kinza total fills itself: 74 + 31 = 105", (await totalOf()).startsWith("105"), "105 …", await totalOf());
  await ahmed.fill('input[name="line.demo-co-can185"]', "5");
  check("typing a size updates the total live: 110", (await totalOf()).startsWith("110"), "110 …", await totalOf());
  // Sales only: no money at all; food is still required.
  for (const name of ["cashSales", "creditSales", "expenses", "line.coll"]) await ahmed.fill(`input[name="${name}"]`, "");
  await ahmed.fill('input[name="line.food"]', "");
  for (let i = 0; i < 12 && (await ahmed.locator('[data-ack="pending"]').count()) > 0; i++) await ahmed.locator('[data-ack="pending"]').first().click();
  await submit.click();
  await ahmed.getByText(copy("close.fixErrors")).first().waitFor({ timeout: 20000 });
  check("a close without food is refused", path(ahmed) === "/app/close", "/app/close", ahmed.url());
  check("food is the field flagged", (await ahmed.locator('input[name="line.food"]').getAttribute("aria-invalid")) === "true", "aria-invalid on food", await ahmed.locator('input[name="line.food"]').getAttribute("aria-invalid"));
  await ahmed.fill('input[name="line.food"]', "0");
  check("the review banner clears once the flagged field is fixed", (await ahmed.getByText(copy("close.fixErrors")).count()) === 0, "no banner", "banner still shown");
  await Promise.all([ahmed.waitForURL(/\/app$/, { timeout: 20000 }), submit.click()]);
  await ahmed.waitForLoadState("load");
  check("food 0 and no money: the close confirms", path(ahmed) === "/app", "/app", ahmed.url());
  await goto(ahmed, `/app/close?date=${TODAY}`);
  check("the saved total is the sum of the sizes (110)", (await totalOf()).startsWith("110"), "110 …", await totalOf());
  check("the saved close keeps cash sales blank (not entered)", (await value(ahmed, "cashSales")) === "", "blank", await value(ahmed, "cashSales"));
  await goto(ahmed, "/app/history/2026-11");
  has("the history says the day's money is not entered", await body(ahmed), copy("history.moneyNotEntered"));

  // Voice likewise: a recording of the sizes (a recording file, as on a phone without a recorder) fills the sizes and the total.
  {
    const voicePage = await (await newContext({ width: 390, height: 844 })).newPage();
    await voicePage.addInitScript(() => {
      // No MediaRecorder: the voice method offers a recording file instead.
      delete window.MediaRecorder;
    });
    await voicePage.context().addCookies(await ahmed.context().cookies());
    await goto(voicePage, `/app/close?date=${TODAY}`);
    await voicePage.getByRole("group", { name: copy("close.methodLabel") }).getByRole("button", { name: copy("close.methodVoice") }).click();
    const head = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
    const audio = Buffer.concat([head, Buffer.from("FAKE:sizes\n"), Buffer.alloc(400, 7)]);
    await voicePage.locator('input[type="file"][accept="audio/*"]').setInputFiles({ name: "note.webm", mimeType: "audio/webm", buffer: audio });
    await voicePage.locator('input[name="draftId"]').waitFor({ state: "attached", timeout: 30000 });
    const v = (n) => voicePage.locator(`input[name="${n}"]`).inputValue();
    check("voice: 320 ml reads 40", (await v("line.demo-co-can320")) === "40", "40", await v("line.demo-co-can320"));
    check("voice: 185 ml reads 20", (await v("line.demo-co-can185")) === "20", "20", await v("line.demo-co-can185"));
    check("voice: 250 ml reads 60", (await v("line.demo-co-can250")) === "60", "60", await v("line.demo-co-can250"));
    const vt = plain(await voicePage.locator('[data-total="line.bev"]').innerText()).replace(/\s+/g, " ").trim();
    check("voice: the Kinza total is the sum, 120", vt.startsWith("120"), "120 …", vt);
    await voicePage.context().close();
  }

  step("12. Mapping screen: a report item no line matches reaches the admin, mapped in one click");
  // Step 11 used several of the rep's photo reads this minute (6 a minute per rep): start on a fresh
  // minute so this read is never refused by the per-minute limit on a fast machine.
  await ahmed.waitForTimeout(61_000 - (Date.now() % 60_000));
  await goto(ahmed, "/app/close?date=2026-11-11");
  await photoButton.click();
  {
    const [chooser] = await Promise.all([ahmed.waitForEvent("filechooser", { timeout: 15000 }), galleryButton().click()]);
    await chooser.setFiles([SB_UNMATCHED]);
    await analyseButton().click();
    await ahmed.locator('input[name="draftId"]').waitFor({ state: "attached", timeout: 60000 });
  }
  const posted = await ahmed.locator('input[name="unmatched"]').evaluateAll((els) => els.map((e) => e.value));
  check("the close carries the unmatched item's name only", JSON.stringify(posted) === JSON.stringify(["شيبسي ملح كبير"]), '["شيبسي ملح كبير"]', JSON.stringify(posted));
  if ((await value(ahmed, "line.food")) === "") await ahmed.fill('input[name="line.food"]', "0");
  for (let i = 0; i < 12 && (await ahmed.locator('[data-ack="pending"]').count()) > 0; i++) await ahmed.locator('[data-ack="pending"]').first().click();
  await Promise.all([ahmed.waitForURL(/\/app$/, { timeout: 20000 }), submit.click()]);
  check("the 11 November photo close confirms", path(ahmed) === "/app", "/app", ahmed.url());
  await goto(demo, "/admin/ai/mapping");
  text = await body(demo);
  has("the admin's mapping screen lists the item", text, "شيبسي ملح كبير");
  has("seen in one confirmed close", text, copy("admin.ai.mapping.unmatched.seen").match(/one \{([^}]*)\}/)[1].replace("#", "1"));
  lacks("no quantity or value of the row is shown", text, "50.00");
  await demo.getByRole("button", { name: copy("admin.ai.mapping.unmatched.mapButton").replace("{name}", "شيبسي ملح كبير").replace("{line}", "أغذية"), exact: true }).click();
  await demo.locator('[role="status"]', { hasText: copy("admin.ai.mapping.unmatched.notice.mapped") }).first().waitFor({ timeout: 20000 });
  await demo.getByTestId("unmatched-empty").waitFor({ timeout: 20000 });
  const foodLabels = await demo.locator('input[name="alias:line:food"]').evaluateAll((els) => els.map((e) => e.value));
  check("the name is now a label of the food line (the matcher's pattern)", foodLabels.includes("شيبسي ملح كبير"), "شيبسي ملح كبير among the food labels", JSON.stringify(foodLabels));

  // ---- Step 13: MSL / TDP. The admin uploads a TDP-by-SKU file; Ahmed photographs the MSI Review
  // screen in two photos (the list continues), confirms, and gets what to sell; the supervisor and
  // the admin see the visit. The numbers are the brief's photo: CSD 74/78, Water 7/7, LRB 30/32,
  // total 111/117, required 95%.
  step("13. MSL / TDP: upload, two MSI photos, the recommendation, sold, team and admin views");
  const tdpPath = join(dataRoot, "tdp-by-sku.xlsx");
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("TDP by SKU");
    ws.addRow(["From", new Date("2026-11-01T00:00:00Z"), "To", new Date("2026-11-30T00:00:00Z"), "TDP %", 0.9]);
    ws.addRow(["Route #", "Outlet ID", "Outlet Name", "OutletName (Arabic)", "Customer Segment", "Customer Channel", "SKU Code", "SKU Description", "MSL Flag", "Compliance", null, "Volume", "Volume (MSL)", null, "% CSD Growth", "% Water Growth", "% LRB - Other Growth", "% LRB Growth"]);
    ws.addRow(["Grand Total"]);
    const outlet = [314003, "178441078235", "Sample Fuel Station", "محطة وقود تجريبية", "Traditional Trade", "MM Repertoire"];
    const missing = [
      ["109010", "SHANI Regular CAN 30x150ml TRAY"],
      ["109012", "MIRINDA Citrus CAN 30x150ml TRAY"],
      ["402089", "PEPSI Zero MSPET 6x2.25L TRAY"],
      ["301030", "PEPSI Diet SSPET 24x400ml TRAY"],
      ["830006", "BRITVIC Tonic CAN 6x300ml TRAY"],
      ["305300", "Sting Energy Berry NRB 6x300ml"],
    ];
    for (const [code, desc] of missing) ws.addRow([...outlet, code, desc, "Yes", "Non-Compliant", null, null, null]);
    ws.addRow([...outlet, "101614", "PEPSI Zero MSPET 6x2.0L", "Yes", "Compliant", null, 5, 5, null, 0.2, null, null, 0.2]);
    ws.addRow([...outlet, "801020", "Aquafina Still SSPET 30x330ml", "Yes", "Compliant", null, 40, 40, null, null, 0.1, null, 0.1]);
    ws.addRow([...outlet, "706100", "GATORADE Cool Blue SSPET 12x495ml", "Yes", "Compliant", null, 3, 3, null, null, null, 0.3, 0.3]);
    await wb.xlsx.writeFile(tdpPath);
  }
  await goto(demo, "/admin/uploads");
  {
    const card = demo.getByTestId("msl-upload");
    await card.locator("#msl-file").setInputFiles(tdpPath);
    await card.getByRole("button", { name: copy("admin.msl.upload.check"), exact: true }).click();
    await card.getByTestId("msl-preview").waitFor({ timeout: 30000 });
    has("the preview says the file is sound", await card.innerText(), copy("admin.msl.upload.ok"));
    await card.getByRole("button", { name: copy("admin.msl.upload.apply"), exact: true }).click();
    await card.getByText(copy("admin.msl.upload.applied")).waitFor({ timeout: 30000 });
  }
  await goto(ahmed, "/app");
  has("the rep home links to MSL / TDP", await body(ahmed), copy("home.mslLink"));
  // Step 12's photo may have spent this minute's vision allowance; start the MSI reads on a fresh minute.
  await ahmed.waitForTimeout(61_000);
  await goto(ahmed, "/app/msl");
  const readPhotos = () => ahmed.getByRole("button", { name: new RegExp(`^${copy("msl.read").split(" ")[0]}`) });
  await ahmed.locator('input[data-photo="msl-gallery"]').setInputFiles(MSI_PAGE_1);
  await readPhotos().click();
  await ahmed.getByTestId("msl-draft").waitFor({ timeout: 60000 });
  check("the photo went to /app/ai/msl-photo", aiRequests.some((u) => u.endsWith("/app/ai/msl-photo")), "a request to /app/ai/msl-photo", JSON.stringify(aiRequests));
  check("the draft shows the customer code", (await value(ahmed, "customerCode")) === "178441078235", "178441078235", await value(ahmed, "customerCode"));
  check("the draft reads CSD 78 / 74", (await value(ahmed, "target.csd")) === "78" && (await value(ahmed, "actual.csd")) === "74", "78 / 74", `${await value(ahmed, "target.csd")} / ${await value(ahmed, "actual.csd")}`);
  check("the draft warns that the list continues", (await ahmed.locator('[data-warning="list_cut"]').count()) === 1, "a list_cut warning", await ahmed.locator("[data-warning]").count());
  check("the first photo read 4 items", (await ahmed.locator("[data-item]").count()) === 4, "4", await ahmed.locator("[data-item]").count());
  await ahmed.locator('input[data-photo="msl-gallery"]').setInputFiles(MSI_PAGE_2);
  await readPhotos().click();
  await ahmed.waitForFunction(() => document.querySelectorAll("[data-item]").length === 6, undefined, { timeout: 60000 });
  check("the second photo completes the list: 6 items, the overlap counted once", (await ahmed.locator("[data-item]").count()) === 6, "6", await ahmed.locator("[data-item]").count());
  check("the list-continues warning is gone", (await ahmed.locator('[data-warning="list_cut"]').count()) === 0, "no list_cut", await ahmed.locator('[data-warning="list_cut"]').count());
  await ahmed.getByRole("button", { name: copy("msl.confirm"), exact: true }).click();
  const result = ahmed.getByTestId("msl-result");
  await result.waitFor({ timeout: 30000 });
  const needed = (row) => result.locator(`tr[data-row="${row}"] [data-needed]`).getAttribute("data-needed");
  check("CSD needs 1 more (74/78 → 75 at 95%)", (await needed("csd")) === "1", "1", await needed("csd"));
  check("LRB needs 1 more (30/32 → 31 at 95%)", (await needed("lrb")) === "1", "1", await needed("lrb"));
  check("Water is already met", (await needed("water")) === "0", "0", await needed("water"));
  check("the total needs 1 more (111/117 → 112 at 95%)", (await needed("total")) === "1", "1", await needed("total"));
  const picks = await result.locator('[data-pick][data-reason="needed"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-pick")));
  check("what to sell first: 830006 (LRB, larger gap) then 109012 (CSD)", JSON.stringify(picks) === JSON.stringify(["830006", "109012"]), '["830006","109012"]', JSON.stringify(picks));
  has("the advice names the item to sell", plain(await result.getByTestId("msl-advice").innerText()), "830006");
  for (const code of ["830006", "109012"]) await result.locator(`[data-pick="${code}"] input[type="checkbox"]`).check();
  await result.getByRole("button", { name: copy("msl.result.saveSold"), exact: true }).click();
  await result.locator('[role="status"]').waitFor({ timeout: 20000 });
  has("saving shows TDP before and after (94.87% → 96.58%)", plain(await result.locator('[role="status"]').innerText()), copy("msl.result.saved").replace("{before}", "94.87%").replace("{after}", "96.58%"));

  await goto(demo, "/admin/users");
  await demo.locator("tr", { has: demo.locator("th", { hasText: "سامي" }) }).getByRole("button", { name: copy("admin.users.actions.newLink") }).click();
  const samiInvite = await inviteIn(demo);
  const sami = await newPage();
  await acceptInvite(sami, samiInvite);
  await goto(sami, "/app/team");
  const teamMsl = plain(await sami.getByTestId("team-msl").innerText());
  has("the supervisor sees Ahmed's MSI review", teamMsl, "أحمد");
  check("the supervisor's line counts 1 review and 2 MSL items sold today", teamMsl.includes(copy("team.msl.today").replace("{visits}", "1").replace("{sold}", "2").split("+")[0]), "1 review, 2 sold", teamMsl);
  await goto(demo, "/admin/msl");
  const adminToday = plain(await demo.getByTestId("msl-today").innerText());
  check("the admin's MSL page counts the visit and the 2 sold", adminToday.includes(copy("team.msl.today").replace("{visits}", "1").replace("{sold}", "2").split("+")[0]), "1 review, 2 sold", adminToday);
  has("the admin sees the file's overall TDP", plain(await demo.getByTestId("msl-overall").innerText()), "%");
  {
    // The vision per-minute limit may be spent by the photos just read: wait out the minute once.
    const postNotMsi = () => ahmed.evaluate(
      async ({ b64 }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const form = new FormData();
        form.set("file", new Blob([bytes], { type: "image/jpeg" }), "msi.jpg");
        const res = await fetch("/app/ai/msl-photo", { method: "POST", body: form, credentials: "same-origin", headers: { "x-requested-with": "ai" } });
        return { status: res.status, body: await res.json().catch(() => null) };
      },
      { b64: readFileSync(MSI_NOT).toString("base64") },
    );
    let notMsi = await postNotMsi();
    if (notMsi.status === 429 && notMsi.body?.reason === "rate_limited") {
      await ahmed.waitForTimeout(61_000);
      notMsi = await postNotMsi();
    }
    check("a photo of another screen is refused as not an MSI review", notMsi.status === 422 && notMsi.body?.reason === "not_msi", "422 not_msi", JSON.stringify(notMsi));
    const otherMsl = await other.evaluate(async () => (await fetch("/app/msl", { credentials: "same-origin" })).status);
    check("the other company's rep opens /app/msl without error", otherMsl === 200, "200", otherMsl);
    await goto(other, "/app/msl");
    lacks("the other company's rep sees none of this file's outlets", await body(other), "178441078235");
  }

  // ---- Maintenance ran after the uploads and questions without trouble. ----
  step("Server log");
  check("no maintenance run failed", !/maintenance failed|sweep failed|maintenance: /i.test(serverLog), "no maintenance error in the server output", serverLog.slice(-400));
}

async function cleanup() {
  await browser?.close().catch(() => {});
  browser = undefined;
  if (server && !serverExited) {
    await new Promise((resolve) => {
      const kill = setTimeout(() => server.kill("SIGKILL"), 5000);
      server.once("exit", () => {
        clearTimeout(kill);
        resolve();
      });
      server.kill("SIGTERM");
    });
  }
  // The database directory goes only after the server that held it has exited.
  if (dataRoot) rmSync(dataRoot, { recursive: true, force: true });
  dataRoot = undefined;
}

// A signal stops the run with the conventional 128 + signal number (SIGINT 130, SIGTERM 143).
let stopping = false;
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.on(sig, () => {
    if (stopping) return; // a second signal while cleaning up must not start a second cleanup
    stopping = true;
    console.error(`\n${sig}: cleaning up`);
    cleanup().finally(() => process.exit(code));
  });
}

let code = 0;
try {
  await main();
  check("no request left the local server", leaks.length === 0, "no request to another host", JSON.stringify(leaks));
  console.log(`\nAll ${checks.length} checks passed.`);
} catch (e) {
  console.error(`\n${e.message}`);
  if (leaks.length > 0) console.error(`Requests to other hosts (aborted): ${JSON.stringify(leaks)}`);
  code = 1;
} finally {
  await cleanup();
}
process.exit(code);
