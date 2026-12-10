# Backups and restore

## ملخص بالعربية

- **ما يقدمه Supabase المجاني:** نسخة يومية تلقائية تُحفظ عدة أيام فقط، ولا يمكنك تنزيلها بنفسك من الخطة المجانية، ولا يوجد استرجاع إلى لحظة معيّنة. إذا حُذف شيء بالخطأ في منتصف اليوم ضاع ما بعد آخر نسخة يومية، وإذا أوقف Supabase المشروع (بعد أسبوع بلا استخدام) أو حُذف المشروع ضاعت النسخ معه.
- **لذلك:** خذ نسخة بنفسك **كل أسبوع** (وقبل أي تغيير كبير) من جهازك:
  1. افتح الطرفية (Terminal) في مجلد المشروع.
  2. اكتب سطر الاتصال بقاعدة البيانات في الطرفية نفسها فقط (لا ترسله في أي محادثة).
  3. شغّل `pnpm db:export` ثم `pnpm db:verify-export <اسم الملف>` وتأكد أن النتيجة تبدأ بـ OK.
- **احفظ الملف** في مكانين: جهازك ومجلد خاص في Google Drive أو OneDrive (ليس مجلدًا مشتركًا). الملف فيه بيانات الشركة الحقيقية.
- **ما لا يُنسخ عمدًا:** الرموز السرية وكلمات المرور (مشفّرة) وجلسات الدخول وروابط الدعوة واشتراكات الإشعارات. بعد الاسترجاع يحتاج كل شخص رابط دخول جديد.
- **تمرين الاسترجاع:** مرة كل شهر استرجع آخر نسخة في مشروع Supabase تجريبي فارغ (القائمة أدناه) لتتأكد أن النسخ تعمل فعلًا.

---

## English

### What Supabase gives you automatically

| Plan | Automatic backups | Point-in-time restore | Can you download them? |
| --- | --- | --- | --- |
| Free | Daily, kept a few days | No | No (restore is only through Supabase, and not on every free project) |
| Pro (paid) | Daily, kept 7 days | Paid add-on | Yes, from the dashboard |

Check the current terms in the Supabase dashboard (**Database → Backups**); they change.

**What is lost if only the free daily backup exists:**
- everything written since the last daily backup (a day of closes, uploads and settings);
- everything, if the project is paused and later deleted, or deleted by mistake: the backups go with the project;
- you cannot pick a moment ("restore to 10:15 before the bad upload"), only the last daily copy, and only through Supabase.

That is why the app has its own export. It runs from your computer, writes one file, and that file can rebuild the data on any new Supabase project.

### Weekly export (about 2 minutes)

You need: this repository on your computer, Node 22 and pnpm (as in the README), and the database connection string.

1. In Supabase open **Project Settings → Database → Connection string**, choose **Session pooler** (port 5432) or **Direct connection**, and copy it. Replace `[YOUR-PASSWORD]` with the database password.
2. Open a terminal in the repository folder and run, pasting the string where shown (it stays on your computer; never paste it into a chat, an email or a document):

   macOS / Linux:
   ```sh
   pnpm install
   read -s DATABASE_URL && export DATABASE_URL     # paste the string, press Enter (nothing is shown)
   pnpm db:export
   pnpm db:verify-export backups/<the file name printed above>
   unset DATABASE_URL
   ```

   Windows (PowerShell):
   ```powershell
   pnpm install
   $env:DATABASE_URL = Read-Host -MaskInput "Connection string"
   pnpm db:export
   pnpm db:verify-export backups\<the file name printed above>
   Remove-Item Env:DATABASE_URL
   ```
3. `db:verify-export` must print `OK`, the row count of each table and a checksum. Write the date, the total rows and the first 8 characters of the checksum in a small log (a note is enough).

The export only reads. It never prints the connection string or any row, only table names and counts.

**What the file holds:** every table of the app as JSON lines, gzipped (`backups/salesman-assistant-<date>.ndjson.gz`), with the number of migrations applied, a row count per table and a SHA-256 checksum at the end.

**What is left out on purpose (and listed inside the file):** PIN and password hashes, sign-in sessions, invite links and push subscriptions. They are secrets or device keys that are useless on another database. After a restore everyone signs in again with a new link.

### Where to keep it

- Two places: your computer, and a private cloud folder (Google Drive or OneDrive in your own account, not a shared folder).
- Keep the last 8 weekly files and the first file of every month; delete older ones.
- The file contains real names, logins and sales figures. Do not email it or share it.

### Restore rehearsal (once a month, about 20 minutes)

The aim is to prove the files work before you need them. Never restore into the real project.

1. In Supabase create a new, empty project named `restore-rehearsal` (free tier).
2. Copy its connection string as above.
3. In the terminal, with that string (not the real one):
   ```sh
   read -s DATABASE_URL && export DATABASE_URL     # the REHEARSAL project's string
   pnpm db:verify-export backups/<latest file>
   pnpm db:restore backups/<latest file>
   unset DATABASE_URL
   ```
   `db:restore` creates the tables first, refuses a database that already has a company in it, and loads everything in one transaction (all or nothing).
4. Check:
   - [ ] the restore printed the same total rows as the verify step;
   - [ ] `pnpm admin:create-owner <your email> <your name>` (with the rehearsal string set) prints an owner link; open it on a local copy of the app (`DATABASE_URL=<rehearsal string> pnpm dev`) and set a password;
   - [ ] **Companies** lists every company; **Account access** shows the admins; "New sign-in link" works for one admin;
   - [ ] an admin's **Monthly statements** for last month show the same totals as the real site;
   - [ ] a rep signs in with a new link from his admin and sees his month.
5. Delete the rehearsal project in Supabase (Project Settings → General → Delete project). Its data is a copy of real data.
6. Note the date and the result in your log.

### Restoring for real

Only when the real project is lost or damaged: create a new Supabase project, restore the latest verified file into it as in the rehearsal, then change `DATABASE_URL` in Vercel (Production) to the new project's string and redeploy. Photos are not in the export (they live in Supabase Storage and are deleted after their retention anyway); report photos of the lost days cannot be recovered. Everyone then needs a new sign-in link: the owner gets one with `pnpm admin:create-owner`, gives each admin one from **Account access**, and each admin gives his people one from **Reps and users**.
