import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildSystemPlan,
  classifyAssetClass,
  fiscalYearOf,
  planKey,
  quarterOf,
  recommendedMode,
  recommendedModeFor,
  seasonalWeights,
  splitByWeights,
  trendProjection,
} from "../lib/ppmp/system-plan/plan";
import { planItemToDraftRow } from "../lib/ppmp/system-plan/draft";
import { deriveCategoryRisk } from "../lib/ppmp/system-plan/procurement";
import type {
  PlanSignals,
  SystemPlanItem,
  SystemPlanOptions,
} from "../lib/ppmp/system-plan/types";

const NOW = new Date("2026-06-15T00:00:00.000Z");

function options(overrides: Partial<SystemPlanOptions> = {}): SystemPlanOptions {
  return {
    targetYear: 2027,
    historyYears: 3,
    growthPct: 0,
    pricePct: 0,
    office: "PGSO",
    category: null,
    assetClass: "all",
    ...overrides,
  };
}

function emptySignals(over: Partial<PlanSignals> = {}): PlanSignals {
  return {
    issuanceLines: [],
    requestLines: [],
    inventory: [],
    deliveryLines: [],
    assets: [],
    ...over,
  };
}

function issuance(
  id: string,
  description: string,
  unit: string | null,
  quantity: number,
  date: string,
  extra: {
    requestId?: string | null;
    unitCostCents?: number | null;
    assetClass?: SystemPlanItem["assetClass"];
  } = {}
) {
  return {
    id,
    requestId: extra.requestId ?? null,
    description,
    unit,
    quantity,
    unitCostCents: extra.unitCostCents ?? null,
    date,
    docLabel: `PAR ${id}`,
    unlinked: false,
    assetClass: extra.assetClass,
  };
}

describe("system plan helpers", () => {
  it("splits a total into exact integer quarters", () => {
    const parts = splitByWeights(10, [3, 2, 1, 1], true);
    assert.deepEqual(parts, [4, 3, 2, 1]);
    assert.equal(parts.reduce((a, b) => a + b, 0), 10);
  });

  it("keeps decimal splits exact", () => {
    const parts = splitByWeights(7.5, [1, 1, 1, 1], false);
    const sum = parts.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 7.5) < 1e-9, `sum was ${sum}`);
  });

  it("keys items on normalized description + unit", () => {
    assert.equal(planKey("Bond Paper, A4", "Ream"), planKey("BOND PAPER  A4", "ream"));
    assert.notEqual(planKey("Bond Paper", "Ream"), planKey("Bond Paper", "Box"));
  });

  it("reads fiscal year and quarter from record dates", () => {
    assert.equal(fiscalYearOf("2026-02-10"), 2026);
    assert.equal(quarterOf("2026-02-10"), 1);
    assert.equal(quarterOf("2026-05-01"), 2);
    assert.equal(quarterOf("2026-08-20"), 3);
    assert.equal(quarterOf("2026-11-05"), 4);
    assert.equal(quarterOf(null), null);
  });

  it("classifies supplies, semi-expendable and PPE", () => {
    assert.equal(classifyAssetClass("Semi-Expendable Property", "asset"), "semi_expendable");
    assert.equal(classifyAssetClass("PPE", null), "ppe");
    assert.equal(classifyAssetClass(null, "asset"), "ppe");
    assert.equal(classifyAssetClass(null, "stock"), "supply");
  });

  it("recommends a mode from the planned amount", () => {
    assert.equal(recommendedMode(500_00), "Small Value Procurement");
    assert.equal(recommendedMode(5_000_000_00), "Competitive Bidding");
    assert.equal(recommendedMode(null), "To be determined");
  });

  it("trusts seasonality only when more than one quarter has history", () => {
    // One quarter is usually a record-entry artifact, so plan across the year.
    assert.deepEqual(seasonalWeights([0, 0, 0, 500]), [0.3, 0.25, 0.25, 0.2]);
    assert.deepEqual(seasonalWeights([0, 0, 0, 0]), [0.3, 0.25, 0.25, 0.2]);
    assert.deepEqual(seasonalWeights(null), [0.3, 0.25, 0.25, 0.2]);
    // Two or more quarters over multiple years are a real pattern and are kept.
    assert.deepEqual(seasonalWeights([100, 0, 50, 0]), [100, 0, 50, 0]);
    // One year only: blend the observed mix with the year-round default.
    assert.deepEqual(seasonalWeights([100, 0, 50, 0], 1), [100.3, 0.25, 50.25, 0.2]);
  });
});

