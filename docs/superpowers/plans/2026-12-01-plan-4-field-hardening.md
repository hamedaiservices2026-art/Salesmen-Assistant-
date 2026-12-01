# Plan 4: pilot hardening and field features (draft for owner review)

Status: DRAFT. Nothing here is built. Work starts only after the owner confirms the 1 December release
(size lines, Kinza total from sizes, money optional, multi-photo camera, carry-forward, monthly statement)
works in the field. Order below is the proposed priority; the owner re-orders freely.

## A. Fix what the first real days show (always first)
Collected from real use in the first week: wrong photo reads, voice misses, confusing screens, slow pages.
Each item is a small fix with a test that reproduces it. Exit: a week of closes with no blocking problem.

## B. Money and commission rules still open
1. **Commission by category**: a scheme component can name a category (sum of its size lines) as well as a
   single line. Needs `group:<code>` references in evaluate, validate, project and the line-locking check.
2. **Category target separate from the sum of sizes** (optional override on the targets page).
3. **Zero target means zero**: today a target of 0 is stored as "no target", so a carried-forward value still
   applies. Proposal: once any target for the month is entered for a rep, use only that month's.
4. **Pack remainders**: 250 ml leftover packs round half up to a case. Decide with the owner: keep
   fractions of a case (one decimal) for targets and commission, or keep rounding and show the exact number.
5. **3,500 SAR monthly maximum**: enforce or not (open owner question).

## C. Install and daily use on the phone
1. **Install guide** inside the app (iPhone Safari: Share, Add to Home Screen; Android: Install), shown once,
   in ar/en/ur.
2. **Offline close**: the rep can fill and save a close with no signal; it queues on the phone and sends when
   the connection returns (service worker + local queue, conflict rule: server wins for admin-recorded lines).
3. **Web push**: reminder to close the day (time per company), supervisor alert when a rep has not closed,
   and a morning brief. iPhone needs the app installed to the Home Screen first (iOS 16.4+).
4. **Speed**: measure after the Seoul region change; if still slow, cut queries per page (batch the home page
   loads), cache the company lines, and consider moving the database to a region near Saudi Arabia.

## D. Supervisor and admin
1. **Supervisor mobile team view**: who closed today, who is behind target, tap into a rep's statement.
2. **Admin overview**: category rows, days without money, unmatched report rows waiting for a mapping.
3. **Item mapping screen** for SalesBuzz names (food items, new sizes) with a "learn from this correction"
   option, so a repeated unmatched name is mapped once.
4. **Bulk import of reps and targets** from Excel (the owner already uses Excel uploads for sales).

## E. AI quality
1. Keep a small set of real report photos (with the owner's consent) as a regression check for the reader.
2. Voice: number words said back to back, Gulf and Egyptian dialect samples, per-size sentences.
3. Free-tier limits: watch quota and 503s in the AI usage page; add a paid fallback key switch if needed.
4. Review the Arabic rep notice wording with the owner.

## F. Operations and safety
1. Daily database backup check (Supabase), and a restore rehearsal.
2. Error alerts to the owner (email) when a page returns 500 or the AI fails repeatedly.
3. Delete the setup variable, rotate the Gemini key, review who has admin access.
4. Privacy: retention defaults, who can see report photos, deletion on request.

## Decisions needed from the owner
- Order of sections B to D after the first week.
- Whether the 3,500 SAR cap applies, and how to treat pack remainders.
- Whether supervisors need push alerts or only the team screen.
- The real December targets (due about the 5th) and any new commission rules.

## Process
Same as plans 1 to 3: tests first, one implementer per task, adversarial review for anything touching
money, access or privacy, full test and end-to-end runs before every release to `main`.
