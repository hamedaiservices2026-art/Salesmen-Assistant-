# Deploying the pilot

Goal: a private URL where the owner creates the pilot company and the rep opens his link on an iPhone. No demo data is loaded in production. About 30 minutes, free tiers only.
Everything here is checked against the code at this commit except the parts that happen inside the Supabase and Vercel dashboards.

## 1. Database (Supabase, free)

1. Create a project. Pick the region closest to Saudi Arabia that is offered (Frankfurt if nothing nearer). Remember the database password.
2. Open **Project Settings → Database → Connection string** and copy the **Direct connection** string (port **5432**). Do not use the pooled string (port 6543): start-up migrations take a session-level lock that is unreliable behind the pooler.
3. If the dashboard only offers the direct string over IPv6 and Vercel cannot reach it, use the **Session pooler** string (also port 5432 on the pooler host). It is session-level, so the lock works.

## 2. Hosting (Vercel, free)

1. Import the GitHub repository `Salesmen-Assistant-` (branch `claude/sales-rep-support-system-oxd6dn`, or merge it into the default branch first). Framework: Next.js (detected). Package manager: pnpm (detected from `pnpm-lock.yaml`). Node: 22 (`engines` and `.nvmrc`).
2. Under **Settings → Functions**, set the function region to the one nearest the database.
3. Environment variable (Production): `DATABASE_URL`, the direct connection string from step 1. The photo and AI features add more in section 7; without them the rest of the app works.

Do not set `APP_TODAY`, `ALLOW_APP_TODAY`, `ALLOW_DEMO_SEED`, `ALLOW_LOCAL_DB`, `AI_PROVIDER=fake`, `ALLOW_AI_FAKE` or `ALLOW_LOCAL_FILES` on Vercel: the first two pin "today" for demos and tests, the others exist for local runs and the offline end-to-end runs.

4. Deploy. The first request creates the tables (migrations run once, under a lock).

## 3. The owner's path (no demo data)

Production never loads the demo: it has accounts whose passwords would be public in the source.

1. **Create the platform owner.** Pick one of the two ways.

   **A. In the browser, no commands (the `/setup` page).**

   1. Make a setup code: a random string of at least 32 characters (for example 40 letters and digits from a password manager). Keep it private; anyone holding it can create the owner while the page is open.
   2. In Vercel open **Settings → Environment Variables**, add `SETUP_TOKEN` with that code, environment **Production** only, and save.
   3. **Redeploy** (Deployments → the latest one → Redeploy): a variable reaches the site only after a new deployment.
   4. Open `https://<your-vercel-domain>/setup`. Type the setup code, your email and your name, and press the button. The page shows your `/admin/invite/<token>` link once: open it, choose a password of at least 10 characters with at least 5 different characters, and you are signed in.
   5. **Delete `SETUP_TOKEN`** in Vercel and **redeploy** again.

   `/setup` answers "page not found" while `SETUP_TOKEN` is missing or shorter than 32 characters, and forever once any owner exists, even if the variable is still set. A wrong code shows only "not accepted" after about a second; five wrong codes in 15 minutes lock the page for 15 minutes (even the right code is refused then; wait and try again). The lock counts every visitor together, so a stranger who finds the open page can keep it locked by sending wrong codes; he cannot create the owner. If the page stays refused, use way B: the command does not go through the page's counter, so it is never locked out. The link is shown once and never logged; if you lose it before opening it, use way B for a new link.

   **B. With a command.** On any computer or cloud session that has the repo and Node 22 with pnpm (`pnpm install` first); `DATABASE_URL` is the string from step 1:

   ```bash
   DATABASE_URL='<direct connection string>' pnpm admin:create-owner you@example.com "Your Name"
   ```

   It prints `/admin/invite/<token>`. Open `https://<your-vercel-domain>` + that path and choose a password as above. Running it again for the same email issues a fresh link (and voids the old one).

   Either way you land in the console; later sign-ins are at `/admin/signin` with the email and password. The invite link expires after 7 days.

