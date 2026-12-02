# عرض تجريبي لشركة مشروبات (على نمط بيبسي) / Demo script for an FMCG beverage company

> كل الأسماء والأرقام في الشركة التجريبية **"Demo – Pepsi"** وهمية. أرقام العمولة **أمثلة للاستبدال**.
> All names and figures in the **"Demo – Pepsi"** company are synthetic; the commission figures are **EXAMPLE numbers to replace**.

---

## العربية

### قبل العرض (قائمة تحقق)

1. **إنشاء الشركة التجريبية (مرة واحدة):** ادخل `/admin/signin` بحساب مالك المنصة ← **الشركات** ← بطاقة "شركة تجريبية (على نمط بيبسي)" ← **إنشاء شركة تجريبية**. انتظر حتى دقيقة.
   - تظهر روابط الدعوة **مرة واحدة فقط**: مدير، مشرف، و4 مناديب. انسخها فورًا إلى ملاحظة خاصة أو أرسلها لنفسك.
   - إذا ظهر "الأيام التجريبية: X من Y" وX أقل من Y، اضغط الزر مرة أخرى ليكمل الأيام (لا ينشئ روابط جديدة ولا يكرر شيئًا).
   - الضغط مرة ثانية آمن: لا يلمس أي شركة أخرى (ومنها شركة التجربة الحقيقية).
2. **افتح الروابط على الآيفون:** رابط المندوب الأول (فهد القحطاني، الأفضل أداءً) على آيفون العرض، اختر رمز PIN من 6 أرقام. رابط المدير على اللابتوب (اختر كلمة مرور). رابط المشرف على جهاز ثانٍ أو نافذة خاصة.
3. **أضف التطبيق للشاشة الرئيسية** على الآيفون (Safari ← مشاركة ← "إضافة إلى الشاشة الرئيسية") وافتحه من الأيقونة مرة قبل العرض.
4. **صلاحية الكاميرا:** الإعدادات ← Safari ← الكاميرا ← "اسأل" أو "سماح". جرّب زر صورة التقرير مرة قبل العرض. وكذلك **الميكروفون** للصوت.
5. **مفتاح Gemini:** تأكد أن `GEMINI_API_KEY` مضبوط في Vercel (Production) وأن الذكاء الاصطناعي مفعّل للشركة (الشركة التجريبية مفعّلة تلقائيًا؛ تأكد أن `AI_DISABLED` غير مضبوط). للصوت يلزم `GROQ_API_KEY` (أو يُستخدم Gemini احتياطًا).
6. **حصة الذكاء الاصطناعي:** صفحة المدير `/admin/ai/usage`. كل صورة = طلب واحد؛ 3 صور للتقرير = 3 طلبات. لا تجرّب عشرات المرات قبل العرض.
7. **الإنترنت:** جرّب على شبكة العرض. إن كانت الشبكة ضعيفة: التقفيل بدون إنترنت يُحفظ على الجوال ويُرسل عند عودة الاتصال، **لكن قراءة الصور والصوت تحتاج إنترنت**.
8. **اطبع أو جهّز صورة تقرير HHC "SALES SUMMARY"** (الصورة التي أرسلها العميل) وصورة "COLLECTION REPORT" لتصويرها أثناء العرض.

### سيناريو العرض (10 دقائق)

**1. المدير يجهّز الشركة (دقيقتان) — على اللابتوب كمدير "Demo – Pepsi"**
- **الخطوط** (`/admin/lines`): 19 خطًا، خط لكل عبوة من تقرير HHC، مقسمة على 3 فئات: مشروبات غازية (CSD)، مشروبات أخرى (LRB - Other)، مياه (Water)، مع الحجم بالمل. "مجموع الفئة يُحسب دائمًا من عبواتها".
- **الأهداف** (`/admin/targets`، ديسمبر 2026): هدف لكل مندوب لكل عبوة؛ مجموع الفئة يظهر تلقائيًا. "يمكن رفعها من Excel أيضًا".
- **العمولة** (`/admin/schemes`، ديسمبر): خطة منشورة — 2,500 ريال عند 100% من الهدف (غازي 1,200 / أخرى 600 / مياه 700)، و**الضعف عند 110%** (2,400 / 1,200 / 1,400)، وحافز 2 ريال للكرتون على **غازي زجاج 250** و**أخرى زجاج 300** (العبوتان المؤطرتان بالأحمر في تقرير العميل). قل بوضوح: "هذه أرقام مثال، تضعون أرقامكم".
- **ربط الأسماء** (`/admin/ai/mapping`): كل كود عبوة من التقرير (مثل `CSD_CAN240`) مربوط بخطّه. "أي كود جديد لا يعرفه النظام يظهر هنا ويُربط بضغطة".