describe("buildSystemPlan", () => {
  it("averages issuance history, deducts on-hand and splits quarters", () => {
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("1", "Bond Paper A4", "ream", 100, "2024-03-01"),
          issuance("2", "Bond Paper A4", "ream", 120, "2025-04-01"),
          issuance("3", "Bond Paper A4", "ream", 80, "2026-02-01"),
        ],
        inventory: [
          {
            id: "inv-1",
            itemName: "Bond Paper A4",
            unit: "ream",
            quantity: 20,
            unitCostCents: 25_000,
            category: "Office Supplies",
            accountCode: "5-02-01-010",
            deliveryKind: "stock",
            assetType: null,
          },
        ],
      }),
      options(),
      NOW
    );

    assert.equal(result.items.length, 1);
    const item = result.items[0];
    assert.equal(item.description, "Bond Paper A4");
    assert.equal(item.assetClass, "supply");
    assert.equal(item.totalUsage, 300);
    assert.equal(item.averageAnnual, 100);
    assert.equal(item.onHand, 20);
    // Recency weights 3:2:1 => (80*3 + 120*2 + 100*1) / 6 = 96.67/yr.
    // Minus on-hand net of a 15-day safety buffer => ~80.78, rounded up to 81.
    assert.equal(item.qtyBase, 81);
    assert.equal(item.confidence, "high");
    assert.equal(
      item.quarters.reduce((a, b) => a + b, 0),
      item.qtyBase,
      "quarters must sum to the base quantity"
    );
    assert.equal(item.unitCostCents, 25_000);
    assert.equal(item.totalCents, 81 * 25_000);
    assert.ok(item.evidence.some((e) => e.label === "FY 2025"));
  });

  it("ignores placeholder dates in the seasonal quarter split", () => {
    // Currently assigned assets without a dated record are stamped with
    // "today". That must not make every line look like a Q4 purchase.
    const placeholder = {
      ...issuance("p1", "Bond Paper A4", "ream", 100, "2026-11-30"),
      approxDate: true,
    };
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("1", "Bond Paper A4", "ream", 100, "2024-03-01"),
          issuance("2", "Bond Paper A4", "ream", 100, "2025-08-01"),
          placeholder,
        ],
      }),
      options(),
      NOW
    );
    const item = result.items[0];
    assert.equal(item.quarters[1], 0, "placeholder date must not add Q4 demand");
    assert.equal(item.quarters[3], 0, "placeholder date must not add Q4 demand");
    assert.ok(item.quarters[0] > 0);
    assert.ok(item.quarters[2] > 0);
  });

  it("spreads a single-quarter history across the year instead of forcing Q4", () => {
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("1", "Bond Paper A4", "ream", 100, "2024-11-05"),
          issuance("2", "Bond Paper A4", "ream", 100, "2025-11-05"),
          issuance("3", "Bond Paper A4", "ream", 100, "2026-11-05"),
        ],
      }),
      options(),
      NOW
    );
    const item = result.items[0];
    assert.ok(item.quarters[0] > 0, "Q1 must be scheduled");
    assert.ok(item.quarters[3] > 0, "the year must not collapse into Q4");
    assert.equal(
      item.quarters.reduce((a, b) => a + b, 0),
      item.qtyBase
    );
  });

  it("adds approved backlog but never counts an already-issued request twice", () => {
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("i1", "Printer Toner", "cartridge", 10, "2026-02-01", {
            requestId: "req-issued",
          }),
        ],
        requestLines: [
          {
            id: "req-issued",
            description: "Printer Toner",
            unit: "cartridge",
            quantity: 10,
            status: "approved",
            date: "2026-01-01",
          },
          {
            id: "req-open",
            description: "Printer Toner",
            unit: "cartridge",
            quantity: 4,
            status: "approved",
            date: "2026-03-01",
          },
          {
            id: "req-pending",
            description: "Printer Toner",
            unit: "cartridge",
            quantity: 99,
            status: "pending",
            date: "2026-03-02",
          },
        ],
      }),
      options(),
      NOW
    );

    const item = result.items[0];
    // 10 issued in FY2026, weighted 3/6 => 5/yr, plus the 4-unit backlog.
    assert.equal(item.backlog, 4);
    assert.equal(item.qtyBase, 9);
    assert.equal(result.dataQuality.requestsConsidered, 1);
  });

  it("keeps an overstocked item in the plan at zero and labels it", () => {
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("1", "Masking Tape", "roll", 10, "2025-02-01"),
          issuance("2", "Masking Tape", "roll", 10, "2026-02-01"),
        ],
        inventory: [
          {
            id: "inv-2",
            itemName: "Masking Tape",
            unit: "roll",
            quantity: 200,
            unitCostCents: 2_000,
            category: "Office Supplies",
            accountCode: null,
            deliveryKind: "stock",
            assetType: null,
          },
        ],
      }),
      options(),
      NOW
    );

    const item = result.items[0];
    assert.equal(item.qtyBase, 0);
    assert.equal(item.status, "overstocked");
  });

  it("uses replacement counts when a PPE has no usage history", () => {
    const result = buildSystemPlan(
      emptySignals({
        assets: [
          {
            id: "a1",
            description: "Laptop Computer",
            unit: "unit",
            unitCostCents: 5_000_000,
            category: "ICT Equipment",
            condition: "unserviceable",
            status: "available",
            dateAcquired: "2019-01-01",
            repairCount: 0,
            repairCostCents: 0,
          },
          {
            id: "a2",
            description: "Laptop Computer",
            unit: "unit",
            unitCostCents: 5_000_000,
            category: "ICT Equipment",
            condition: "good",
            status: "assigned",
            dateAcquired: "2023-01-01",
            repairCount: 4,
            repairCostCents: 100_000,
          },
          {
            id: "a3",
            description: "Laptop Computer",
            unit: "unit",
            unitCostCents: 5_000_000,
            category: "ICT Equipment",
            condition: "good",
            status: "assigned",
            dateAcquired: "2024-01-01",
            repairCount: 0,
            repairCostCents: 0,
          },
        ],
        deliveryLines: [
          {
            id: "d1",
            itemName: "Laptop Computer",
            unit: "unit",
            quantity: 3,
            unitCostCents: 5_000_000,
            date: "2024-06-01",
            supplier: "ACME",
            assetType: "PPE",
            deliveryKind: "asset",
            category: "ICT Equipment",
          },
        ],
      }),
      options(),
      NOW
    );

    const item = result.items[0];
    assert.equal(item.assetClass, "ppe");
    assert.equal(item.replacement, 2);
    assert.equal(item.qtyBase, 2);
    assert.equal(item.status, "replacement");
    assert.equal(item.confidence, "none");
  });

  it("keeps assigned or issued asset items in the plan using their usage", () => {
    // Assignment/issuance rows carry the asset class hint from the linked
    // asset record. They must not be reduced to replacement-only demand (which
    // used to leave the "Asset items only" view with a single row).
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("a1", "Laptop Computer", "unit", 5, "2025-03-01", {
            assetClass: "ppe",
          }),
        ],
      }),
      options(),
      NOW
    );

    const item = result.items.find((entry) => entry.description === "Laptop Computer");
    assert.ok(item, "the assigned/issued asset must appear in the plan");
    assert.equal(item.assetClass, "ppe");
    assert.ok(item.qtyBase > 0, "usage-driven asset demand must survive");
  });

  it("multiplies supplied unit cost by the price increase over the year gap", () => {
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("1", "Alcohol 70%", "bottle", 50, "2026-01-10", {
            unitCostCents: 10_000,
          }),
        ],
      }),
      options({ pricePct: 10 }),
      NOW
    );
    const item = result.items[0];
    // Cost recorded in FY2026, plan is FY2027 => one compounding step.
    assert.equal(item.unitCostCents, 11_000);
  });
});

