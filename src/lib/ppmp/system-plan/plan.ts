/**
 * Pure planning logic for the system-data PPMP builder.
 *
 * Everything here is deterministic and side-effect free so the quantity rules
 * can be unit-tested without a database. Inputs are already-scoped signal rows
 * (issuance lines, requests, inventory, deliveries, assets); the output is the
 * suggested annual/quarterly purchase plan with the arithmetic behind it.
 */

import {
  consumptionKey,
  recentFiscalYears,
} from "@/lib/ppmp/analytics/consumption";
import type {
  PlanAssetClass,
  PlanAssetRow,
  PlanBuildResult,
  PlanConfidence,
  PlanEvidence,
  PlanSignals,
  PlanSourceRef,
  PlanStatus,
  PlanYearUsage,
  SystemPlanItem,
  SystemPlanOptions,
} from "./types";

/** Recency weights for the last three years (newest first). */
const RECENCY_WEIGHTS = [3, 2, 1];
/** Fallback quarterly distribution when a item has no dated history. */
const DEFAULT_QUARTER_SHARE = [0.3, 0.25, 0.25, 0.2];
const SAFETY_DAYS = 15;
const MAX_ITEMS = 500;
/** Under RA 12009-style thresholds, this is only a starting suggestion. */
export const SVP_CEILING_CENTS = 1_000_000_00;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function money(value: number | null): string {
  if (value === null) return "—";
  return `₱${(value / 100).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function qty(value: number, unit: string | null): string {
  return `${value.toLocaleString("en-PH", { maximumFractionDigits: 2 })} ${
    unit ?? "unit(s)"
  }`;
}

function isoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function fiscalYearOf(value: string | null | undefined): number | null {
  const iso = isoDate(value);
  return iso ? new Date(iso).getUTCFullYear() : null;
}

export function quarterOf(value: string | null | undefined): 1 | 2 | 3 | 4 | null {
  const iso = isoDate(value);
  if (!iso) return null;
  return ((Math.floor(new Date(iso).getUTCMonth() / 3) + 1) as 1 | 2 | 3 | 4);
}

/**
 * Items are joined on normalized description + unit, exactly like the
 * consumption reader, so a quantity is never matched by fuzzy guessing.
 */
export function planKey(description: string | null, unit: string | null): string {
  return consumptionKey(description, unit);
}

/** PPMP class from the delivery/master-data labels the app already stores. */
export function classifyAssetClass(
  assetType: string | null | undefined,
  deliveryKind: string | null | undefined,
  category?: string | null
): PlanAssetClass {
  const type = `${assetType ?? ""} ${category ?? ""}`.toLowerCase();
  if (/semi[\s-]*expendable/.test(type)) return "semi_expendable";
  if (/ppe|property,?\s*plant|plant\s+and\s+equipment/.test(type)) return "ppe";
  if ((deliveryKind ?? "").trim().toLowerCase() === "asset") return "ppe";
  return "supply";
}

/** Split a total into `weights.length` parts whose sum is exactly `total`. */
export function splitByWeights(
  total: number,
  weights: number[],
  roundToInteger: boolean
): number[] {
  const n = weights.length;
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0);
  const safeTotal = Math.max(0, total);
  if (n === 0) return [];
  if (sum <= 0 || safeTotal <= 0) return new Array(n).fill(0);

  if (roundToInteger) {
    const units = Math.round(safeTotal);
    const raw = weights.map((w) => (units * Math.max(0, w)) / sum);
    const base = raw.map((v) => Math.floor(v));
    let remaining = units - base.reduce((a, b) => a + b, 0);
    const order = raw
      .map((v, i) => ({ i, frac: v - Math.floor(v) }))
      .sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (const { i } of order) {
      if (remaining <= 0) break;
      base[i] += 1;
      remaining -= 1;
    }
    return base;
  }

  const parts = weights.map((w) =>
    round2((safeTotal * Math.max(0, w)) / sum)
  );
  const drift = round2(safeTotal - parts.reduce((a, b) => a + b, 0));
  parts[parts.length - 1] = round2(parts[parts.length - 1] + drift);
  return parts;
}

/**
 * Seasonality for the quarterly split.
 *
 * History is only evidence of a seasonal item when it spans more than one
 * fiscal year and more than one quarter. A fresh rollout, a backfilled import,
 * or a system that only started recording this quarter otherwise puts the whole
 * PPMP into the quarter the data happened to be entered.
 *
 * When the pattern is thin (several quarters but a single year) the observed
 * mix is blended 50/50 with the year-round default, so the small signal is not
 * thrown away but does not dominate the schedule either.
 */
export function seasonalWeights(
  quarterQty: readonly number[] | null | undefined,
  yearsWithData = 2
): number[] {
  if (!quarterQty || quarterQty.length !== 4) return [...DEFAULT_QUARTER_SHARE];
  const active = quarterQty.filter((q) => q > 0).length;
  if (active < 2) return [...DEFAULT_QUARTER_SHARE];
  if (yearsWithData < 2) {
    return quarterQty.map((q, i) => q + DEFAULT_QUARTER_SHARE[i]);
  }
  return [...quarterQty];
}

/** True for units that are normally counted in whole pieces. */
export function isCountUnit(unit: string | null): boolean {
  const u = (unit ?? "").trim().toLowerCase();
  if (!u) return true;
  return !/^(kg|kgs?|kilo(gram)?s?|g|grams?|l|li?t(er|re)s?|ml|m|meters?|metres?|ft|feet|gal(lon)?s?|cu\.?m|m3)$/.test(
    u
  );
}

function roundQty(value: number, unit: string | null): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return isCountUnit(unit) ? Math.ceil(value) : round2(value);
}

/**
 * Least-squares projection of the next fiscal year's quantity from an item's
 * own issuance history. The years arrive oldest → newest, so the next period
 * is the point right after the last index. Returns null when there is not
 * enough spread to estimate a trend (fewer than two years or a flat x axis).
 */
export function trendProjection(usageYears: PlanYearUsage[]): number | null {
  const points = usageYears.map((year, index) => ({ x: index, y: year.quantity }));
  const n = points.length;
  if (n < 2) return null;
  const sumX = points.reduce((a, p) => a + p.x, 0);
  const sumY = points.reduce((a, p) => a + p.y, 0);
  const sumXY = points.reduce((a, p) => a + p.x * p.y, 0);
  const sumXX = points.reduce((a, p) => a + p.x * p.x, 0);
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const projected = intercept + slope * n;
  return Number.isFinite(projected) ? Math.max(0, round2(projected)) : null;
}

function statusOf(args: {
  class: PlanAssetClass;
  usableYears: number;
  base: number;
  onHand: number;
  average: number;
  firstYearQty: number;
  lastYearQty: number;
  replacement: number;
  backlog: number;
}): { status: PlanStatus; note: string } {
  const {
    class: assetClass,
    usableYears,
    base,
    onHand,
    average,
    firstYearQty,
    lastYearQty,
    replacement,
    backlog,
  } = args;
  if (assetClass === "ppe" && replacement > 0) {
    return {
      status: "replacement",
      note: `${replacement} unserviceable/repair-heavy asset(s) drive this line — replacement, not usage averaging.`,
    };
  }
  if (onHand > 0 && average > 0 && onHand > average * 1.5 && base === 0) {
    return {
      status: "overstocked",
      note: `On-hand (${qty(onHand, null)}) already exceeds 1.5× the annual usage (${qty(average, null)}). Defer purchase.`,
    };
  }
  if (usableYears === 0) {
    return {
      status: "new",
      note:
        backlog > 0
          ? "No issuance history yet; the quantity is the approved-but-unissued request backlog."
          : "No usage history and no backlog — enter a quantity manually after confirming with the end-user.",
    };
  }
  if (usableYears >= 2 && firstYearQty > 0 && lastYearQty < firstYearQty * 0.7) {
    return {
      status: "declining",
      note: `Usage fell from ${qty(firstYearQty, null)} to ${qty(lastYearQty, null)} across the window; the base case follows the recent years.`,
    };
  }
  if (usableYears >= 2 && firstYearQty > 0 && lastYearQty > firstYearQty * 1.5) {
    return {
      status: "spiking",
      note: `Usage rose from ${qty(firstYearQty, null)} to ${qty(lastYearQty, null)}; confirm the increase before committing.`,
    };
  }
  if (usableYears < 2) {
    return {
      status: "ok",
      note: "Only one usable fiscal year of history — treat this as a starting point.",
    };
  }
  return { status: "ok", note: "Based on actual issuance over the inspected fiscal years." };
}

function confidenceOf(usableYears: number): PlanConfidence {
  if (usableYears >= 3) return "high";
  if (usableYears === 2) return "medium";
  if (usableYears === 1) return "low";
  return "none";
}

export function recommendedMode(totalCents: number | null): string {
  if (totalCents === null || totalCents <= 0) return "To be determined";
  return totalCents <= SVP_CEILING_CENTS
    ? "Small Value Procurement"
    : "Competitive Bidding";
}

/**
 * Kraljic-aware procurement mode. Strategic and bottleneck categories are
 * competed; routine categories stay small-value; leverage follows the amount.
 * This keeps the buyer's strategy tied to the risk/spend quadrant instead of
 * the amount alone.
 */
export function recommendedModeFor(
  totalCents: number | null,
  quadrant?: SystemPlanItem["kraljicQuadrant"]
): string {
  if (totalCents === null || totalCents <= 0) return "To be determined";
  if (quadrant === "Strategic" || quadrant === "Bottleneck") {
    return "Competitive Bidding";
  }
  if (quadrant === "Routine") return "Small Value Procurement";
  return totalCents <= SVP_CEILING_CENTS
    ? "Small Value Procurement"
    : "Competitive Bidding";
}

/**
 * Build the suggested plan from scoped system signals.
 */
export function buildSystemPlan(
  signals: PlanSignals,
  options: SystemPlanOptions,
  now: Date = new Date()
): PlanBuildResult {
  const years = recentFiscalYears(options.historyYears, now);
  const growth = 1 + (Number.isFinite(options.growthPct) ? options.growthPct : 0) / 100;
  const priceFactor = 1 + (Number.isFinite(options.pricePct) ? options.pricePct : 0) / 100;
  const yearIndex = new Map(years.map((y, i) => [y, i]));

  type UsageEntry = {
    description: string;
    unit: string | null;
    assetClass?: PlanAssetClass;
    yearQty: Map<number, number>;
    yearDocs: Map<number, Set<string>>;
    quarterQty: number[];
    lastDate: string | null;
    lastUnitCostCents: number | null;
    totalLines: number;
    unlinked: number;
    sources: PlanSourceRef[];
  };

  const usageByKey = new Map<string, UsageEntry>();
  let matchedLines = 0;
  let unmatchedLines = 0;
  let unlinkedLines = 0;

  for (const line of signals.issuanceLines) {
    const description = String(line.description ?? "").trim();
    const key = planKey(description, line.unit);
    if (!description || key === "|" || line.quantity <= 0) {
      unmatchedLines += 1;
      continue;
    }
    const year = fiscalYearOf(line.date);
    if (year === null || !yearIndex.has(year)) {
      unmatchedLines += 1;
      continue;
    }
    matchedLines += 1;
    if (line.unlinked) unlinkedLines += 1;

    const entry = usageByKey.get(key) ?? {
      description,
      unit: line.unit ?? null,
      yearQty: new Map<number, number>(),
      yearDocs: new Map<number, Set<string>>(),
      quarterQty: [0, 0, 0, 0],
      lastDate: null,
      lastUnitCostCents: null,
      totalLines: 0,
      unlinked: 0,
      sources: [],
    };
    entry.yearQty.set(year, (entry.yearQty.get(year) ?? 0) + line.quantity);
    if (line.assetClass && line.assetClass !== "supply") {
      entry.assetClass = line.assetClass;
    }
    const docRef = line.docLabel || `record ${line.id.slice(0, 8)}`;
    const docs = entry.yearDocs.get(year) ?? new Set<string>();
    docs.add(docRef);
    entry.yearDocs.set(year, docs);
    const q = line.approxDate ? null : quarterOf(line.date);
    if (q) entry.quarterQty[q - 1] += line.quantity;
    if (line.date && (!entry.lastDate || line.date > entry.lastDate)) {
      entry.lastDate = line.date;
    }
    if (line.unitCostCents !== null && line.unitCostCents > 0) {
      entry.lastUnitCostCents = line.unitCostCents;
    }
    entry.totalLines += 1;
    if (line.unlinked) entry.unlinked += 1;
    if (entry.sources.length < 5) {
      entry.sources.push({
        kind: "issuance",
        id: line.id,
        label: docRef,
        date: line.date,
        quantity: line.quantity,
      });
    }
    usageByKey.set(key, entry);
  }

  // Requests already satisfied by an issuance must not be counted twice.
  const issuedRequestIds = new Set(
    signals.issuanceLines
      .map((l) => l.requestId)
      .filter((id): id is string => Boolean(id))
  );
  const backlogByKey = new Map<
    string,
    { quantity: number; description: string; unit: string | null; sources: PlanSourceRef[] }
  >();
  let requestsConsidered = 0;
  for (const req of signals.requestLines) {
    if ((req.status ?? "").toLowerCase() !== "approved") continue;
    if (issuedRequestIds.has(req.id)) continue;
    const description = String(req.description ?? "").trim();
    const key = planKey(description, req.unit);
    if (!description || key === "|" || req.quantity <= 0) continue;
    requestsConsidered += 1;
    const entry = backlogByKey.get(key) ?? {
      quantity: 0,
      description,
      unit: req.unit ?? null,
      sources: [],
    };
    entry.quantity += req.quantity;
    if (entry.sources.length < 3) {
      entry.sources.push({
        kind: "request",
        id: req.id,
        label: `Request ${req.id.slice(0, 8)}`,
        date: req.date,
        quantity: req.quantity,
      });
    }
    backlogByKey.set(key, entry);
  }

  type InventoryEntry = {
    onHand: number;
    unitCostCents: number | null;
    category: string | null;
    accountCode: string | null;
    deliveryKind: string | null;
    assetType: string | null;
    unit: string | null;
    description: string;
    id: string;
  };
  const inventoryByKey = new Map<string, InventoryEntry>();
  for (const row of signals.inventory) {
    const description = String(row.itemName ?? "").trim();
    const key = planKey(description, row.unit);
    if (!description || key === "|") continue;
    const entry = inventoryByKey.get(key) ?? {
      onHand: 0,
      unitCostCents: null,
      category: row.category ?? null,
      accountCode: row.accountCode ?? null,
      deliveryKind: row.deliveryKind ?? null,
      assetType: row.assetType ?? null,
      unit: row.unit ?? null,
      description,
      id: row.id,
    };
    entry.onHand += Math.max(0, row.quantity);
    if (entry.unitCostCents === null && row.unitCostCents !== null && row.unitCostCents > 0) {
      entry.unitCostCents = row.unitCostCents;
    }
    inventoryByKey.set(key, entry);
  }

  type DeliveryEntry = {
    unitCostCents: number | null;
    lastDate: string | null;
    suppliers: Set<string>;
    lines: number;
    assetType: string | null;
    deliveryKind: string | null;
    category: string | null;
    description: string;
    unit: string | null;
    lastId: string;
  };
  const deliveryByKey = new Map<string, DeliveryEntry>();
  for (const row of signals.deliveryLines) {
    const description = String(row.itemName ?? "").trim();
    const key = planKey(description, row.unit);
    if (!description || key === "|") continue;
    const entry = deliveryByKey.get(key) ?? {
      unitCostCents: null,
      lastDate: null,
      suppliers: new Set<string>(),
      lines: 0,
      assetType: row.assetType ?? null,
      deliveryKind: row.deliveryKind ?? null,
      category: row.category ?? null,
      description,
      unit: row.unit ?? null,
      lastId: row.id,
    };
    entry.lines += 1;
    if (row.supplier && row.supplier.trim()) entry.suppliers.add(row.supplier.trim());
    if (
      row.unitCostCents !== null &&
      row.unitCostCents > 0 &&
      (entry.lastDate === null || (row.date !== null && row.date >= entry.lastDate))
    ) {
      entry.unitCostCents = row.unitCostCents;
      entry.lastDate = row.date;
      entry.lastId = row.id;
    }
    deliveryByKey.set(key, entry);
  }

  const assetsByKey = new Map<
    string,
    { description: string; unit: string | null; rows: PlanAssetRow[] }
  >();
  for (const asset of signals.assets) {
    const description = String(asset.description ?? "").trim();
    const key = planKey(description, asset.unit);
    if (!description || key === "|") continue;
    const entry = assetsByKey.get(key) ?? {
      description,
      unit: asset.unit ?? null,
      rows: [],
    };
    entry.rows.push(asset);
    assetsByKey.set(key, entry);
  }

  const isUnserviceable = (asset: PlanAssetRow): boolean =>
    /unservice|condemn|damaged|poor|beyond repair/i.test(
      `${asset.condition ?? ""} ${asset.status ?? ""}`
    );
  const isRepairHeavy = (asset: PlanAssetRow): boolean => asset.repairCount >= 3;

  const keys = new Set<string>([
    ...usageByKey.keys(),
    ...backlogByKey.keys(),
    ...inventoryByKey.keys(),
    ...deliveryByKey.keys(),
    ...assetsByKey.keys(),
  ]);

  const items: SystemPlanItem[] = [];
  let withoutHistory = 0;
  let priceFallbacks = 0;

  for (const key of keys) {
    const usage = usageByKey.get(key);
    const backlog = backlogByKey.get(key);
    const inventory = inventoryByKey.get(key);
    const delivery = deliveryByKey.get(key);
    const assetGroup = assetsByKey.get(key);

    const description =
      usage?.description ??
      backlog?.description ??
      inventory?.description ??
      delivery?.description ??
      assetGroup?.description ??
      "";
    const unit = usage?.unit ?? inventory?.unit ?? delivery?.unit ?? assetGroup?.unit ?? null;
    if (!description) continue;

    // Asset-registry rows are a reliable fallback when an item has no stock or
    // delivery metadata. Usage lines that come from an assigned/issued asset
    // carry the linked record's class, so those items stay in the asset view
    // even when their description does not match the registry exactly.
    const hintedClass = classifyAssetClass(
      inventory?.assetType ?? delivery?.assetType ?? null,
      inventory?.deliveryKind ?? delivery?.deliveryKind ?? null,
      inventory?.category ?? delivery?.category ?? assetGroup?.rows[0]?.category ?? null
    );
    const assetClass: PlanAssetClass =
      hintedClass !== "supply"
        ? hintedClass
        : usage?.assetClass ??
          assetGroup?.rows[0]?.assetClass ??
          (assetGroup ? "ppe" : "supply");

    const usageYears: PlanYearUsage[] = years.map((year) => ({
      year,
      quantity: round2(usage?.yearQty.get(year) ?? 0),
      documents: usage?.yearDocs.get(year)?.size ?? 0,
    }));
    const totalUsage = round2(usageYears.reduce((a, b) => a + b.quantity, 0));
    const usable = usageYears.filter((y) => y.quantity > 0);
    const usableYears = usable.length;
    const averageAnnual = round2(totalUsage / Math.max(1, years.length));
    const lowAnnual = usableYears > 0 ? round2(Math.min(...usable.map((y) => y.quantity))) : 0;
    const highAnnual = usableYears > 0 ? round2(Math.max(...usable.map((y) => y.quantity))) : 0;

    // Recency-weighted mean using the newest years first.
    let weightedSum = 0;
    let weightTotal = 0;
    for (let i = 0; i < years.length; i++) {
      const weight = RECENCY_WEIGHTS[i] ?? 1;
      weightedSum += (usage?.yearQty.get(years[years.length - 1 - i]) ?? 0) * weight;
      weightTotal += weight;
    }
    const weightedAnnual = weightTotal > 0 ? weightedSum / weightTotal : 0;

    // Trend mode follows the item's own issuance trajectory instead of a flat
    // growth assumption. The projection replaces the weighted mean as the
    // annual demand base; recent-year low/high still bound the suggestion.
    const trendAnnual = options.deriveFromTrend ? trendProjection(usageYears) : null;
    const annualBase = trendAnnual ?? weightedAnnual;
    const growthFactor = options.deriveFromTrend ? 1 : growth;

    const onHand = inventory?.onHand ?? 0;
    const backlogQty = backlog?.quantity ?? 0;
    const unserviceable = assetGroup ? assetGroup.rows.filter(isUnserviceable).length : 0;
    const repairHeavy = assetGroup
      ? assetGroup.rows.filter((a) => !isUnserviceable(a) && isRepairHeavy(a)).length
      : 0;
    const replacement = unserviceable + repairHeavy;

    const safetyStock = assetClass === "ppe" ? 0 : averageAnnual * (SAFETY_DAYS / 365);
    const usableOnHand = Math.max(0, onHand - safetyStock);

    let base: number;
    let low: number;
    let high: number;

    if (assetClass === "ppe" && totalUsage === 0 && replacement > 0) {
      // Pure replacement line: the asset has never been issued and no stock is
      // involved, so the flagged assets themselves are the demand.
      base = options.deriveFromTrend ? replacement : replacement * growth;
      low = unserviceable;
      high = options.deriveFromTrend
        ? replacement
        : replacement +
          (replacement > 0 ? Math.max(1, Math.ceil((replacement * growth) / 10)) : 0);
    } else {
      // Asset lines follow the same assignment/issuance demand as consumables,
      // with flagged replacement demand as a floor. This keeps every assigned
      // or issued asset in the plan instead of hiding all but the ones already
      // marked unserviceable/repair-heavy.
      base = Math.max(0, annualBase * growthFactor + backlogQty - usableOnHand);
      low = Math.max(0, lowAnnual * growthFactor + backlogQty - usableOnHand);
      high = Math.max(0, highAnnual * growthFactor + backlogQty - usableOnHand);
      if (assetClass !== "supply") {
        base = Math.max(base, replacement);
        low = Math.max(low, unserviceable);
        high = Math.max(high, base);
      }
      if (base > 0 && low > base) low = base;
      if (base > 0 && high < base) high = base;
    }

    const qtyLow = roundQty(low, unit);
    const qtyBase = roundQty(base, unit);
    const qtyHigh = roundQty(high, unit);

    // Items with no demand signal at all are noise, not a plan line.
    if (qtyBase <= 0 && qtyLow <= 0 && qtyHigh <= 0 && totalUsage <= 0 && replacement <= 0) {
      continue;
    }

    const quarterWeights = seasonalWeights(usage?.quarterQty, usage?.yearQty.size ?? 0);
    const quarters = splitByWeights(qtyBase, quarterWeights, isCountUnit(unit));

    const rawUnitCost =
      usage?.lastUnitCostCents ??
      delivery?.unitCostCents ??
      inventory?.unitCostCents ??
      null;
    const costYear =
      fiscalYearOf(usage?.lastDate ?? delivery?.lastDate ?? null) ?? years[years.length - 1];
    const gapYears = Math.max(0, options.targetYear - costYear);
    const unitCostCents =
      rawUnitCost === null
        ? null
        : Math.round(rawUnitCost * Math.pow(priceFactor, gapYears));
    if (rawUnitCost === null) priceFallbacks += 1;
    const totalCents =
      unitCostCents === null ? null : Math.round(qtyBase * unitCostCents);

    const state = statusOf({
      class: assetClass,
      usableYears,
      base: qtyBase,
      onHand,
      average: averageAnnual,
      firstYearQty: usageYears.find((y) => y.quantity > 0)?.quantity ?? 0,
      lastYearQty: [...usageYears].reverse().find((y) => y.quantity > 0)?.quantity ?? 0,
      replacement,
      backlog: backlogQty,
    });

    const confidence = confidenceOf(usableYears);

    const evidence: PlanEvidence[] = [
      ...usageYears.map((y) => ({
        label: `FY ${y.year}`,
        value: `${y.quantity.toLocaleString("en-PH")} ${unit ?? "unit(s)"} issued across ${y.documents} document${y.documents === 1 ? "" : "s"}`,
      })),
      {
        label: "Weighted annual usage",
        value: `${round2(weightedAnnual).toLocaleString("en-PH")} ${unit ?? "unit(s)"}`,
      },
      ...(trendAnnual !== null
        ? [
            {
              label: "Trend projection (next FY)",
              value: `${trendAnnual.toLocaleString("en-PH")} ${unit ?? "unit(s)"}`,
            },
          ]
        : []),
      { label: "Stock on hand", value: qty(onHand, unit) },
      { label: "Approved backlog", value: qty(backlogQty, unit) },
      ...(assetClass === "ppe" || assetClass === "semi_expendable"
        ? [
            {
              label: "Replacement demand",
              value: `${replacement} flagged asset(s) · ${unserviceable} unserviceable · ${repairHeavy} repair-heavy`,
            },
          ]
        : []),
      {
        label: "Suggestion",
        value: `${qty(qtyLow, unit)} – ${qty(qtyBase, unit)} – ${qty(qtyHigh, unit)} (low · base · high)`,
      },
      {
        label: "Quarterly split",
        value: quarters.map((q, i) => `Q${i + 1}: ${q.toLocaleString("en-PH")}`).join(" · "),
      },
      {
        label: "Unit cost",
        value:
          unitCostCents === null
            ? "No recorded cost — enter a price before finalizing."
            : `${money(unitCostCents)}${gapYears > 0 ? ` (inflated ${options.pricePct}%/yr over ${gapYears} year(s))` : ""}`,
      },
      { label: "Confidence", value: `${confidence} — ${usableYears} usable fiscal year(s)` },
    ];

    const sources: PlanSourceRef[] = [
      ...(usage?.sources ?? []),
      ...(backlog?.sources ?? []),
    ];
    if (inventory) {
      sources.push({
        kind: "inventory",
        id: inventory.id,
        label: `Inventory row · on hand ${inventory.onHand}`,
        date: null,
        quantity: inventory.onHand,
      });
    }
    if (delivery) {
      sources.push({
        kind: "delivery",
        id: delivery.lastId,
        label: `Purchase · ${delivery.suppliers.size} supplier(s)`,
        date: delivery.lastDate,
        quantity: null,
      });
    }
    if (assetGroup && replacement > 0) {
      sources.push({
        kind: "asset",
        id: assetGroup.rows[0]?.id ?? key,
        label: `${replacement} asset(s) flagged for replacement`,
        date: null,
        quantity: replacement,
      });
    }

    items.push({
      itemKey: key,
      description,
      unit,
      assetClass,
      category: inventory?.category ?? delivery?.category ?? null,
      accountCode: inventory?.accountCode ?? null,
      usage: usageYears,
      totalUsage,
      averageAnnual,
      lowAnnual,
      highAnnual,
      onHand,
      backlog: backlogQty,
      replacement,
      qtyLow,
      qtyBase,
      qtyHigh,
      quarters,
      unitCostCents,
      totalCents,
      confidence,
      status: state.status,
      note: state.note,
      recommendedMode: recommendedMode(totalCents),
      evidence,
      sources: sources.slice(0, 8),
    });

    if (usableYears === 0) withoutHistory += 1;
  }

  // Overstocked lines carry a zero suggestion on purpose: they are the most
  // useful "do not buy this year" signal, so they stay in the plan table but
  // are dropped from the exported template (see `planToDraftRows`).
  const relevant = items.filter(
    (i) =>
      i.qtyBase > 0 ||
      i.qtyLow > 0 ||
      i.qtyHigh > 0 ||
      i.status === "overstocked"
  );
  const sorted = relevant.sort(
    (a, b) =>
      (b.totalCents ?? 0) - (a.totalCents ?? 0) ||
      b.qtyBase - a.qtyBase ||
      a.description.localeCompare(b.description)
  );

  const limitations: string[] = [];
  if (withoutHistory > 0) {
    limitations.push(
      `${withoutHistory} item(s) have no usable issuance history; they are driven by backlog, replacement flags or master data only.`
    );
  }
  if (unlinkedLines > 0) {
    limitations.push(
      `${unlinkedLines} issuance line(s) have no inventory/asset link. They still count as demand but cannot be traced to a stock row.`
    );
  }
  if (priceFallbacks > 0) {
    limitations.push(
      `${priceFallbacks} item(s) have no recorded unit cost. Their budget is left blank until a price is entered.`
    );
  }
  limitations.push(
    "Quarterly shares follow each item's own issuance dates; items without dated history use a 30/25/25/20 profile."
  );
  limitations.push(
    "Recommended procurement mode is a starting suggestion only — confirm it with the BAC before finalizing."
  );
  if (sorted.length > MAX_ITEMS) {
    limitations.push(
      `Showing the ${MAX_ITEMS} highest-value lines of ${sorted.length}; narrow the category/office filter to see the rest.`
    );
  }

  const dataQuality = {
    issuanceLines: signals.issuanceLines.length,
    matchedLines,
    unmatchedLines,
    unlinkedLines,
    requestsConsidered,
    inventoryRows: signals.inventory.length,
    deliveryRows: signals.deliveryLines.length,
    assetRows: signals.assets.length,
  };

  return {
    items: sorted.slice(0, MAX_ITEMS),
    years,
    dataQuality,
    limitations,
  };
}
