# Commission rules: what the editor can express

This page lists the commission rules a company is likely to ask for and says, for each one, whether
the engine supports it and how to build it in **Admin → Commission** (`/admin/schemes`). It was
checked against the code in `src/domain/commission` (`types.ts`, `evaluate.ts`, `validate.ts`).

## How the engine counts

- **Money** is stored in halalas (1 SAR = 100). Everything is whole numbers, so there is no
  floating-point drift. Rounding is half up, to the halala.
- **Achievement %** is `floor(achieved × 100 ÷ target)`. So 1,099 of 1,000 is 109%, not 110%. A
  line with a target of 0 has no percentage. Its tiers pay nothing and its conditions are never met
  (reason "no target yet").
- **A line** is counted in one unit: cases (cartons), value (money) or outlets (customers).
- **A category** (`group:<code>`, for example CSD) sums the targets and the achieved of all its
  lines. It appears in every line picker under "Categories (the sum of their lines)". A line joins a
  category through the "Group code" field on the Lines page. All lines of a category must share one
  unit. A category that mixes units is not offered.
- **Order of evaluation.** (1) Conditions ("gates") decide which parts are held back. (2) Each
  paying part (tiers, rate, incentive) is worked out on its own. (3) Multipliers add their extra.
  (4) Maximums ("caps") cut what is above them. The card order in the editor does not change this.
- **The rep sees every step.** Each part is one row on the commission screen and on the statement
  (screen and Excel), with a sentence. A multiplier's extra and a cap's deduction are rows of their
  own. A deduction is shown as a negative amount, so no money disappears silently.

### What "percent of sales" multiplies (checked in the code)

| Setting | Formula | Allowed on |
|---|---|---|
| Rate card, percent (`per_unit` / `pct_of_value`) | `achieved × bps ÷ 10,000` | **value lines only** (money). The validator refuses it on a cases line (`pct_needs_value`) |
| Tier paid as percent (`tiered` / `pct_of_achieved`) | `achieved × bps ÷ 10,000` for the whole achieved, at the highest tier reached | **value lines only** |
| Rate card, amount per unit (`per_unit` / `per_case`) | `achieved × amount` | **cases or outlets lines only** |

So "2% of CSD sales" only works if CSD is tracked **in money**. If CSD is tracked in cases, the
engine has no price, so a percentage cannot be computed. Use an amount per case, or add a value line
for CSD. "Achieved" is the rep's month-to-date total. A projection on the rep's screen scales it to
the month end at the current pace.

## The catalogue

### (a) Percentage of sales (value line). Supported

Card: **Rate or amount per unit**. Pick a line counted in money. Type the percent (two decimals at
most, for example `1.5`).

*Example.* Food (value) achieved 82,800 SAR at 0.5% gives 414 SAR.

> عمولة نسبة من المبيعات: نسبة مئوية من قيمة مبيعات بند بالريال (بنود القيمة فقط).

### (b) Amount per case. Supported

Card: **Rate or amount per unit**. Pick a cases line (or a cases category). Type the amount per case.
"Only above achievement %" makes it pay only once the line passes that percent. It then pays on
**all** cases, not just the cases above the threshold.

*Example.* 2 SAR per case on 350 cases gives 700 SAR.

> مبلغ عن كل كرتونة: مبلغ ثابت لكل وحدة مباعة، ويمكن أن يبدأ بعد نسبة تحقيق معينة.

### (c) Tiered payout by achievement %. Supported

Card: **Line tiers**. Add one row per threshold (90 / 100 / 110 …). Each row pays a fixed amount,
or a percent of sales on a value line. The rep gets **the highest tier reached only**. Tiers are
not added together.

*Example.* CSD: 100% → 1,200 SAR, 110% → 2,400 SAR. At 104% the rep gets 1,200. At 112% he gets 2,400.

> شرائح حسب نسبة التحقيق: يأخذ المندوب أعلى شريحة وصل لها فقط.

### (d) Bonus for reaching a target on a line or category. Supported

Card: **Incentive** (or **Extra at 100%**). One condition, "line or category reaches X%", and a
fixed amount. A bonus on a line runs for the whole month.

*Example.* Water reaches 100% gives an extra 300 SAR.

> حافز عند تحقيق هدف: مبلغ ثابت إذا وصل بند أو فئة لنسبة معينة.

### (e) Pays only if SEVERAL targets are met. Supported, two ways

1. **Condition** card (a gate): add 2–4 conditions (all must hold), then tick the parts it holds back.
   Held-back parts show "On hold until … is met".
2. **Combined incentive** card: a fixed amount when 2–4 conditions all hold.

*Example.* CSD, LRB-Other and Water tiers are paid only if all three are ≥ 100%. Water at 99%
holds back all three tiers. Package incentives not ticked still pay.

> الصرف بشرط تحقيق عدة أهداف معاً: بطاقة "شرط" تجمع حتى 4 شروط وتوقف الأجزاء المختارة حتى تتحقق كلها.

### (f) Double or multiplied commission above a threshold. Supported (new)

Two ways:

