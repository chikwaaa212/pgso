# PPMP Analysis — Explained for Non-Technical Students

A friendly guide to **what the PPMP analysis does, which methods it uses, and why the numbers look the way they do**. No math background needed — every method gets a plain-language explanation, a small worked example, and an honest note about what it does *not* claim.

> **The most important sentence:** every number the system produces is a **traceable, rule-based projection**. There is no AI guessing. Each result can be re-computed by hand from the rules below, and every row keeps a note saying how it was derived.

---

## 1. What is a PPMP, and why analyze it?

A **PPMP** (Project Procurement Management Plan) is the annual shopping list of a government office: what to buy, how many, how much, when, and through which procurement mode.

Reading one workbook is easy. Reading **twenty workbooks from twenty offices** is not. The analysis engine answers questions like:

- Where is most of the money going? *(Pareto)*
- Which purchases are risky or strategic? *(Kraljic)*
- Are offices buying the same thing separately? *(Consolidation)*
- Is anyone overpaying? *(Price outliers)*
- Is procurement crammed into the last quarter? *(Q4 bunching)*
- Does a set of small purchases add up to one big one? *(Contract splitting)*
- How many items should we plan for next year, and at what cost? *(Forecasting)*
- What fits inside the budget ceiling? *(Knapsack)*

---

## 2. The big picture: three stages

```
Upload workbooks
      │
      ▼
① CLEAN & VALIDATE  ── read cells, fix layouts, check math
      │
      ▼
② ANALYZE           ── Pareto, Kraljic, outliers, schedule, risk…
      │
      ▼
③ PLAN              ── forecast quantities, price them, fit the ceiling
```

Nothing is skipped, and nothing is invented. If a value cannot be read, the system **says so** and leaves a gap instead of filling it with a guess.

---

## 3. Plain-language glossary

| Term | What it really means |
| --- | --- |
| **ABC / Pareto** | "A few items eat most of the budget." Class A = the big spenders, C = the small ones. |
| **Kraljic matrix** | A 2×2 box: how much you spend vs. how risky it is to buy. |
| **Median** | The middle value. Better than an average when one huge number would distort things. |
| **z-score** | "How many 'normal steps' away from usual is this number?" |
| **MAPE** | Average percentage error of a forecast. Lower = better. |
| **OLS / linear regression** | Drawing the straight line that best fits past points. |
| **SMA(3)** | Simple moving average of the last 3 values. |
| **SES** | Exponential smoothing — newer years matter more. |
| **Knapsack** | "Fill a bag of fixed size with the most items." Here: fill a budget with the most plan lines. |
| **Backtest** | Test the forecast on years you already know, before trusting it. |
| **Idempotent** | Running it twice gives the same result as running it once. |

---

## 4. Stage ① — Cleaning and validating the data

### 4.1 Header detection
Workbooks are messy: merged cells, banners, different spellings ("Unit Cost", "UNIT PRICE", "Presyo"). The system scans the first 25 rows of each sheet, scores each row for known GPPB column names, and picks the best header row.

If the header is blank or wrong, a **second check looks at the shape of the data** — a column full of `₱1,250.00` is a money column even without a title. That is why it still works on badly formatted files.

### 4.2 Line validation
Each parsed line is checked with simple rules:

| Check | Rule | Example message |
| --- | --- | --- |
| Math | `qty × unit price ≈ total` within tolerance | "Quantity × unit price = ₱12,000, but total ABC is ₱15,000." |
| Mode | Must be in the allowed procurement-mode list | "Mode not in the configured allowed list." |
| Month | Delivery month must be readable | "No valid scheduled month." |
| Office | Must be assigned | "Office/end-user was not stated." |
| Duplicates | Same office + item + amount + month appears twice | "Same item appears more than once." |

The default tolerance is **1% of the line total**, with a **₱1.00 floor**, so rounding noise is not flagged as an error.

**Analogy:** it is a spell-checker for spreadsheets. It does not rewrite your work; it underlines what needs a second look.

---

## 5. Stage ② — The procurement analysis toolkit

Ten independent checks run on the same cleaned data.

