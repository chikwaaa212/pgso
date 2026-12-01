/**
 * Types for the PPMP procurement analysis pipeline (Phase 1).
 *
 * Everything here is serializable JSON: it is persisted to Postgres and
 * rendered by the dashboard without further computation.
 * Money is stored in integer centavos, matching the rest of the app.
 */

export interface ProcurementSettings {
  version: number;
  price_outlier_pct: number;
  pareto_a_pct: number;
  pareto_b_pct: number;
  kraljic_spend_pct: number;
  q4_bunch_threshold_pct: number;
  splitting_min_count: number;
  splitting_max_amount_cents: number;
  /** Allowed relative difference for qty × price vs total (percent). */
  line_tolerance_pct: number;
  /** Absolute floor for the qty × price tolerance, in centavos. */
  line_tolerance_min_cents: number;
  /** A single line at or above this amount is a large-lot review flag. */
  large_lot_cents: number;
  /** Minimum comparable lines before a price-outlier median is trusted. */
  outlier_min_lines: number;
  /** Phase 2: minimum historical records before a risk dimension is scored. */
  risk_min_samples: number;
  /** Phase 2: mean delivery delay (days) that counts as medium risk. */
  risk_medium_delay_days: number;
  /** Phase 2: mean delivery delay (days) that counts as high risk. */
  risk_high_delay_days: number;
  /** Phase 2: mean actual/ABC cost ratio that counts as medium risk. */
  risk_medium_cost_ratio: number;
  /** Phase 2: mean actual/ABC cost ratio that counts as high risk. */
  risk_high_cost_ratio: number;
  /** Office spelling -> canonical office name (user-approved). */
  office_aliases: Record<string, string>;
  /** Descriptions that are too generic to identify an item. */
  vague_terms: string[];
  mode_rules: ModeRules;
}

export interface ModeRules {
  /** Accepted procurement modes. Empty/blank always fails validation. */
  allowed_modes: string[];
  /** Free-text aliases -> canonical allowed mode. */
  synonyms: Record<string, string>;
}

export type MonthIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

export interface SourceRef {
  fileId: string;
  filename: string;
  sheet: string;
  row: number;
  hash8: string;
}

/** One normalized procurement line (the "one table" of requirement 3). */
export interface NormalizedLine {
  id: string;
  source: SourceRef;
  office: string;
  fund: string | null;
  papCode: string | null;
  uacsCode: string | null;
  item: string;
  category: string;
  unit: string | null;
  quantity: number | null;
  unitPriceCents: number | null;
  totalAbcCents: number | null;
  procurementMode: string | null;
  scheduledMonth: MonthIndex | null;
  fiscalYear: number | null;
}

export type Severity = "error" | "warning" | "info";

export type ValidationCode =
  | "MISSING_QUANTITY"
  | "MISSING_UNIT_PRICE"
  | "MISSING_TOTAL"
  | "TOTAL_MISMATCH"
  | "BLANK_MODE"
  | "INVALID_MODE"
  | "INVALID_MONTH"
  | "UNASSIGNED_OFFICE"
  | "DUPLICATE_LINE";

export interface ValidationIssue {
  lineId: string;
  severity: Severity;
  code: ValidationCode;
  message: string;
  office: string;
  item: string;
  rowNumber: number;
  source: SourceRef;
}

export type AbcClass = "A" | "B" | "C";

export interface ParetoEntry {
  name: string;
  spendCents: number;
  sharePct: number;
  cumulativePct: number;
  class: AbcClass;
  lines: number;
}

export interface KraljicEntry {
  category: string;
  spendCents: number;
  spendSharePct: number;
  supplyRisk: number;
  quadrant: "Strategic" | "Leverage" | "Bottleneck" | "Routine";
  lines: number;
}

export interface ConsolidationEntry {
  itemKey: string;
  item: string;
  unit: string | null;
  offices: string[];
  officeCount: number;
  totalSpendCents: number;
  totalQuantity: number | null;
  lines: number;
  uacsCodes: string[];
  sources: SourceRef[];
}

export interface PriceOutlier {
  itemKey: string;
  item: string;
  office: string;
  unit: string | null;
  unitPriceCents: number;
  medianPriceCents: number;
  deviationPct: number;
  quantity: number | null;
  totalAbcCents: number | null;
  source: SourceRef;
}

export interface ScheduleBucket {
  month: MonthIndex;
  label: string;
  lines: number;
  spendCents: number;
  sharePct: number;
}

export interface QuarterBucket {
  quarter: 1 | 2 | 3 | 4;
  lines: number;
  spendCents: number;
  sharePct: number;
}

export interface OfficeSchedule {
  office: string;
  q4SpendSharePct: number;
  q4Lines: number;
  lines: number;
  bunching: boolean;
}

export interface ScheduleAnalysis {
  monthly: ScheduleBucket[];
  quarters: QuarterBucket[];
  q4SpendSharePct: number;
  q4LineSharePct: number;
  q4Bunching: boolean;
  byOffice: OfficeSchedule[];
  unscheduledLines: number;
  unscheduledSpendCents: number;
}

export interface SplittingCandidate {
  office: string;
  category: string;
  mode: string;
  lineCount: number;
  totalCents: number;
  largestLineCents: number;
  items: string[];
  uacsCodes: string[];
  sources: SourceRef[];
}

export interface SpendBucket {
  name: string;
  spendCents: number;
  lines: number;
  sharePct: number;
}

export interface Aggregates {
  byOffice: SpendBucket[];
  byCategory: SpendBucket[];
  byMode: SpendBucket[];
  byMonth: SpendBucket[];
}