2. **Create the company.** In `/admin/companies` fill the company name, currency, time zone, default language and the first admin's name and email. The page shows that admin's invite link once; send it to him. He opens it and sets his own password.

3. **Optional: load the pilot structure.** On a computer with the repo (as in way B above), run

   ```bash
   DATABASE_URL='<direct connection string>' pnpm db:pilot "<company name or id>"
   ```

   It adds the six pilot lines (Kinza 185, 250 and 320 ml in the `beverage` category with their size, only 250 ml with packs per case 5, Kinza, Food in the `food` category, Coverage) and a draft, unpublished November 2026 scheme holding only what is fixed: the three can amounts at 100% and the Kinza and Food bonus. Running it again changes nothing. If the company has no use for it, skip it and create the lines in `/admin/lines`, where "Create the standard lines" adds the three sized Kinza lines and Food in one click (only those missing).

   Migration 0020 (run on the next cold start) gives every line a category, a size and packs per case, and fills them in for lines coded `can185`, `can250`, `can320` (beverage, 185/250/320 ml; packs per case 5 on `can250` only) and `food` (food) that have none, so a company set up with `db:pilot` before 30 November gets the size matching without any change. The report photo puts an item named with `250مل` on the active line of size 250; check the sizes in `/admin/lines`. **Packs per case** is set only on a line also sold in packs: per the owner, only 250 ml (a ×30 carton is five 6-pack shrinks). 185 ml, 320 ml and Food have none, and a `Pack` row that would go to such a line is never converted: the rep sees it as needing a line (the 250 ml line, or "do not count it").

4. **The admin completes and publishes the scheme.** In `/admin/schemes` he adds the 90% to 99% and 110% tiers, any extra incentive at 100%, and the month's variable component (coverage or a volume item), checks the preview against a rep, and publishes.

5. **The admin creates the rep and sends him the link.** In `/admin/users` he adds the rep (and a supervisor, if the company has one), copies the invite link shown once and sends it. The rep opens it on his iPhone and chooses a 6-digit PIN. Targets for the month are set in `/admin/targets` (a form) or by Excel upload, below.

6. **Coverage.** If the company measures coverage, the admin adds a line of kind `coverage` in `/admin/lines`. A coverage line has no cell in the targets grid: the rep, his supervisor (`/app/team`) or the admin (`/admin/coverage`) records customers covered out of customers in the territory.

`pnpm e2e:admin` runs this path on a temporary local database in a browser, with synthetic test amounts.

## 4. Upload the first Excel file

`/admin/uploads` has two cards, one per kind. Each has a **template** button: the downloaded `.xlsx` holds the header row on its first sheet and, on a second sheet, the company's active line codes with their names and units (coverage lines are not listed and are refused in a file; they have their own page).

| Kind | Columns | Use |
| --- | --- | --- |
| Monthly targets | `login, year, month, line, amount` | A new target replaces the old one and every change is logged in the targets history. |
| Daily sales and collection | `login, date, line, amount` | The day's figures per rep and line. |

- **Accepted files:** `.xlsx` only, up to 2 MB and 5,000 rows. A renamed non-Excel file, an empty file, or a file with missing or duplicated column names is refused with a message. A sheet formatted as an Excel Table is read like any other sheet (only its cells are used).
- **Dates:** text `YYYY-MM-DD` or a date-formatted cell. Digits may be Western or Arabic-Indic. Future dates and non-selling days are refused. Amounts are in whole units of the line (cases) or in currency (value).
- **All or nothing:** if any row has a problem, nothing is applied. The page shows a row-by-row report (row number, column, reason, up to 100 rows plus a count of the rest); fix the file and upload it again. A fully valid file applies every row at once.
- **History:** the page lists the last 20 uploads with their row counts and outcome, applied or not.
- **Precedence for daily files:** the admin's figure wins over the rep's for the same day and line, and the rep sees both on his close form ("the admin recorded X" and what he typed himself). The admin's figure is the one stored for that day and line.
- **Draft closes:** an upload for a day on which the rep has no close creates a **draft** close. The day stays open for the rep (it still prompts him and shows as a gap), and his cash and stock fields start blank so he has to enter them and confirm. An upload for a day he has already closed adds the admin's figure to that close.