**2. المندوب يقفل يومه بصورة تقرير HHC (دقيقتان) — على الآيفون كمندوب**
- **تقفيل اليوم** ← **صورة التقرير** ← صوّر تقرير SALES SUMMARY على 2–3 صور متداخلة ← **قراءة**.
- اعرض: كل صف (الفئة، العبوة، الكراتين المحوّلة بالكسور مثل 42.6667) مع الخط الذي يُحسب عليه؛ الصفوف المكررة في صورتين تُحسب مرة واحدة؛ مجموع كل فئة (TOTAL) والإجمالي العام يُطابَق كتحقق فقط.
- "النظام لا يخمّن": صف غير معروف يظهر للمندوب ليختار. الكسور تُقرّب لأقرب كرتونة عند الحفظ ويظهر الرقم الدقيق تحت الخط.
- **التحصيل:** صوّر "COLLECTION REPORT": يملأ **تحصيل كاش** و**تحصيل شبكة** (و**تحويل بنكي** إن وجد)، والإجمالي (Total) للتحقق فقط. **الرصيد (Balance) وحد الائتمان لا يُقرآن أبدًا كمبيعات أو تحصيل.** "الكاش المطلوب تسليمه" لا يشمل الشبكة والتحويل.
- راجع الحقول المعلّمة ← **تأكيد**.

**3. التقفيل بالصوت (دقيقة)** — زر **ملاحظة صوتية**: "غازي علب 330 مية وعشرين، مياه 500 ستين، تحصيل كاش ألفين، شبكة خمسمية". يظهر النموذج نفسه للمراجعة قبل الحفظ.

**4. التقفيل بالكتابة (30 ثانية)** — أي خط يُكتب يدويًا؛ المال اختياري (يمكن التقفيل بالمبيعات فقط).

**5. العمولة: "كم أحتاج للضعف؟" (دقيقة ونصف)** — **العمولة**: ما كسبه حتى الآن، والمتوقع بنهاية الشهر بنفس الوتيرة، وأقرب مكسب. "فهد" يسير على ~112% ⇒ الشريحة المضاعفة. افتح مندوبًا عند ~100%: "ماذا يحتاج يوميًا للوصول إلى 110%؟" (ماذا لو / الفجوة). كل رقم قابل للتتبع.

**6. المشرف: لوحة الفريق (دقيقة)** — كمشرف `/app/team`: من لم يقفل اليوم أولًا، مبيعات كل فئة اليوم مقابل المطلوب، والشهر مقابل الوتيرة؛ أربعة مستويات مختلفة (~112%، ~100%، ~85%، ~60%). اضغط على مندوب ← كشفه الشهري.

**7. الكشف الشهري (دقيقة)** — `/app/statement` (أو للمدير `/admin/statement` مع تصدير Excel وطباعة): الأهداف، المحقق، النسبة، الأيام، المال مع **التحصيل حسب النوع**، والعمولة.

**8. التثبيت على الآيفون (30 ثانية)** — Safari ← مشاركة ← إضافة إلى الشاشة الرئيسية؛ يفتح كتطبيق. دليل التثبيت في الإعدادات.

### حدود معروفة (تجنّبها أثناء العرض)

- **الكراتين تُحفظ أعدادًا صحيحة:** الكسور في تقرير HHC تُقرأ بدقة (أجزاء من الألف) وتظهر للمندوب، لكن رقم الخط المحفوظ يُقرّب لأقرب كرتونة (مرة واحدة لكل خط). لا تَعِد بحفظ الكسور.
- صف مغطّى جزئيًا بالإصبع في الصورة يُقرأ بثقة أقل ويطلب مراجعة؛ صوّر التقرير مسطحًا وبإضاءة جيدة.
- لا تصوّر أكثر من 6 صور في تقفيل واحد.
- قراءة الصور والصوت تحتاج إنترنت ومفتاح Gemini صالحًا؛ عند انقطاع الإنترنت استخدم الكتابة.
- الحافز لكل كرتونة يُحسب على الكراتين الصحيحة المحفوظة.
- أيام العينة حتى 2 ديسمبر فقط؛ لا تفتح شهر نوفمبر (لا أهداف له في الشركة التجريبية).
- إذا كان التحصيل في تقرير التحصيل يشمل مبيعات الكاش، لا تكتب "بيع نقدي" أيضًا (حتى لا يُحسب الكاش مرتين).
- الإشعارات (Push) تحتاج مفاتيح VAPID؛ لا تعرضها إن لم تكن مضبوطة.
- لا تستخدم الشركة التجريبية لبيانات حقيقية؛ وهي منفصلة تمامًا عن شركة التجربة الحقيقية.

