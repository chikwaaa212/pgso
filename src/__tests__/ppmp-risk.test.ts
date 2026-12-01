import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRiskProfile,
  computeRiskStats,
  normalizeRiskKey,
  parseAppCsv,
  parsePmrCsv,
} from "../lib/ppmp/procurement/risk";
import { DEFAULT_PROCUREMENT_SETTINGS } from "../lib/ppmp/procurement/settings";
import type { HistoricalPmrRecord, NormalizedLine } from "../lib/ppmp/procurement/types";

function line(overrides: Partial<NormalizedLine>): NormalizedLine {
  return {
    id: "l1",
    source: { fileId: "f1", filename: "test.xlsx", sheet: "PPMP", row: 2, hash8: "deadbeef" },
    office: "PGO",
    fund: null,
    papCode: null,
    uacsCode: null,
    item: "Laptop Computer",
    category: "ICT Equipment",
    unit: "unit",
    quantity: 1,
    unitPriceCents: 50_000_00,
    totalAbcCents: 50_000_00,
    procurementMode: "Small Value Procurement",
    scheduledMonth: 3,
    fiscalYear: 2026,
    ...overrides,
  };
}

function pmr(overrides: Partial<HistoricalPmrRecord>): HistoricalPmrRecord {
  return {
    fiscalYear: 2024,
    office: "PGO",
    category: "ICT Equipment",
    item: "Laptop Computer",
    abcCents: 100_000_00,
    actualCostCents: 108_000_00,
    deliveryDelayDays: 20,
    variationOrdersCents: 4_000_00,
    ...overrides,
  };
}

test("risk statistics are plain and deterministic", () => {
  const stats = computeRiskStats([10, 20, 30, 40]);
  assert.equal(stats.sampleSize, 4);
  assert.equal(stats.mean, 25);
  assert.equal(stats.median, 25);
  assert.equal(stats.min, 10);
  assert.equal(stats.max, 40);
  assert.equal(stats.stdDev, 11.1803);

  const empty = computeRiskStats([]);
  assert.equal(empty.mean, null);
  assert.equal(empty.sampleSize, 0);
});

test("keys ignore case and punctuation", () => {
  assert.equal(normalizeRiskKey("  ICT   Equipment "), "ict equipment");
  assert.equal(normalizeRiskKey("Laptop/Computer (High-end)"), "laptop computer high end");
});

test("category risk combines cost, delay and variation from PMR history", () => {
  const profile = buildRiskProfile({
    history: {
      apps: [],
      pmrs: [
        pmr({}),
        pmr({ actualCostCents: 104_000_00, deliveryDelayDays: 16 }),
        pmr({ actualCostCents: 112_000_00, deliveryDelayDays: 24 }),
      ],
    },
    lines: [line({})],
    settings: DEFAULT_PROCUREMENT_SETTINGS,
  });

  assert.equal(profile.trainingWindow.records, 3);
  assert.equal(profile.trainingWindow.from, 2024);
  const category = profile.byCategory.find((r) => r.name === "ICT Equipment");
  assert.ok(category);
  assert.equal(category.sampleSize, 3);
  assert.equal(category.cost.level, "medium");
  assert.equal(category.schedule.level, "medium");
  assert.equal(category.variation.level, "low");
  assert.equal(category.overall.level, "medium");
  assert.ok((category.overall.score ?? 0) > 60);
  assert.ok(category.reasons.length >= 3);

  const item = profile.byItem.find((r) => r.name === "Laptop Computer");
  assert.ok(item);
  assert.equal(item.overall.level, "medium");
});

test("insufficient samples stay unknown instead of guessing", () => {
  const profile = buildRiskProfile({
    history: { apps: [], pmrs: [pmr({}), pmr({})] },
    lines: [line({})],
    settings: DEFAULT_PROCUREMENT_SETTINGS,
  });
  const category = profile.byCategory.find((r) => r.name === "ICT Equipment");
  assert.ok(category);
  assert.equal(category.overall.level, "unknown");
  assert.equal(category.overall.score, null);
  assert.ok(category.reasons.some((r) => r.includes("at least 3")));
});

test("APP awards can score cost when PMR history is missing", () => {
  const profile = buildRiskProfile({
    history: {
      apps: [
        {
          fiscalYear: 2023,
          office: "PGO",
          category: "ICT Equipment",
          item: "Laptop Computer",
          abcCents: 100_000_00,
          awardedCents: 120_000_00,
        },
        {
          fiscalYear: 2023,
          office: "PGO",
          category: "ICT Equipment",
          item: "Laptop Computer",
          abcCents: 100_000_00,
          awardedCents: 130_000_00,
        },
        {
          fiscalYear: 2023,
          office: "PGO",
          category: "ICT Equipment",
          item: "Laptop Computer",
          abcCents: 100_000_00,
          awardedCents: 110_000_00,
        },
      ],
      pmrs: [],
    },
    lines: [line({})],
    settings: DEFAULT_PROCUREMENT_SETTINGS,
  });
  const category = profile.byCategory.find((r) => r.name === "ICT Equipment");
  assert.ok(category);
  assert.equal(category.cost.level, "high");
  assert.equal(category.overall.level, "high");
  assert.ok(category.reasons.some((r) => r.includes("cost ratio")));
});

test("high risk is reported when all dimensions exceed thresholds", () => {
  const profile = buildRiskProfile({
    history: {
      apps: [],
      pmrs: [
        pmr({ actualCostCents: 130_000_00, deliveryDelayDays: 45, variationOrdersCents: 20_000_00 }),
        pmr({ actualCostCents: 125_000_00, deliveryDelayDays: 40, variationOrdersCents: 18_000_00 }),
        pmr({ actualCostCents: 135_000_00, deliveryDelayDays: 50, variationOrdersCents: 22_000_00 }),
      ],
    },
    lines: [line({})],
    settings: DEFAULT_PROCUREMENT_SETTINGS,
  });
  const category = profile.byCategory.find((r) => r.name === "ICT Equipment");
  assert.ok(category);
  assert.equal(category.cost.level, "high");
  assert.equal(category.schedule.level, "high");
  assert.equal(category.variation.level, "high");
  assert.equal(category.overall.level, "high");
});

test("CSV import maps flexible headers and rejects rows without an item or year", () => {
  const app = parseAppCsv(
    "FY,End User,Classification,Particulars,UACS,Estimated Budget,Awarded Amount,Supplier\n" +
      "2024,PGO,ICT Equipment,Laptop Computer,5020301000,\"100,000.00\",\"108,000.00\",Vendor A\n" +
      ",PGO,ICT Equipment,,5020301000,1000,900,Vendor B"
  );
  assert.equal(app.records.length, 1);
  assert.equal(app.errors.length, 1);
  const record = app.records[0];
  assert.equal(record.fiscalYear, 2024);
  assert.equal(record.office, "PGO");
  assert.equal(record.item, "Laptop Computer");
  assert.equal(record.abcCents, 10_000_000);
  assert.equal(record.awardedCents, 10_800_000);

  const pmrResult = parsePmrCsv(
    "Year,Office,Category,Description,ABC,Actual Cost,Delay Days,Variation Orders\n" +
      "2024,PGO,ICT Equipment,Laptop Computer,100000,108000,20,4000"
  );
  assert.equal(pmrResult.records.length, 1);
  assert.equal(pmrResult.records[0].deliveryDelayDays, 20);
  assert.equal(pmrResult.records[0].variationOrdersCents, 400_000);
});
