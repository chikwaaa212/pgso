import "server-only";

import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import type { HistoricalAppRecord, HistoricalPmrRecord, RiskHistory } from "./types";

const MAX_HISTORY_ROWS = 20_000;

interface AppRow {
  fiscal_year: number;
  office: string;
  category: string | null;
  item: string;
  uacs_code: string | null;
  abc_cents: number | null;
  awarded_cents: number | null;
  supplier: string | null;
  planned_month: number | null;
  award_date: Date | null;
}

interface PmrRow {
  fiscal_year: number;
  office: string;
  category: string | null;
  item: string;
  uacs_code: string | null;
  abc_cents: number | null;
  actual_cost_cents: number | null;
  delivery_delay_days: number | null;
  variation_orders_cents: number | null;
  supplier: string | null;
  status: string | null;
  completed_at: Date | null;
}

/** Load imported APP/PMR history. Missing tables return an empty history. */
export async function loadRiskHistory(): Promise<RiskHistory> {
  const [apps, pmrs] = await Promise.all([
    prisma
      .$queryRaw<AppRow[]>`
        SELECT fiscal_year, office, category, item, uacs_code, abc_cents, awarded_cents,
               supplier, planned_month, award_date
        FROM ppmp_historical_apps
        ORDER BY fiscal_year DESC, office ASC, item ASC
        LIMIT ${MAX_HISTORY_ROWS}`.catch(() => []),
    prisma
      .$queryRaw<PmrRow[]>`
        SELECT fiscal_year, office, category, item, uacs_code, abc_cents, actual_cost_cents,
               delivery_delay_days, variation_orders_cents, supplier, status, completed_at
        FROM ppmp_historical_pmrs
        ORDER BY fiscal_year DESC, office ASC, item ASC
        LIMIT ${MAX_HISTORY_ROWS}`.catch(() => []),
  ]);
  return {
    apps: apps.map((r) => ({
      fiscalYear: Number(r.fiscal_year),
      office: r.office,
      category: r.category,
      item: r.item,
      uacsCode: r.uacs_code,
      abcCents: r.abc_cents === null ? null : Number(r.abc_cents),
      awardedCents: r.awarded_cents === null ? null : Number(r.awarded_cents),
      supplier: r.supplier,
      plannedMonth: r.planned_month === null ? null : Number(r.planned_month),
      awardDate: r.award_date ? r.award_date.toISOString().slice(0, 10) : null,
    })),
    pmrs: pmrs.map((r) => ({
      fiscalYear: Number(r.fiscal_year),
      office: r.office,
      category: r.category,
      item: r.item,
      uacsCode: r.uacs_code,
      abcCents: r.abc_cents === null ? null : Number(r.abc_cents),
      actualCostCents: r.actual_cost_cents === null ? null : Number(r.actual_cost_cents),
      deliveryDelayDays: r.delivery_delay_days === null ? null : Number(r.delivery_delay_days),
      variationOrdersCents:
        r.variation_orders_cents === null ? null : Number(r.variation_orders_cents),
      supplier: r.supplier,
      status: r.status,
      completedAt: r.completed_at ? r.completed_at.toISOString().slice(0, 10) : null,
    })),
  };
}

export interface ImportHistoryResult {
  saved: number;
  skipped: number;
}

function finiteInt(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && Number.isFinite(value) ? Math.round(value) : null;
}

function shortDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

async function insertApps(records: HistoricalAppRecord[], userId: string): Promise<number> {
  const chunk = 200;
  let saved = 0;
  for (let i = 0; i < records.length; i += chunk) {
    const slice = records.slice(i, i + chunk);
    const values: unknown[] = [];
    const tuples: string[] = [];
    for (const r of slice) {
      const base = values.length;
      tuples.push(
        `($${base + 1}::uuid, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}::date, $${base + 12}::uuid, now())`
      );
      values.push(
        randomUUID(),
        r.fiscalYear,
        r.office.slice(0, 200),
        r.category?.slice(0, 200) ?? null,
        r.item,
        r.uacsCode?.slice(0, 120) ?? null,
        finiteInt(r.abcCents),
        finiteInt(r.awardedCents),
        r.supplier?.slice(0, 240) ?? null,
        finiteInt(r.plannedMonth),
        shortDate(r.awardDate),
        userId
      );
    }
    await prisma.$executeRawUnsafe(
      `INSERT INTO ppmp_historical_apps
        (id, fiscal_year, office, category, item, uacs_code, abc_cents, awarded_cents,
         supplier, planned_month, award_date, created_by, created_at)
       VALUES ${tuples.join(",")}`,
      ...values
    );
    saved += slice.length;
  }
  return saved;
}