| # | Analysis | The question it answers |
| --- | --- | --- |
| 1 | Pareto (ABC) | Where does the money concentrate? |
| 2 | Kraljic | Which categories need a strategy? |
| 3 | Consolidation | Are offices duplicating purchases? |
| 4 | Price outliers | Is anyone paying far above the median? |
| 5 | Schedule / Q4 | Is buying bunched at year-end? |
| 6 | Contract splitting | Do many small buys add up to one big buy? |
| 7 | Large lots | Is one line unusually huge? |
| 8 | Vague descriptions | Can we even tell what is being bought? |
| 9 | Data quality | How trustworthy is this workbook? |
| 10 | Historical risk | How did similar purchases behave before? |

---

### 5.1 Pareto / ABC — "the 80/20 rule"

**What it does:** sorts categories, offices, and items from biggest spend to smallest, then tracks the running total.

**How it works**
1. Sort descending by total amount.
2. Add a running total.
3. Convert to cumulative percentage.
4. Label:
   - **A** — cumulative ≤ 80%
   - **B** — cumulative ≤ 95%
   - **C** — the rest

**Worked example**

| Item | Spend | Share | Cumulative | Class |
| --- | --- | --- | --- | --- |
| Laptops | ₱500,000 | 50% | 50% | **A** |
| Office chairs | ₱250,000 | 25% | 75% | **A** |
| Printer ink | ₱150,000 | 15% | 90% | **B** |
| Bond paper | ₱60,000 | 6% | 96% | **C** |
| Cleaning supplies | ₱40,000 | 4% | 100% | **C** |

**Reading it:** two items (laptops, chairs) already consume 75% of the budget. That is where negotiation effort pays off.

> **What it does not claim:** it does not say the other items are unimportant — only that they are financially small.

---

### 5.2 Kraljic matrix — "spend vs. supply risk"

**What it does:** places each category into one of four strategy boxes.

- **High spend** = spend at or above the 80th percentile of all categories (configurable).
- **High risk** = the category's supply-risk score (1–5, set by the office) is 4 or 5.

|  | Low risk | High risk |
| --- | --- | --- |
| **High spend** | **Leverage** — negotiate hard, many suppliers | **Strategic** — partner closely, plan long-term |
| **Low spend** | **Routine** — simple, small-value buying | **Bottleneck** — secure supply, keep a buffer |

**Worked example:** Laptops have the highest spend (high) and a risk score of 4 (high) → **Strategic**. Cleaning supplies are low spend and low risk → **Routine**.

> **Honesty note:** if nobody has entered risk scores, every category defaults to **3** (medium), and the system explicitly says the Kraljic matrix is not meaningful yet. It refuses to fake precision.

---

### 5.3 Consolidation — "are we buying the same thing separately?"

**What it does:** groups lines with the **same normalized item name and unit** across **two or more offices**.

Example: three offices each buy "A4 Bond Paper, ream". Instead of three small purchases, one bigger purchase may get a better price.

Normalization means `"A4 Bond Paper"`, `"a4 bond paper"`, and `"A4  Bond  Paper"` are treated as the same item.

> **What it does not claim:** it does not force consolidation. It surfaces the opportunity and keeps the source rows so a human can decide.

---

### 5.4 Price outliers — "is someone overpaying?"

**What it does:** for the same item and unit, compares each line's unit price with the **median** price of that item.

**Rule:** flag when price is **more than 20% above the median** (configurable), and only when at least **3 priced lines** exist for that item.

**Worked example:** Bond paper median is ₱200/ream. One office quotes ₱270.
`(270 − 200) / 200 = 35%` → flagged.

**Why the median, not the average?** One absurdly expensive line would drag an average upward and hide the problem. The median ignores that distortion.

> **What it does not claim:** a high price is not automatically wrong — rush orders, better specs, or distant delivery can justify it. It is a **review flag**, nothing more.

---

### 5.5 Schedule & Q4 bunching — "is everything bought in December?"

**What it does:** reads each line's expected-delivery month and loads the **whole line budget into that quarter**.

- Monthly and quarterly totals are computed.
- Each office's **Q4 share** is compared with a threshold (default **40%**).
- Anything above the threshold gets a "bunching" flag.

**Worked example:** an office plans ₱550,000 of ₱1,000,000 in October–December → 55% > 40% → flagged.

**Why it matters:** year-end bunching causes rushed procurement, weak competition, and delayed delivery.

> **Rule of thumb used:** a line's entire budget counts in its **delivery quarter**, not spread evenly. A line with no readable month goes to "Unscheduled" and is counted separately — never guessed.

---

### 5.6 Contract splitting — "many small buys, one big requirement?"

**What it does:** looks at lines from the **same office and same category** and flags the pattern where:

