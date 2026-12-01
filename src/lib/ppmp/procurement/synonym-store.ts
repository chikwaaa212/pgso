import "server-only";

import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import type { SynonymMap } from "@/lib/ppmp/aliases";

/** Fields accepted by the parser (kept in sync with FIELD_TO_COL). */
export const PARSER_FIELDS = [
  "description",
  "type",
  "quantity_text",
  "qty",
  "unit",
  "price",
  "total",
  "mode",
  "preproc",
  "start",
  "end",
  "delivery",
  "source_funds",
  "budget",
  "docs",
  "remarks",
  "pap",
  "uacs",
  "code",
  "office",
] as const;

export type ParserField = (typeof PARSER_FIELDS)[number];

const FIELD_SET = new Set<string>(PARSER_FIELDS);

export function isParserField(value: string): value is ParserField {
  return FIELD_SET.has(value);
}

/** Load the user-approved header spellings. Missing table -> built-ins only. */
export async function loadHeaderSynonyms(): Promise<SynonymMap> {
  const map: SynonymMap = {};
  try {
    const rows = await prisma.$queryRaw<Array<{ normalized: string; field: string }>>`
      SELECT normalized, field FROM ppmp_header_synonyms`;
    for (const row of rows) {
      if (row.normalized && isParserField(row.field)) map[row.normalized] = row.field;
    }
  } catch {
    /* pre-migration DB: built-in aliases only */
  }
  return map;
}

export interface SynonymEntry {
  header: string;
  field: string;
}

/**
 * Persist approved header spellings. Existing normalized labels are updated so
 * a correction (e.g. "Amount" reclassified from total to budget) wins later.
 */
export async function saveHeaderSynonyms(entries: SynonymEntry[], userId: string | null): Promise<number> {
  let saved = 0;
  for (const entry of entries) {
    const header = entry.header.replace(/\s+/g, " ").trim().slice(0, 200);
    const field = entry.field.trim();
    if (!header || !isParserField(field)) continue;
    const normalized = header.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 200);
    if (!normalized) continue;
    try {
      await prisma.$executeRaw`
        INSERT INTO ppmp_header_synonyms (id, field, header_label, normalized, created_by)
        VALUES (${randomUUID()}::uuid, ${field}, ${header}, ${normalized}, ${userId}::uuid)
        ON CONFLICT (normalized)
        DO UPDATE SET field = EXCLUDED.field, header_label = EXCLUDED.header_label`;
      saved++;
    } catch (e) {
      console.error("[saveHeaderSynonyms]", e);
    }
  }
  return saved;
}

/** Office key -> approved mapping (legacy path when no fingerprint matches). */
export async function loadOfficeMappings(): Promise<Map<string, Record<string, string | null>>> {
  const map = new Map<string, Record<string, string | null>>();
  try {
    const rows = await prisma.$queryRaw<Array<{ office_key: string; header_map: Record<string, string | null> }>>`
      SELECT office_key, header_map FROM ppmp_office_mappings`;
    for (const row of rows) map.set(row.office_key, row.header_map);
  } catch {
    /* pre-migration DB: auto-detection only */
  }
  return map;
}

/** Layout fingerprint -> approved mapping. */
export async function loadFingerprintMappings(): Promise<Map<string, Record<string, string | null>>> {
  const map = new Map<string, Record<string, string | null>>();
  try {
    const rows = await prisma.$queryRaw<
      Array<{ layout_fingerprint: string | null; header_map: Record<string, string | null> }>
    >`SELECT layout_fingerprint, header_map FROM ppmp_office_mappings
      WHERE layout_fingerprint IS NOT NULL`;
    for (const row of rows) {
      if (row.layout_fingerprint) map.set(row.layout_fingerprint, row.header_map);
    }
  } catch {
    /* pre-migration DB: fingerprint reuse disabled */
  }
  return map;
}
