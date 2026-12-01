import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { canonicalField, layoutFingerprint, normalizeHeader, scoreHeaderRow } from "../lib/ppmp/aliases";
import { parseMoneyToCentavos } from "../lib/ppmp/money";
import { parseQuantityText } from "../lib/ppmp/qtyText";
import { parseLineSheet } from "../lib/ppmp/parser";
import { normalizeRows } from "../lib/ppmp/procurement/normalize";
import { DEFAULT_PROCUREMENT_SETTINGS, sanitizeSettings } from "../lib/ppmp/procurement/settings";
import { scoreColumnValues } from "../lib/ppmp/value-columns";

const HEADER = [
  "General Description",
  "Quantity and Size",
  "Unit",
  "Estimated Unit Cost",
  "Total ABC",
  "Mode of Procurement",
  "Estimated Budget",
  "Source of Funds",
  "Office",
];

async function buildWorkbook(rows: (string | number | null)[][]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("PPMP");
  ws.addRow(HEADER);
  for (const row of rows) ws.addRow(row);
  const buffer = await wb.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

test("header detection uses aliases and editable synonyms", () => {
  const row = [
    "Particulars",
    "Qty",
    "UOM",
    "Estimated Unit Cost",
    "Amount",
    "Recommended Mode",
    "Office",
  ].map(normalizeHeader);
  assert.ok(scoreHeaderRow(row) >= 3, "alias-only header row should qualify");

  assert.equal(canonicalField("generaldescription"), "description");
  assert.equal(canonicalField("fund"), null, "built-in dictionary does not know 'Fund'");
  assert.equal(
    canonicalField("fund", { fund: "source_funds" }),
    "source_funds",
    "editable synonym is applied first"
  );
  assert.equal(
    layoutFingerprint(["Item", "Qty"]),
    layoutFingerprint(["ITEM", "qty"]),
    "fingerprint ignores case and punctuation"
  );
  assert.notEqual(layoutFingerprint(["Item", "Qty"]), layoutFingerprint(["Qty", "Item"]));
});

test("value-based detection separates qty, money, mode and dates", () => {
  const samples = [
    ["Laptop", "2", "50,000.00", "Small Value Procurement", "March 2026"],
    ["Printer", "3", "12,500.00", "Shopping", "April 2026"],
    ["Chair", "10", "1,250.00", "Small Value Procurement", "May 2026"],
  ];
  assert.equal(scoreColumnValues(1, samples).field, "qty");
  assert.equal(scoreColumnValues(2, samples).field, "money");
  assert.equal(scoreColumnValues(3, samples).field, "mode");
  assert.equal(scoreColumnValues(4, samples).field, "start");
});

test("text-to-number converts quantity text and money", () => {
  const qty = parseQuantityText("10 reams");
  assert.equal(qty.qty, 10);
  assert.equal(qty.unit, "reams");
  assert.equal(parseMoneyToCentavos("₱1,234.50"), 123_450);
  assert.equal(parseMoneyToCentavos("PHP 2,000"), 200_000);
  assert.equal(parseMoneyToCentavos("not an amount"), null);
});

test("subtotal rows are removed, totals captured and forward-fill applied", async () => {
  const bytes = await buildWorkbook([
    ["Office Supplies Procurement", "", "", "", "", "Small Value Procurement", 10000, "General Fund", "PGO"],
    ["Bond paper", "10 reams", "reams", 200, 2000, "", "", "", ""],
    ["Ballpen", "5 boxes", "boxes", 100, 500, "", "", "", ""],
    ["Subtotal", "", "", "", 2500, "", "", "", ""],
  ]);
  const parsed = await parseLineSheet(bytes, "PPMP", 1, {
    fileId: "f1",
    filename: "test.xlsx",
    fileHash8: "deadbeef",
    fiscalYear: 2026,
    officeDefault: null,
  });

  assert.equal(parsed.rows.length, 3, "subtotal row is not a line");
  assert.equal(parsed.declaredTotalCents, 250_000);
  assert.ok(parsed.stats.skippedTotals >= 1);

  const lot = parsed.rows[0];
  assert.equal(lot.budget_scope, "project-shared");
  assert.equal(lot.source_funds, "General Fund");

  const bond = parsed.rows.find((r) => r.description.includes("Bond paper"));
  assert.ok(bond);
  assert.equal(bond.office, "PGO", "office forward-filled from the lot row");
  assert.equal(bond.mode, "Small Value Procurement", "mode forward-filled from the lot row");
  assert.equal(bond.budget_cents, 1_000_000, "budget forward-filled from the lot row");
  assert.equal(bond.budget_scope, "inherited");
  assert.equal(bond.qty, 10);
  assert.equal(bond.unit, "reams");
});

test("inherited lot budgets do not double-count spend and fund is kept", async () => {
  const bytes = await buildWorkbook([
    ["Office Supplies Procurement", "", "", "", "", "Small Value Procurement", 10000, "Special Account", "PGO"],
    ["Bond paper", "10 reams", "reams", 200, 2000, "", "", "", ""],
  ]);
  const parsed = await parseLineSheet(bytes, "PPMP", 1, {
    fileId: "f1",
    filename: "test.xlsx",
    fileHash8: "deadbeef",
    fiscalYear: 2026,
    officeDefault: null,
  });
  const { lines } = normalizeRows(
    [{ fileId: "f1", filename: "test.xlsx", fiscalYear: 2026, rows: parsed.rows }],
    sanitizeSettings({})
  );
  const lot = lines.find((l) => l.item.includes("Office Supplies"));
  const child = lines.find((l) => l.item.includes("Bond paper"));
  assert.ok(lot && child);
  assert.equal(lot.totalAbcCents, 1_000_000);
  assert.equal(child.totalAbcCents, 200_000, "child keeps its own line total");
  assert.equal(child.fund, "Special Account");
  const total = lines.reduce((sum, l) => sum + (l.totalAbcCents ?? 0), 0);
  assert.equal(total, 1_200_000, "inherited budget is not added to the child");
});

test("sanitizeSettings keeps new thresholds editable and ordered", () => {
  const s = sanitizeSettings({
    line_tolerance_pct: 2.5,
    line_tolerance_min_cents: 250,
    large_lot_cents: 123456,
    outlier_min_lines: 5,
    vague_terms: ["Goods", "others"],
    office_aliases: { "pgo office": "PGO" },
  });
  assert.equal(s.line_tolerance_pct, 2.5);
  assert.equal(s.line_tolerance_min_cents, 250);
  assert.equal(s.large_lot_cents, 123456);
  assert.equal(s.outlier_min_lines, 5);
  assert.deepEqual(s.vague_terms, ["goods", "others"]);
  assert.deepEqual(s.office_aliases, { "pgo office": "PGO" });
  assert.equal(DEFAULT_PROCUREMENT_SETTINGS.line_tolerance_pct, 1);
});
