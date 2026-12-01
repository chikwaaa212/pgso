import "server-only";

import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import { emptyRiskProfile } from "./risk";
import type { NormalizedLine, ProcurementReport } from "./types";

export interface CreateRunInput {
  userId: string;
  fileIds: string[];
  report: ProcurementReport;
  lines: NormalizedLine[];
  fiscalYear: number | null;
  officeScope: string | null;
}

interface RunRow {
  id: string;
  user_id: string;
  fiscal_year: number | null;
  office_scope: string | null;
  file_ids: string[];
  status: string;
  created_at: Date | null;
  summary: unknown;
  pareto: unknown;
  kraljic: unknown;
  consolidation: unknown;
  outliers: unknown;
  schedule: unknown;
  splitting: unknown;
  aggregates: unknown;
  data_quality: unknown;
  flagged: unknown;
  large_lots: unknown;
  vague_descriptions: unknown;
  risk_scores: unknown;
  limitations: unknown;
  settings: unknown;
  narrative: unknown;
  narrative_model: string | null;
}

export async function createAnalysisRun(input: CreateRunInput): Promise<string> {
  const { report } = input;
  const id = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO ppmp_analysis_runs
      (id, user_id, fiscal_year, office_scope, file_ids, status, settings, summary,
       pareto, kraljic, consolidation, outliers, schedule, splitting, aggregates,
       data_quality, flagged, large_lots, vague_descriptions, limitations, risk_scores, completed_at)
    VALUES (
      ${id}::uuid, ${input.userId}::uuid, ${input.fiscalYear}, ${input.officeScope},
      ${JSON.stringify(input.fileIds)}::jsonb, 'succeeded',
      ${JSON.stringify(report.settings)}::jsonb, ${JSON.stringify(report.overview)}::jsonb,
      ${JSON.stringify(report.pareto)}::jsonb, ${JSON.stringify(report.kraljic)}::jsonb,
      ${JSON.stringify(report.consolidation)}::jsonb, ${JSON.stringify(report.outliers)}::jsonb,
      ${JSON.stringify(report.schedule)}::jsonb, ${JSON.stringify(report.splitting)}::jsonb,
      ${JSON.stringify(report.aggregates)}::jsonb, ${JSON.stringify(report.dataQuality)}::jsonb,
      ${JSON.stringify(report.flagged)}::jsonb, ${JSON.stringify(report.largeLots)}::jsonb,
      ${JSON.stringify(report.vagueDescriptions)}::jsonb,
      ${JSON.stringify(report.limitations)}::jsonb,
      ${JSON.stringify(report.risk)}::jsonb,
      now()
    )`;

  // Bulk insert normalized lines with bound parameters.
  const chunkSize = 250;
  for (let i = 0; i < input.lines.length; i += chunkSize) {
    const chunk = input.lines.slice(i, i + chunkSize);
    const values: unknown[] = [];
    const tuples: string[] = [];
    for (const line of chunk) {
      const base = values.length;
      tuples.push(
        `($${base + 1}::uuid, $${base + 2}::uuid, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}, $${base + 15}, $${base + 16}::jsonb)`
      );
      const finite = (n: number | null) => (n !== null && Number.isFinite(n) ? n : null);
      values.push(
        randomUUID(),
        id,
        line.office,
        line.fund,
        line.papCode,
        line.uacsCode,
        line.item,
        line.category,
        line.unit,
        finite(line.quantity),
        finite(line.unitPriceCents),
        finite(line.totalAbcCents),
        line.procurementMode,
        line.scheduledMonth,
        line.fiscalYear,
        JSON.stringify(line.source)
      );
    }
    const sql = `INSERT INTO ppmp_procurement_lines
      (id, run_id, office, fund, pap_code, uacs_code, item, category, unit, quantity,
       unit_price_cents, total_abc_cents, procurement_mode, scheduled_month,
       fiscal_year, source)
      VALUES ${tuples.join(",")}`;
    await prisma.$executeRawUnsafe(sql, ...values);
  }
  return id;
}

export interface StoredRun {
  id: string;
  user_id: string;
  fiscal_year: number | null;
  office_scope: string | null;
  file_ids: string[];
  status: string;
  created_at: Date | null;
  narrative: { text: string; model: string; generatedAt: string } | null;
  narrative_model: string | null;
  report: ProcurementReport;
}

export async function getAnalysisRun(id: string): Promise<StoredRun | null> {
  const rows = await prisma.$queryRaw<RunRow[]>`
    SELECT id, user_id, fiscal_year, office_scope, file_ids, status, created_at,
           summary, pareto, kraljic, consolidation, outliers, schedule, splitting,
           aggregates, data_quality, flagged, large_lots, vague_descriptions, limitations, settings,
           risk_scores, narrative, narrative_model
    FROM ppmp_analysis_runs WHERE id = ${id}::uuid`.catch(() => []);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    fiscal_year: row.fiscal_year,
    office_scope: row.office_scope,
    file_ids: (row.file_ids as string[]) ?? [],
    status: row.status,
    created_at: row.created_at,
    narrative: (row.narrative as StoredRun["narrative"]) ?? null,
    narrative_model: row.narrative_model,
    report: {
      overview: row.summary as ProcurementReport["overview"],
      pareto: (row.pareto as ProcurementReport["pareto"]) ?? { categories: [], offices: [], items: [] },
      kraljic: row.kraljic as ProcurementReport["kraljic"],
      consolidation: row.consolidation as ProcurementReport["consolidation"],
      outliers: row.outliers as ProcurementReport["outliers"],
      schedule: row.schedule as ProcurementReport["schedule"],
      splitting: row.splitting as ProcurementReport["splitting"],
      largeLots: (row.large_lots as ProcurementReport["largeLots"]) ?? [],
      vagueDescriptions: (row.vague_descriptions as ProcurementReport["vagueDescriptions"]) ?? [],
      aggregates: (row.aggregates as ProcurementReport["aggregates"]) ?? {
        byOffice: [],
        byCategory: [],
        byMode: [],
        byMonth: [],
      },
      dataQuality: row.data_quality as ProcurementReport["dataQuality"],
      flagged: (row.flagged as ProcurementReport["flagged"]) ?? [],
      risk:
        (row.risk_scores as ProcurementReport["risk"]) ??
        emptyRiskProfile(row.settings as ProcurementReport["settings"]),
      settings: row.settings as ProcurementReport["settings"],
      limitations: (row.limitations as string[]) ?? [],
    },
  };
}

interface LineRow {
  id: string;
  office: string | null;
  fund: string | null;
  pap_code: string | null;
  uacs_code: string | null;
  item: string;
  category: string | null;
  unit: string | null;
  quantity: number | null;
  unit_price_cents: number | null;
  total_abc_cents: number | null;
  procurement_mode: string | null;
  scheduled_month: number | null;
  fiscal_year: number | null;
  source: unknown;
}

export async function getRunLines(runId: string): Promise<NormalizedLine[]> {
  const rows = await prisma.$queryRaw<LineRow[]>`
    SELECT id, office, fund, pap_code, uacs_code, item, category, unit, quantity,
           unit_price_cents, total_abc_cents, procurement_mode, scheduled_month,
           fiscal_year, source
    FROM ppmp_procurement_lines WHERE run_id = ${runId}::uuid`.catch(() => []);
  return rows.map((r) => ({
    id: r.id,
    source: r.source as NormalizedLine["source"],
    office: r.office ?? "Unassigned",
    fund: r.fund,
    papCode: r.pap_code,
    uacsCode: r.uacs_code,
    item: r.item,
    category: r.category ?? "Uncategorized",
    unit: r.unit,
    quantity: r.quantity,
    unitPriceCents: r.unit_price_cents,
    totalAbcCents: r.total_abc_cents,
    procurementMode: r.procurement_mode,
    scheduledMonth: (r.scheduled_month as NormalizedLine["scheduledMonth"]) ?? null,
    fiscalYear: r.fiscal_year,
  }));
}

export async function listAnalysisRuns(
  userId: string,
  isSuperAdmin: boolean,
  take = 20
): Promise<Array<{ id: string; created_at: string | null; fiscal_year: number | null; lines: number; total_abc_cents: number | null }>> {
  const rows = await prisma
    .$queryRaw<Array<{ id: string; created_at: Date | null; fiscal_year: number | null; summary: unknown }>>`
      SELECT id, created_at, fiscal_year, summary
      FROM ppmp_analysis_runs
      WHERE (${isSuperAdmin}::boolean OR user_id = ${userId}::uuid)
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${take}`.catch(() => []);
  return rows.map((r) => {
    const summary = r.summary as { lines?: number; totalAbcCents?: number } | null;
    return {
      id: r.id,
      created_at: r.created_at?.toISOString() ?? null,
      fiscal_year: r.fiscal_year,
      lines: summary?.lines ?? 0,
      total_abc_cents: summary?.totalAbcCents ?? null,
    };
  });
}
