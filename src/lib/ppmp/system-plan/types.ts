/**
 * Types for the system-data PPMP plan builder.
 *
 * No workbook is involved: every figure is derived from inventory, issuance,
 * request, delivery and asset records already in the system. Money is stored in
 * integer centavos, matching the rest of the app.
 */

export type PlanAssetClass = "supply" | "semi_expendable" | "ppe";

/**
 * What the planner is allowed to include. "stock" covers supplies & consumables;
 * "asset" covers semi-expendable property and PPE.
 */
export type PlanItemType = "all" | "stock" | "asset" | PlanAssetClass;

export type PlanStatus =
  | "ok"
  | "new"
  | "declining"
  | "spiking"
  | "overstocked"
  | "replacement"
  | "no-history";

export type PlanConfidence = "high" | "medium" | "low" | "none";

export interface PlanYearUsage {
  year: number;
  quantity: number;
  documents: number;
}

export interface PlanSourceRef {
  kind: "issuance" | "request" | "inventory" | "delivery" | "asset";
  id: string;
  label: string;
  date: string | null;
  quantity: number | null;
}

export interface PlanEvidence {
  label: string;
  value: string;
}

export interface SystemPlanItem {
  itemKey: string;
  description: string;
  unit: string | null;
  assetClass: PlanAssetClass;
  category: string | null;
  accountCode: string | null;
  usage: PlanYearUsage[];
  totalUsage: number;
  averageAnnual: number;
  lowAnnual: number;
  highAnnual: number;
  onHand: number;
  backlog: number;
  replacement: number;
  qtyLow: number;
  qtyBase: number;
  qtyHigh: number;
  /** Four quarterly quantities that always sum to `qtyBase`. */
  quarters: number[];
  unitCostCents: number | null;
  totalCents: number | null;
  confidence: PlanConfidence;
  status: PlanStatus;
  note: string;
  recommendedMode: string;
  /** Pareto ABC class from the planned spend. */
  abcClass?: "A" | "B" | "C";
  /** Kraljic quadrant for the item's category. */
  kraljicQuadrant?: "Strategic" | "Leverage" | "Bottleneck" | "Routine";
  /** 1–5 supply-risk score behind the Kraljic quadrant. */
  supplyRisk?: number;
  kraljicDrivers?: string[];
  evidence: PlanEvidence[];
  sources: PlanSourceRef[];
}

export interface SystemPlanOptions {
  /** Fiscal year the plan is being prepared for. */
  targetYear: number;
  /** Number of fiscal years of history to inspect (1–5). */
  historyYears: number;
  growthPct: number;
  pricePct: number;
  /** Office/department name; null = all offices (Super Admin only). */
  office: string | null;
  category: string | null;
  assetClass: PlanItemType;
  /**
   * When true, each item's growth is derived from its own issuance trend
   * instead of the flat `growthPct` assumption.
   */
  deriveFromTrend?: boolean;
}

export interface PlanClassTotals {
  items: number;
  budgetCents: number;
}

export interface SystemPlanTotals {
  items: number;
  withHistory: number;
  withoutHistory: number;
  budgetCents: number;
  byClass: Record<PlanAssetClass, PlanClassTotals>;
}

export interface PlanDataQuality {
  issuanceLines: number;
  matchedLines: number;
  unmatchedLines: number;
  unlinkedLines: number;
  requestsConsidered: number;
  inventoryRows: number;
  deliveryRows: number;
  assetRows: number;
}

export interface PlanParetoEntry {
  name: string;
  spendCents: number;
  sharePct: number;
  cumulativePct: number;
  class: "A" | "B" | "C";
  lines: number;
}

export interface PlanKraljicEntry {
  category: string;
  spendCents: number;
  spendSharePct: number;
  supplyRisk: number;
  quadrant: "Strategic" | "Leverage" | "Bottleneck" | "Routine";
  lines: number;
  drivers: string[];
}

export interface PlanProcurementSummary {
  totalSpendCents: number;
  paretoItems: PlanParetoEntry[];
  paretoCategories: PlanParetoEntry[];
  kraljic: PlanKraljicEntry[];
  concentrationNote: string;
  limitations: string[];
}

export interface SystemPlanResult {
  generatedAt: string;
  options: SystemPlanOptions;
  officeLabel: string;
  /** Offices a Super Admin can switch between (empty for personnel). */
  availableOffices: string[];
  years: number[];
  items: SystemPlanItem[];
  totals: SystemPlanTotals;
  dataQuality: PlanDataQuality;
  limitations: string[];
  analysis: PlanProcurementSummary;
}

/* ------------------------------------------------------------------ */
/* Raw signals handed to the pure planner                              */
/* ------------------------------------------------------------------ */

export interface PlanIssuanceLine {
  id: string;
  requestId: string | null;
  description: string;
  unit: string | null;
  quantity: number;
  unitCostCents: number | null;
  date: string | null;
  docLabel: string;
  /** True when the line carries no inventory/asset link. */
  unlinked: boolean;
  /**
   * Asset class known from the linked inventory/asset/unit record. Usage lines
   * that come from assigned or issued assets carry this hint so the plan can
   * include them in the "Asset items only" view instead of treating them as
   * consumables.
   */
  assetClass?: PlanAssetClass;
  /**
   * True when the date is a placeholder (e.g. a currently assigned asset with
   * no dated assignment record). Such a line still counts toward yearly demand
   * but must not distort the seasonal quarter split, or every item would look
   * like it is bought in the quarter the page happened to be opened.
   */
  approxDate?: boolean;
}

export interface PlanRequestLine {
  id: string;
  description: string;
  unit: string | null;
  quantity: number;
  status: string | null;
  date: string | null;
}

export interface PlanInventoryRow {
  id: string;
  itemName: string;
  unit: string | null;
  quantity: number;
  unitCostCents: number | null;
  category: string | null;
  accountCode: string | null;
  deliveryKind: string | null;
  assetType: string | null;
}

export interface PlanDeliveryLine {
  id: string;
  itemName: string;
  unit: string | null;
  quantity: number;
  unitCostCents: number | null;
  date: string | null;
  supplier: string | null;
  assetType: string | null;
  deliveryKind: string | null;
  category: string | null;
}

export interface PlanAssetRow {
  id: string;
  description: string;
  unit: string | null;
  unitCostCents: number | null;
  category: string | null;
  condition: string | null;
  status: string | null;
  dateAcquired: string | null;
  repairCount: number;
  repairCostCents: number;
  /** Class derived from the registry's category/account title. */
  assetClass?: PlanAssetClass;
}

export interface PlanSignals {
  issuanceLines: PlanIssuanceLine[];
  requestLines: PlanRequestLine[];
  inventory: PlanInventoryRow[];
  deliveryLines: PlanDeliveryLine[];
  assets: PlanAssetRow[];
}

export interface PlanBuildResult {
  items: SystemPlanItem[];
  years: number[];
  dataQuality: PlanDataQuality;
  limitations: string[];
}
