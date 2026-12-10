# Privacy: what is kept, for how long, and who sees it

## ملخص بالعربية

- **الصور الصوتية والتسجيلات:** التسجيل الصوتي لا يُحفظ أبدًا؛ يُرسل لتحويله إلى نص ثم يُنسى، والنص يعود إلى هاتف المندوب فقط. صورة MSI تُحذف فور قراءتها.
- **صورة تقرير الإغلاق:** تُحفظ مرتبطة بالإغلاق ليراها **المندوب نفسه فقط**، ثم تُحذف بعد المدة التي يختارها مدير الشركة (افتراضيًا ١٤ يومًا، والحد الأقصى ٣٠). الأرقام المؤكدة تبقى.
- **صور المرتجعات:** يراها المندوب ومشرفه ومدير الشركة، وتُحذف بعد ١٨٠ يومًا.
- **محادثة المساعد:** للمندوب وحده، ٣٠ يومًا. لا يراها المشرف ولا المدير ولا المالك.
- **سجل استخدام الذكاء الاصطناعي:** أعداد ورموز فقط (لا أسئلة ولا نصوص ولا أرقام)، ٩٠ يومًا افتراضيًا ويمكن تقصيرها.
- **سجل الأخطاء:** نوع الخطأ ومكانه وعدد مرّاته فقط، بعد إزالة أي أسماء أو أرقام أو عناوين، ٣٠ يومًا. يراه مالك المنصة فقط.
- **حذف بيانات شخص عند طلبه:** من صفحة "الخصوصية والبيانات" يكتب المدير اسم دخول الشخص للتأكيد، فيُحذف اسمه ودخوله وأجهزته ورسائله وصوره وملاحظاته، وتبقى أرقام مبيعاته المغلقة باسم "Former rep" حتى لا تتغير إجماليات الشركة. يُسجّل الإجراء في سجل الحسابات. لا يمكن التراجع.
- **الشركات منفصلة:** لا يرى أي مستخدم بيانات شركة أخرى، وكل وظيفة في الخادم تتحقق من ذلك.

---

## English

### Where personal content goes (audit, December 2026)

| Content | Stored? | Where | How long | Deleted how |
| --- | --- | --- | --- | --- |
| Voice recording (close by voice, assistant voice) | **No** | Sent to the speech provider, never written to disk or database | - | Not kept |
| Transcript of a recording | No (server) | Returned to the rep's phone only | - | Not kept on the server |
| Report photo read for a close | Yes | Private file store (Supabase Storage bucket, not public) + a `files` row | Per company: 1 to 30 days, default **14** (`/admin/privacy`); a photo never attached to a confirmed close goes after 24 hours | Daily job: marked deleted, then the bytes and the row are removed |
| MSI (shelf) photo | Briefly | File store | Deleted right after it is read (soft delete, bytes removed by the next sweep) | Daily job |
| Return photo | Yes | File store + `files` row | 180 days | Daily job |
| Figures read from a photo or voice note (the draft) | No (server) | In the rep's browser until he confirms; the server keeps only a receipt (`ai_drafts`: rep, date, photo/voice, no value) | Receipt: 48 hours, and at most the company's draft retention | Daily job |
| Confirmed close figures, returns, notes | Yes | Database | Kept (they are the company's sales records) | Only notes are cleared on a deletion request |
| Assistant conversation | Yes | `assistant_messages` | 30 days | Daily job |
| AI usage log | Yes, codes and counts only (kind, feature, provider, model, outcome, attempts, latency, tokens, topic code) | `ai_usage` | Per company: 7 to 90 days, default **90** | Daily job |
| Report item names the reader could not place | Yes, the item name only (no quantity, rep or close) | `ai_unmatched_items` | Until the admin maps or ignores them | Admin |
| Server errors | Yes: class, route pattern, scrubbed message (no quoted text, ids, digits, emails or URLs), count per hour | `error_log` | Per company: 7 to 30 days, default **30**; platform rows 30 days | Daily job |
| Account actions (sign out everywhere, turn off/on, new link, data deletion, retention change) | Yes, ids and codes only | `audit_log` | Kept | - |
| Server console output (Vercel logs) | Class names only, with two known exceptions below | Vercel | Vercel's own retention | - |

Known exceptions found in the audit (not changed in this release, see "not done"): the Excel upload apply failure (`src/server/admin/uploads.ts`) and the upload request failure (`src/server/admin/upload-request.ts`) log the error message to the server console, which for a database error can contain a value from the file.

AI providers: photos and recordings are sent to the configured provider (Gemini, Groq, optionally OpenRouter) to be read. See `docs/ai-providers.md` for each provider's data terms; OpenRouter's free models may log prompts.

### Who can see what

| Data | Rep | Supervisor | Company admin | Platform owner |
| --- | --- | --- | --- | --- |
| His own figures, closes, commission | Yes | His reps' | Whole company | No |
| Report photos | His own | No | No | No |
| Return photos | His own | His reps' | Whole company | No |
| Assistant conversation | His own | No | No | No |
| AI usage (counts) | No | No | His company | All, on `/admin/health` |
| Error log | No | No | No | All, on `/admin/health` |
| Accounts (role, last sign-in, devices) | No | No | His company, on `/admin/access` | Admin and owner accounts, on `/admin/access` |
| Another company's anything | No | No | No | Company list and admin accounts only |

Every server function takes the company and role from the session, never from the browser, and filters by company; the isolation tests (`*.test.ts` next to each function) check that another company's ids are refused.

### Retention settings

`/admin/privacy` (company admin): report photos read for a close (1 to 30 days, default 14), AI usage log (7 to 90, default 90), the company's error-log rows (7 to 30, default 30). The daily job (`/api/cron/daily`) applies them. Changing them is recorded in the account log.

### Deleting a person's data on request

`/admin/privacy` → "Delete a person's data on request" (company admin; reps and supervisors of his own company; the admin types the person's login to confirm). In one transaction:

- removed: name (becomes "Former rep"), login (becomes a random `former-…`), PIN, lock counters, AI notice, last sign-in, supervisor link, every session, invite link, push subscription and preference, notification, assistant message, AI draft receipt and offline-sync key; photos are marked deleted and their files removed by the next daily job; the free-text note on his closes is cleared;
- kept: closed sales and collection figures, returns, targets, coverage counts and MSL visits, under "Former rep", so company totals and statements do not change;
- the account is turned off and can never be turned on again or get a new link;
- one row is written to the account log (who did it, when, how many rows of each kind; no name).

It cannot be undone. Older database exports (`docs/BACKUP-RESTORE.md`) still contain the person's data until they are deleted under your backup rotation.
