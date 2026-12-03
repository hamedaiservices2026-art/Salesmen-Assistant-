# MSL / TDP coaching

## ملخص بالعربية

- **المندوب** يفتح «MSL / TDP» من الشاشة الرئيسية (`/app/msl`)، يصوّر شاشة **MSI Review** في الجهاز المحمول (صورة إلى ثلاث صور إذا كانت القائمة مستمرة)، يراجع القراءة ويصححها، ثم يضغط «تأكيد وتحليل».
- التطبيق يحسب نسبة TDP لكل فئة (CSD، Water، LRB - Others) وللإجمالي، وكم صنفًا من قائمة MSL يلزم بيعه للوصول إلى النسبة المطلوبة (95% افتراضيًا)، وأي الأصناف يبدأ بها: الأصناف التي اشتراها العميل من قبل أولًا، ثم الأكثر مبيعًا في الشركة.
- بدون صورة: يبحث المندوب عن العميل في ملف TDP ويحصل على التحليل نفسه.
- بعد الزيارة يعلّم ما باعه ويحفظ، فيرى نسبة TDP قبل وبعد.
- **المشرف** يرى في «فريقي» مراجعات مندوبيه هذا الشهر وما بيع اليوم.
- **المدير** يرفع ملف «TDP by SKU» الشهري من «رفع الملفات» (فحص أولًا ثم تطبيق)، ويضبط النسبة المطلوبة (للشركة ولكل فئة اختياريًا) وتصنيف الأصناف من صفحة «MSL».
- صورة شاشة MSI لا تُحفظ: تُحذف فور قراءتها. لا يُطلب من الذكاء الاصطناعي اسم المندوب أو رقمه.

## How it works

### Rep (`/app/msl`)

1. **Photo**: one to three photos of the handheld's MSI Review screen go into a tray (camera or gallery) and are read one by one through `POST /app/ai/msl-photo`. The reads are merged: the same customer, items de-duplicated by code. If the screen's "Remaining Items" count is larger than the items read, the draft says the list continues and offers the tray again.
2. **No photo**: search the customer by name or code in the active TDP file; the draft is built from the file (its MSL rows, with the missing ones as items).
3. **Draft**: customer code and name, target/actual per category, the items (code, quantity, last invoice date). Everything can be edited; an item not on the company's MSL list is flagged and never counted.
4. **Result**: per category and total, the current TDP, the required count and how many more MSL items are needed; the ordered picks; the rep ticks what he sold and saves, and sees TDP before → after.

### Arithmetic (`src/domain/msl/tdp.ts`)

- TDP% = actual / target, kept in hundredths of a percent and rounded half up (74/78 = 94.87%, as the handheld shows).
- Required count = ceil(required% × target); needed = max(0, required count − actual). 78 × 95% = 74.1 → 75, so CSD needs 1; 32 × 95% = 30.4 → 31, so LRB needs 1; Water 7/7 is met; total 117 × 95% = 111.15 → 112, so the total needs 1.
- Required TDP: the admin's figure for the category if set, else the company's figure, else 95%.

### Ranking (`src/domain/msl/recommend.ts`)

- Categories that need items: most needed first, then the larger percentage-point gap, then CSD, Water, LRB. For the sample photo the LRB gap (1.25 points) is larger than CSD's (0.13), so 830006 comes before 109012.
- Within a category: items the customer bought before (most recent invoice first), then the larger previous quantity, then company-wide volume in the TDP file, then code.
- If the total still needs more after the categories, extra picks come from the remaining items.
- Suggested quantity: the previous quantity, else 1.

### Category of a SKU

In this order: the file's growth columns (`% CSD Growth`, `% Water Growth`, `% LRB - Other Growth`; `% LRB Growth` is a total and ignored), the admin's map on `/admin/msl`, then a guess from the description (Aquafina → Water; Mirinda Plus, Gatorade, Lipton, Sting… → LRB; Pepsi, 7UP, Mirinda, Shani… → CSD). SKUs left without a category are listed for the admin to map.

### Admin

- `/admin/uploads` → **TDP by SKU**: download the template, check the file (counts, period, the file's TDP%, every row error by row and column), then apply. A file is applied whole or not at all; the previous file stays for the route trend.
- `/admin/msl`: overall TDP and by category, required TDP settings, reps' reviews this month and today's line, SKUs most often missing, the route trend over the last files, outlets lowest first, and the category map.

### Data (migration 0025)

`msl_batches` (one active per company), `msl_outlet_skus` (rows of a file), `msl_sku_categories` (the admin's map), `msl_settings` (required TDP in basis points), `msl_visits` (one confirmed review: date, customer code and name, source, counts, what was recommended and sold; no photo). Every query is scoped to the signed-in company; reps write only their own visits, supervisors read only their reps, settings and files are admin only.

### Privacy

- The MSI photo is stored only for the moment of reading, then soft-deleted and removed by the next sweep (stricter than the report-photo retention).
- The prompt asks for the customer, the categories and the items only; never the rep's name or ID.
- AI usage is logged without content (feature `msl_photo`), within the company's vision quota.

### Demo data

`seedDemoMsl(db, companyId)` in `src/db/demo-msl.ts` loads 59 synthetic SKUs and 6 outlets through the real import; customer 178441078235 has exactly the six missing items of the sample photo.