- there are at least **3 lines** (configurable),
- **every line** is at or below the small-purchase cap (default ₱50,000),
- but their **combined total exceeds that cap**.

**Worked example:** 5 purchases of ₱40,000 each in one category = ₱200,000 total, yet no single line crossed the cap.

> **Critical honesty note:** this is a **review flag, not a finding of wrongdoing**. Legitimate reasons exist (staggered deliveries, separate funding). The system only asks the question; a human answers it.

---

### 5.7 Large lots — "is one line unusually big?"

Any single line at or above **₱500,000** (configurable) is listed for verification of lot size and supporting documents.

---

### 5.8 Vague descriptions — "what exactly are we buying?"

A description made only of generic words — *goods, supplies, materials, items, equipment, miscellaneous, others, various* — or shorter than four characters is flagged.

Why it matters: you cannot canvass, bid, or audit an item called "supplies".

---

### 5.9 Data quality score

Each file gets a simple score out of 100:

```
score = 100 − (errors × 15) − (warnings × 4) − (notes × 1)
```

The sheet's **declared total** is also compared with the sum of parsed lines, so a missing row is caught.

This is the "can I trust this file?" number. A score of 60 tells you to fix the workbook before planning from it.

---

### 5.10 Historical risk scoring (APP/PMR records)

If the office imports past **APP** (awards) and **PMR** (procurement monitoring) records, the system scores categories and items on three dimensions.

| Dimension | What it measures | Typical thresholds |
| --- | --- | --- |
| **Cost** | Actual or awarded cost ÷ ABC | medium 1.05, high 1.10 |
| **Schedule** | Average delivery delay in days | medium 14, high 30 |
| **Variation** | Variation orders as % of ABC | medium 5%, high 10% |

**How the score is built**

1. Compute the **mean** of each dimension's history.
2. Convert each into a 0–100 score using the thresholds.
3. Combine with **weights**: cost 40%, schedule 35%, variation 25%.
4. Convert the final score to a level: **high ≥ 66**, **medium ≥ 33**, **low < 33**.
5. Require at least **3 historical records** per bucket; otherwise the level stays **Unknown**.

**Worked example**

- Cost ratio 1.08 → score `(1.08 − 1) / 0.10 × 100 = 80`
- Mean delay 20 days → score `20 / 30 × 100 = 66.7`
- Mean variation 12% → score `12 / 10 × 100 = 120 → capped at 100`

`0.40×80 + 0.35×66.7 + 0.25×100 = 32 + 23.3 + 25 = 80.3` → **High risk**.

> **What it is:** descriptive statistics over records you imported.
> **What it is not:** a prediction, a supplier rating, or a legal conclusion.

---

## 6. Stage ③ — Forecasting next year's quantities

Choose one of four methods. They answer the same question — *"how many should we plan for?"* — in different ways.

| Method | Best when | One-line idea |
| --- | --- | --- |
| **Average / carryover** | Usage is steady | Use the historical average, range = best and worst year |
| **Trend** | Usage is clearly rising or falling | Draw a line through the years and extend it |
| **Growth rate** | You expect a known % increase | Compound last year's number by your rate |
| **Issuance history** | You have real issuance records | Plan from what was actually used, minus stock on hand |

---

### 6.1 Average / carryover

```
base = average of past years
low  = smallest past year
high = largest past year
```

**Example:** 100, 120, 140 → base **120**, range **100–140**.

If there is only one year, the system holds that value flat (a "carryover") and says so — because a trend cannot be drawn from a single point.

> **Analogy:** "On a normal year we use about this much."

---

### 6.2 Trend (linear regression)

**What it does:** fits a straight line through the past years and extends it forward.

**How OLS works (without formulas):** find the line that minimizes the total squared distance from every past point — the "best fit" line.

**Example:** 100, 120, 140 → the line rises by **20 per year** → next year ≈ **160**.

When there are at least **3 usable years**, the system also runs a small competition between three forecasters:

1. **SMA(3)** — average of the last 3 years
2. **Linear regression** — the fitted line
3. **SES** — exponential smoothing (newer years weigh more)

**How the winner is chosen:** a **backtest**. Hide the most recent year, predict it using only earlier years, and measure the percentage error (**MAPE**). The method with the **lowest error** wins.

| Years available | Candidates | Confidence |
| --- | --- | --- |
| 3 | SMA(3), regression | LOW |
| 4+ | SMA(3), regression, SES | MEDIUM |

