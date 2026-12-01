# PPMP Procurement Analysis (Phase 1)

This document records the deterministic PPMP procurement-analysis feature:
uploads across offices, editable header synonyms, layout fingerprints,
normalized lines, validation, configurable thresholds, analytics, and the
exportable dashboard. No LLM or external AI service is used anywhere.

## Where it lives

| Concern | File |
| --- | --- |
| Dashboard (`/personnel/ppmp`) | `src/app/personnel/ppmp/page.tsx`, `ProcurementWorkspace.tsx` |
| Run API | `src/app/api/personnel/ppmp/analyze/route.ts` |
| Run read API | `src/app/api/personnel/ppmp/runs/[id]/route.ts` |
| Run list API | `src/app/api/personnel/ppmp/runs/route.ts` |
| Excel export | `src/app/api/personnel/ppmp/runs/[id]/xlsx/route.ts` |
| PDF export | `src/app/api/personnel/ppmp/runs/[id]/pdf/route.ts` |
| Settings API | `src/app/api/personnel/ppmp/settings/route.ts` |
| Category risk API | `src/app/api/personnel/ppmp/category-risk/route.ts` |
| Office mapping API | `src/app/api/personnel/ppmp/office-mappings/route.ts` |
| Header detection | `src/app/api/personnel/ppmp/office-mappings/detect/route.ts` |
| Pure analytics | `src/lib/ppmp/procurement/{normalize,report,types}.ts` |
| Settings / mode / office rules | `src/lib/ppmp/procurement/settings.ts` |
| Ingestion | `src/lib/ppmp/procurement/ingest.ts` |
| Persistence | `src/lib/ppmp/procurement/runs.ts` |
| Synonym + fingerprint store | `src/lib/ppmp/procurement/synonym-store.ts` |
| Excel builder | `src/lib/ppmp/procurement/excel.ts` |
| Parser additions | `src/lib/ppmp/{types,parser,aliases,inspector,value-columns}.ts` |
| Tests | `src/__tests__/ppmp-procurement.test.ts`, `ppmp-deterministic-phase1.test.ts`, `ppmp-parser.test.ts` |
| Migrations | `prisma/migrations/11_ppmp_procurement_analysis/`, `12_ppmp_deterministic_phase1/` |

## Import pipeline (deterministic)

1. **Sheet inspection** — `inspector.ts` scans the first 25 rows of each sheet
   for a header row. Scoring uses the GPPB signature tokens plus the number of
   recognizable fields (built-in aliases and the editable synonym dictionary).
   Each detected header row records its raw labels and a stable
   `headerFingerprint`.
2. **Header mapping** — `aliases.ts` normalizes header text (lowercase,
   alnum-only) and maps it to a parser field. `value-columns.ts` independently
   scores each column by the shape of its cells (money, small whole numbers,
   "10 reams" text, mode wording, month/date text, office and fund names,
   account-code shape). Value evidence rescues blank/merged headers and can
   override a header that contradicts the data.
3. **Saved mapping reuse** — an approved mapping is stored per office key and
   per layout fingerprint. The importer prefers the fingerprint, so the same
   layout maps automatically even when the office banner is missing.
4. **Row parsing** — `parser.ts` removes title/section/signature/subtotal/total
   rows, parses quantity text and money, splits quantity from unit, reads
   monthly schedule columns, captures the declared sheet total, and
   forward-fills office, mode and lot budget from a project lot row onto its
   sub-items (marked `inherited` so spend is never double-counted).
5. **Normalization** — `normalize.ts` emits one line per item with office,
   fund, PAP, UACS, item, unit, quantity, unit price, total ABC, procurement
   mode, scheduled month, fiscal year and a source pointer
   (file/sheet/row/hash).

## Database schema

- `ppmp_office_mappings` — saved header map per office plus
  `layout_fingerprint` and the approved `sample_rows`.
- `ppmp_header_synonyms` — editable header spelling -> parser field dictionary.
- `ppmp_category_risk` — supply-risk score 1–5 per category, used by Kraljic.
- `ppmp_procurement_settings` — versioned thresholds, office aliases, vague
  terms and mode rules (data, not code).
- `ppmp_analysis_runs` — one row per analysis with JSONB sections for summary,
  Pareto, Kraljic, consolidation, outliers, schedule, splitting, large lots,
  vague descriptions, aggregates, data quality, flags and limitations.
- `ppmp_procurement_lines` — the normalized one-table view every analytic reads
  from (office, fund, PAP, UACS, item, unit, quantity, unit price, total ABC,
  mode, scheduled month, fiscal year, source pointer).

## Validation

- Quantity × unit price vs. total ABC using the configurable percentage
  tolerance and absolute floor.
- Blank mode, mode outside the configured allowed list, invalid/missing month,
  missing quantity/price/total, unassigned office, duplicate lines.
- Declared sheet total/subtotal compared with the sum of parsed lines.
- Per-file data-quality score (100 minus weighted errors/warnings/notes).
- Every issue keeps its source file, sheet and row number.

## Analytics (deterministic, no AI)

1. **Pareto ABC** — category, office and item spend sorted descending,
   cumulative %, class A/B/C using configurable cut-offs.
2. **Kraljic** — category spend share vs. `ppmp_category_risk` score (1–5).
   High spend is the configurable spend percentile; high risk is 4–5.
3. **Consolidation** — same normalized item + unit across two or more offices.
4. **Price outliers** — unit price more than `price_outlier_pct` above the
   median for the same item/unit, once at least `outlier_min_lines` priced
   lines are available.
5. **Schedule** — monthly and quarterly distribution, Q4 spend share, per-office
   Q4 bunching against `q4_bunch_threshold_pct`.
6. **Contract splitting** — same office + category with at least
   `splitting_min_count` lines, each at or below `splitting_max_amount_cents`,
   whose combined value exceeds the cap. A review flag, not a legal finding.
7. **Large single-line lots** — any line at or above `large_lot_cents`.
8. **Vague descriptions** — descriptions made only of configured generic terms
   (or shorter than four characters).
9. **Data quality** and **aggregates** for the dashboard charts.

Each flagged item carries a stable `ruleId` and the source rows that produced
it. Findings are fixed templates over computed numbers; no generated prose.

## Configuration

All thresholds are stored in `ppmp_procurement_settings` and edited from the
dashboard: Pareto A/B, Kraljic spend, Q4 threshold, splitting count/cap,
line-total tolerance, large-lot amount, outlier minimum lines, allowed modes,
mode synonyms, office aliases and vague terms.

No environment variable is required for analytics. The pipeline runs fully
offline inside the server.

## Phase 2 (implemented)

Phase 2 adds deterministic risk scoring from historical APP/PMR data:

- `PpmpHistoricalApp` and `PpmpHistoricalPmr` tables (award, supplier, actual
  cost, delivery delay, variation orders).
- A `risk_scores` section added to the run payload: schedule-risk and
  cost-risk per item/category, with the model version and training window.
- `src/lib/ppmp/procurement/risk.ts` is a pure statistics module (mean, median,
  population standard deviation). It combines cost ratio (40%), delivery delay
  (35%) and variation orders (25%) into a 0–100 score. A dimension stays
  `unknown` until `risk_min_samples` records are available.
- History is imported through `POST /api/personnel/ppmp/history` as flexible
  CSV or JSON. Imported history is scored against the categories and items in
  the current plan; high-risk categories raise `HISTORICAL_RISK_HIGH` review
  flags and are saved with the run.
- No Phase 1 table changes are required; Phase 2 only adds new tables and a
  deterministic statistics module. No AI, model training or external service
  is used.