## 5. What to expect on the phone

- It is a website the rep can add to his Home Screen (the install guide in Settings). With no signal he can still fill and save his close (section 9). Push notifications work once the owner sets the keys in section 10.
- With AI set up (section 7) the rep can record his day by a photo of the day-end report or a voice note, reviews the filled form and confirms it, attaches photos to returns, and asks the assistant about his numbers and the policy documents. Without it, typing works as before and the photo, voice and assistant buttons say they are unavailable.
- Arabic is the default; Settings switches to English or Urdu.
- A mid-month incentive created in `/admin/incentives` reaches each rep as an in-app notification (the bell on his home screen shows the unread count).
- Review the free-tier terms of the database and hosting services before entering real customer data.
- **New month (owner note).** From the 1st, each rep keeps working with last month's targets and the last published commission scheme until you enter the new ones: no admin work is needed on the 1st. `/admin/targets` for the new month says the targets are carried and shows them in the cells; change what differs and save, and the reps' screens switch to the new figures at once. **Zero target means zero:** once any target of the month is saved for a rep, only that month's targets count for him (a line left empty has no target, nothing is carried); an empty cell means not entered, and 0 is a real target of zero. `/admin/schemes` for the new month starts from the scheme in force; publish it when the new rules are known. Last month's bonuses (dated to that month) are not carried. Past months never change. A line named by the scheme in force cannot be turned off until a scheme without it is published for the current month. Mid-month incentives need the month's own published scheme.
- **Close screen.** The Kinza total is the sum of the 185/250/320 ml lines and is never typed. Food must be entered (0 is fine). Money (cash, credit, collections, expenses) is optional: a close with sales only is confirmed and marked "money not entered", and the rep can add it later the same day. Focus items appear on the close screen only when you tick "show on the rep's close screen" on the item (off for existing items after this update).

## 6. Free tier and known limits

Nothing in the admin console is withheld for the free tier; every admin screen described above works on it. Known limits of this deployment:

- **One upload at a time per server instance.** The upload lock is in memory, per admin and per instance. A second upload from the same admin while one runs is told to wait; two instances (as on a serverless host) do not coordinate, but a file is still applied all-or-nothing inside the database.
- **Upload memory.** Reading a 2 MB `.xlsx` can use up to about 300 MB of memory. Keep the Vercel function memory at the plan's default or higher; a file that stays within the 2 MB and 5,000-row limits is the supported case.
- **A forgotten PIN or password needs a new link from the admin** (`New sign-in link` in `/admin/users`); for the owner, run `pnpm admin:create-owner` again (`/setup` works only before the first owner exists). The old PIN or password keeps working until the new link is opened.
- Migrations use the connection in `DATABASE_URL`; behind a transaction pooler they can hang. A separate migration URL is planned.
- If pages fail with `EMAXCONNSESSION` (max clients reached), the app keeps only 2 connections per instance and releases idle ones after 5 seconds (`DB_POOL_MAX` changes the 2). If it still happens under load, upgrade the Supabase plan or wait a minute; connections free themselves.

## 7. AI and photos

The AI features and the photos are optional. Nothing in sections 1 to 6 needs them, and a rep can always type his close.

### Owner's checklist

