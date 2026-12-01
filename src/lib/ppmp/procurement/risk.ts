/**
 * Phase 2 — deterministic historical risk scoring.
 *
 * Plain statistics only: means, medians and population standard deviations of
 * past APP/PMR records. There is no model training, no external service and no
 * generated prose. Every score is traceable to thresholds stored in settings
 * and to the historical records counted here.
 *
 * This module is pure (no database, no "server-only") so it can be tested and
 * reused by the import parser.
 */

import type {
  HistoricalAppRecord,
  HistoricalPmrRecord,
  NormalizedLine,
  ProcurementSettings,
  RiskDimension,
  RiskHistory,
  RiskLevel,
  RiskProfile,
  RiskScore,
  RiskStats,
} from "./types";

export const RISK_MODEL_VERSION = "deterministic-historical-v1";

/** Fixed thresholds for variation orders, documented in the risk profile. */
export const VARIATION_MEDIUM_PCT = 5;
export const VARIATION_HIGH_PCT = 10;

export const RISK_DIMENSION_WEIGHTS = {
  cost: 0.4,
  schedule: 0.35,
  variation: 0.25,
} as const;

/** Normalize a category/item name into a stable lookup key. */
export function normalizeRiskKey(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function meanOf(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Round to at most `digits` decimals without floating-point noise. */
function round(value: number | null, digits = 2): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function computeRiskStats(values: number[]): RiskStats {
  if (values.length === 0) {
    return { sampleSize: 0, mean: null, median: null, stdDev: null, min: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mean = meanOf(sorted) as number;
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  const variance =
    sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / sorted.length;
  return {
    sampleSize: sorted.length,
    mean: round(mean, 4),
    median: round(median, 4),
    stdDev: round(Math.sqrt(variance), 4),
    min: round(sorted[0], 4),
    max: round(sorted[sorted.length - 1], 4),
  };
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value * 100) / 100));
}

export function riskLevelFromScore(score: number | null): RiskLevel {
  if (score === null) return "unknown";
  if (score >= 66) return "high";
  if (score >= 33) return "medium";
  return "low";
}

interface Bucket {
  scope: "category" | "item";
  name: string;
  schedule: number[];
  cost: number[];
  variation: number[];
  recordIds: Set<string>;
  fiscalYears: Set<number>;
}

function emptyBucket(scope: "category" | "item", name: string): Bucket {
  return {
    scope,
    name,
    schedule: [],
    cost: [],
    variation: [],
    recordIds: new Set(),
    fiscalYears: new Set(),
  };
}

interface RecordFields {
  id: string;
  category: string | null;
  item: string;
  uacsCode: string | null;
  fiscalYear: number;
  costRatio: number | null;
  delayDays: number | null;
  variationPct: number | null;
}

function appFields(record: HistoricalAppRecord, index: number): RecordFields {
  const abc = record.abcCents;
  const awarded = record.awardedCents;
  return {
    id: `app-${index}`,
    category: record.category,
    item: record.item,
    uacsCode: record.uacsCode ?? null,
    fiscalYear: record.fiscalYear,
    costRatio: abc !== null && abc > 0 && awarded !== null ? awarded / abc : null,
    delayDays: null,
    variationPct: null,
  };
}

function pmrFields(record: HistoricalPmrRecord, index: number): RecordFields {
  const abc = record.abcCents;
  const actual = record.actualCostCents;
  return {
    id: `pmr-${index}`,
    category: record.category,
    item: record.item,
    uacsCode: record.uacsCode ?? null,
    fiscalYear: record.fiscalYear,
    costRatio: abc !== null && abc > 0 && actual !== null ? actual / abc : null,
    delayDays:
      record.deliveryDelayDays !== null && Number.isFinite(record.deliveryDelayDays)
        ? Math.max(0, record.deliveryDelayDays)
        : null,
    variationPct:
      abc !== null && abc > 0 && record.variationOrdersCents !== null
        ? (record.variationOrdersCents / abc) * 100
        : null,
  };
}

function addToBucket(bucket: Bucket, fields: RecordFields): void {
  bucket.recordIds.add(fields.id);
  bucket.fiscalYears.add(fields.fiscalYear);
  if (fields.costRatio !== null) bucket.cost.push(fields.costRatio);
  if (fields.delayDays !== null) bucket.schedule.push(fields.delayDays);
  if (fields.variationPct !== null) bucket.variation.push(fields.variationPct);
}

function dimension(
  samples: number[],
  minSamples: number,
  classify: (mean: number) => { score: number; level: RiskLevel }
): RiskDimension {
  const stats = computeRiskStats(samples);
  if (samples.length < minSamples || stats.mean === null) {
    return { score: null, level: "unknown", mean: stats.mean, sampleSize: samples.length, stats };
  }
  const { score, level } = classify(stats.mean);
  return { score, level, mean: stats.mean, sampleSize: samples.length, stats };
}

function scoreBucket(bucket: Bucket, settings: ProcurementSettings): RiskScore {
  const minSamples = settings.risk_min_samples;
  const schedule = dimension(bucket.schedule, minSamples, (mean) => ({
    score: clampScore((mean / Math.max(1, settings.risk_high_delay_days)) * 100),
    level:
      mean >= settings.risk_high_delay_days
        ? "high"
        : mean >= settings.risk_medium_delay_days
          ? "medium"
          : "low",
  }));
  const cost = dimension(bucket.cost, minSamples, (mean) => {
    const excess = Math.max(0, mean - 1);
    const highExcess = Math.max(0.0001, settings.risk_high_cost_ratio - 1);
    return {
      score: clampScore((excess / highExcess) * 100),
      level:
        mean >= settings.risk_high_cost_ratio
          ? "high"
          : mean >= settings.risk_medium_cost_ratio
            ? "medium"
            : "low",
    };
  });
  const variation = dimension(bucket.variation, minSamples, (mean) => ({
    score: clampScore((mean / VARIATION_HIGH_PCT) * 100),
    level: mean >= VARIATION_HIGH_PCT ? "high" : mean >= VARIATION_MEDIUM_PCT ? "medium" : "low",
  }));

  const weighted: Array<{ score: number; weight: number }> = [];
  if (cost.score !== null) weighted.push({ score: cost.score, weight: RISK_DIMENSION_WEIGHTS.cost });
  if (schedule.score !== null)
    weighted.push({ score: schedule.score, weight: RISK_DIMENSION_WEIGHTS.schedule });
  if (variation.score !== null)
    weighted.push({ score: variation.score, weight: RISK_DIMENSION_WEIGHTS.variation });
  const totalWeight = weighted.reduce((a, b) => a + b.weight, 0);
  const overallScore =
    totalWeight > 0
      ? clampScore(weighted.reduce((a, b) => a + b.score * b.weight, 0) / totalWeight)
      : null;

  const reasons: string[] = [];
  if (schedule.level !== "unknown" && schedule.mean !== null) {
    reasons.push(
      `Mean delivery delay ${schedule.mean.toFixed(1)} day(s) across ${schedule.sampleSize} record(s) (medium ${settings.risk_medium_delay_days}, high ${settings.risk_high_delay_days}).`
    );
  }
  if (cost.level !== "unknown" && cost.mean !== null) {
    reasons.push(
      `Mean actual-to-ABC cost ratio ${cost.mean.toFixed(3)} across ${cost.sampleSize} record(s) (medium ${settings.risk_medium_cost_ratio}, high ${settings.risk_high_cost_ratio}).`
    );
  }
  if (variation.level !== "unknown" && variation.mean !== null) {
    reasons.push(
      `Mean variation orders ${variation.mean.toFixed(1)}% of ABC across ${variation.sampleSize} record(s) (medium ${VARIATION_MEDIUM_PCT}%, high ${VARIATION_HIGH_PCT}%).`
    );
  }
  if (overallScore === null) {
    const available = Math.max(schedule.sampleSize, cost.sampleSize, variation.sampleSize);
    reasons.push(
      `Only ${available} usable historical record(s); at least ${minSamples} are required before scoring.`
    );
  }

  return {
    scope: bucket.scope,
    key: normalizeRiskKey(bucket.name),
    name: bucket.name,
    schedule,
    cost,
    variation,
    overall: { score: overallScore, level: riskLevelFromScore(overallScore) },
    sampleSize: bucket.recordIds.size,
    modelVersion: RISK_MODEL_VERSION,
    reasons,
  };
}

function pickName(candidate: string, current: string): string {
  return candidate.trim() ? candidate.trim() : current;
}

/**
 * Build the risk profile for the categories and items that appear in the
 * current plan. Historical records with no matching current category/item are
 * not scored because they cannot change a decision about this plan.
 */
export function buildRiskProfile(input: {
  history: RiskHistory;
  lines: NormalizedLine[];
  settings: ProcurementSettings;
}): RiskProfile {
  const { history, lines, settings } = input;

  const buckets = new Map<string, Bucket>();
  const uacsCategory = new Map<string, string>();
  const uacsItem = new Map<string, string>();

  const addRecord = (fields: RecordFields) => {
    const categoryKey = normalizeRiskKey(fields.category);
    const itemKey = normalizeRiskKey(fields.item);
    if (categoryKey) {
      const key = `category:${categoryKey}`;
      const bucket = buckets.get(key) ?? emptyBucket("category", fields.category as string);
      addToBucket(bucket, fields);
      buckets.set(key, bucket);
    }
    if (itemKey) {
      const key = `item:${itemKey}`;
      const bucket = buckets.get(key) ?? emptyBucket("item", fields.item);
      addToBucket(bucket, fields);
      buckets.set(key, bucket);
    }
    const uacs = (fields.uacsCode ?? "").trim().toLowerCase();
    if (uacs) {
      if (categoryKey) uacsCategory.set(uacs, categoryKey);
      if (itemKey) uacsItem.set(uacs, itemKey);
    }
  };

  history.apps.forEach((record, index) => addRecord(appFields(record, index)));
  history.pmrs.forEach((record, index) => addRecord(pmrFields(record, index)));

  const categoryNames = new Map<string, string>();
  const itemNames = new Map<string, string>();
  for (const line of lines) {
    const categoryKey = normalizeRiskKey(line.category);
    const itemKey = normalizeRiskKey(line.item);
    const uacs = (line.uacsCode ?? "").trim().toLowerCase();
    if (categoryKey && !categoryNames.has(categoryKey)) {
      categoryNames.set(categoryKey, pickName(line.category, categoryKey));
    }
    if (itemKey && !itemNames.has(itemKey)) {
      itemNames.set(itemKey, pickName(line.item, itemKey));
    }
    if (uacs) {
      const catKey = uacsCategory.get(uacs);
      if (catKey && !categoryNames.has(catKey)) {
        categoryNames.set(catKey, buckets.get(`category:${catKey}`)?.name ?? catKey);
      }
      const itKey = uacsItem.get(uacs);
      if (itKey && !itemNames.has(itKey)) {
        itemNames.set(itKey, buckets.get(`item:${itKey}`)?.name ?? itKey);
      }
    }
  }

  const byCategory: RiskScore[] = [];
  for (const [key, name] of categoryNames) {
    const bucket = buckets.get(`category:${key}`);
    if (bucket) byCategory.push(scoreBucket(bucket, settings));
    else byCategory.push(scoreBucket(emptyBucket("category", name), settings));
  }
  const byItem: RiskScore[] = [];
  for (const [key, name] of itemNames) {
    const bucket = buckets.get(`item:${key}`);
    if (bucket) byItem.push(scoreBucket(bucket, settings));
    else byItem.push(scoreBucket(emptyBucket("item", name), settings));
  }

  const sortScores = (scores: RiskScore[]) =>
    scores.sort((a, b) => {
      const aScore = a.overall.score ?? -1;
      const bScore = b.overall.score ?? -1;
      if (bScore !== aScore) return bScore - aScore;
      return a.name.localeCompare(b.name);
    });
  sortScores(byCategory);
  sortScores(byItem);

  const fiscalYears = [
    ...history.apps.map((r) => r.fiscalYear),
    ...history.pmrs.map((r) => r.fiscalYear),
  ].filter((y) => Number.isFinite(y));
  const from = fiscalYears.length > 0 ? Math.min(...fiscalYears) : null;
  const to = fiscalYears.length > 0 ? Math.max(...fiscalYears) : null;

  const limitations: string[] = [];
  if (history.apps.length + history.pmrs.length === 0) {
    limitations.push(
      "No historical APP/PMR records are imported, so every category and item has an unknown risk level."
    );
  } else {
    limitations.push(
      "Risk levels are descriptive statistics over imported history, not a prediction, rating or legal conclusion."
    );
    const missingCost = [...history.apps, ...history.pmrs].filter(
      (r) => r.abcCents === null || r.abcCents <= 0
    ).length;
    if (missingCost > 0) {
      limitations.push(
        `${missingCost} historical record(s) have no usable ABC, so they cannot contribute a cost ratio.`
      );
    }
    const missingDelay = history.pmrs.filter((r) => r.deliveryDelayDays === null).length;
    if (missingDelay > 0) {
      limitations.push(
        `${missingDelay} PMR record(s) have no delivery delay, so schedule risk uses fewer samples.`
      );
    }
    const scored = [...byCategory, ...byItem].filter((s) => s.overall.score !== null).length;
    if (scored === 0) {
      limitations.push(
        `No category or item reached ${settings.risk_min_samples} historical sample(s); every risk level remains unknown.`
      );
    }
  }

  return {
    modelVersion: RISK_MODEL_VERSION,
    trainingWindow: {
      from,
      to,
      records: history.apps.length + history.pmrs.length,
      apps: history.apps.length,
      pmrs: history.pmrs.length,
    },
    byCategory,
    byItem,
    settings: {
      risk_min_samples: settings.risk_min_samples,
      risk_medium_delay_days: settings.risk_medium_delay_days,
      risk_high_delay_days: settings.risk_high_delay_days,
      risk_medium_cost_ratio: settings.risk_medium_cost_ratio,
      risk_high_cost_ratio: settings.risk_high_cost_ratio,
    },
    limitations,
  };
}

/* ------------------------------------------------------------------ */
/* CSV import (deterministic, header-name based)                       */
/* ------------------------------------------------------------------ */

export interface HistoryCsvResult<T> {
  records: T[];
  errors: string[];
  /** Header names that could not be mapped, for the import preview. */
  ignoredHeaders: string[];
}

function headerKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pick(record: Record<string, string>, aliases: string[]): string {
  for (const alias of aliases) {
    const value = record[alias];
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return "";
}

function toCents(value: string): number | null {
  if (!value) return null;
  const cleaned = value.replace(/[₱₽$]/g, "").replace(/\bphp\b/gi, "").replace(/,/g, "").trim();
  if (!cleaned) return null;
  const match = cleaned.match(/^(-?\d+(?:\.\d{1,4})?)/);
  if (!match) return null;
  const rest = cleaned.slice(match[1].length).trim();
  if (rest && /[a-zA-Z]/.test(rest)) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function toInt(value: string): number | null {
  if (!value) return null;
  const n = Number(value.replace(/,/g, "").trim());
  return Number.isFinite(n) ? Math.round(n) : null;
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === "," && !quoted) {
      cells.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

export function parseHistoryCsv(csv: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = splitCsvLine(lines[0]).map((h) => h.trim());
  const keys = headers.map(headerKey);
  const rows = lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const record: Record<string, string> = {};
    keys.forEach((key, i) => {
      record[key] = (cells[i] ?? "").trim();
    });
    return record;
  });
  return { headers, rows };
}

const APP_ALIASES = {
  fiscalYear: ["fiscalyear", "year", "fy"],
  office: ["office", "enduser", "department"],
  category: ["category", "itemcategory", "classification"],
  item: ["item", "description", "itemdescription", "generaldescription", "particulars"],
  uacsCode: ["uacscode", "uacs", "code", "accountcode"],
  abcCents: ["abc", "abccents", "amount", "totalabc", "estimatedbudget"],
  awardedCents: ["awarded", "awardedamount", "awardedcents", "contractamount", "contractprice", "awardamount"],
  supplier: ["supplier", "winningbidder", "contractor"],
  plannedMonth: ["plannedmonth", "month", "schedule"],
  awardDate: ["awarddate", "dateawarded", "contractdate"],
};

const PMR_ALIASES = {
  fiscalYear: ["fiscalyear", "year", "fy"],
  office: ["office", "enduser", "department"],
  category: ["category", "itemcategory", "classification"],
  item: ["item", "description", "itemdescription", "generaldescription", "particulars"],
  uacsCode: ["uacscode", "uacs", "code", "accountcode"],
  abcCents: ["abc", "abccents", "amount", "totalabc", "estimatedbudget"],
  actualCostCents: ["actualcost", "actualcostcents", "actualamount", "paidamount", "actual"],
  deliveryDelayDays: ["deliverydelaydays", "delaydays", "delay", "dayslate"],
  variationOrdersCents: ["variationorderscents", "variationorders", "variation", "voamount", "variationamount"],
  supplier: ["supplier", "contractor", "winningbidder"],
  status: ["status", "completionstatus"],
  completedAt: ["completedat", "completiondate", "datecompleted"],
};

function ignoredHeadersFor(
  headers: string[],
  aliases: Record<string, string[]>
): string[] {
  const recognized = new Set<string>();
  for (const list of Object.values(aliases)) for (const a of list) recognized.add(a);
  return headers.filter((h) => !recognized.has(headerKey(h)));
}

export function parseAppCsv(csv: string): HistoryCsvResult<HistoricalAppRecord> {
  const { headers, rows } = parseHistoryCsv(csv);
  const ignoredHeaders = ignoredHeadersFor(headers, APP_ALIASES);
  const records: HistoricalAppRecord[] = [];
  const errors: string[] = [];
  rows.forEach((row, i) => {
    const item = pick(row, APP_ALIASES.item);
    const office = pick(row, APP_ALIASES.office) || "Unassigned";
    const year = toInt(pick(row, APP_ALIASES.fiscalYear));
    if (!item || year === null) {
      errors.push(`Row ${i + 2}: item and fiscal year are required.`);
      return;
    }
    records.push({
      fiscalYear: year,
      office,
      category: pick(row, APP_ALIASES.category) || null,
      item,
      uacsCode: pick(row, APP_ALIASES.uacsCode) || null,
      abcCents: toCents(pick(row, APP_ALIASES.abcCents)),
      awardedCents: toCents(pick(row, APP_ALIASES.awardedCents)),
      supplier: pick(row, APP_ALIASES.supplier) || null,
      plannedMonth: toInt(pick(row, APP_ALIASES.plannedMonth)),
      awardDate: pick(row, APP_ALIASES.awardDate) || null,
    });
  });
  return { records, errors, ignoredHeaders };
}

export function parsePmrCsv(csv: string): HistoryCsvResult<HistoricalPmrRecord> {
  const { headers, rows } = parseHistoryCsv(csv);
  const ignoredHeaders = ignoredHeadersFor(headers, PMR_ALIASES);
  const records: HistoricalPmrRecord[] = [];
  const errors: string[] = [];
  rows.forEach((row, i) => {
    const item = pick(row, PMR_ALIASES.item);
    const office = pick(row, PMR_ALIASES.office) || "Unassigned";
    const year = toInt(pick(row, PMR_ALIASES.fiscalYear));
    if (!item || year === null) {
      errors.push(`Row ${i + 2}: item and fiscal year are required.`);
      return;
    }
    records.push({
      fiscalYear: year,
      office,
      category: pick(row, PMR_ALIASES.category) || null,
      item,
      uacsCode: pick(row, PMR_ALIASES.uacsCode) || null,
      abcCents: toCents(pick(row, PMR_ALIASES.abcCents)),
      actualCostCents: toCents(pick(row, PMR_ALIASES.actualCostCents)),
      deliveryDelayDays: toInt(pick(row, PMR_ALIASES.deliveryDelayDays)),
      variationOrdersCents: toCents(pick(row, PMR_ALIASES.variationOrdersCents)),
      supplier: pick(row, PMR_ALIASES.supplier) || null,
      status: pick(row, PMR_ALIASES.status) || null,
      completedAt: pick(row, PMR_ALIASES.completedAt) || null,
    });
  });
  return { records, errors, ignoredHeaders };
}

/** High-risk category scores in a stable order, used to raise review flags. */
export function highRiskCategories(profile: RiskProfile, take = 10): RiskScore[] {
  return profile.byCategory.filter((s) => s.overall.level === "high").slice(0, take);
}

/** Empty profile for legacy runs saved before Phase 2. */
export function emptyRiskProfile(settings: ProcurementSettings): RiskProfile {
  return {
    modelVersion: RISK_MODEL_VERSION,
    trainingWindow: { from: null, to: null, records: 0, apps: 0, pmrs: 0 },
    byCategory: [],
    byItem: [],
    settings: {
      risk_min_samples: settings.risk_min_samples,
      risk_medium_delay_days: settings.risk_medium_delay_days,
      risk_high_delay_days: settings.risk_high_delay_days,
      risk_medium_cost_ratio: settings.risk_medium_cost_ratio,
      risk_high_cost_ratio: settings.risk_high_cost_ratio,
    },
    limitations: ["This run was saved before historical risk scoring was available."],
  };
}