> **Why not ARIMA or a neural network?** With three annual data points, complex models would "learn" noise and look confident while being wrong. The system deliberately refuses to overfit.

---

### 6.3 Growth rate (compound growth)

```
base = last year × (1 + rate)^years
low  = last year (held flat)
high = base × (1 + rate)   ← one extra year as a safety margin
```

**Example:** last year 100, growth 10%, 3 years ahead:
`100 × 1.10³ = 100 × 1.331 = 133.1`

**Important distinction**
- **Trend** follows the data's own direction — it may go **down**.
- **Growth** always pushes **up** by the rate you enter.

---

### 6.4 Issuance history (actual usage)

**What it does:** looks at real issuance records from the last **3 fiscal years**, not just what was planned.

```
base = (total issued ÷ years) − stock on hand
low  = (smallest year issued) − stock on hand
high = (largest year issued) − stock on hand
```

Never below zero.

**Worked example**

- Issued: FY2023 = 80, FY2024 = 100, FY2025 = 120 (total 300)
- Average = 100/yr
- On hand = 30

`base = 100 − 30 = 70`, `low = 80 − 30 = 50`, `high = 120 − 30 = 90`.

**Matching rule:** items are joined on an **exact normalized key** — description + unit, lowercased and stripped of punctuation. No fuzzy guessing. If an item was never issued, the line keeps the workbook quantity and is explicitly labeled `consumption_no_history…`.

> **Why exact matching in something as important as quantity?** A fuzzy match between "bond paper A4" and "bond paper long" could quietly buy the wrong item. Predictability beats cleverness here.

---

### 6.5 Unit cost: separate from quantity

Quantity and price move independently:

```
unit_cost = recorded cost × (1 + price%)^years
```

- 10% per year for 3 years = ×1.331.
- If the cost is missing: **category median** → else **file-wide median** → else flagged "for canvass".
- If the quantity is missing but a budget exists: assume **1 lot at the recorded budget**.

No price is ever invented from outside the uploaded files.

---

### 6.6 Splitting the annual quantity into quarters

The system splits the yearly quantity using the **observed start-month mix** from history. If no schedule history exists, it uses a 25/25/25/25 default.

It uses **floor-and-redistribute** so the parts add up **exactly** to the annual quantity.

**Example:** quantity 10, weights 30% / 25% / 25% / 20%
- Raw: 3.0, 2.5, 2.5, 2.0
- Floor: 3, 2, 2, 2 (sum 9)
- Remainder 1 → given to the first quarter

Result: **4, 2, 2, 2** — total exactly 10.

---

## 7. Fitting the budget ceiling (the knapsack problem)

**The question:** "Our ceiling is ₱100,000. Which planned lines can we fund?"

Each line is either funded or not — you cannot buy half a laptop. That is a **0/1 knapsack** problem.

**Objective:** maximize the **number of funded lines** within the ceiling.

**Method**
1. **LP solver** (`javascript-lp-solver`) solves the binary integer program.
2. If the solver is unavailable or fails, a **greedy smallest-first** algorithm is the fallback: sort cheapest first and keep adding while they fit.

Smallest-first is actually optimal for the "maximize count" goal, which is why it is a safe fallback rather than a compromise.

**Worked example:** ceiling ₱100,000; lines of ₱60,000, ₱50,000, ₱30,000, ₱20,000.
- Cheapest first: 20 + 30 + 50 = 100 → **3 lines funded**
- The ₱60,000 line is deferred.

**What it does not decide:** *which* line matters more. Priority is still a human/BAC judgment. The system only shows the maximum count that fits.

---

## 8. The system-data plan (no workbook needed)

The system can also build a PPMP directly from its own records: issuance, requests, inventory, deliveries, and assets.

### The demand formula

```
annualBase   = recency-weighted mean  (or trend projection, if selected)
safetyStock  = averageAnnual × (15 ÷ 365)      ← supplies only
usableOnHand = max(0, onHand − safetyStock)

base = max(0, annualBase × growthFactor + backlog − usableOnHand)
low  = max(0, lowestYear × growthFactor + backlog − usableOnHand)
high = max(0, highestYear × growthFactor + backlog − usableOnHand)
```

Then, for assets (PPE / semi-expendable), replacement demand acts as a **floor**:

```
base = max(base, unserviceable + repairHeavy)
```

### Recency weighting

Newer years count more: **3×, 2×, 1×** (newest first).

