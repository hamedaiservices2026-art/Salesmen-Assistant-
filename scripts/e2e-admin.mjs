// End-to-end check of the owner's path: temporary local database, demo seed, production build, then
// owner -> company -> admin -> rep -> lines -> targets -> published scheme -> the rep's commission screen.
// Usage: pnpm e2e:admin   (builds first; takes a few minutes). The developer's .data directory is never touched.
// The tier amounts typed here (111 and 222 SAR) are synthetic test values, not pilot figures.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import ExcelJS from "exceljs";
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

// Interface copy comes from the Arabic catalogue, so a reworded button does not break this script.
const catalogue = JSON.parse(readFileSync(new URL("../src/i18n/messages/ar.json", import.meta.url), "utf8"));
const copy = (key) => {
  const v = key.split(".").reduce((a, k) => a?.[k], catalogue);
  if (typeof v !== "string") throw new Error(`Missing catalogue key ${key}`);
  return v;
};

const OWNER = { email: "owner@platform.test", password: "demo-owner-2026" };
const ADMIN = { email: "pilot-admin@example.test", password: "pilot-admin-pass-2026" };
// Local-only sample credentials of the demo seed (see src/db/seed.ts); never a real database.
const DEMO_ADMIN = { email: "admin@demo.test", password: "demo-admin-2026" };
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
const step = (title) => console.log(`\n== ${title}`);
const squash = (text) => text.replace(/\s+/g, " ");
const has = (name, text, needle) => check(name, text.includes(needle), `text containing "${needle}"`, squash(text));

