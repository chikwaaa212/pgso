import "server-only";

import prisma from "@/lib/prisma";
import { createClient } from "@/lib/supabase/server";
import { normalizeHeader } from "@/lib/ppmp/aliases";
import { inspectWorkbook } from "@/lib/ppmp/inspector";
import { parseLineSheet } from "@/lib/ppmp/parser";
import { parsePivotSheet } from "@/lib/ppmp/pivot";
import {
  loadFingerprintMappings,
  loadHeaderSynonyms,
  loadOfficeMappings,
} from "./synonym-store";
import type { AnalysisInputFile } from "./types";

const BUCKET = "ppmp-files";
const MAX_FILES = 10;
const MAX_BYTES = 10 * 1024 * 1024;

export interface IngestResult {
  files?: AnalysisInputFile[];
  riskByCategory?: Map<string, number>;
  error?: string;
  status?: number;
}

export async function loadRiskMap(): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    const rows = await prisma.$queryRaw<Array<{ category_key: string; supply_risk: number }>>`
      SELECT category_key, supply_risk FROM ppmp_category_risk`;
    for (const row of rows) map.set(row.category_key.toLowerCase(), Number(row.supply_risk));
  } catch {
    /* pre-migration DB: default risk applies */
  }
  return map;
}

/**
 * Download, inspect and parse the selected PPMP files into canonical rows.
 * Applies each office's saved header mapping when one exists.
 */
export async function ingestPpmpFiles(
  fileIds: string[],
  identity: { userId: string; isSuperAdmin: boolean }
): Promise<IngestResult> {
  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    return { error: "Select at least one PPMP file.", status: 400 };
  }
  if (fileIds.length > MAX_FILES) {
    return { error: `Select at most ${MAX_FILES} files per analysis.`, status: 400 };
  }
  const unique = [...new Set(fileIds)];
  if (unique.length !== fileIds.length) {
    return { error: "Duplicate files selected.", status: 400 };
  }

  const rows = await prisma.ppmpFile
    .findMany({ where: { id: { in: unique } } })
    .catch(() => null);
  if (!rows || rows.length !== unique.length) {
    return { error: "One or more selected files no longer exist.", status: 404 };
  }
  for (const row of rows) {
    if (!identity.isSuperAdmin && row.created_by !== identity.userId) {
      return { error: "You do not have access to one or more selected files.", status: 403 };
    }
  }

  const supabase = await createClient();
  const [mappings, fingerprintMappings, synonyms] = await Promise.all([
    loadOfficeMappings(),
    loadFingerprintMappings(),
    loadHeaderSynonyms(),
  ]);
  const files: AnalysisInputFile[] = [];

  for (const row of rows) {
    const { data: blob, error } = await supabase.storage.from(BUCKET).download(row.storage_path);
    if (error || !blob) {
      return {
        error: `"${row.filename}" has no stored workbook. Re-upload it to analyze.`,
        status: 422,
      };
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length > MAX_BYTES) {
      return { error: `"${row.filename}" exceeds the 10 MB analysis limit.`, status: 413 };
    }
    let profile;
    try {
      profile = await inspectWorkbook(bytes, { filename: row.filename, synonyms });
    } catch (e) {
      console.error("[ingestPpmpFiles] inspect", e);
      return { error: `"${row.filename}" could not be read as a workbook.`, status: 422 };
    }
    const fiscalYear = row.fiscal_year ?? profile.fiscalYear;
    const hash8 = (row.file_hash ?? "").slice(0, 8) || "unknown";
    const officeKey = profile.office ? normalizeHeader(profile.office) : "";

    const parsedRows: AnalysisInputFile["rows"] = [];
    const sheetTotals: NonNullable<AnalysisInputFile["sheetTotals"]> = [];
    const summaryTotals: NonNullable<AnalysisInputFile["summaryTotals"]> = [];
    for (const sheet of profile.sheets) {
      if (sheet.kind === "PIVOT_SUMMARY") {
        try {
          const matrix = await parsePivotSheet(bytes, sheet.name);
          if (matrix.grandTotal !== null) {
            summaryTotals.push({ sheet: sheet.name, declaredCents: matrix.grandTotal });
          }
        } catch (e) {
          console.error("[ingestPpmpFiles] pivot", sheet.name, e);
        }
        continue;
      }
      if (sheet.kind !== "LINE_LIST" || sheet.headerRow === null) continue;
      const columnMapping =
        (sheet.headerFingerprint ? fingerprintMappings.get(sheet.headerFingerprint) : undefined) ??
        (officeKey ? mappings.get(officeKey) : undefined);
      try {
        const parsed = await parseLineSheet(bytes, sheet.name, sheet.headerRow, {
          fileId: row.id,
          filename: row.filename,
          fileHash8: hash8,
          fiscalYear,
          officeDefault: profile.office,
          columnMapping,
          synonyms,
        });
        parsedRows.push(...parsed.rows);
        sheetTotals.push({ sheet: sheet.name, declaredCents: parsed.declaredTotalCents });
      } catch (e) {
        console.error("[ingestPpmpFiles] parse", sheet.name, e);
      }
    }
    files.push({ fileId: row.id, filename: row.filename, fiscalYear, rows: parsedRows, sheetTotals, summaryTotals });
  }

  return { files, riskByCategory: await loadRiskMap() };
}