describe("trend-based quantities", () => {
  it("projects the next fiscal year from the item's own issuance trend", () => {
    const years = [
      { year: 2024, quantity: 100, documents: 1 },
      { year: 2025, quantity: 200, documents: 1 },
      { year: 2026, quantity: 300, documents: 1 },
    ];
    assert.equal(trendProjection(years), 400);
  });

  it("uses the projected trend instead of a flat growth assumption", () => {
    const result = buildSystemPlan(
      emptySignals({
        issuanceLines: [
          issuance("1", "Bond Paper A4", "ream", 100, "2024-02-01"),
          issuance("2", "Bond Paper A4", "ream", 200, "2025-02-01"),
          issuance("3", "Bond Paper A4", "ream", 300, "2026-02-01"),
        ],
      }),
      options({ deriveFromTrend: true, growthPct: 5 }),
      NOW
    );

    // Projected FY2027 = 400, no backlog and no on-hand stock.
    assert.equal(result.items[0].qtyBase, 400);
  });
});

describe("Kraljic-aware procurement mode", () => {
  it("competes strategic and bottleneck categories regardless of amount", () => {
    assert.equal(recommendedModeFor(1_000, "Strategic"), "Competitive Bidding");
    assert.equal(recommendedModeFor(1_000, "Bottleneck"), "Competitive Bidding");
  });

  it("keeps routine categories small-value and lets leverage follow the amount", () => {
    assert.equal(recommendedModeFor(1_000, "Routine"), "Small Value Procurement");
    assert.equal(recommendedModeFor(1_000, "Leverage"), "Small Value Procurement");
    assert.equal(recommendedModeFor(200_000_000, "Leverage"), "Competitive Bidding");
  });
});