1. **Provide the keys** as **Production** variables in Vercel (Settings, Environment Variables): `GEMINI_API_KEY` and `GROQ_API_KEY`, and `OPENROUTER_API_KEY` only if you use OpenRouter. Redeploy afterwards: a changed variable applies to a new deployment.
2. **Run the smoke check once** on your computer, with the same keys in your shell: `AI_SMOKE=1 pnpm ai:smoke`. It lists the model ids each key can really use and makes one tiny call per job, and its table shows which model actually answered. The defaults were verified live on 2026-11-26 with the owner's keys: Gemini `gemini-4-hydrogen` (new, and it answered HTTP 503 "high demand" that day, so the app falls back to `AI_GEMINI_FALLBACK_MODEL`, default `gemini-3.5-flash-lite`, in the same request), Groq `whisper-large-v3`, OpenRouter `google/gemma-4-31b-it:free` (a free model with 20 requests per minute and 50 per day class limits; prompts sent to free models may be logged or used for training). Correct a model variable only if the smoke list shows a different id you want, and see `docs/ai-providers.md` for the recorded results.
3. **Create the private storage bucket** (below) and confirm that a photo uploads, loads and deletes. The Storage request shape the app uses was verified live on 2026-11-26 (see `docs/ai-providers.md`); do it once on your own project anyway.
4. **Check on a real iPhone in the first week** (below), and fill `/admin/ai/mapping` from the first real report.
5. **Review the notice wording** the reps and the admin see before AI is used (see "What is sent" below) and answer the questions in section 8.

### Private photo storage (Supabase Storage)