- **Tiers.** Write the doubled amount as the 110% tier (1,200 at 100%, 2,400 at 110%).
- **Multiplied commission** card (`multiplier`, new). One condition, or 2–4 that must all hold. A
  factor with one decimal at most, from 1.1 to 10 (2 = double, 1.5 = one and a half). Tick the
  parts it multiplies (tiers, rates, incentives). The extra is its own row: "Condition met · ×2 on
  2,500". Several multipliers on the same part **do not stack**. Only the largest met factor counts.
  This lets you write ×1.5 at 105% and ×2 at 110% as two cards.

*Example.* CSD 1,200 + LRB 600 + Water 700 = 2,500 at 100%. A ×2 multiplier "if all three ≥ 110%"
adds 2,500, for 5,000.

> مضاعفة العمولة: عند تحقق الشرط (مثل 110%) تُضرب الأجزاء المختارة في 2 أو 1.5، ولا تتراكم المضاعفات.

### (g) Incentive on specific package lines, dated window. Supported

- **Per case.** A **Rate or amount per unit** card on each package line (or on a category made of
  those packages). Example: 2 SAR per case on Can 330 and on PET 1L.
- **Fixed amount for a dated window.** Create a **focus item** for the package with its dates (Focus
  items page). Then add a **Focus item incentive** card: "sell at least N" gives a fixed amount. The
  incentive's dates are the item's dates. Mid-month incentives can also be added from the
  Incentives tab.
- A per-case rate has **no date window**. It counts the whole month. A per-case incentive that only
  runs on some days of the month is **not supported**.

*Example.* 100 cases of each package at 2 SAR gives 400 SAR.

> حافز على عبوات محددة: مبلغ لكل كرتونة على بند العبوة، أو مبلغ ثابت لصنف تركيز خلال فترة محددة.

### (h) Maximum payout cap. Supported (new)

Card: **Maximum** (`cap`, new). Type the maximum and choose **The whole plan** or **Only these parts**.

- A cap on parts limits those parts plus their multiplier extras.
- The whole-plan cap is applied last, to the running total.
- A part can be under only one parts cap, and a plan has one whole-plan cap at most. The validator
  refuses overlaps (`cap_overlap`).
- What is cut is a negative row: "Maximum 3,500 · 1,900 above it is not paid".

*Example.* At 110%: 5,000 + 400 = 5,400 before the cap. The cap row is −1,900, so the total is 3,500.

> الحد الأعلى: أقصى مبلغ للخطة كلها أو لأجزاء منها، وما يزيد يظهر للمندوب كمبلغ غير مصروف.

### (i) Minimum achievement to unlock any commission. Supported

**Condition** card: "category or line reaches X%" (for example a total category ≥ 80%). Tick every
paying part. For a single rate there is also "Only above achievement %" on the card itself.

*Example.* Nothing is paid unless total CSD ≥ 80%. At 79% every ticked part shows "On hold".

> حد أدنى لفتح العمولة: بطاقة "شرط" بنسبة دنيا توقف كل الأجزاء حتى تتحقق.

### (j) Separate supervisor-level rules. Not supported

A company has **one scheme per month**. It is applied to every rep **and** supervisor on that
person's own targets. There is no separate supervisor scheme. There is no rule on a team's total
(for example "supervisor gets 1% of his team's sales"). This needs a code change: a scheme per role,
and team totals as input.

> قواعد خاصة بالمشرف: غير مدعومة؛ الخطة واحدة للشركة وتطبق على كل شخص حسب أهدافه.

## Other limits worth knowing

- A tier pays at the highest step reached. There is no "pro-rata between steps" (for example linear
  from 90% to 110%). Use more tiers.
- Percent pays are on value lines only (see the table above).
- Conditions join with **and** only. There is no "or".
- An `all` condition has 2–4 parts. A plan has 50 parts at most.

## Worked example: the demo plan

"CSD 1,200 SAR at 100% and 2,400 at 110%; LRB-Other 600/1,200; Water 700/1,400; pay only if all three
≥ 100%; 2 SAR per case on two package lines; cap 3,500."

| Card | Settings |
|---|---|
| Line tiers | CSD (category): 100 → 1,200; 110 → 2,400 |
| Line tiers | LRB-Other (category): 100 → 600; 110 → 1,200 |
| Line tiers | Water (category): 100 → 700; 110 → 1,400 |
| Condition | CSD ≥ 100 and LRB-Other ≥ 100 and Water ≥ 100; holds back the three tier cards |
| Rate or amount per unit | Package 1: 2 per case |
| Rate or amount per unit | Package 2: 2 per case |
| Maximum | The whole plan: 3,500 |

Results, from the engine test (`src/domain/commission/multiplier-cap.test.ts`) with 100 cases of each package:

- all three at 100%: 2,500 + 400 = **2,900 SAR**;
- all three at 110% (110 cases of each package): 5,000 + 440 = 5,440, so **3,500 SAR**, with a cap
  row of −1,940;
- Water at 99%: the three tiers are on hold, so only the package incentive is paid.

Use the editor's **Test with numbers** box to check any plan before publishing. Type a target and an
achieved figure per line or category, or press "All at 100%" or "All at 110%". The box runs the same
engine in the browser and saves nothing. It does not apply bonus dates (a met bonus pays).