**Example:** FY2023 = 100, FY2024 = 120, FY2025 = 150
`(150×3 + 120×2 + 100×1) ÷ 6 = 790 ÷ 6 ≈ 131.7`

### Full worked example

| Input | Value |
| --- | --- |
| Recency-weighted annual | 131.7 |
| Average annual | 123.3 |
| Growth | 0% |
| Backlog (approved, not yet issued) | 10 |
| On hand | 40 |
| Safety stock | 123.3 × 15/365 ≈ 5.1 |
| Usable on hand | 40 − 5.1 = 34.9 |

`base = 131.7 + 10 − 34.9 = 106.8 → rounded up to 107 pieces`

**Why the safety stock?** You do not want to spend down to zero before the next delivery arrives. Fifteen days of average usage is held back.

**Why the backlog?** Approved requests that have not yet been issued are real demand that the past-usage average does not capture.

### Status labels (they explain the number)

| Status | Meaning |
| --- | --- |
| `new` | No issuance history; quantity comes from backlog or manual entry |
| `overstocked` | On hand already exceeds 1.5× annual usage → defer purchase |
| `declining` | Latest year fell below 70% of the first year |
| `spiking` | Latest year rose above 150% of the first year |
| `replacement` | PPE line driven by unserviceable / repair-heavy assets |
| `ok` | Based on actual issuance history |

### Procurement mode suggestion

- Strategic or Bottleneck (Kraljic) → **Competitive Bidding**
- Routine → **Small Value Procurement**
- Otherwise: total ≤ ₱1,000,000 → **Small Value Procurement**, above → **Competitive Bidding**

The threshold is a starting suggestion under current rules, not a legal ruling — BAC confirms it.

---

## 9. Anomaly flags in planning

Before a draft is finalized, these are checked (all are **"review recommended"**, never "error"):

| Flag | Rule |
| --- | --- |
| First appearance | Item has no earlier baseline |
| Disappearance | Item existed before, absent in the latest year |
| Year-over-year spike | Quantity changed by **≥ 25%** |
| z-score | Latest value is **≥ 2 standard deviations** from its own history (needs 3+ earlier years) |
| vs. average | Latest value deviates **≥ 25%** from the historical average |
| Cost divergence | Budget moved **≥ 30%** while quantity moved **≤ 10%** |
| Category outlier | Budget is **≥ 3×** or **≤ ⅓** of its category median (needs 4+ lines) |
| Duplicate description | Same normalized description appears more than once |
| Missing schedule | Delivery month is blank or unreadable |

**z-score in plain words:** if an item usually uses 100–120 and suddenly requests 150, that is far outside its normal swing, so someone should check why.

---

## 10. Quick reference: default thresholds

All of these are stored in the database and editable from the dashboard — no redeploy needed.

| Setting | Default | Meaning |
| --- | --- | --- |
| Pareto A cut-off | 80% | End of Class A |
| Pareto B cut-off | 95% | End of Class B |
| Kraljic high-spend percentile | 80th | "High spend" line |
| Price outlier | 20% above median | Overpricing flag |
| Outlier minimum lines | 3 | Enough data before flagging |
| Q4 bunching | 40% of spend | Year-end cramming |
| Splitting minimum lines | 3 | Small-purchase pattern |
| Splitting cap | ₱50,000 per line | "Small" definition |
| Large lot | ₱500,000 | Single-line review |
| Line math tolerance | 1% (min ₱1.00) | Rounding allowance |
| Anomaly z-score | 2.0 | Statistical outlier |
| Qty change review | 25% | YoY spike |
| Cost change review | 30% | Budget jump |
| Trend tolerance | ±5% | "Stable" band |
| Forecast minimum history | 3 years | Below this, no statistical forecast |
| Smoothing alpha | 0.5 | SES responsiveness |
| Risk minimum samples | 3 records | Below this, "Unknown" |
| Risk weights | 40 / 35 / 25 | Cost / schedule / variation |

---

## 11. End-to-end example (one paragraph you can say out loud)

> "We upload three office PPMPs. The system cleans 412 lines and flags 14 math errors. Pareto shows that laptops and chairs are 75% of the ₱1.2M total. One office quotes bond paper 35% above the median, so it is flagged. Q4 holds 55% of one office's spending, above the 40% threshold. For next year we choose trend: the item's history is 100, 120, 140, so the projection is about 160 units. At ₱25 per unit adjusted 5% for inflation, that is about ₱4,200. The ₱1M ceiling covers every line, so no knapsack is needed. Every number can be traced back to a file, sheet, and row."

