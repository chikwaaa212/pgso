/**
 * Pareto / ABC and Kraljic analysis for the system-data plan.
 *
 * The existing procurement engine is reused unchanged: the plan items are
 * converted into the same canonical rows a PPMP workbook would produce, then
 * `runProcurementAnalysis` computes ABC classes, category spend concentration
 * and the Kraljic quadrants. Nothing here is Excel-specific.
 */

import "server-only";

import type { CanonicalPpmpRow } from "@/lib/ppmp/types";
import { DEFAULT_PROCUREMENT_SETTINGS } from "@/lib/ppmp/procurement/settings";
import { runProcurementAnalysis } from "@/lib/ppmp/procurement/report";
import type { ProcurementReport } from "@/lib/ppmp/procurement/types";
import type {
  PlanKraljicEntry,
  PlanParetoEntry,
  PlanProcurementSummary,
  SystemPlanItem,
  SystemPlanOptions,
} from "./types";

const CLASS_LABEL: Record<SystemPlanItem["assetClass"], string> = {
  supply: "Supplies",
  semi_expendable: "Semi-Expendable Property",
  ppe: "Property, Plant and Equipment",
};

export function planCategory(item: SystemPlanItem): string {
  return (item.category ?? "").trim() || CLASS_LABEL[item.assetClass];
}

/**
 * One canonical row per plan line. `qty`/`price`/`total` are the suggested
 * figures, so the Pareto share reflects the *plan* being prepared, not last
 * year's workbook.
 */
export function planItemToCanonicalRow(
  item: SystemPlanItem,
  options: SystemPlanOptions,
  officeLabel: string,
  index: number
): CanonicalPpmpRow {
  const totalCents =
    item.totalCents ??
    (item.unitCostCents !== null ? Math.round(item.qtyBase * item.unitCostCents) : null);
  const priceCents =
    item.unitCostCents ??
    (totalCents !== null && item.qtyBase > 0 ? Math.round(totalCents / item.qtyBase) : null);
  const firstQuarter = item.quarters.findIndex((q) => q > 0);
  const scheduledMonth = firstQuarter === -1 ? null : firstQuarter * 3 + 1;
  return {
    item_key: item.itemKey,
    description: item.description,
    project: null,
    type: "Goods",
    pap_code: null,
    uacs_code: item.accountCode,
    qty: item.qtyBase,
    unit: item.unit,
    qty_text: null,
    budget_cents: totalCents,
    budget_scope: "line",
    price_cents: priceCents,
    total_cents: totalCents,
    mode: item.recommendedMode,
    start: scheduledMonth ? `${options.targetYear}-${String(scheduledMonth).padStart(2, "0")}-01` : null,
    end: null,
    delivery: null,
    scheduled_months: scheduledMonth ? [scheduledMonth] : null,
    source_funds: null,
    office: options.office ?? officeLabel,
    fiscal_year: options.targetYear,
    category: planCategory(item),
    source: {
      file_id: "system-plan",
      filename: "System data",
      sheet: `PPMP FY${options.targetYear}`,
      row: index + 1,
      hash8: "system01",
    },
    variant: "GPPB_12COL",
    confidence: "high",
    calc_notes: ["Generated from inventory, issuance, request, delivery and asset records."],
  };
}

function toPareto(
  entries: ProcurementReport["pareto"]["items"]
): PlanParetoEntry[] {
  return entries.map((e) => ({
    name: e.name,
    spendCents: e.spendCents,
    sharePct: e.sharePct,
    cumulativePct: e.cumulativePct,
    class: e.class,
    lines: e.lines,
  }));
}

export interface ProcurementAnalysisOptions {
  riskByCategory?: Map<string, number>;
  driversByCategory?: Map<string, string[]>;
}

export function analyzePlanProcurement(
  items: SystemPlanItem[],
  options: SystemPlanOptions,
  officeLabel: string,
  extra: ProcurementAnalysisOptions = {}
): PlanProcurementSummary {
  const rows = items.map((item, index) =>
    planItemToCanonicalRow(item, options, officeLabel, index)
  );

  if (rows.length === 0) {
    return {
      totalSpendCents: 0,
      paretoItems: [],
      paretoCategories: [],
      kraljic: [],
      concentrationNote: "No priced plan lines yet — enter unit costs to run the Pareto/Kraljic view.",
      limitations: [],
    };
  }

  const report = runProcurementAnalysis(
    [
      {
        fileId: "system-plan",
        filename: "System data",
        fiscalYear: options.targetYear,
        rows,
      },
    ],
    DEFAULT_PROCUREMENT_SETTINGS,
    extra.riskByCategory ?? new Map()
  );

  const kraljic: PlanKraljicEntry[] = report.kraljic.map((entry) => ({
    ...entry,
    drivers: extra.driversByCategory?.get(entry.category.toLowerCase()) ?? [],
  }));

  const paretoItems = toPareto(report.pareto.items);
  const totalSpend = report.overview.totalAbcCents;
  const topCount = Math.max(1, Math.ceil(paretoItems.length * 0.2));
  const topShare = paretoItems
    .slice(0, topCount)
    .reduce((sum, entry) => sum + entry.sharePct, 0);
  const concentrationNote =
    paretoItems.length === 0
      ? "No priced lines to compare."
      : `The top ${topCount} of ${paretoItems.length} item(s) carry ${topShare.toFixed(1)}% of the planned budget. ` +
        `${paretoItems.filter((p) => p.class === "A").length} line(s) fall in Class A (80% of spend).`;

  return {
    totalSpendCents: totalSpend,
    paretoItems,
    paretoCategories: toPareto(report.pareto.categories),
    kraljic,
    concentrationNote,
    limitations: report.limitations,
  };
}

/**
 * Supply-risk proxy computed from system purchase history: a category bought
 * repeatedly from one supplier (or with volatile prices) is riskier than one
 * with several competitive sources.
 */
export function deriveCategoryRisk(
  input: Array<{
    category: string;
    suppliers: Set<string>;
    prices: number[];
    purchases: number;
  }>
): { riskByCategory: Map<string, number>; driversByCategory: Map<string, string[]> } {
  const riskByCategory = new Map<string, number>();
  const driversByCategory = new Map<string, string[]>();
  for (const entry of input) {
    const key = entry.category.toLowerCase();
    const suppliers = entry.suppliers.size;
    const prices = entry.prices.filter((p) => p > 0);
    const mean = prices.length > 0 ? prices.reduce((a, b) => a + b, 0) / prices.length : 0;
    const variance =
      prices.length > 0
        ? prices.reduce((sum, p) => sum + Math.pow(p - mean, 2), 0) / prices.length
        : 0;
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;

    const supplierRisk = suppliers === 0 ? 3 : suppliers === 1 ? 5 : suppliers === 2 ? 4 : 2;
    const priceRisk = cv >= 0.25 ? 5 : cv >= 0.15 ? 4 : cv >= 0.08 ? 3 : 2;
    const frequencyRisk = entry.purchases >= 6 ? 3 : entry.purchases >= 3 ? 2 : 1;
    const score = Math.max(
      1,
      Math.min(5, Math.round(supplierRisk * 0.5 + priceRisk * 0.35 + frequencyRisk * 0.15))
    );
    riskByCategory.set(key, score);
    driversByCategory.set(key, [
      `${suppliers || "No recorded"} supplier(s)`,
      `price variation ${(cv * 100).toFixed(1)}%`,
      `${entry.purchases} purchase line(s)`,
    ]);
  }
  return { riskByCategory, driversByCategory };
}