/** Whole-token match: the figure is not part of a longer number (111 is not in 1,110 or 111.5). */
function containsToken(text, figure) {
  const esc = figure.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\d,.])${esc}(?!\\d|[,.]\\d)`).test(text);
}
const hasToken = (name, text, figure) => check(name, containsToken(text, figure), `token "${figure}"`, squash(text));
const hasNoToken = (name, text, figure) => check(name, !containsToken(text, figure), `no token "${figure}"`, `found "${figure}"`);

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

// A test-only setup token (synthetic, long enough to switch the feature on).
const SETUP_TOKEN = "e2e-setup-token-0123456789abcdefghijklmnop";
const SETUP_OWNER = { email: "setup-owner@example.test", name: "Setup Owner", password: "setup-owner-pass-2026" };
/** Server output captured during the setup phase, to prove the token and the invite are never logged. */
let serverLog = "";

/** Starts `next start` on a free port with `extraEnv`; its output is echoed and kept in serverLog. */
async function startServer(extraEnv) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  serverExited = false;
  serverError = undefined;
  server = spawn("node_modules/.bin/next", ["start", "-p", String(port), "-H", "127.0.0.1"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv, NODE_ENV: "production" },
  });
  server.stdout.on("data", (d) => {
    serverLog += d;
    process.stdout.write(d);
  });
  server.stderr.on("data", (d) => {
    serverLog += d;
    process.stderr.write(d);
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
  return base;
}

async function stopServer() {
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
  server = undefined;
}

/**
 * /setup on an empty database: headers, the generic refusal with its delay, a cross-origin replay
 * of the action refused by Next, the owner created once, his invite sets a password, he signs in,
 * and /setup is a 404 from then on.
 */
async function setupPhase(env) {
  step("One-time owner setup (/setup)");
  const base = await startServer({ ...env, PGLITE_DIR: join(dataRoot, "pglite-setup"), SETUP_TOKEN });
  const unknown = await fetch(`${base}/no-such-page-e2e`);
  const first = await fetch(`${base}/setup`);
  check("/setup opens on an empty database with SETUP_TOKEN set", first.status === 200, 200, first.status);
  const hdr = (name) => first.headers.get(name) ?? "";
  check("/setup sends Cache-Control no-store", hdr("cache-control").includes("no-store"), "no-store", hdr("cache-control"));
  const firstHtml = await first.text();
  check("/setup asks not to be indexed (robots meta)", /<meta name="robots" content="noindex, nofollow"\/?>/.test(firstHtml), "noindex, nofollow", "missing");

  const browser2 = browser ?? (browser = await chromium.launch());
  const page = await (await browser2.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await page.goto(`${base}/setup`, { waitUntil: "load" });
  let actionRequest;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) actionRequest = r;
  });
  const WRONG = "wrong-setup-token-e2e-0000000000000000000";
  await page.fill('input[name="token"]', WRONG);
  await page.fill('input[name="email"]', SETUP_OWNER.email);
  await page.fill('input[name="name"]', SETUP_OWNER.name);
  const started = Date.now();
  await page.locator('form:has(input[name="token"]) button[type="submit"]').click();
  const alert = page.locator('p[role="alert"]');
  await alert.filter({ hasText: copy("setup.errors.refused") }).waitFor({ timeout: 20000 });
  const waited = Date.now() - started;
  const alertText = (await alert.innerText()).trim();
  check("a wrong token shows only the generic refusal", alertText === copy("setup.errors.refused"), copy("setup.errors.refused"), alertText);
  check("a wrong token is answered after the artificial delay", waited >= 900, ">= 900 ms", `${waited} ms`);
  if (!actionRequest) fail("the setup form did not post a server action");

  // Replay the captured action with the RIGHT token from another origin: Next must refuse it.
  const replayHeaders = { ...actionRequest.headers() };
  for (const k of ["host", "content-length", "origin", "referer", "cookie"]) delete replayHeaders[k];
  const replayBody = actionRequest.postDataBuffer().toString("utf8").replace(WRONG, SETUP_TOKEN);
  const cross = await fetch(`${base}/setup`, {
    method: "POST",
    headers: { ...replayHeaders, origin: "https://evil.example" },
    body: replayBody,
  });
  check("a cross-origin call of the action is refused", cross.status >= 400 && cross.status !== 404, "an error status (Next's Origin check)", cross.status);
  const still = await fetch(`${base}/setup`);
  check("the refused cross-origin call created no owner", still.status === 200, 200, still.status);

  // The real form, same origin, right token.
  await page.fill('input[name="token"]', SETUP_TOKEN);
  await page.fill('input[name="email"]', SETUP_OWNER.email);
  await page.fill('input[name="name"]', SETUP_OWNER.name);
  await page.locator('form:has(input[name="token"]) button[type="submit"]').click();
  const link = page.locator("output");
  await link.first().waitFor({ timeout: 20000 });
  const found = /\/admin\/invite\/\S+/.exec(await link.first().innerText());
  if (!found) fail(`no invite link on the setup page: ${squash(await page.locator("body").innerText())}`);
  const ownerInvite = found[0];
  const okResponse = await actionRequest.response();
  const okCache = (okResponse && (await okResponse.allHeaders())["cache-control"]) ?? "";
  check("the action's response is Cache-Control no-store", okCache.includes("no-store"), "no-store", okCache);
  check("setup shows the owner's /admin/invite link once", ownerInvite.startsWith("/admin/invite/"), "/admin/invite/<token>", ownerInvite);
  has("setup tells the owner to delete SETUP_TOKEN", await page.locator("body").innerText(), "SETUP_TOKEN");

  const after = await fetch(`${base}/setup`);
  check("/setup is 404 once the owner exists", after.status === 404, 404, after.status);
  check("the /setup 404 has the status of an unknown route", after.status === unknown.status, unknown.status, after.status);
  // Same headers as an unknown route's 404 (Date and Next's preload Link aside): nothing in the
  // headers says the setup feature is configured.
  const comparable = (res) =>
    JSON.stringify([...res.headers].filter(([k]) => !["date", "link", "content-length", "transfer-encoding"].includes(k)).sort());
  check("the /setup 404 has the headers of an unknown route's 404", comparable(after) === comparable(unknown), comparable(unknown), comparable(after));
  const again = await fetch(`${base}/setup`, {
    method: "POST",
    headers: { ...replayHeaders, origin: base },
    body: replayBody,
  });
  check("the action answers 404 once the owner exists", again.status === 404, 404, again.status);

  // The invite sets a password and signs him in; then the normal sign-in works.
  const owner = await (await browser2.newContext()).newPage();
  await owner.goto(`${base}${ownerInvite}`, { waitUntil: "load" });
  await owner.fill('input[name="password"]', SETUP_OWNER.password);
  await owner.fill('input[name="confirm"]', SETUP_OWNER.password);
  await Promise.all([
    owner.waitForURL((u) => !u.pathname.includes("/invite/"), { timeout: 20000 }),
    owner.locator('form:has(input[name="confirm"]) button[type="submit"]').click(),
  ]);
  const ownerPath = new URL(owner.url()).pathname;
  check("the setup owner's invite signs him in", ownerPath.startsWith("/admin") && !ownerPath.startsWith("/admin/signin"), "/admin...", owner.url());
  const fresh = await (await browser2.newContext()).newPage();
  await fresh.goto(`${base}/admin/signin`, { waitUntil: "load" });
  await fresh.fill('input[name="email"]', SETUP_OWNER.email);
  await fresh.fill('input[name="password"]', SETUP_OWNER.password);
  await Promise.all([
    fresh.waitForURL(/\/admin\/companies$/, { timeout: 20000 }),
    fresh.locator('form:has(input[name="email"]) button[type="submit"]').click(),
  ]);
  check("the setup owner signs in at /admin/signin", new URL(fresh.url()).pathname === "/admin/companies", "/admin/companies", fresh.url());

  const inviteToken = ownerInvite.split("/").pop();
  check("the server never logged the setup token", !serverLog.includes(SETUP_TOKEN), "absent", "found in server output");
  check("the server never logged the owner's invite token", !serverLog.includes(inviteToken), "absent", "found in server output");
  await stopServer();
}

async function main() {
  dataRoot = mkdtempSync(join(tmpdir(), "salesman-e2e-admin-"));
  const env = {
    APP_TODAY: "2026-11-14",
    ALLOW_APP_TODAY: "1",
    ALLOW_LOCAL_DB: "1",
    PGLITE_DIR: join(dataRoot, "pglite"),
  };
  delete process.env.DATABASE_URL;

  console.log("Building...");
  run("pnpm", ["build"]);
  const seedOut = run("pnpm", ["db:seed"], env);

  // The one-time owner setup runs first, on its own empty database, then the seeded run starts.
  await setupPhase(env);

  // SETUP_TOKEN stays set on the seeded server: the demo has an owner, so /setup must 404.
  const base = await startServer({ ...env, SETUP_TOKEN });
  const setupAfterSeed = await fetch(`${base}/setup`);
  check("/setup is 404 on a database that has an owner, even with SETUP_TOKEN set", setupAfterSeed.status === 404, 404, setupAfterSeed.status);

  browser ??= await chromium.launch();
  const newPage = async (viewport = { width: 1440, height: 1000 }) => (await browser.newContext({ viewport })).newPage();
  const body = (page) => page.locator("body").innerText();
  const path = (page) => new URL(page.url()).pathname;
  const goto = (page, p) => page.goto(`${base}${p}`, { waitUntil: "load" });
  /** Submits the form that holds `inside` and waits for the page to move on (a redirect). */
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

  step("Owner creates the company");
  // 1. The owner signs in and creates the company.
  const owner = await newPage();
  await goto(owner, "/admin/signin");
  await owner.fill('input[name="email"]', OWNER.email);
  await owner.fill('input[name="password"]', OWNER.password);
  await submitToUrl(owner, 'input[name="email"]', /\/admin\/companies$/);
  check("owner lands on /admin/companies", path(owner) === "/admin/companies", "/admin/companies", owner.url());
  await owner.fill('input[name="name"]', "Pilot Test Co.");
  await owner.fill('input[name="adminName"]', "Pilot Admin");
  await owner.fill('input[name="adminEmail"]', ADMIN.email);
  await owner.locator('form:has(input[name="adminEmail"]) button[type="submit"]').click();
  const adminInvite = await inviteIn(owner);
  check("the admin invite is an /admin/invite link", adminInvite.startsWith("/admin/invite/"), "/admin/invite/<token>", adminInvite);
  has("the new company is listed", await body(owner), "Pilot Test Co.");

  step("Admin accepts the invite");
  // 2. The admin opens the invite and sets a password; this signs him in.
  const admin = await newPage();
  await goto(admin, adminInvite);
  await admin.fill('input[name="password"]', ADMIN.password);
  await admin.fill('input[name="confirm"]', ADMIN.password);
  await submitToUrl(admin, 'input[name="confirm"]', (u) => !u.pathname.includes("/invite/"));
  check("the admin is signed in under /admin", path(admin).startsWith("/admin"), "/admin...", admin.url());

  step("Admin creates a rep");
  // 3. The admin creates the rep.
  await goto(admin, "/admin/users");
  await admin.fill('input[name="name"]', "Pilot Rep");
  await admin.fill('input[name="login"]', "pilot.rep");
  await admin.locator('form:has(input[name="login"]) button[type="submit"]').click();
  const repInvite = await inviteIn(admin);
  check("the rep invite is an /invite link", /^\/invite\//.test(repInvite), "/invite/<token>", repInvite);
  has("the rep is listed", await body(admin), "pilot.rep");

  step("Admin adds two lines");
  // 4. Two lines: cans in cases, food in value.
  await goto(admin, "/admin/lines");
  const addLine = async (nameAr, code, unit) => {
    const form = admin.locator('form:has(input[name="code"])').first();
    await form.locator('input[name="nameAr"]').fill(nameAr);
    await form.locator('input[name="code"]').fill(code);
    if (unit) await form.locator('select[name="unit"]').selectOption(unit);
    await form.locator('button[type="submit"]').click();
    await admin.locator('[role="status"]', { hasText: copy("admin.lines.saved") }).first().waitFor({ timeout: 20000 });
  };
  await addLine("علب اختبار", "cans", "cases");
  await addLine("أغذية اختبار", "food", "value");
  await goto(admin, "/admin/lines");
  const lineText = await body(admin);
  has("the cans line is listed", lineText, "علب اختبار");
  has("the food line is listed", lineText, "أغذية اختبار");

  step("Admin sets November targets");
  // 5. November targets for the rep.
  await goto(admin, "/admin/targets?ym=2026-11");
  await admin.locator('input[name^="c:"][name$="-cans"]').fill("1000");
  await admin.locator('input[name^="c:"][name$="-food"]').fill("50000");
  await admin.locator('form:has(input[name="ym"]) button[type="submit"]').click();
  await admin.locator('[role="status"]', { hasText: /\d|واحد|تارجتين/ }).first().waitFor({ timeout: 20000 });
  await goto(admin, "/admin/targets?ym=2026-11");
  const cans = await admin.locator('input[name^="c:"][name$="-cans"]').inputValue();
  const food = await admin.locator('input[name^="c:"][name$="-food"]').inputValue();
  check("the cans target was stored", /^1,?000$/.test(cans), "1000", cans);
  check("the food target was stored", /^50,?000/.test(food), "50000", food);

  step("Admin publishes the scheme");
  // 6. The scheme editor: one "line tiers" card on cans, then publish.
  await goto(admin, "/admin/schemes?ym=2026-11");
  await admin.getByRole("button", { name: copy("admin.schemes.add.button") }).click();
  await admin.locator("#preset-menu").getByRole("button", { name: copy("admin.schemes.presets.tiers.name"), exact: false }).first().click();
  const card = admin.locator('section[id^="card-"]').first();
  await card.locator('input[id$="-label-ar"]').fill("شرائح علب اختبار");
  await card.locator('select[id$="-line"]').selectOption({ label: "علب اختبار" });
  await card.locator('input[id$="-tier-0-from"]').fill("90");
  await card.locator('input[id$="-tier-0-pay"]').fill("111");
  await card.getByRole("button", { name: copy("admin.schemes.card.tiers.add") }).click();
  await card.locator('input[id$="-tier-1-from"]').fill("100");
  await card.locator('input[id$="-tier-1-pay"]').fill("222");
  await admin.getByRole("button", { name: copy("admin.schemes.publish.button"), exact: true }).click();
  await admin.locator("dialog[open]").getByRole("button", { name: copy("admin.schemes.confirm.confirm"), exact: true }).click();
  const published = copy("admin.schemes.publish.done").split("{version}")[0];
  await admin.locator('[role="status"]', { hasText: published.trim() }).first().waitFor({ timeout: 20000 });
  await goto(admin, "/admin/schemes?ym=2026-11");
  const status = await admin.locator('[data-testid="scheme-status"]').innerText();
  const publishedPrefix = copy("admin.schemes.status.published").replace("{version}", "1");
check("the scheme shows as published, version 1", status.startsWith(publishedPrefix), `text starting "${publishedPrefix}"`, status);

  step("Rep reads the commission screen");
  // 7. The rep opens his invite in a second context, sets a PIN and reads the commission screen.
  const rep = await newPage({ width: 390, height: 844 });
  await goto(rep, repInvite);
  await rep.fill('input[name="pin"]', PIN);
  await rep.fill('input[name="confirm"]', PIN);
  await submitToUrl(rep, 'input[name="confirm"]', /\/app$/);
  check("the rep lands on /app", path(rep) === "/app", "/app", rep.url());
  await goto(rep, "/app/commission");
  const text = await body(rep);
  has("the commission screen names the card", text, "علب اختبار");
  for (const figure of ["111", "222"]) hasToken(`the tier table shows ${figure}`, text, figure);
  // Each step pays its own amount: the pair sits in one cell of the tier table.
  const cells = await rep.locator("section[aria-label] li").allInnerTexts();
  for (const [pct, pay] of [["90", "111"], ["100", "222"]]) {
    const cell = cells.find((c) => c.startsWith(copy("commission.tierFrom").replace("{pct}", pct)));
    check(`the ${pct}% step pays ${pay}`, cell !== undefined && containsToken(cell, pay), `a cell with "${pct}%" and ${pay}`, JSON.stringify(cells));
  }

  // ---- The demo company: overview, coverage, Excel upload, incentive, isolation, roles. ----
  const invites = [...seedOut.matchAll(/\/invite\/\S+/g)].map((m) => m[0]);
  if (invites.length < 3) fail(`expected three invite paths in the seed output, found: ${seedOut}`);
  const [ahmedInvite, , samiInvite] = invites;

  step("Demo admin: overview order");
  const demo = await newPage();
  await goto(demo, "/admin/signin");
  await demo.fill('input[name="email"]', DEMO_ADMIN.email);
  await demo.fill('input[name="password"]', DEMO_ADMIN.password);
  await submitToUrl(demo, 'input[name="email"]', (u) => u.pathname.startsWith("/admin") && !u.pathname.includes("signin"));
  await goto(demo, "/admin");
  const names = (await demo.locator("table tbody tr th[scope='row']").allInnerTexts()).map((n) => n.trim());
  check("the overview lists the four reps", names.length === 4, "4 rows", JSON.stringify(names));
  check("the overview puts يوسف first", names[0]?.startsWith("يوسف"), "يوسف first", JSON.stringify(names));
  check("the overview puts خالد last", names[3]?.startsWith("خالد"), "خالد last", JSON.stringify(names));

  step("Demo admin: a coverage line");
  await goto(demo, "/admin/lines");
  {
    const form = demo.locator('form:has(input[name="code"])').first();
    await form.locator('input[name="nameAr"]').fill("تغطية العملاء");
    await form.locator('input[name="code"]').fill("cov");
    await form.locator('select[name="kind"]').selectOption("coverage");
    await form.locator('select[name="unit"]').selectOption("outlets");
    await form.locator('button[type="submit"]').click();
    await demo.locator('[role="status"]', { hasText: copy("admin.lines.saved") }).first().waitFor({ timeout: 20000 });
  }
  await goto(demo, "/admin/lines");
  has("the coverage line is listed", await body(demo), "تغطية العملاء");

  step("Demo admin: coverage has no monthly target of its own");
  // The 120 is the territory total the supervisor records with each update, not a target-grid cell.
  await goto(demo, "/admin/targets?ym=2026-11");
  const covCells = await demo.locator('input[name^="c:"][name$="-cov"]').count();
  check("the targets grid has no coverage column", covCells === 0, "0 inputs", covCells);

  step("Demo admin: daily Excel upload through the real upload card");
  const xlsxPath = join(dataRoot, "daily.xlsx");
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("daily");
    ws.addRow(["login", "date", "line", "amount"]);
    ws.addRow(["ahmed", "2026-11-12", "bev", 120]);
    ws.addRow(["ahmed", "2026-11-14", "bev", 50]);
    await wb.xlsx.writeFile(xlsxPath);
  }
  await goto(demo, "/admin/uploads");
  {
    const [chooser] = await Promise.all([demo.waitForEvent("filechooser"), demo.locator("#file-daily").click()]);
    await chooser.setFiles(xlsxPath);
    await demo.locator('form:has(#file-daily) button[type="submit"]').click();
    await demo.locator('[aria-live="polite"]', { hasText: "اتطبّق" }).first().waitFor({ timeout: 30000 });
  }
  has("the upload reports the rows as applied", await body(demo), "اتطبّق");
  await goto(demo, "/admin/uploads");
  has("the recent uploads list shows the file", await body(demo), copy("admin.uploads.recent.status.applied"));

  step("Isolation: the other company never shows");
  await goto(demo, "/admin/users");
  let usersText = await body(demo);
  has("the users page lists the company's own rep", usersText, "ahmed");
  check("the users page has no other-rep", !/other-rep|Other Rep/i.test(usersText), "no other-rep", squash(usersText));
  await goto(demo, "/admin/users?edit=other-rep");
  usersText = await body(demo);
  check("?edit=other-rep shows nothing of it", !/other-rep|Other Rep/i.test(usersText), "no other-rep", squash(usersText));

  step("Supervisor Sami: PIN sign-in and coverage");
  let sami = await newPage({ width: 390, height: 844 });
  await goto(sami, samiInvite);
  await sami.fill('input[name="pin"]', PIN);
  await sami.fill('input[name="confirm"]', PIN);
  await submitToUrl(sami, 'input[name="confirm"]', /\/app$/);
  // A fresh browser signs in with the login and the PIN just chosen.
  const samiAgain = await newPage({ width: 390, height: 844 });
  await goto(samiAgain, "/signin");
  await samiAgain.fill('input[name="login"]', "sami");
  await samiAgain.fill('input[name="pin"]', PIN);
  await submitToUrl(samiAgain, 'input[name="pin"]', /\/app$/);
  check("Sami signs in with login and PIN", path(samiAgain) === "/app", "/app", samiAgain.url());
  await sami.close();
  sami = samiAgain;
  await goto(sami, "/app/team");
  check("the supervisor sees /app/team", path(sami) === "/app/team", "/app/team", sami.url());
  {
    const form = sami.locator('section[aria-label="أحمد"] form');
    await form.locator('input[name="covered"]').fill("60");
    await form.locator('input[name="total"]').fill("120");
    await form.locator('button[type="submit"]').click();
    await form.locator('[role="status"]', { hasText: copy("coverage.form.saved") }).waitFor({ timeout: 20000 });
  }
  has("Sami's team page now reads 60 من 120", await body(sami), "60 من 120");

  step("Rep Ahmed: invite, PIN, sign-in");
  const ahmed = await newPage({ width: 390, height: 844 });
  await goto(ahmed, ahmedInvite);
  await ahmed.fill('input[name="pin"]', PIN);
  await ahmed.fill('input[name="confirm"]', PIN);
  await submitToUrl(ahmed, 'input[name="confirm"]', /\/app$/);
  check("Ahmed lands on /app", path(ahmed) === "/app", "/app", ahmed.url());
  await goto(ahmed, "/app");
  const noBadge = ahmed.locator('a[href="/app/notifications"] span');
  check("Ahmed has no unread notification yet", (await noBadge.count()) === 0, "no badge", await noBadge.count());

  step("Demo admin: an incentive");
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
  has("the incentive is listed for the admin", await body(demo), INCENTIVE.label);

  step("Rep Ahmed: bell, notification, coverage tab, close form");
  await goto(ahmed, "/app");
  const bell = ahmed.locator('a[href="/app/notifications"]');
  check("the bell shows 1", (await bell.innerText()).trim() === "1", "1", await bell.innerText());
  const unreadOne = copy("home.notificationsUnread").match(/one \{([^}]*)\}/)?.[1];
  check("the bell's label reads one new notification", ((await bell.getAttribute("aria-label")) ?? "").endsWith(unreadOne), unreadOne, await bell.getAttribute("aria-label"));
  await bell.click();
  await ahmed.waitForURL(/\/app\/notifications$/);
  const notes = await body(ahmed);
  has("the notification carries the incentive's name", notes, INCENTIVE.label);
  has("the notification carries its explanation", notes, INCENTIVE.explanation);
  has("the notification is marked as an incentive", notes, copy("notifications.kind.incentive"));
  await goto(ahmed, "/app");
  check("the bell is clear after reading", (await ahmed.locator('a[href="/app/notifications"] span').count()) === 0, "no badge", "badge present");

  await Promise.all([ahmed.waitForURL(/line=/), ahmed.locator("nav a", { hasText: "تغطية العملاء" }).click()]);
  const cov = await body(ahmed);
  has("the coverage tab reads 60 من 120", cov, "60 من 120");

  await goto(ahmed, "/app/close?date=2026-11-12");
  const closed12 = await body(ahmed);
  const adminNote = copy("close.adminNote").replace("{amount}", "120");
  has("the 12 Nov close form shows the admin's 120", closed12, adminNote);
  await goto(ahmed, "/app/close?date=2026-11-14");
  has("the 14 Nov close form shows the admin's 50", await body(ahmed), copy("close.adminNote").replace("{amount}", "50"));
  // Collections is a line field (line.coll) here: this company has a collection line.
  for (const name of ["cashSales", "creditSales", "expenses", "loaded", "sold", "returned"]) {
    const field = ahmed.locator(`input[name="${name}"]`);
    check(`the draft close leaves ${name} blank`, (await field.count()) === 1 && (await field.inputValue()) === "", "one empty input", `${await field.count()} / ${await field.count() ? await field.inputValue() : ""}`);
  }

  step("Roles: a rep is kept out of supervisor and admin pages");
  await goto(ahmed, "/app/team");
  check("a rep is redirected away from /app/team", path(ahmed) !== "/app/team", "not /app/team", ahmed.url());
  const tpl = await ahmed.request.get(`${base}/admin/uploads/template/daily`, { maxRedirects: 0 });
  const tplType = tpl.headers()["content-type"] ?? "";
  check("a rep session gets no template file", tpl.status() >= 300 && !tplType.includes("spreadsheet"), "a redirect, no xlsx", `${tpl.status()} ${tplType}`);
  await goto(ahmed, "/admin/users");
  check("a rep session cannot read /admin/users", path(ahmed) !== "/admin/users", "redirected away", ahmed.url());

  step("Monthly statement: the supervisor's team, the admin's any rep, the Excel export");
  await goto(sami, "/app/team");
  check("the team page links each rep to his statement", (await sami.locator('a[href="/app/statement?rep=ahmed"]').count()) === 1, "a link for Ahmed", "none");
  await goto(sami, "/app/statement?rep=ahmed&ym=2026-11");
  const samiSt = await body(sami);
  has("the supervisor reads Ahmed's November statement", samiSt, `أحمد · نوفمبر 2026`);
  check("the supervisor gets a rep picker", (await sami.locator('select[name="rep"] option').count()) === 3, "himself, Ahmed and Khaled", await sami.locator('select[name="rep"] option').allInnerTexts());
  const samiOmar = await sami.goto(`${base}/app/statement?rep=omar&ym=2026-11`, { waitUntil: "load" });
  check("a supervisor asking for a rep outside his team gets 404", samiOmar?.status() === 404, "404", samiOmar?.status());
  hasNoToken("and sees none of Omar's figures", await body(sami), "770");
  const ahmedKhaled = await ahmed.goto(`${base}/app/statement?rep=khaled&ym=2026-11`, { waitUntil: "load" });
  check("a rep asking for a teammate's statement gets 404", ahmedKhaled?.status() === 404, "404", ahmedKhaled?.status());
  await goto(demo, "/admin");
  check("the admin console links the statements", (await demo.locator('aside a[href="/admin/statement"]').count()) === 1, "a nav link", "none");
  await goto(demo, "/admin/statement?rep=omar&ym=2026-11");
  const omarSt = await body(demo);
  has("the admin reads Omar's statement", omarSt, "عمر · نوفمبر 2026");
  hasToken("Omar's beverages are 770 cases (70 on each of 11 days)", omarSt, "770");
  check("closed days: 11", (await demo.locator('[data-testid="statement-daysClosed"]').innerText()).trim() === "11", "11", await demo.locator('[data-testid="statement-daysClosed"]').innerText());
  await demo.emulateMedia({ media: "print" });
  check("on paper the admin sidebar and the picker are hidden", !(await demo.locator("aside").isVisible()) && !(await demo.locator('select[name="rep"]').isVisible()), "hidden", "visible");
  await demo.emulateMedia({ media: "screen" });
  const fetchIn = (pg, url) =>
    pg.evaluate(async (u) => {
      const r = await fetch(u);
      return { status: r.status, type: r.headers.get("content-type") ?? "", disposition: r.headers.get("content-disposition") ?? "", bytes: Array.from(new Uint8Array(await r.arrayBuffer())) };
    }, url);
  const xlsx = await fetchIn(demo, "/admin/statement/export?rep=omar&ym=2026-11");
  check("the admin exports the statement as .xlsx", xlsx.status === 200 && xlsx.type.includes("spreadsheetml") && xlsx.disposition === 'attachment; filename="statement-2026-11.xlsx"', "200 xlsx attachment", `${xlsx.status} ${xlsx.type} ${xlsx.disposition}`);
  {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(xlsx.bytes));
    check("the workbook has a summary and a daily sheet", JSON.stringify(wb.worksheets.map((w) => w.name)) === JSON.stringify(["الملخص", "الأيام"]), "الملخص, الأيام", wb.worksheets.map((w) => w.name).join(", "));
    check("both sheets read right to left", wb.worksheets.every((w) => w.views[0]?.rightToLeft === true), "rightToLeft", "left to right");
    let formulas = 0;
    for (const w of wb.worksheets) w.eachRow((r) => r.eachCell((c) => (formulas += c.type === ExcelJS.ValueType.Formula ? 1 : 0)));
    check("no cell is a formula", formulas === 0, "0", formulas);
    check("the daily sheet has a header and the days up to today (14 Nov)", wb.getWorksheet("الأيام").rowCount === 15, "15 rows", wb.getWorksheet("الأيام").rowCount);
  }
  const foreignXlsx = await fetchIn(demo, "/admin/statement/export?rep=other-rep&ym=2026-11");
  check("another company's rep cannot be exported (404)", foreignXlsx.status === 404 && !foreignXlsx.type.includes("spreadsheet"), "404", `${foreignXlsx.status} ${foreignXlsx.type}`);
  const repXlsx = await fetchIn(ahmed, "/admin/statement/export?rep=ahmed&ym=2026-11");
  check("a rep session gets no statement file", !repXlsx.type.includes("spreadsheet"), "no xlsx", repXlsx.type);

  // ---- December: November's targets and scheme carry forward until December's are entered. ----
  step("December: the pilot rep and admin see November's targets and scheme carried");
  await stopServer();
  // Web push switched on for this server (synthetic keys made for this run; nothing is sent).
  const vapid = createRequire(import.meta.url)("web-push").generateVAPIDKeys();
  const CRON_SECRET = "e2e-cron-secret-0123456789abcdef";
  const decBase = await startServer({ ...env, SETUP_TOKEN, APP_TODAY: "2026-12-02", VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "mailto:ops@example.test", CRON_SECRET });
  const gotoDec = (page, p) => page.goto(`${decBase}${p}`, { waitUntil: "load" });
  await gotoDec(rep, "/app");
  let dec = await body(rep);
  has("the rep's December home uses November's 1,000 target", dec, copy("home.ofTarget").split(" {unit}")[0].replace("{target}", "1,000"));
  has("the rep is told the targets are carried", dec, copy("home.targetsCarried").split("{month}")[0].trim());
  await gotoDec(rep, "/app/commission");
  has("December's commission uses November's published scheme", await body(rep), "علب اختبار");
  await gotoDec(admin, "/admin/targets?ym=2026-12");
  has("the admin is told December's targets are carried from November", await body(admin), copy("admin.targets.carried").split("{month}")[0].trim());
  const decCans = admin.locator('input[name^="c:"][name$="-cans"]');
  check("the December cans cell starts from November's 1,000", /^1,?000$/.test(await decCans.inputValue()), "1000", await decCans.inputValue());
  await decCans.fill("2000");
  await admin.locator('form:has(input[name="ym"]) button[type="submit"]').click();
  await admin.locator('[role="status"]', { hasText: /\d|واحد|تارجتين/ }).first().waitFor({ timeout: 20000 });
  await gotoDec(rep, "/app");
  dec = await body(rep);
  has("once entered, December's own 2,000 target takes over", dec, copy("home.ofTarget").split(" {unit}")[0].replace("{target}", "2,000"));

  step("Zero target means zero: an explicit December 0 is kept and nothing is carried");
  await gotoDec(admin, "/admin/targets?ym=2026-12");
  await admin.locator('input[name^="c:"][name$="-cans"]').fill("0");
  await admin.locator('form:has(input[name="ym"]) button[type="submit"]').click();
  await admin.locator('[role="status"]', { hasText: /\d|واحد|تارجتين/ }).first().waitFor({ timeout: 20000 });
  await gotoDec(admin, "/admin/targets?ym=2026-12");
  const zeroCell = await admin.locator('input[name^="c:"][name$="-cans"]').inputValue();
  check("the admin's December 0 is stored and shown as 0 (not blank)", zeroCell === "0", "0", zeroCell);
  const carriedMiddle = copy("admin.targets.carried").split("{month}")[1].split("{from}")[0].trim();
  check("December no longer says its targets are carried", !(await body(admin)).includes(carriedMiddle), "no carried note", carriedMiddle);
  await gotoDec(rep, "/app");
  dec = await body(rep);
  check("the rep's December cans target is 0, not November's 1,000", !dec.includes(copy("home.ofTarget").split(" {unit}")[0].replace("{target}", "1,000")) && !dec.includes(copy("home.ofTarget").split(" {unit}")[0].replace("{target}", "2,000")), "no 1,000 or 2,000 target", squash(dec));
  has("the rep sees no target for cans", dec, copy("home.noTarget"));

  step("Commission by category: the cans line joins a category the scheme editor offers");
  await gotoDec(admin, "/admin/lines");
  await admin.locator(`tr:has-text("علب اختبار") a:has-text("${copy("admin.lines.actions.edit")}")`).first().click();
  await admin.waitForURL(/edit=/, { timeout: 15000 });
  await admin.locator('input[name="groupCode"]').fill("beverage");
  await admin.locator('form:has(input[name="code"]) button[type="submit"]').first().click();
  await admin.locator('[role="status"]', { hasText: copy("admin.lines.saved") }).first().waitFor({ timeout: 20000 });

  step("January's scheme published ahead does not change December");
  await gotoDec(admin, "/admin/schemes?ym=2027-01");
  has("the January editor says it starts from the scheme in force", await body(admin), copy("admin.schemes.carried").split("{from}")[0].trim());
  const janCard = admin.locator('section[id^="card-"]').first();
  await janCard.locator('input[id$="-label-ar"]').fill("شرائح يناير");
  const catOption = copy("admin.schemes.card.categoryOption").replace("{name}", "مشروبات");
  check("the line picker offers the beverage category", (await janCard.locator('select[id$="-line"] option').allInnerTexts()).includes(catOption), catOption, JSON.stringify(await janCard.locator('select[id$="-line"] option').allInnerTexts()));
  await janCard.locator('select[id$="-line"]').selectOption("group:beverage");
  await admin.getByRole("button", { name: copy("admin.schemes.publish.button"), exact: true }).click();
  await admin.locator("dialog[open]").getByRole("button", { name: copy("admin.schemes.confirm.confirm"), exact: true }).click();
  await admin.locator('[role="status"]', { hasText: copy("admin.schemes.publish.done").split("{version}")[0].trim() }).first().waitFor({ timeout: 20000 });
  await gotoDec(rep, "/app/commission");
  dec = await body(rep);
  has("December still uses November's scheme", dec, "علب اختبار");
  check("January's scheme is not used in December", !dec.includes("شرائح يناير"), "no January card", squash(dec));
  await gotoDec(admin, "/admin/schemes?ym=2027-01");
  const janLine = await admin.locator('section[id^="card-"]').first().locator('select[id$="-line"]').inputValue();
  check("January's published part names the category (group:beverage)", janLine === "group:beverage", "group:beverage", janLine);

  step("Web push (keys set on this server): the Settings switch, the iPhone note, the daily job");
  // Headless Chromium reports notifications as blocked unless granted; the blocked note is shown first.
  await gotoDec(rep, "/app/settings");
  await rep.getByTestId("notifications-card").waitFor({ timeout: 15000 });
  await rep.locator('[data-testid="notifications-card"] [role="alert"]').waitFor({ timeout: 15000 }).catch(() => {});
  has("blocked notifications are explained, with no switch", await rep.getByTestId("notifications-card").innerText(), "الإشعارات مقفولة للتطبيق ده. ا");
  // Headless Chromium keeps the permission "denied" even when granted: a phone that has not been
  // asked yet reads "default", so the page sees that here, and counts any permission request.
  const pushCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await pushCtx.addCookies(await rep.context().cookies());
  await pushCtx.addInitScript(() => {
    window.__permissionAsks = 0;
    Object.defineProperty(Notification, "permission", { get: () => "default" });
    Notification.requestPermission = async () => {
      window.__permissionAsks++;
      return "default";
    };
  });
  const pushPage = await pushCtx.newPage();
  await pushPage.goto(`${decBase}/app/settings`, { waitUntil: "load" });
  await pushPage.getByTestId("notifications-card").waitFor({ timeout: 15000 });
  has("Settings shows Notifications once the keys are set", await body(pushPage), "الإشعارات");
  const sw = pushPage.getByRole("switch");
  // The card works out what the browser supports after it loads.
  await sw.waitFor({ timeout: 15000 }).catch(() => {});
  check("the switch is off until the rep taps it (no permission asked on load)", (await sw.count()) === 1 && (await sw.getAttribute("aria-checked")) === "false" && (await pushPage.evaluate(() => window.__permissionAsks)) === 0, "one switch, off, no ask", `${await sw.count()}`);
  await sw.click();
  await pushPage.waitForFunction(() => window.__permissionAsks === 1, null, { timeout: 10000 }).catch(() => {});
  check("tapping it asks the phone's permission (once)", (await pushPage.evaluate(() => window.__permissionAsks)) === 1, 1, await pushPage.evaluate(() => window.__permissionAsks));
  check("and a permission not given leaves it off", (await sw.getAttribute("aria-checked")) === "false", "off", await sw.getAttribute("aria-checked"));
  await pushCtx.close();
  const iphonePush = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" });
  await iphonePush.addCookies(await rep.context().cookies());
  const ipp = await iphonePush.newPage();
  await ipp.goto(`${decBase}/app/settings`, { waitUntil: "load" });
  await ipp.getByTestId("notifications-card").waitFor({ timeout: 15000 });
  has("on an iPhone in Safari it says to add the app to the Home Screen first (iOS 16.4+)", await ipp.getByTestId("notifications-card").innerText(), "16.4");
  check("and offers no switch there", (await ipp.getByRole("switch").count()) === 0, "no switch", "a switch");
  await iphonePush.close();
  const noAuth = await fetch(`${decBase}/api/cron/daily`);
  check("the daily job refuses a request without the secret (401)", noAuth.status === 401, 401, noAuth.status);
  const wrongAuth = await fetch(`${decBase}/api/cron/daily`, { headers: { authorization: "Bearer wrong" } });
  check("and with a wrong secret (401)", wrongAuth.status === 401, 401, wrongAuth.status);
  const job = await fetch(`${decBase}/api/cron/daily`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  const jobBody = await job.json().catch(() => ({}));
  check("with the secret it runs: push counts and the sweep, counts only", job.status === 200 && jobBody.run === "morning" && typeof jobBody.push === "object" && jobBody.push.notifications === 0 && jobBody.maintenance !== null, "200 morning, 0 notifications", JSON.stringify(jobBody));

  // Last on purpose: it adds lines to the pilot company. Synthetic amounts in the shape of an FMCG plan.
  step("Scheme editor: an FMCG plan built by hand (categories, all-three condition, package incentive, cap) and the test box");
  await gotoDec(admin, "/admin/lines");
  const addGroupedLine = async (nameAr, code, groupCode) => {
    const form = admin.locator('form:has(input[name="code"])').first();
    await form.locator('input[name="nameAr"]').fill(nameAr);
    await form.locator('input[name="code"]').fill(code);
    await form.locator('select[name="unit"]').selectOption("cases");
    await form.locator('input[name="groupCode"]').fill(groupCode);
    await form.locator('button[type="submit"]').click();
    await admin.locator('[role="status"]', { hasText: copy("admin.lines.saved") }).first().waitFor({ timeout: 20000 });
    await gotoDec(admin, "/admin/lines");
  };
  await addGroupedLine("غازي اختبار", "csd-t", "csd");
  await addGroupedLine("مشروبات أخرى اختبار", "lrb-t", "lrb");
  await addGroupedLine("مياه اختبار", "water-t", "water");
  await addGroupedLine("علبة ترويج اختبار", "pkg-can-t", "");
  await addGroupedLine("عبوة ترويج اختبار", "pkg-pet-t", "");
  // October 2026 has no scheme of its own and none carried into it: the editor starts empty.
  await gotoDec(admin, "/admin/schemes?ym=2026-10");
  check("the October editor starts with no parts", (await admin.locator('section[id^="card-"]').count()) === 0, 0, await admin.locator('section[id^="card-"]').count());
  const addCard = async (preset, labelAr) => {
    await admin.getByRole("button", { name: copy("admin.schemes.add.button") }).click();
    await admin.locator("#preset-menu button").filter({ has: admin.getByText(copy(`admin.schemes.presets.${preset}.name`), { exact: true }) }).click();
    const c = admin.locator('section[id^="card-"]').last();
    await c.locator('input[id$="-label-ar"]').fill(labelAr);
    return c;
  };
  for (const [label, group, at100, at110] of [["عمولة غازي", "csd", "1200", "2400"], ["عمولة أخرى", "lrb", "600", "1200"], ["عمولة مياه", "water", "700", "1400"]]) {
    const c = await addCard("tiers", label);
    await c.locator('select[id$="-line"]').selectOption(`group:${group}`);
    await c.locator('input[id$="-tier-0-from"]').fill("100");
    await c.locator('input[id$="-tier-0-pay"]').fill(at100);
    await c.getByRole("button", { name: copy("admin.schemes.card.tiers.add") }).click();
    await c.locator('input[id$="-tier-1-from"]').fill("110");
    await c.locator('input[id$="-tier-1-pay"]').fill(at110);
  }
  const gateCard = await addCard("gate", "الثلاث فئات 100%");
  const addLineCondition = `${copy("admin.schemes.card.conditions.add")}: ${copy("admin.schemes.card.conditions.kindLine")}`;
  await gateCard.getByRole("button", { name: addLineCondition }).click();
  await gateCard.getByRole("button", { name: addLineCondition }).click();
  for (const [i, group] of ["csd", "lrb", "water"].entries()) {
    await gateCard.locator(`select[id$="-leaf-${i}-line"]`).selectOption(`group:${group}`);
    await gateCard.locator(`input[id$="-leaf-${i}-pct"]`).fill("100");
  }
  for (const label of ["عمولة غازي", "عمولة أخرى", "عمولة مياه"]) await gateCard.getByLabel(label, { exact: true }).check();
  const pkgIds = [];
  for (const [label, line] of [["حافز العلبة", "علبة ترويج اختبار"], ["حافز العبوة", "عبوة ترويج اختبار"]]) {
    const c = await addCard("rate", label);
    await c.locator('select[id$="-line"]').selectOption({ label: line });
    pkgIds.push(await c.locator('select[id$="-line"]').inputValue());
    await c.locator('input[id$="-rate"]').fill("2");
  }
  const [canId, petId] = pkgIds;
  const capCard = await addCard("cap", "الحد الأعلى");
  await capCard.locator('input[id$="-amount"]').fill("3500");
  const words = await admin.getByTestId("scheme-words").innerText();
  has("the plain-words summary states the 110% tier", words, "2,400");
  has("and the cap", words, "3,500");
  const fillTest = async (achievedPkg) => {
    for (const g of ["csd", "lrb", "water"]) await admin.locator(`[data-testid="test-target-group:${g}"]`).fill("1000");
    for (const id of [canId, petId]) await admin.locator(`[data-testid="test-achieved-${id}"]`).fill(achievedPkg);
  };
  await fillTest("100");
  await admin.getByRole("button", { name: copy("admin.schemes.test.at100") }).click();
  const total100 = await admin.getByTestId("test-total").innerText();
  check("at 100% the test box pays 2,500 + 2 x 2 x 100 package incentive = 2,900", total100 === "2,900", "2,900", total100);
  await admin.getByRole("button", { name: copy("admin.schemes.test.at110") }).click();
  const total110 = await admin.getByTestId("test-total").innerText();
  check("at 110% the test box earns 5,000 + 400 and is capped at 3,500", total110 === "3,500", "3,500", total110);
  hasToken("and the 1,900 above the cap is shown, not dropped", await admin.locator('section[aria-labelledby="scheme-test"]').innerText(), "-1,900");
  await admin.locator(`[data-testid="test-achieved-group:water"]`).fill("990");
  const blocked = await admin.getByTestId("test-total").innerText();
  check("Water under 100% holds back all three tiers: only the 400 incentive is left", blocked === "400", "400", blocked);
  await admin.getByRole("button", { name: copy("admin.schemes.save.draft") }).click();
  await admin.locator('[role="status"]', { hasText: copy("admin.schemes.save.saved") }).first().waitFor({ timeout: 20000 });
  await gotoDec(admin, "/admin/schemes?ym=2026-10");
  check("the server accepts and stores the plan as October's draft (7 parts)", (await admin.locator('section[id^="card-"]').count()) === 7, 7, await admin.locator('section[id^="card-"]').count());

  // ---- Plan 4 F: the owner's health page, the access review, retention and deleting a person's data. ----
  step("Health page: the owner's only; the daily job, settings present / not set, no values");
  await gotoDec(owner, "/admin/health");
  const health = await body(owner);
  has("the owner sees the health page", health, copy("admin.health.title"));
  has("the daily job that ran above is shown as finished", health, copy("admin.health.cron.ok"));
  has("the database is reachable", health, copy("admin.health.db.ok").split(" (")[0]);
  has("without the alert keys the page explains how to switch emails on", health, "ALERT_EMAIL");
  check("no setting value is shown (the cron secret)", !health.includes(CRON_SECRET), "no secret", "secret shown");
  await gotoDec(demo, "/admin/health");
  check("a company admin is turned away from the health page", path(demo) !== "/admin/health", "not /admin/health", demo.url());

  step("Access review: the admin's people, sign out everywhere, turn off and back on");
  await gotoDec(demo, "/admin/access");
  let access = await body(demo);
  has("the admin's access list shows his reps", access, "ahmed");
  check("and never another company's people", !access.includes("other-rep"), "no other-rep", "other-rep shown");
  await gotoDec(ahmed, "/app");
  check("Ahmed is signed in before", path(ahmed) === "/app", "/app", ahmed.url());
  await Promise.all([
    demo.waitForURL(/done=signedOut/, { timeout: 20000 }),
    demo.locator('tr[data-login="ahmed"] button', { hasText: copy("admin.access.signOut") }).click(),
  ]);
  has("the admin is told every device was signed out", await body(demo), copy("admin.access.done.signedOut"));
  await gotoDec(ahmed, "/app");
  check("Ahmed's phone is signed out", path(ahmed) === "/signin", "/signin", ahmed.url());
  await Promise.all([demo.waitForURL(/done=disabled/, { timeout: 20000 }), demo.locator('tr[data-login="omar"] button', { hasText: copy("admin.access.disable") }).click()]);
  has("Omar is turned off", await body(demo), copy("admin.access.done.disabled"));
  await Promise.all([demo.waitForURL(/done=enabled/, { timeout: 20000 }), demo.locator('tr[data-login="omar"] button', { hasText: copy("admin.access.enable") }).click()]);
  has("and back on (reversible)", await body(demo), copy("admin.access.done.enabled"));
  await gotoDec(owner, "/admin/access");
  access = await body(owner);
  has("the owner's access list shows company admins", access, "admin@demo.test");
  check("and no reps", !/\bahmed\b/.test(access.replace(/ahmed@/g, "")), "no reps", "rep shown");

  step("Privacy: retention saved; a rep's personal data deleted, his figures kept");
  await gotoDec(demo, "/admin/privacy");
  await demo.fill('input[name="draftDays"]', "10");
  await Promise.all([demo.waitForURL(/saved=1/, { timeout: 20000 }), demo.locator('form:has(input[name="draftDays"]) button[type="submit"]').click()]);
  check("the retention choice is kept", (await demo.inputValue('input[name="draftDays"]')) === "10", "10", await demo.inputValue('input[name="draftDays"]'));
  await gotoDec(demo, "/admin/statement?rep=yousef&ym=2026-11");
  const figuresOf = (text) => (text.match(/\d[\d,.]*/g) ?? []).join(" ");
  const before = figuresOf((await demo.locator("table").allInnerTexts()).join(" "));
  await gotoDec(demo, "/admin/privacy");
  await demo.selectOption('select[name="userId"]', "yousef");
  await demo.fill('input[name="confirm"]', "khaled");
  await Promise.all([demo.waitForURL(/eraseError=confirm/, { timeout: 20000 }), demo.locator('form:has(input[name="confirm"]) button[type="submit"]').click()]);
  has("a login that does not match is refused", await body(demo), copy("admin.privacy.erase.errors.confirm"));
  await demo.selectOption('select[name="userId"]', "yousef");
  await demo.fill('input[name="confirm"]', "yousef");
  await Promise.all([demo.waitForURL(/erased=1/, { timeout: 20000 }), demo.locator('form:has(input[name="confirm"]) button[type="submit"]').click()]);
  has("the admin is told the data was deleted", await body(demo), copy("admin.privacy.erase.done"));
  await gotoDec(demo, "/admin/users");
  const usersAfter = await body(demo);
  check("the users list no longer shows his name or login", !usersAfter.includes("يوسف") && !/\byousef\b/.test(usersAfter), "no يوسف / yousef", squash(usersAfter).slice(0, 300));
  has("he is listed as Former rep", usersAfter, "Former rep");
  await gotoDec(demo, "/admin/statement?rep=yousef&ym=2026-11");
  const after = figuresOf((await demo.locator("table").allInnerTexts()).join(" "));
  check("his November statement figures are unchanged", before.length > 0 && after === before, before.slice(0, 200), after.slice(0, 200));
  await gotoDec(demo, "/admin/access");
  has("the account log records the deletion", await body(demo), copy("admin.access.audit.actions.erase_personal_data"));
}

async function cleanup() {
  await browser?.close().catch(() => {});
  browser = undefined;
  await stopServer();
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
