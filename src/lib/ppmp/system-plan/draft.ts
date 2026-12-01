/**
 * Converts system plan items into the GPPB 12-column draft rows the existing
 * PPMP template exporter already understands. Client-safe: no DB imports.
 */

import type { PpmpDraftRow } from "@/lib/ppmp/analytics/planning";
import type { SystemPlanItem, SystemPlanResult } from "./types";

const CLASS_LABEL: Record<SystemPlanItem["assetClass"], string> = {
  supply: "Supplies",
  semi_expendable: "Semi-Expendable Property",
  ppe: "Property, Plant and Equipment",
};

function monthLabel(year: number, month: number): string {
  return `${String(month).padStart(2, "0")}/${year}`;
}

function scheduleWindow(item: SystemPlanItem, targetYear: number): {
  start: string;
  end: string;
  delivery: string;
} {
  const first = item.quarters.findIndex((q) => q > 0);
  const last = [...item.quarters].reverse().findIndex((q) => q > 0);
  if (first === -1) {
    return { start: "", end: "", delivery: "" };
  }
  const lastQuarter = item.quarters.length - 1 - last;
  // Procurement must start before the item is needed. Strategic and bottleneck
  // items get the longest lead (open at Q1); leverage and routine items open
  // one quarter before the first demand quarter.
  const leadQuarters =
    item.kraljicQuadrant === "Strategic" || item.kraljicQuadrant === "Bottleneck"
      ? 2
      : 1;
  const startQuarter = Math.max(0, first - leadQuarters);
  return {
    start: monthLabel(targetYear, startQuarter * 3 + 1),
    end: monthLabel(targetYear, lastQuarter * 3 + 3),
    delivery: `Q${first + 1}${first === lastQuarter ? "" : `–Q${lastQuarter + 1}`} ${targetYear}`,
  };
}

/**
 * Build the GPPB draft row for a plan item. Remarks stay blank on purpose: the
 * official template's Remarks column is reserved for the reviewer's notes; the
 * Pareto/Kraljic/quarterly evidence lives in the workbook's data sheets.
 */
export function planItemToDraftRow(
  item: SystemPlanItem,
  targetYear: number,
  officeLabel: string
): PpmpDraftRow {
  const window = scheduleWindow(item, targetYear);
  return {
    item: item.description,
    category: item.category ?? CLASS_LABEL[item.assetClass],
    unit: item.unit ?? "unit",
    qty_text: null,
    qty: item.qtyBase,
    q1: item.quarters[0],
    q2: item.quarters[1],
    q3: item.quarters[2],
    q4: item.quarters[3],
    unit_cost_cents: item.unitCostCents,
    total_cents: item.totalCents,
    expense_class: CLASS_LABEL[item.assetClass],
    end_user: officeLabel,
    mode: item.recommendedMode,
    advertisement: "",
    bid_opening: "",
    award: "",
    signing: "",
    source: "System data — issuance, inventory, requests, deliveries",
    proj_type: "Goods",
    preproc: "No",
    start_activity: window.start,
    end_activity: window.end,
    delivery_period: window.delivery,
    source_funds: "General Fund",
    docs: "Issuance history, inventory record, approved requests",
    remarks: "",
  };
}

export function planToDraftRows(result: SystemPlanResult): PpmpDraftRow[] {
  // A PPMP line must be something being procured. Overstocked items surface in
  // the builder at qty 0 so the planner sees "defer", but they never enter the
  // official template.
  return result.items
    .filter((item) => item.qtyBase > 0)
    .map((item) =>
      planItemToDraftRow(item, result.options.targetYear, result.officeLabel)
    );
}