1. In the Supabase project open **Storage** and create a bucket named `private-files` with **public access off**. The app never creates buckets and never makes a public link; every photo is served only by `/files/<id>` to a signed-in person who may see it.
2. In Vercel set (Production): `STORAGE_DRIVER=supabase`, `SUPABASE_URL` (`https://<ref>.supabase.co`) and `SUPABASE_SERVICE_ROLE_KEY` (the project's server key: a `sb_secret_...` key, or a legacy `service_role` key). Set `STORAGE_BUCKET` only if you named the bucket differently. These are server variables: never give one a `NEXT_PUBLIC_` name, because such a variable is sent to every browser.
3. Without `STORAGE_DRIVER=supabase` a production build refuses the local disk (a serverless disk does not persist), so photo features fail with a storage error instead of losing photos. Do not set `ALLOW_LOCAL_FILES` on Vercel.
4. Test it: as a rep add a photo to a return, save the close, reopen it and check the thumbnail loads. A failure here, or in the first live upload, usually means a path or header of the Storage request (`src/server/files/supabase-store.ts` keeps them in one block at the top, noted in `docs/ai-providers.md`).

### The providers

- **Gemini** (Google AI Studio key) reads report photos and answers assistant questions, and is the fallback for voice. **Groq** turns voice recordings into text. **OpenRouter** is an optional second provider for photos and questions (used when `OPENROUTER_API_KEY` is set; default free model `google/gemma-4-31b-it:free`, override with `AI_OPENROUTER_VISION_MODEL` and `AI_OPENROUTER_CHAT_MODEL`). If Gemini's primary model answers overloaded (503) or rate limited (429), the same request is retried once on `AI_GEMINI_FALLBACK_MODEL` (default `gemini-3.5-flash-lite`; `none` turns it off) before OpenRouter is tried. `AI_GEMINI_THINKING` defaults to `low` (Gemini 3.x and 4 reject a thinking budget of 0).
- Hosts the deployment must be able to reach: `generativelanguage.googleapis.com`, `api.groq.com`, `openrouter.ai` (only if used) and your `<ref>.supabase.co`. A request that cannot reach one is treated as a failed call and the next provider, if any, is tried.
- Photo, voice and assistant requests are allowed 60 seconds (`maxDuration`); Vercel's Hobby limit is well above that.

### Limits

- **The free tiers' own limits** (requests per minute and per day, and what a provider does with free-tier content) changed several times in the sources checked and are mostly UNVERIFIED: read the live pages and your AI Studio and Groq consoles, and see `docs/ai-providers.md`.
- **This product's limits**, whatever the providers allow: per rep per day 30 photos, 30 voice notes and 50 questions; per rep per minute 6 (one report of up to 6 photos), 5 and 6; per company per day 200, 300 and 500; for the whole deployment per day 400, 600 and 800 (`AI_GLOBAL_DAY_VISION`, `AI_GLOBAL_DAY_STT`, `AI_GLOBAL_DAY_CHAT`); and 40 photo uploads per rep per day. A failed request still counts. There is no deployment-wide per-minute limit until you set `AI_GLOBAL_MINUTE_VISION`, `AI_GLOBAL_MINUTE_STT` and `AI_GLOBAL_MINUTE_CHAT` (about 40 percent of the provider's verified per-minute limit once you have read it: one request can make up to 5 provider calls: two attempts on the primary model, one on Gemini's fallback model and two on the next provider, while the counters count it once).
- The admin sees today's use against the company limits, and the last 14 days, at `/admin/ai/usage`.

### What is sent

- A report photo (which can show customer names), a voice recording and a question with the rep's own figures, incentives and the company's policy text go to the AI providers to be read and answered. The rep's PIN and phone number are never sent by the app. Nothing a model returns is saved or shown as a figure until the rep has reviewed it and pressed confirm, or, for the assistant, until the app has checked every number against the rep's own figures. No model takes part in any calculation.
- **Free tiers may use what is sent to improve their services.** Google's pricing page lists "content used to improve our products" as yes for the free Gemini tier; the other providers' terms were not verified. The rep's notice and the admin's confirmation say this, and say it is free during the trial. If you move to a paid plan, update that wording in the three language catalogs and raise `AI_NOTICE_VERSION`, so reps accept it again.
- Each rep reads and accepts the notice once before his first use (and again whenever its version is raised); he can withdraw in Settings. The admin sees the same points before switching AI on for the company at `/admin/ai`.

### Switching AI off

- **Everything at once:** set `AI_DISABLED=1` as a Production variable and redeploy. No provider is called, whatever any company's setting says.
- **One company:** the admin presses "turn off" at `/admin/ai`. A new company starts with AI off. The photo, voice and assistant buttons then say they are unavailable and typing is unaffected.
- **One rep:** he withdraws his agreement in Settings.

### Never set in production

`AI_PROVIDER=fake`, `ALLOW_AI_FAKE`, `ALLOW_LOCAL_FILES`, `APP_TODAY`, `ALLOW_APP_TODAY`, `ALLOW_DEMO_SEED`, `ALLOW_LOCAL_DB`. The fake provider returns fixed sample figures, so a deployment that used it would show every rep the same invented numbers. Keys are never put in a variable whose name starts with `NEXT_PUBLIC_` and never in the repository.

### How long things are kept

| What | Kept | Notes |
| --- | --- | --- |
| Report photos | 30 days after the day they record | Only the rep who took one can open it. |
| Return photos | 180 days after the day they record | The rep, his supervisor and the admin can open them. |
| A photo not saved with a close | 24 hours | Then it is deleted. |
| Assistant conversations | 30 days | One rolling conversation per rep; the rep can clear it at any time; admins and supervisors never read it. |
| AI usage rows (counts and codes only, no text, no names in the admin view) | 90 days | |
| Daily counters | 3 days | |
| A draft's receipt (the proof a close was read for this rep and day) | Valid for 24 hours, deleted a day after it expires | |
| Voice recordings | Not kept | Only the text is used. |

Old items are cleared by `runMaintenance` (`src/server/maintenance.ts`). It runs after a photo upload or an assistant question, at most once every 10 minutes per server instance, so something may outlive its period until the next upload or question; meanwhile the app serves no photo past its retention and shows no conversation row older than 30 days. The daily job (section 10) also calls the same function every morning, so retention no longer waits for an upload or a question.

### What to check on a real iPhone in week one

Nothing below could be tested without a real device, so none of it is verified:

1. **Camera capture** for a return photo (the camera opens, the photo uploads) and choosing a report photo from the library or a screenshot.
2. **Voice recording**: Safari should record `audio/mp4`; check the permission prompt, a 10-second note, a note cut by locking the phone, and the file-picker fallback if recording is not offered.
3. **Arabic read-aloud**: whether the iPhone offers an Arabic voice. When it does not, the assistant shows the answer written and a hint, with no listen button.
4. **A real day-end report photo from the sales program** (the spec still lacks a sample): how well it is read, and which labels it uses.
5. **Real Arabic recordings in the rep's own dialect**: how well the numbers are heard, and what the voice reader gets wrong.

When the first real report is available, open `/admin/ai/mapping` and write each field's name exactly as the report prints it, so reading from photos becomes more accurate.

## 8. Questions for the owner

Each has a working default and none blocks the build.

1. **The notice the rep reads before using AI.** Is the Arabic wording acceptable (`ai.notice` in `src/i18n/messages/ar.json`), and should the company's name or a contact person appear in it? Please review it and the data-use sentence about free tiers.
2. **Who may see photos.** Default: a report photo only by the rep who took it; return photos by him, his supervisor and the admin. Should admins also see report photos?
3. **How long to keep things.** Defaults: report photos 30 days, return photos 180 days, conversations 30 days, usage counts 90 days. Does the company need return photos for longer (for claims with suppliers)?
4. **Voice recordings.** Default: not kept. Keep them for a few days so a disputed number can be replayed?
5. **"What reps ask most" for a small team.** Default: a topic appears only when 3 different reps asked it, so with one pilot rep the card stays empty. Show topics anyway during the pilot?
6. **AI on by default.** Default: off for every new company until its admin turns it on. Should the pilot company start with it on?
7. **Daily limits.** Defaults per rep: 20 photos, 30 voice notes, 50 questions a day. Enough for the pilot rep?
8. **Free services and customer names.** The design accepts free tiers for the pilot, and a report photo can show customer names. Does the pilot company agree in writing, or should photos wait for a paid tier?
9. **Reading aloud.** Default: the phone's own voice; no button when the phone has no Arabic voice. If the pilot rep's iPhone has none, is a server voice (possibly paid later) wanted?
10. **Returns and focus items in a photo.** Default: the rep types them. Should a later version try to read them from the report?
11. **The real report.** Screenshots of the sales program's day-end report are still needed (design spec section 13, item 3) to fill the label mapping and to test reading on real photos, and real Arabic voice notes from the rep to test the dialect.

## 9. Offline close (plan 4 C2)

The rep can fill and save his close with no signal; it is sent when the signal returns.

- **How it works.** With no signal, "Confirm the day" keeps the close on the phone and says so. A banner on every app screen shows "Waiting to send (n)". The phone sends the queue by itself when the app opens, when the signal returns and when the app comes back to the front; on Android Chrome the browser also sends it in the background (Background Sync). iPhone has no background sync: the close goes when the rep next opens the app with signal.
- **Opening the app with no signal** shows the offline page: the queue and a short close form for today (sales lines and money), as the close screen last showed them on this phone. The rep must have opened the close screen once with signal on that phone.
- **Photos taken with no signal** (up to 6) are kept on the phone. With signal, the banner offers "Read them now": the rep opens them and taps Read, and the AI draft is checked and confirmed as usual. Nothing is read or confirmed without him. Return photos still need signal (they upload at once).
- **Checks on arrival.** Every close is checked by the server when it arrives, on the server's today: the date (not in the future, a selling day), every figure, the photos. A close the server refuses stays on the phone marked "needs your check" with the reason; the rep opens it (his figures are filled in) or drops it.
- **The server wins.** A queued close never overwrites a close that changed after the phone saw it (edited on another device, or confirmed earlier): it comes back for the rep's check instead. Lines an admin's upload set keep the admin's figure, as always.
- **Never applied twice.** Each queued close carries a key made on the phone; a retry (lost answer, the page and the background worker both sending) is recognised and changes nothing (table `close_submissions`, migration 0023; keys kept 30 days).
- **What the phone keeps** (IndexedDB, this browser only): the rep's typed fields and the day for each waiting close, the version of the day he saw, the photos he took for a waiting photo close, the close form's layout (line names and units, no figures), and a short hash naming the signed-in rep (never his id). A waiting close is dropped after 14 days. **Signing out deletes all of it**, including closes not yet sent. Another rep signing in on the same phone never sees or sends them (the server also refuses a close queued under another rep's session).
- **What the service worker caches** (`public/sw.js`): the offline page and the static build files (scripts, styles, icons) only, in one cache per deployment; old caches are deleted when a new deployment takes over. It never caches a signed-in page, an API answer, a server action or a private photo (`/files/*`).

## 10. Web push and the daily job (plan 4 C3)

Push is **off and invisible** until the keys below are set. Nothing else depends on it.

### Owner's checklist

1. On a computer with the repo: `pnpm push:keys`. It prints a new `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (shown once, never written to a file).
2. In Vercel (Settings, Environment Variables, **Production**) add:
   - `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: the two printed values;
   - `VAPID_SUBJECT`: the app's contact, `mailto:<an address you read>` (or an `https://` page of yours). Push services use it to reach the sender; it is not shown to reps;
   - `CRON_SECRET`: a random string of at least 16 characters (a password manager's 40 letters and digits). Vercel sends it to the daily job; the job refuses any request without it.
3. Redeploy. Settings on the phone now shows **Notifications**.
4. Keep `VAPID_PRIVATE_KEY` private. A new key pair invalidates every phone's subscription: each rep turns notifications on again.

### On the phone

- The rep or supervisor turns **Notifications** on in Settings. The phone asks permission only then, on his tap. Switches below choose what is sent: the close reminder, the morning brief, and for a supervisor "reps who have not closed".
- **iPhone:** push works only for the app added to the Home Screen, on iOS 16.4 or later. In Safari the switch is replaced by that explanation and a link to the install guide.
- A notification holds a generic title and body in the user's language and a link into the app; never a name, a figure or a customer. Tapping it opens the app.

### The daily job and its limits

- **Vercel Hobby runs a cron job at most once a day**, at a time that may drift within the hour. `vercel.json` runs `GET /api/cron/daily` at 03:41 UTC (06:41 Riyadh). That one run:
  - sends the **morning brief** on a selling day;
  - tells a rep who did not close the **last selling day** to record it (a rep who has never closed is not chased);
  - tells a supervisor that some of his reps did not close the last selling day;
  - runs the retention sweep (section 7).
- **The evening "close today" reminder** cannot run from Hobby's single cron. The same route sends it with `?run=reminder`: any external scheduler (for example a free cron service) can call `GET https://<your-domain>/api/cron/daily?run=reminder` with the header `Authorization: Bearer <CRON_SECRET>` at, say, 19:30 Riyadh. Until then there is no evening reminder; the morning "last selling day not closed" covers the gap. On a paid Vercel plan, add a second entry to `vercel.json` instead.
- The run uses one time for every company: a company in a time zone far from Riyadh gets the brief at another local hour.
- A phone that uninstalled the app or blocked notifications is removed when the push service says so (404/410). Any other push failure is counted and ignored: the app never waits on push.
- The job's answer holds counts only (companies, notifications, sent, failed, removed, and the sweep's counts).

## 11. Operations and safety (plan 4 F)

- **Health page.** Signed in as the owner, open **System health** (`/admin/health`): server errors of the last 24 hours and 7 days, AI failures, fallbacks and rate limits, the database and its migrations, the last daily job, and which settings are present (yes / no only, never values). Company admins cannot open it.
- **Error emails (optional).** Add `RESEND_API_KEY` (a key from resend.com) and `ALERT_EMAIL` (your address) as Production variables and redeploy. At most one email an hour, only when a new kind of error appears; it names the kind and the route, never user data. Without them nothing is sent and the health page says so. Resend's test sender only delivers to the address of your Resend account; set `ALERT_FROM` to a sender on a domain you verified in Resend to use another address.
- **After deploying:** delete `SETUP_TOKEN` (the health page marks it "Check this" while it is set) and rotate any AI key that was ever pasted into a chat or a document.
- **Access review.** **Account access** (`/admin/access`): the owner sees every admin and owner account, an admin his company's people; each with last sign-in and signed-in devices, "Sign out everywhere" and "Turn off / Turn on" (reversible). Check it once a month.
- **Backups.** Weekly `pnpm db:export` from your computer and a monthly restore rehearsal: [BACKUP-RESTORE.md](BACKUP-RESTORE.md).
- **Privacy.** Retention choices and "Delete a person's data on request": **Privacy and data** (`/admin/privacy`), see [PRIVACY.md](PRIVACY.md).
