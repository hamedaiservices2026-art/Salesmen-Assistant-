// End-to-end check: temporary local database, seed, production build, then the rep flow in a browser.
// Usage: pnpm e2e   (builds first; takes a few minutes). The developer's .data directory is never touched.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Playwright is installed globally; require() honours NODE_PATH where ESM import does not.
let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  console.error("Cannot load Playwright. It is not a project dependency: install it globally (npm i -g playwright) and make sure NODE_PATH includes the global node_modules.");
  process.exit(1);
}

const PIN = "482915";
const checks = [];
let server;
let serverExited = false;
let serverError;
let browser;
let dataRoot;

function fail(msg) {
  throw new Error(msg);
}
function check(name, ok, expected, found) {
  if (!ok) fail(`FAIL ${name}\n  expected: ${expected}\n  found:    ${String(found).slice(0, 300)}`);
  checks.push(name);
  console.log(`ok   ${name}`);
}
const has = (name, text, needle) =>
  check(name, text.includes(needle), `text containing "${needle}"`, text.replace(/\s+/g, " "));

/** Whole-token match: the figure is not part of a longer number (118 is not in 1,180 or 118.5). */
function containsToken(text, figure) {
  const esc = figure.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\d,.])${esc}(?!\\d|[,.]\\d)`).test(text);
}
const hasToken = (name, text, figure) =>
  check(name, containsToken(text, figure), `token "${figure}"`, text.replace(/\s+/g, " "));
const hasNoToken = (name, text, figure) =>
  check(name, !containsToken(text, figure), `no token "${figure}"`, `found "${figure}"`);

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
  // A throwaway database directory: the developer's .data is not touched, and nothing else uses this one.
  dataRoot = mkdtempSync(join(tmpdir(), "salesman-e2e-"));
  const env = {
    APP_TODAY: "2026-11-14",
    ALLOW_APP_TODAY: "1",
    ALLOW_LOCAL_DB: "1",
    PGLITE_DIR: join(dataRoot, "pglite"),
    // Private photos on a throwaway local disk (R63).
    ALLOW_LOCAL_FILES: "1",
    FILES_DIR: join(dataRoot, "files"),
  };
  delete process.env.DATABASE_URL;

  console.log("Building...");
  run("pnpm", ["build"]);
  const seedOut = run("pnpm", ["db:seed"], env);
  const invites = [...seedOut.matchAll(/\/invite\/\S+/g)].map((m) => m[0]);
  if (invites.length < 2) fail(`expected two invite paths in seed output, found: ${seedOut}`);
  const [ahmedInvite, otherInvite, samiInvite] = invites;

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  server = spawn("node_modules/.bin/next", ["start", "-p", String(port), "-H", "127.0.0.1"], {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, ...env, NODE_ENV: "production" },
  });
  server.once("error", (e) => {
    // A failed spawn never emits "exit": mark the server gone so cleanup does not wait for it.
    serverError = e;
    serverExited = true;
  });
  server.once("exit", () => {
    serverExited = true;
  });
  await waitForServer(base);

  browser = await chromium.launch();
  const body = (page) => page.locator("body").innerText();
  const submit = async (page) => {
    await Promise.all([page.waitForURL((u) => u.href !== page.url(), { waitUntil: "load" }).catch(() => {}), page.click('button[type="submit"]')]);
    await page.waitForLoadState("load");
  };
  const acceptInvite = async (page, invite) => {
    await page.goto(`${base}${invite}`, { waitUntil: "load" });
    await page.fill('input[name="pin"]', PIN);
    await page.fill('input[name="confirm"]', PIN);
    await submit(page);
  };
  const signIn = async (page, login) => {
    await page.goto(`${base}/signin`, { waitUntil: "load" });
    await page.fill('input[name="login"]', login);
    await page.fill('input[name="pin"]', PIN);
    await submit(page);
  };
  const path = (page) => new URL(page.url()).pathname;

  // Ahmed: invite, PIN, home.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await acceptInvite(page, ahmedInvite);
  await page.waitForURL(/\/app$/, { timeout: 15000 }).catch(() => {});
  check("invite lands on /app", path(page) === "/app", "/app", page.url());
  let text = await body(page);
  has("home shows 1,140", text, "1,140");
  has("home shows 38%", text, "38%");

  // Install guide (plan 4 C1): the one-time card, the iPhone steps, standalone, dismiss, Settings, the manifest.
  has("home shows the install card", text, "حط التطبيق على شاشة الموبايل");
  const iphone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  });
  await iphone.addCookies(await ctx.cookies());
  const ip = await iphone.newPage();
  await ip.goto(`${base}/app`, { waitUntil: "load" });
  await ip.getByTestId("install-card").waitFor({ timeout: 15000 });
  has("on an iPhone the card shows the Safari Share step", await ip.getByTestId("install-card").innerText(), "دوس على زرار المشاركة تحت");
  has("and the Add to Home Screen step", await ip.getByTestId("install-card").innerText(), "إضافة إلى الشاشة الرئيسية");
  const standalone = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148" });
  await standalone.addCookies(await ctx.cookies());
  await standalone.addInitScript(() => Object.defineProperty(Navigator.prototype, "standalone", { get: () => true }));
  const sp = await standalone.newPage();
  await sp.goto(`${base}/app`, { waitUntil: "load" });
  await sp.waitForTimeout(500);
  check("opened from the Home Screen, the card is not shown", (await sp.getByTestId("install-card").count()) === 0, "no card", "card shown");
  await sp.goto(`${base}/app/install`, { waitUntil: "load" });
  await sp.getByTestId("install-installed").waitFor({ timeout: 15000 });
  has("and the install page says it is installed", await body(sp), "التطبيق متنزّل على الموبايل ده");
  await standalone.close();
  await ip.getByRole("button", { name: "اقفل" }).click();
  check("closing the card hides it", (await ip.getByTestId("install-card").count()) === 0, "no card", "card shown");
  await ip.reload({ waitUntil: "load" });
  await ip.waitForTimeout(500);
  check("and it stays closed on this phone", (await ip.getByTestId("install-card").count()) === 0, "no card", "card shown");
  await ip.goto(`${base}/app/settings`, { waitUntil: "load" });
  await ip.locator('a[href="/app/install"]').click();
  await ip.waitForURL(/\/app\/install$/, { timeout: 15000 }).catch(() => {});
  const installText = await body(ip);
  check("Settings has a permanent Install the app item", path(ip) === "/app/install", "/app/install", ip.url());
  has("the install page has the iPhone steps", installText, "آيفون (Safari)");
  has("and the Android steps", installText, "أندرويد (Chrome)");
  await iphone.close();
  const manifestRes = await fetch(`${base}/manifest.webmanifest`);
  const manifest = await manifestRes.json().catch(() => ({}));
  check("the web manifest opens /app standalone", manifestRes.ok && manifest.display === "standalone" && manifest.start_url === "/app", "standalone /app", JSON.stringify(manifest).slice(0, 200));
  check("the manifest has the theme colour and 192/512/maskable icons", manifest.theme_color === "#0B4EA2" && (manifest.icons ?? []).map((i) => `${i.sizes}:${i.purpose}`).join(",") === "192x192:any,512x512:any,512x512:maskable", "3 icons", JSON.stringify(manifest.icons));
  const head = await page.content();
  check("the page links the manifest and the apple-touch-icon", head.includes('rel="manifest"') && head.includes('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"'), "both links", head.slice(0, 300));
  check("the page has the iPhone web-app tags and theme colour", head.includes('name="apple-mobile-web-app-title"') && head.includes('name="theme-color" content="#0B4EA2"'), "tags", head.slice(0, 300));
  for (const icon of ["/icons/apple-touch-icon.png", "/icons/icon-192.png", "/icons/icon-512.png"]) {
    const r = await fetch(`${base}${icon}`);
    check(`${icon} is served as a PNG without a session`, r.ok && r.headers.get("content-type") === "image/png", "200 image/png", `${r.status} ${r.headers.get("content-type")}`);
  }

  // Day close: sales only first (money is optional), food is required.
  await page.goto(`${base}/app/close`, { waitUntil: "load" });
  text = await body(page);
  has("the focus item the admin shows on the close is labelled as focus", text, "فوكس · كولا 330 مل علب");
  check("a focus item the admin did not turn on is not asked", !text.includes("عصير مانجو"), "no mango field", text.replace(/\s+/g, " ").slice(0, 400));
  has("the money section says it is optional", text, "الفلوس (اختياري)");
  await page.fill('input[name="line.bev"]', "130");
  await page.click('button[type="submit"]');
  await page.locator('[role="alert"]', { hasText: "فيه أرقام محتاجة مراجعة" }).first().waitFor({ timeout: 15000 });
  check("a close without food is refused (food is required)", path(page) === "/app/close", "/app/close", page.url());
  check("the food field says to type the number", (await page.locator('input[name="line.food"]').getAttribute("aria-invalid")) === "true", "aria-invalid", await page.locator('input[name="line.food"]').getAttribute("aria-invalid"));
  check("cash sales is not flagged", (await page.locator('input[name="cashSales"]').getAttribute("aria-invalid")) !== "true", "not invalid", "invalid");
  await page.fill('input[name="line.food"]', "8250.50");
  check("the error banner goes once the flagged field is fixed", (await page.locator('[role="alert"]', { hasText: "فيه أرقام محتاجة مراجعة" }).count()) === 0, "no banner", "banner still shown");
  has("with no money the custody panel says the money is not entered", await body(page), "الفلوس ما اتسجّلتش");
  await Promise.all([page.waitForURL(/\/app$/, { timeout: 15000 }).catch(() => {}), page.click('button[type="submit"]')]);
  await page.waitForLoadState("load");
  check("a close with sales only confirms and returns to /app", path(page) === "/app", "/app", `${page.url()} :: ${(await body(page)).replace(/\s+/g, " ")}`);
  text = await body(page);
  has("home shows 1,270 after the close", text, "1,270");
  has("home marks today's close as recorded", text, "قفلة النهارده اتسجّلت");
  await page.goto(`${base}/app/history/2026-11`, { waitUntil: "load" });
  has("the day's history says the money is not entered (a note, not an error)", await body(page), "الفلوس ما اتسجّلتش");

  // The supervisor's today board (plan 4 D1): Sami sees who closed today, against today's need.
  const samiCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sami = await samiCtx.newPage();
  await acceptInvite(sami, samiInvite);
  await sami.goto(`${base}/app/team`, { waitUntil: "load" });
  has("the board counts who closed today", await sami.getByTestId("board-summary").innerText(), "1 من 2 قفلوا النهارده");
  const order = await sami.getByTestId("board-rep").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-rep")}:${e.getAttribute("data-closed")}`));
  check("who has not closed comes first; only his own reps are listed", order.join(",") === "khaled:no,ahmed:yes", "khaled:no,ahmed:yes", order.join(","));
  const ahmedCard = await sami.locator('[data-rep="ahmed"]').innerText();
  has("Ahmed is closed today", ahmedCard, "قفل النهارده");
  hasToken("with today's beverages (130)", ahmedCard, "130");
  has("against what today needed (124)", ahmedCard, "المطلوب النهارده 124");
  has("and the month against the pace", ahmedCard, "الشهر 1,270 من 3,000");
  has("a day closed with sales only is a neutral note", ahmedCard, "يوم واحد اتقفل بالمبيعات بس");
  const khaledCard = await sami.locator('[data-rep="khaled"]').innerText();
  has("Khaled has not closed yet", khaledCard, "لسه ما قفلش");
  has("with his last close", khaledCard, "آخر قفلة: 12 نوفمبر");
  await sami.locator('[data-rep="ahmed"] a[href="/app/statement?rep=ahmed"]').click();
  await sami.waitForURL(/\/app\/statement\?rep=ahmed/, { timeout: 15000 }).catch(() => {});
  has("tapping a rep opens his monthly statement", await body(sami), "أحمد · نوفمبر 2026");
  check("which is read only (no form to change it)", (await sami.locator("main form input[name^='line.']").count()) === 0, "no inputs", "inputs");
  await samiCtx.close();

  // The money, added later to the same day.
  await page.goto(`${base}/app/close`, { waitUntil: "load" });
  check("the money fields of a sales-only close stay blank", (await page.locator('input[name="cashSales"]').inputValue()) === "", "blank", await page.locator('input[name="cashSales"]').inputValue());
  await page.fill('input[name="line.coll"]', "19000");
  await page.fill('input[name="cashSales"]', "14800");
  await Promise.all([page.waitForURL(/\/app$/, { timeout: 15000 }).catch(() => {}), page.click('button[type="submit"]')]);
  await page.waitForLoadState("load");
  check("adding the money later confirms again", path(page) === "/app", "/app", page.url());
  await page.goto(`${base}/app/history/2026-11`, { waitUntil: "load" });
  check("the history no longer says the money is missing", !(await body(page)).includes("الفلوس ما اتسجّلتش"), "no note", "note still shown");

  // Commission.
  await page.goto(`${base}/app/commission`, { waitUntil: "load" });
  const headline = (await page.locator("header h2 + span bdi").first().innerText()).trim();
  check("commission headline is a number", /^\d[\d,]*(\.\d+)?$/.test(headline), "digits, optional commas and decimals", headline);
  const breakdown = page.locator('section[aria-label="كشف العمولة"] > ul > li');
  const rows = await breakdown.count();
  check("commission breakdown has the four scheme rows", rows === 4, "4 rows", rows);
  has("commission breakdown names the food component", (await breakdown.allInnerTexts()).join(" "), "قيمة الأغذية");

  // History.
  await page.goto(`${base}/app/history/2026-11`, { waitUntil: "load" });
  const days = await page.locator('main ul[aria-label] > li > h2').allInnerTexts();
  check("history has the 14 Nov row", days.some((d) => /\s14$/.test(d.trim())), "a day row ending in 14", JSON.stringify(days));

  // Monthly statement: reached from the history month, the engine's commission, sales by line, the days.
  await page.locator('header a[href="/app/statement?ym=2026-11"]').click();
  await page.waitForURL(/\/app\/statement\?ym=2026-11/, { timeout: 15000 }).catch(() => {});
  check("the history month links to its statement", path(page) === "/app/statement", "/app/statement", page.url());
  const stText = await body(page);
  has("the statement is titled", stText, "كشف الشهر");
  hasToken("the statement shows the month's beverages (1,270 cases)", stText, "1,270");
  hasToken("the statement shows the food sales (91,050.50)", stText, "91,050.50");
  has("the statement says the figures are so far", stText, "الأرقام لحد النهارده");
  const stTotal = (await page.locator('[data-testid="statement-total"] bdi').innerText()).trim();
  await page.goto(`${base}/app/commission`, { waitUntil: "load" });
  const earned = (await page.locator("header dl dd bdi").first().innerText()).trim();
  check("the statement's commission equals the commission screen's earned so far", stTotal === earned, earned, stTotal);
  await page.goto(`${base}/app/statement?ym=2026-11`, { waitUntil: "load" });
  check("the statement's commission lists the four scheme items", (await page.locator('[data-testid="statement-commission"] > li').count()) === 5, "4 items + total", await page.locator('[data-testid="statement-commission"] > li').count());
  check("the daily table runs to today (14 rows)", (await page.locator('[data-testid="statement-daily"] tbody tr').count()) === 14, "14", await page.locator('[data-testid="statement-daily"] tbody tr').count());
  check("closed days: 12", (await page.locator('[data-testid="statement-daysClosed"]').innerText()).trim() === "12", "12", await page.locator('[data-testid="statement-daysClosed"]').innerText());
  check("the print button is there", (await page.locator("button", { hasText: "اطبع أو احفظ PDF" }).count()) === 1, "1 button", "none");
  check("a rep never gets the rep picker", (await page.locator('select[name="rep"]').count()) === 0, "no rep select", "a rep select");
  await page.emulateMedia({ media: "print" });
  check("on paper the bottom navigation and the picker are hidden", !(await page.locator("nav").first().isVisible()) && !(await page.locator('select[name="ym"]').isVisible()), "hidden", "visible");
  await page.emulateMedia({ media: "screen" });
  const foreignRep = await page.goto(`${base}/app/statement?rep=omar&ym=2026-11`, { waitUntil: "load" });
  check("a rep asking for another rep's statement gets 404", foreignRep?.status() === 404, "404", foreignRep?.status());
  hasNoToken("and sees none of that rep's figures", await body(page), "770");

  // Language: English, then back to Arabic.
  await page.goto(`${base}/app/settings`, { waitUntil: "load" });
  await Promise.all([page.waitForLoadState("load"), page.click('button[name="locale"][value="en"]')]);
  await page.waitForTimeout(500);
  await page.goto(`${base}/app`, { waitUntil: "load" });
  has("English home reads Beverages", await body(page), "Beverages");
  await page.goto(`${base}/app/settings`, { waitUntil: "load" });
  await Promise.all([page.waitForLoadState("load"), page.click('button[name="locale"][value="ar"]')]);
  await page.waitForTimeout(500);
  await page.goto(`${base}/app`, { waitUntil: "load" });
  has("Arabic home reads مشروبات", await body(page), "مشروبات");

  // Sign out and back in.
  await page.goto(`${base}/app/settings`, { waitUntil: "load" });
  await page.locator("form button", { hasText: "تسجيل الخروج" }).click();
  await page.waitForURL(/\/signin/, { timeout: 15000 }).catch(() => {});
  check("sign out lands on /signin", path(page) === "/signin", "/signin", page.url());
  await signIn(page, "ahmed");
  await page.waitForURL(/\/app$/, { timeout: 15000 }).catch(() => {});
  check("sign in again lands on /app", path(page) === "/app", "/app", page.url());

  // The other company's rep must not see Ahmed's figures, and the check must be able to fail.
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page2 = await ctx2.newPage();
  await acceptInvite(page2, otherInvite);
  await signIn(page2, "other-rep");
  await page2.waitForURL(/\/app$/, { timeout: 15000 }).catch(() => {});
  check("other rep signed in", path(page2) === "/app", "/app", page2.url());

  // What a person sees on the page: the text plus what sits in the input fields.
  const visible = async (pg) => {
    const main = await pg.locator("main").innerText();
    const values = await pg.$$eval("input", (els) => els.map((e) => e.value));
    return `${main}\n${values.join("\n")}`;
  };
  const open = async (pg, p) => {
    const res = await pg.goto(`${base}${p}`, { waitUntil: "load" });
    const url = new URL(pg.url());
    return { status: res?.status(), landed: url.pathname + url.search, text: await visible(pg) };
  };
  const pages = [
    // path, a figure Ahmed's own session shows there, the other rep's own marker
    { p: "/app/close?date=2026-11-12", control: ["106"], marker: "مبيعات" },
    { p: "/app/history/2026-11", control: ["118", "8,100"], marker: "مبيعات" },
    { p: "/app/statement?ym=2026-11", control: ["1,270", "118"], marker: "مبيعات" },
  ];
  const ahmedFigures = ["118", "8,100", "1,140", "1,270", "106"];
  for (const { p, control, marker } of pages) {
    // Positive control: Ahmed's own session does show his figures on the same URL.
    const own = await open(page, p);
    check(`Ahmed gets ${p} (200, no redirect)`, own.status === 200 && own.landed === p, `200 at ${p}`, `${own.status} ${own.landed}`);
    for (const f of control) hasToken(`Ahmed's own ${p} shows ${f} (control)`, own.text, f);
    // The other rep: the page rendered for them, then Ahmed's figures are absent.
    const other = await open(page2, p);
    check(`other rep gets ${p} (200, no redirect)`, other.status === 200 && other.landed === p, `200 at ${p}`, `${other.status} ${other.landed}`);
    has(`other rep's ${p} shows their own line`, other.text, marker);
    for (const f of ahmedFigures) hasNoToken(`${p} hides ${f} from the other company`, other.text, f);
  }
  const crossCompany = await page2.goto(`${base}/app/statement?rep=ahmed&ym=2026-11`, { waitUntil: "load" });
  check("the other company's rep asking for Ahmed's statement gets 404", crossCompany?.status() === 404, "404", crossCompany?.status());
  for (const f of ahmedFigures) hasNoToken(`Ahmed's statement hides ${f} from the other company`, await page2.locator("body").innerText(), f);

  // Private photos under `next start`: sharp loads in the production build, a JPEG goes up through
  // POST /app/files and comes back from GET /files/<id> with the photo headers; nobody else gets it.
  const sharp = createRequire(import.meta.url)("sharp");
  const jpeg = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 120, g: 120, b: 120 } } }).jpeg().toBuffer();
  // The requests run inside the page, as the app's own script would send them: the session cookie
  // is Secure, which the browser sends to 127.0.0.1 and Playwright's API client does not.
  const inPage = (pg, req) =>
    pg.evaluate(async ({ url, method, headers, form }) => {
      let body;
      if (form) {
        body = new FormData();
        for (const [k, v] of Object.entries(form.fields)) body.set(k, v);
        const bin = Uint8Array.from(atob(form.file), (c) => c.charCodeAt(0));
        body.set("file", new File([bin], "return.jpg", { type: "image/jpeg" }));
      }
      const res = await fetch(url, { method, headers, body, credentials: "same-origin" });
      const bytes = new Uint8Array(await res.arrayBuffer());
      const text = new TextDecoder().decode(bytes);
      return { status: res.status, headers: [...res.headers.entries()], head: [...bytes.subarray(0, 3)], length: bytes.length, text };
    }, req);
  const postPhoto = (pg, kind, headers = { "x-requested-with": "photo" }) =>
    inPage(pg, { url: `${base}/app/files`, method: "POST", headers, form: { fields: { kind, date: "2026-11-14" }, file: jpeg.toString("base64") } });
  const up = await postPhoto(page, "return");
  let upBody = null;
  try {
    upBody = JSON.parse(up.text);
  } catch {}
  check("POST /app/files stores a return photo (200)", up.status === 200 && /^[0-9a-f]{32}$/.test(upBody?.id ?? ""), "200 with an id", `${up.status} ${up.text}`);
  check("the stored photo is 800x600", upBody?.width === 800 && upBody?.height === 600, "800x600", `${upBody?.width}x${upBody?.height}`);
  const report = await postPhoto(page, "report");
  check("POST /app/files refuses kind=report (400)", report.status === 400, "400", `${report.status} ${report.text}`);
  const noHeader = await postPhoto(page, "return", {});
  check("POST /app/files without the custom header is refused (403)", noHeader.status === 403, "403", `${noHeader.status} ${noHeader.text}`);

  const photoUrl = `${base}/files/${upBody?.id}`;
  const got = await inPage(page, { url: photoUrl, method: "GET" });
  check("GET /files/<id> serves Ahmed's photo (200)", got.status === 200, "200", got.status);
  check("the served bytes are a JPEG", got.head.join(",") === "255,216,255", "FF D8 FF", got.head.join(","));
  // A header sent twice would read here as "a, b": equality proves one consistent value (R50).
  const expectOne = (name, value) => {
    const values = got.headers.filter(([k]) => k === name).map(([, v]) => v);
    check(`photo header ${name} is exactly "${value}"`, values.length === 1 && values[0] === value, value, JSON.stringify(values));
  };
  expectOne("content-type", "image/jpeg");
  expectOne("content-security-policy", "default-src 'none'; frame-ancestors 'none'; sandbox");
  expectOne("referrer-policy", "no-referrer");
  expectOne("cache-control", "private, no-store");
  expectOne("x-content-type-options", "nosniff");
  expectOne("cross-origin-resource-policy", "same-origin");
  expectOne("content-disposition", 'inline; filename="photo.jpg"');

  const foreign = await inPage(page2, { url: photoUrl, method: "GET" });
  check("the other company's rep gets an empty 404 for the photo", foreign.status === 404 && foreign.length === 0, "404, empty", `${foreign.status} ${foreign.length}`);
  const anon = await fetch(photoUrl);
  check("no session gets an empty 404 for the photo", anon.status === 404 && (await anon.arrayBuffer()).byteLength === 0, "404, empty", anon.status);
  const malformed = await inPage(page, { url: `${base}/files/not-an-id`, method: "GET" });
  check("a malformed photo id is an empty 404", malformed.status === 404 && malformed.length === 0, "404, empty", malformed.status);
  // The route sets no policy on a 404, so these values come from next.config.ts's /files rule (R50).
  const policy = (r, name) => r.headers.filter(([k]) => k === name).map(([, v]) => v);
  check("next.config gives /files the strict CSP", JSON.stringify(policy(malformed, "content-security-policy")) === JSON.stringify(["default-src 'none'; frame-ancestors 'none'; sandbox"]), "[\"default-src 'none'; frame-ancestors 'none'; sandbox\"]", JSON.stringify(policy(malformed, "content-security-policy")));
  check("next.config gives /files no-referrer", JSON.stringify(policy(malformed, "referrer-policy")) === JSON.stringify(["no-referrer"]), '["no-referrer"]', JSON.stringify(policy(malformed, "referrer-policy")));

  // Offline close (plan 4 C2): queued on the phone with no signal, sent once when it returns.
  await page.goto(`${base}/app/close`, { waitUntil: "load" });
  // The service worker takes control (it caches only the offline page and static files).
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload({ waitUntil: "load" });
  check("the service worker controls the app", await page.evaluate(() => navigator.serviceWorker.controller !== null), "a controller", "none");
  const cached = await page.evaluate(async () => {
    const out = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) out.push(new URL(r.url).pathname);
    return { names: await caches.keys(), paths: out };
  });
  check("its cache is versioned by build", cached.names.length === 1 && /^sa-shell-/.test(cached.names[0]), "one sa-shell-<build> cache", JSON.stringify(cached.names));
  check("it caches the offline page and static files only (no signed-in page, no photo)", cached.paths.includes("/offline") && cached.paths.every((p) => p === "/offline" || p.startsWith("/_next/static/") || p.startsWith("/icons/")), "/offline + static", JSON.stringify(cached.paths).slice(0, 300));
  await ctx.setOffline(true);
  await page.fill('input[name="line.bev"]', "135");
  await page.click('button[type="submit"]');
  await page.getByTestId("close-queued").waitFor({ timeout: 15000 });
  has("with no signal the close is kept on the phone", await page.getByTestId("close-queued").innerText(), "اتسجلت على الموبايل ده");
  await page.getByTestId("offline-waiting").waitFor({ timeout: 15000 });
  has("the banner says one close waits to be sent", await page.getByTestId("offline-waiting").innerText(), "مستني يتبعت (1)");
  // Opening the app with no signal shows the offline page from the service worker.
  await page.goto(`${base}/app`, { waitUntil: "load" });
  await page.getByTestId("offline-waiting").waitFor({ timeout: 15000 }).catch(() => {});
  const offText = await body(page);
  has("with no signal /app opens the offline page", offText, "قفلة من غير شبكة");
  has("which still shows the waiting close", offText, "مستني يتبعت (1)");
  hasNoToken("and none of the rep's figures from the server", offText, "1,270");
  await page.fill('input[name="line.bev"]', "5");
  await page.fill('input[name="line.food"]', "1");
  await page.locator('form button[type="submit"]').click();
  await page.getByTestId("offline-saved").waitFor({ timeout: 15000 });
  has("the offline page keeps a close too", await page.getByTestId("offline-waiting").innerText(), "مستني يتبعت (2)");
  const queuedItems = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.open("sa-offline", 1);
        req.onsuccess = () => {
          const all = req.result.transaction("queue").objectStore("queue").getAll();
          all.onsuccess = () => resolve(all.result);
        };
      }),
  );
  const first = queuedItems.find((i) => i.date === "2026-11-14");
  check("the phone keeps only the typed fields, the day and the version seen", first && first.kind === "manual" && first.fields.some(([k, v]) => k === "line.bev" && v === "135") && typeof first.base === "string" && !first.fields.some(([k]) => k === "draftId"), "manual item", JSON.stringify(first).slice(0, 300));
  await ctx.setOffline(false);
  await page.goto(`${base}/app`, { waitUntil: "load" });
  await page.getByTestId("offline-attention").waitFor({ timeout: 20000 });
  await page.getByTestId("offline-sent").waitFor({ timeout: 20000 });
  // The banner refreshes the page's figures once something was sent.
  await page.waitForFunction(() => document.body.innerText.includes("1,275"), null, { timeout: 15000 }).catch(() => {});
  text = await body(page);
  has("back online, home shows the queued figure (1,275)", text, "1,275");
  has("a close dated by the phone's clock is checked on the server and comes back for the rep", await page.getByTestId("offline-attention").innerText(), "التاريخ ده ما ينفعش يتقفل");
  check("nothing waits any more", (await page.getByTestId("offline-waiting").count()) === 0, "no waiting line", await page.getByTestId("offline-waiting").count());
  const again = await page.evaluate(async (item) => {
    const res = await fetch("/app/close/sync", { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "close-queue" }, body: JSON.stringify({ key: item.id, userKey: item.userKey, base: item.base, fields: item.fields }) });
    return { status: res.status, body: await res.json() };
  }, first);
  check("the same close sent again is recognised and not applied twice", again.status === 200 && again.body.result === "duplicate", "duplicate", JSON.stringify(again));
  await page.locator('[data-testid="offline-attention"] button').click();
  await page.waitForTimeout(300);
  check("the rep can drop the refused copy", (await page.getByTestId("offline-attention").count()) === 0, "gone", "still shown");

  // A day changed elsewhere after the phone saw it: the server's close wins, the rep checks his copy.
  await page.goto(`${base}/app/close?date=2026-11-12`, { waitUntil: "load" });
  await ctx.setOffline(true);
  await page.fill('input[name="line.bev"]', "107");
  await page.click('button[type="submit"]');
  await page.getByTestId("close-queued").waitFor({ timeout: 15000 });
  const elsewhere = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await elsewhere.addCookies(await ctx.cookies());
  const ep = await elsewhere.newPage();
  await ep.goto(`${base}/app/close?date=2026-11-12`, { waitUntil: "load" });
  await ep.fill('input[name="line.bev"]', "108");
  await Promise.all([ep.waitForURL(/\/app$/, { timeout: 15000 }).catch(() => {}), ep.click('button[type="submit"]')]);
  await elsewhere.close();
  await ctx.setOffline(false);
  await page.goto(`${base}/app`, { waitUntil: "load" });
  await page.getByTestId("offline-attention").waitFor({ timeout: 20000 });
  has("the stale copy needs the rep's check", await page.getByTestId("offline-attention").innerText(), "اليوم اتعدّل بعدها");
  await page.goto(`${base}/app/history/2026-11`, { waitUntil: "load" });
  hasToken("the server kept the newer figure (108)", await body(page), "108");
  await page.goto(`${base}/app`, { waitUntil: "load" });
  await page.locator('[data-testid="offline-attention"] a').click();
  await page.getByTestId("close-from-queue").waitFor({ timeout: 15000 });
  check("opening it fills the form with the phone's figure", (await page.locator('input[name="line.bev"]').inputValue()) === "107", "107", await page.locator('input[name="line.bev"]').inputValue());
  await Promise.all([page.waitForURL(/\/app$/, { timeout: 15000 }).catch(() => {}), page.click('button[type="submit"]')]);
  await page.waitForLoadState("load");
  await page.waitForTimeout(300);
  check("confirming it saves and clears it from the phone", path(page) === "/app" && (await page.getByTestId("offline-banner").count()) === 0, "/app without the banner", page.url());
  await page.goto(`${base}/app/history/2026-11`, { waitUntil: "load" });
  hasToken("the rep's checked figure is saved (107)", await body(page), "107");
  // Web push is invisible without its keys, and the daily job refuses everyone without CRON_SECRET.
  await page.goto(`${base}/app/settings`, { waitUntil: "load" });
  check("without the push keys Settings shows no Notifications", (await page.getByTestId("notifications-card").count()) === 0, "no card", "card shown");
  const cronRes = await fetch(`${base}/api/cron/daily`, { headers: { authorization: "Bearer anything-at-all-123456" } });
  check("the daily job refuses every request when CRON_SECRET is not set (401)", cronRes.status === 401, 401, cronRes.status);

  // Signing out clears the phone's offline storage.
  await page.goto(`${base}/app/close`, { waitUntil: "load" });
  await ctx.setOffline(true);
  await page.fill('input[name="line.bev"]', "136");
  await page.click('button[type="submit"]');
  await page.getByTestId("close-queued").waitFor({ timeout: 15000 });
  // Signed out with signal: the database (queue, session note, form layout) goes with the session.
  await ctx.setOffline(false);
  await page.goto(`${base}/app/settings`, { waitUntil: "load" });
  await page.locator("form button", { hasText: "تسجيل الخروج" }).click();
  await page.waitForURL(/\/signin/, { timeout: 15000 }).catch(() => {});
  // The deletion finishes once the last open connection closes: give it a moment.
  await page.waitForFunction(() => indexedDB.databases().then((dbs) => !dbs.some((d) => d.name === "sa-offline")), null, { timeout: 10000 }).catch(() => {});
  const left = await page.evaluate(() => indexedDB.databases().then((dbs) => dbs.map((d) => d.name)));
  check("signing out deletes the offline database", !left.includes("sa-offline"), "no sa-offline", JSON.stringify(left));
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
  console.log(`\nAll ${checks.length} checks passed.`);
} catch (e) {
  console.error(`\n${e.message}`);
  code = 1;
} finally {
  await cleanup();
}
process.exit(code);