---

## 12. Panel Q&A for the analysis

**Q: Is this AI?**
A: No. There is no LLM, no training, and no external service. Every result is deterministic arithmetic over the uploaded data, with a stored calculation trace.

**Q: Why use the median instead of the average?**
A: One extreme value skews an average and hides the real pattern. The median is robust to outliers.

**Q: Why not use a more advanced forecast like ARIMA?**
A: With two or three annual points, advanced models overfit noise and produce false confidence. The system uses simple, testable methods and labels confidence honestly as LOW or MEDIUM.

**Q: How do you know the forecast is any good?**
A: It is backtested. We hide the last known year, predict it, and measure the percentage error (MAPE). The method with the lowest error is selected.

**Q: What happens when data is missing?**
A: It is never invented. Missing cost → category median, then file median, then "for canvass". No history → workbook quantity, labeled. Unreadable month → "Unscheduled", counted separately.

**Q: Does a price outlier flag mean corruption?**
A: No. It means "check this". Specs, urgency, and freight can justify a higher price. The system is advisory by design.

**Q: Does the knapsack decide what to buy?**
A: No. It finds the maximum number of lines that fit the ceiling. Prioritization stays with Budget and BAC.

**Q: Why exact matching for issuance history?**
A: A wrong fuzzy match could silently buy the wrong item. Exact keys keep the join auditable; unmatched items are labeled instead of guessed.

**Q: How is the risk score computed?**
A: Mean cost ratio, mean delay, and mean variation, each converted to 0–100, then weighted 40/35/25. It needs at least 3 records per bucket; otherwise it reports "Unknown".

**Q: How do quarters always add up to the annual total?**
A: Floor each share, then distribute the remainder one unit at a time. The total is exact by construction.

**Q: What if multiple fiscal years are mixed in one run?**
A: The system detects it and adds a limitation note: filter to one year before comparing spend levels.

---

## 13. What the system deliberately does **not** do

| Not done | Why |
| --- | --- |
| Generate prose with an AI | Findings must be reproducible and template-based |
| Guess missing quantities | A wrong quantity is worse than a visible gap |
| Declare fraud or wrongdoing | It produces review flags; humans make judgments |
| Auto-approve a PPMP | BAC and Budget remain the approving authorities |
| Forecast quarterly quantities | Only annual quantity history exists; quarterly would be invented |
| Compare across fiscal years silently | Mixing years distorts spend; it warns instead |

---

## 14. Where the methods live in the code

| Method | File |
| --- | --- |
| Workbook parsing / header detection | `src/lib/ppmp/{inspector,parser,aliases,value-columns}.ts` |
| Normalization and validation | `src/lib/ppmp/procurement/normalize.ts` |
| Pareto, Kraljic, consolidation, outliers, schedule, splitting, large lots, vague, quality | `src/lib/ppmp/procurement/report.ts` |
| Historical risk scoring (APP/PMR) | `src/lib/ppmp/procurement/risk.ts` |
| Configurable thresholds | `src/lib/ppmp/procurement/settings.ts` (defaults) |
| Forecasts: SMA / OLS / SES + MAPE backtest | `src/lib/ppmp/analytics/forecast.ts` |
| Planning methods, growth, quarter split, knapsack | `src/lib/ppmp/analytics/planning.ts` |
| Issuance-history consumption | `src/lib/ppmp/analytics/consumption.ts` |
| Trend classification | `src/lib/ppmp/analytics/trends.ts` |
| Anomaly rules | `src/lib/ppmp/analytics/anomalies.ts` |
| Quarterly calendar | `src/lib/ppmp/analytics/quarterly.ts` |
| System-data demand formula | `src/lib/ppmp/system-plan/plan.ts` |
| Method reference (deeper) | `docs/PPMP-FORECAST-METHODS.md` |
| Feature plan | `docs/plans/PPMP-PROCUREMENT-ANALYSIS.md` |

---

## 15. Five things to remember

1. **Deterministic, not AI.** Same inputs → same outputs, always.
2. **Traceable.** Every row keeps its method, assumptions, and source file/sheet/row.
3. **Honest about gaps.** Missing data is labeled, never fabricated.
4. **Advisory.** Flags are questions for humans, not verdicts.
5. **Configurable.** Every threshold lives in the database, so policy can change without a code change.