export type FlagKind =
  | "DATA_QUALITY"
  | "PRICE_OUTLIER"
  | "CONSOLIDATION"
  | "CONTRACT_SPLITTING"
  | "Q4_BUNCHING"
  | "SCHEDULE_MISSING"
  | "LARGE_LOT"
  | "VAGUE_DESCRIPTION"
  | "HISTORICAL_RISK";

export interface FlaggedItem {
  priority: "High" | "Medium" | "Low";
  kind: FlagKind;
  /** Stable rule identifier, e.g. "PRICE_MEDIAN_DEVIATION". */
  ruleId: string;
  office: string;
  item: string;
  category: string;
  finding: string;
  impactCents: number | null;
  /** Primary evidence row (kept for compatibility). */
  source: SourceRef | null;
  /** All evidence rows that produced the finding (capped by the engine). */
  sources: SourceRef[];
}

export interface DataQualitySummary {
  issues: ValidationIssue[];
  counts: Record<string, number>;
  totalIssues: number;
  blockingErrors: number;
  /** Per-file score (100 = clean) and issue counts. */
  files: FileQuality[];
  /** Declared Total/Subtotal rows compared with the parsed line sum. */
  sheetChecks: SheetTotalCheck[];
}

export interface FileQuality {
  fileId: string;
  filename: string;
  lines: number;
  errors: number;
  warnings: number;
  infos: number;
  score: number;
}

export interface SheetTotalCheck {
  fileId: string;
  filename: string;
  sheet: string;
  declaredCents: number;
  parsedCents: number;
  differenceCents: number;
  ok: boolean;
}

export interface LargeLot {
  office: string;
  item: string;
  category: string;
  totalCents: number;
  mode: string | null;
  quantity: number | null;
  source: SourceRef;
}

export interface VagueDescription {
  office: string;
  item: string;
  category: string;
  totalCents: number | null;
  reason: string;
  source: SourceRef;
}

/* ------------------------------------------------------------------ */
/* Phase 2 — deterministic historical risk scoring                     */
/* ------------------------------------------------------------------ */

/** A historical Annual Procurement Plan / award record (imported, not parsed). */
export interface HistoricalAppRecord {
  fiscalYear: number;
  office: string;
  category: string | null;
  item: string;
  uacsCode?: string | null;
  abcCents: number | null;
  awardedCents: number | null;
  supplier?: string | null;
  plannedMonth?: number | null;
  awardDate?: string | null;
}

/** A historical Procurement Monitoring Report / post-award performance record. */
export interface HistoricalPmrRecord {
  fiscalYear: number;
  office: string;
  category: string | null;
  item: string;
  uacsCode?: string | null;
  abcCents: number | null;
  actualCostCents: number | null;
  deliveryDelayDays: number | null;
  variationOrdersCents: number | null;
  supplier?: string | null;
  status?: string | null;
  completedAt?: string | null;
}

export interface RiskHistory {
  apps: HistoricalAppRecord[];
  pmrs: HistoricalPmrRecord[];
}

export interface RiskStats {
  sampleSize: number;
  mean: number | null;
  median: number | null;
  stdDev: number | null;
  min: number | null;
  max: number | null;
}

export type RiskLevel = "low" | "medium" | "high" | "unknown";

export type RiskDimensionKey = "schedule" | "cost" | "variation";

export interface RiskDimension {
  score: number | null;
  level: RiskLevel;
  /** Mean of the raw samples (days for schedule, ratio for cost, % for variation). */
  mean: number | null;
  sampleSize: number;
  stats: RiskStats;
}

export interface RiskScore {
  scope: "category" | "item";
  /** Normalized lookup key shared with the historical records. */
  key: string;
  name: string;
  schedule: RiskDimension;
  cost: RiskDimension;
  variation: RiskDimension;
  overall: { score: number | null; level: RiskLevel };
  sampleSize: number;
  modelVersion: string;
  reasons: string[];
}

export interface RiskProfile {
  modelVersion: string;
  trainingWindow: {
    from: number | null;
    to: number | null;
    records: number;
    apps: number;
    pmrs: number;
  };
  byCategory: RiskScore[];
  byItem: RiskScore[];
  settings: {
    risk_min_samples: number;
    risk_medium_delay_days: number;
    risk_high_delay_days: number;
    risk_medium_cost_ratio: number;
    risk_high_cost_ratio: number;
  };
  limitations: string[];
}


export interface ProcurementOverview {
  files: number;
  offices: number;
  categories: number;
  lines: number;
  totalAbcCents: number;
  usableLines: number;
  mismatchedLines: number;
  missingModeLines: number;
  invalidMonthLines: number;
  fiscalYears: number[];
}

export interface ProcurementReport {
  overview: ProcurementOverview;
  pareto: { categories: ParetoEntry[]; offices: ParetoEntry[]; items: ParetoEntry[] };
  kraljic: KraljicEntry[];
  consolidation: ConsolidationEntry[];
  outliers: PriceOutlier[];
  schedule: ScheduleAnalysis;
  splitting: SplittingCandidate[];
  largeLots: LargeLot[];
  vagueDescriptions: VagueDescription[];
  aggregates: Aggregates;
  dataQuality: DataQualitySummary;
  flagged: FlaggedItem[];
  risk: RiskProfile;
  settings: ProcurementSettings;
  limitations: string[];
}

export interface AnalysisInputFile {
  fileId: string;
  filename: string;
  fiscalYear: number | null;
  rows: import("../types").CanonicalPpmpRow[];
  /** Declared total/subtotal per sheet, when the workbook states one. */
  sheetTotals?: { sheet: string; declaredCents: number | null }[];
  /** Grand total from a pivot-summary sheet, compared with all parsed lines. */
  summaryTotals?: { sheet: string; declaredCents: number | null }[];
}