async function insertPmrs(records: HistoricalPmrRecord[], userId: string): Promise<number> {
  const chunk = 200;
  let saved = 0;
  for (let i = 0; i < records.length; i += chunk) {
    const slice = records.slice(i, i + chunk);
    const values: unknown[] = [];
    const tuples: string[] = [];
    for (const r of slice) {
      const base = values.length;
      tuples.push(
        `($${base + 1}::uuid, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}::date, $${base + 14}::uuid, now())`
      );
      values.push(
        randomUUID(),
        r.fiscalYear,
        r.office.slice(0, 200),
        r.category?.slice(0, 200) ?? null,
        r.item,
        r.uacsCode?.slice(0, 120) ?? null,
        finiteInt(r.abcCents),
        finiteInt(r.actualCostCents),
        finiteInt(r.deliveryDelayDays),
        finiteInt(r.variationOrdersCents),
        r.supplier?.slice(0, 240) ?? null,
        r.status?.slice(0, 40) ?? null,
        shortDate(r.completedAt),
        userId
      );
    }
    await prisma.$executeRawUnsafe(
      `INSERT INTO ppmp_historical_pmrs
        (id, fiscal_year, office, category, item, uacs_code, abc_cents, actual_cost_cents,
         delivery_delay_days, variation_orders_cents, supplier, status, completed_at,
         created_by, created_at)
       VALUES ${tuples.join(",")}`,
      ...values
    );
    saved += slice.length;
  }
  return saved;
}

export async function importRiskHistory(
  kind: "app" | "pmr",
  records: HistoricalAppRecord[] | HistoricalPmrRecord[],
  userId: string
): Promise<ImportHistoryResult> {
  if (kind === "app") {
    return { saved: await insertApps(records as HistoricalAppRecord[], userId), skipped: 0 };
  }
  return { saved: await insertPmrs(records as HistoricalPmrRecord[], userId), skipped: 0 };
}

/** Delete imported history. `kind` null clears both tables. */
export async function clearRiskHistory(kind: "app" | "pmr" | null): Promise<void> {
  if (kind !== "pmr") await prisma.$executeRaw`DELETE FROM ppmp_historical_apps`;
  if (kind !== "app") await prisma.$executeRaw`DELETE FROM ppmp_historical_pmrs`;
}

export interface HistorySummary {
  apps: number;
  pmrs: number;
  fiscalYears: number[];
  offices: string[];
}

export async function getHistorySummary(): Promise<HistorySummary> {
  const rows = await prisma
    .$queryRaw<
      Array<{ kind: string; count: number; fiscal_years: number[] | null; offices: string[] | null }>
    >`
      SELECT 'app' AS kind, count(*)::int AS count,
             array_agg(DISTINCT fiscal_year) AS fiscal_years,
             array_agg(DISTINCT office) AS offices
      FROM ppmp_historical_apps
      UNION ALL
      SELECT 'pmr' AS kind, count(*)::int AS count,
             array_agg(DISTINCT fiscal_year) AS fiscal_years,
             array_agg(DISTINCT office) AS offices
      FROM ppmp_historical_pmrs`.catch(() => []);
  const apps = rows.find((r) => r.kind === "app");
  const pmrs = rows.find((r) => r.kind === "pmr");
  const fiscalYears = [...new Set([...(apps?.fiscal_years ?? []), ...(pmrs?.fiscal_years ?? [])])]
    .map(Number)
    .filter((y) => Number.isFinite(y))
    .sort((a, b) => a - b);
  const offices = [...new Set([...(apps?.offices ?? []), ...(pmrs?.offices ?? [])])]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  return {
    apps: Number(apps?.count ?? 0),
    pmrs: Number(pmrs?.count ?? 0),
    fiscalYears,
    offices,
  };
}