function draftItem(overrides: Partial<SystemPlanItem> = {}): SystemPlanItem {
  return {
    itemKey: "bondpaper|ream",
    description: "Bond Paper A4",
    unit: "ream",
    assetClass: "supply",
    category: "Office Supplies",
    accountCode: "5-02-01-010",
    usage: [{ year: 2026, quantity: 100, documents: 4 }],
    totalUsage: 100,
    averageAnnual: 100,
    lowAnnual: 100,
    highAnnual: 100,
    onHand: 10,
    backlog: 0,
    replacement: 0,
    qtyLow: 90,
    qtyBase: 95,
    qtyHigh: 100,
    quarters: [30, 25, 20, 20],
    unitCostCents: 25_000,
    totalCents: 95 * 25_000,
    confidence: "low",
    status: "ok",
    note: "Based on one year.",
    recommendedMode: "Small Value Procurement",
    abcClass: "A",
    kraljicQuadrant: "Strategic",
    supplyRisk: 5,
    evidence: [],
    sources: [],
    ...overrides,
  };
}

describe("draft rows for the PPMP template", () => {
  it("produces the 12-column row the GPPB exporter expects", () => {
    const item = draftItem();
    const draft = planItemToDraftRow(item, 2027, "PGSO");
    assert.equal(draft.item, "Bond Paper A4");
    assert.equal(draft.qty, 95);
    assert.equal(draft.total_cents, 95 * 25_000);
    assert.equal(draft.q4, 20);
    assert.equal(draft.proj_type, "Goods");
    assert.equal(draft.start_activity, "01/2027");
    // The Remarks column stays free for the reviewer; the Pareto/Kraljic and
    // quarterly evidence lives in the workbook's data sheets.
    assert.equal(draft.remarks, "");
  });

  it("opens procurement one quarter before demand for routine items", () => {
    const draft = planItemToDraftRow(
      draftItem({ quarters: [0, 60, 40, 0], kraljicQuadrant: "Routine" }),
      2027,
      "PGSO"
    );
    // Demand starts in Q2 → procurement starts Q1.
    assert.equal(draft.start_activity, "01/2027");
    assert.equal(draft.end_activity, "09/2027");
    assert.equal(draft.delivery_period, "Q2–Q3 2027");
  });

  it("gives strategic items a two-quarter lead", () => {
    const draft = planItemToDraftRow(
      draftItem({ quarters: [0, 0, 60, 40], kraljicQuadrant: "Strategic" }),
      2027,
      "PGSO"
    );
    // Demand starts in Q3 → strategic procurement already opens in Q1.
    assert.equal(draft.start_activity, "01/2027");
    assert.equal(draft.end_activity, "12/2027");
    assert.equal(draft.delivery_period, "Q3–Q4 2027");
  });
});

describe("deriveCategoryRisk", () => {
  it("scores a single-supplier volatile category higher than a competitive one", () => {
    const { riskByCategory, driversByCategory } = deriveCategoryRisk([
      {
        category: "Fuel",
        suppliers: new Set(["Only Supplier"]),
        prices: [100, 180, 260],
        purchases: 8,
      },
      {
        category: "Paper",
        suppliers: new Set(["A", "B", "C", "D"]),
        prices: [100, 101, 100, 102],
        purchases: 6,
      },
    ]);
    const fuel = riskByCategory.get("fuel") ?? 0;
    const paper = riskByCategory.get("paper") ?? 0;
    assert.ok(fuel > paper, `expected fuel risk ${fuel} > paper risk ${paper}`);
    assert.ok(driversByCategory.get("fuel")?.length === 3);
  });
});
