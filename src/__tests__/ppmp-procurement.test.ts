import { test } from "node:test";
import assert from "node:assert/strict";
import type { CanonicalPpmpRow } from "../lib/ppmp/types";
import { runProcurementAnalysis } from "../lib/ppmp/procurement/report";
import { monthFromText } from "../lib/ppmp/procurement/normalize";
import { DEFAULT_PROCUREMENT_SETTINGS, sanitizeSettings } from "../lib/ppmp/procurement/settings";
import type { AnalysisInputFile, ProcurementSettings } from "../lib/ppmp/procurement/types";

function row(overrides: Partial<CanonicalPpmpRow> = {}): CanonicalPpmpRow {
  return {
    item_key: "item|pc",
    description: "Laptop",
    project: null,
    type: "Goods",
    qty: 2,
    unit: "pc",
    budget_cents: null,
    budget_scope: "line",
    price_cents: 50_000_00,
    total_cents: 100_000_00,
    mode: "Small Value Procurement",
    start: "March 2026",
    end: null,
    delivery: null,
    source_funds: "General Fund",
    office: "PGO",
    fiscal_year: 2026,
    category: "ICT Equipment",
    source: { file_id: "f1", filename: "ppmp.xlsx", sheet: "PPMP", row: 2, hash8: "abcd1234" },
    variant: "GPPB_12COL",
    confidence: "high",
    calc_notes: [],
    ...overrides,
  };
}

function input(rows: CanonicalPpmpRow[]): AnalysisInputFile[] {
  return [{ fileId: "f1", filename: "ppmp.xlsx", fiscalYear: 2026, rows }];
}

const settings: ProcurementSettings = DEFAULT_PROCUREMENT_SETTINGS;

test("monthFromText reads named, ISO and slash dates", () => {
  assert.equal(monthFromText("February 2026"), 2);
  assert.equal(monthFromText("2026-06-01"), 6);
  assert.equal(monthFromText("09/2026"), 9);
  assert.equal(monthFromText("not a date"), null);
});

test("validation flags mismatches, blank mode and invalid month", () => {
  const report = runProcurementAnalysis(
    input([row({ qty: 2, price_cents: 100_00, total_cents: 999_00, mode: null, start: null })]),
    settings
  );
  const codes = report.dataQuality.issues.map((i) => i.code);
  assert.ok(codes.includes("TOTAL_MISMATCH"));
  assert.ok(codes.includes("BLANK_MODE"));
  assert.ok(codes.includes("INVALID_MONTH"));
  assert.equal(report.overview.mismatchedLines, 1);
});

test("pareto classifies categories by cumulative spend", () => {
  const report = runProcurementAnalysis(
    input([
      row({ description: "A", category: "Cat A", total_cents: 800_00, price_cents: 400_00, qty: 2 }),
      row({ description: "B", category: "Cat B", total_cents: 150_00, price_cents: 75_00, qty: 2 }),
      row({ description: "C", category: "Cat C", total_cents: 50_00, price_cents: 25_00, qty: 2 }),
    ]),
    settings
  );
  const cats = report.pareto.categories;
  assert.equal(cats[0].name, "Cat A");
  assert.equal(cats[0].class, "A");
  assert.equal(cats[0].cumulativePct, 80);
  assert.equal(cats[2].class, "C");
});

test("consolidation finds the same item across offices", () => {
  const report = runProcurementAnalysis(
    input([
      row({ office: "PGO" }),
      row({ office: "PEO", source: { file_id: "f1", filename: "p.xlsx", sheet: "S", row: 3, hash8: "x" } }),
    ]),
    settings
  );
  assert.equal(report.consolidation.length, 1);
  assert.deepEqual(report.consolidation[0].offices, ["PEO", "PGO"]);
});

test("price outliers compare against the median", () => {
  const report = runProcurementAnalysis(
    input([
      row({ office: "A", price_cents: 100_00, total_cents: 100_00, qty: 1 }),
      row({ office: "B", price_cents: 100_00, total_cents: 100_00, qty: 1, source: { file_id: "f", filename: "p", sheet: "S", row: 3, hash8: "x" } }),
      row({ office: "C", price_cents: 200_00, total_cents: 200_00, qty: 1, source: { file_id: "f", filename: "p", sheet: "S", row: 4, hash8: "x" } }),
    ]),
    settings
  );
  assert.equal(report.outliers.length, 1);
  assert.equal(report.outliers[0].office, "C");
  assert.equal(report.outliers[0].medianPriceCents, 100_00);
});

test("schedule flags Q4 bunching and contract splitting", () => {
  const rows = Array.from({ length: 3 }, (_, i) =>
    row({
      description: `Item ${i}`,
      category: "Office Supplies",
      total_cents: 20_000_00,
      price_cents: 10_000_00,
      qty: 2,
      start: "November 2026",
      source: { file_id: "f", filename: "p", sheet: "S", row: 10 + i, hash8: "x" },
    })
  );
  const report = runProcurementAnalysis(input(rows), settings);
  assert.equal(report.schedule.q4SpendSharePct, 100);
  assert.equal(report.schedule.q4Bunching, true);
  assert.equal(report.splitting.length, 1);
  assert.equal(report.splitting[0].lineCount, 3);
});

test("sanitizeSettings clamps and enforces ordered pareto cut-offs", () => {
  const s = sanitizeSettings({ pareto_a_pct: 99, pareto_b_pct: 50, price_outlier_pct: -5 });
  assert.equal(s.price_outlier_pct, 0);
  assert.equal(s.pareto_b_pct, 100);
  assert.ok(s.pareto_b_pct > s.pareto_a_pct);
});