---

## English

### Pre-demo checklist

1. **Create the demo company (once):** sign in at `/admin/signin` as the platform owner → **Companies** → card "Demo company (Pepsi-style)" → **Create demo company (Pepsi-style)**. Allow up to a minute.
   - The invite links (admin, supervisor, 4 reps) are shown **once only**. Copy them straight away into a private note.
   - If it says "Sample days: X of Y" with X < Y, press the button again: it only completes the sample days (no new links, nothing duplicated).
   - Pressing again is safe and never touches any other company (including the real pilot).
2. **Open the links:** rep 1 (Fahd, the top performer) on the demo iPhone, choose a 6-digit PIN; the admin link on the laptop (choose a password); the supervisor on a second device or a private window.
3. **Add to Home Screen** on the iPhone (Safari → Share → Add to Home Screen) and open it from the icon once before the demo.
4. **Camera permission:** Settings → Safari → Camera → Ask or Allow; try the report-photo button once. Same for the **microphone** (voice).
5. **Gemini key:** `GEMINI_API_KEY` set in Vercel (Production); `AI_DISABLED` not set (AI is switched on for the demo company). Voice needs `GROQ_API_KEY` (Gemini is the fallback).
6. **AI quota:** `/admin/ai/usage`. One photo = one request; a 3-photo printout = 3 requests. Do not burn the quota rehearsing.
7. **Network:** test on the venue's network. Offline, a typed close is kept on the phone and sent later, **but reading photos and voice needs the network**.
8. Have the customer's HHC **"SALES SUMMARY"** and **"COLLECTION REPORT"** printouts (or photos of them) ready to photograph.

### The 10-minute script

1. **Admin sets up (2 min, laptop as the "Demo – Pepsi" admin).** Lines: 19, one per HHC package code, in 3 categories (CSD, LRB - Other, Water) with sizes; a category is always the sum of its packages. Targets (December 2026) per rep per package; category totals computed. Scheme (published): 2,500 SAR at 100% (CSD 1,200 / LRB-Other 600 / Water 700) and **double at 110%**, plus 2 SAR a case on CSD NRB 250 and LRB NRB 300 (the red-boxed packages) — "EXAMPLE numbers, you put yours". Mapping: each package code (`CSD_CAN240`) is mapped to its line; an unknown code shows up there and is mapped in one click.
2. **Rep closes by HHC photo (2 min, iPhone).** Close the day → Report photo → 2–3 overlapping shots of the SALES SUMMARY → Read. Show the rows (category, package, converted cases with decimals such as 42.6667) and their lines; overlap counted once; category TOTALs and the grand total cross-checked only. Nothing is guessed: an unknown row waits for the rep. Then the **COLLECTION REPORT**: fills cash, POS (card) and bank transfer; Total is a cross-check only; **Balance and Credit Limit are never read as sales or collections**; cash to hand over excludes POS and transfer. Review → Confirm.
3. **Voice (1 min):** "CSD can 330 one hundred twenty, water 500 sixty, cash collected two thousand, POS five hundred" → the same form to review.
4. **Typing (30 s):** any line by hand; money is optional.
5. **Commission: "what do I need for the double?" (1.5 min):** earned so far, projected at the current pace, the nearest win; Fahd is at ~112% → the double tier; a rep at ~100% shows the gap to 110%.
6. **Supervisor team board (1 min):** `/app/team`: who has not closed today first, each category today vs today's need, the month vs pace; four different levels (~112%, ~100%, ~85%, ~60%); tap a rep → his statement.
7. **Statement (1 min):** `/app/statement` (admin: `/admin/statement`, Excel export and print): targets, achieved, %, days, money with **collections by type**, commission.
8. **Install on iPhone (30 s):** Safari → Share → Add to Home Screen.

### Known limits (avoid in the demo)

- **Cases are stored as whole numbers.** HHC fractions are read exactly (thousandths) and shown, but each line's stored figure is rounded half up to a whole case (once per line). Do not promise fractional storage.
- A row partly covered by a finger is read with low confidence and must be checked; photograph the printout flat and well lit.
- At most 6 photos per close.
- Photo and voice need the network and a working Gemini key; offline, type.
- The per-case incentive counts the stored whole cases.
- Sample days run up to 2 December only; stay in December (November has no demo targets).
- If the collection report's cash already includes cash sales, do not also type cash sales (it would count twice).
- Push notifications need VAPID keys; skip them if not configured.
- Never put real data in the demo company; it is fully separate from the real pilot.
