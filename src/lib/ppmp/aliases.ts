import "server-only";

import { createHash } from "crypto";

/**
 * Header alias dictionary for PPMP workbooks.
 * Matching is always on normalized text (lowercase, alnum-only), so
 * "Quantity and Size", "QUANTITY/SIZE" and "Quantity/Size" all hit.
 */

/** Normalized header text -> parser field, loaded from the editable DB table. */
export type SynonymMap = Record<string, string>;

// GPPB 12-col signature tokens. A row scoring >= HEADER_MIN_SCORE is the
// header anchor. Tokens were taken from the actual sample files
// (BM JOSSONE/MONTOJO, DOPH-CATEEL, GUADA 2026).
const SIGNATURE_TOKENS = [
  "generaldescription",
  "typeoftheproject",
  "quantityandsize",
  "quantitysize",
  "recommendedmode",
  "preprocurement",
  "startofprocurement",
  "endofprocurement",
  "expecteddelivery",
  "implementationperiod",
  "sourceoffunds",
  "estimatedbudget",
  "authorizedbudgetary",
  "authorizedbudgetory",
  "supportingdocuments",
] as const;

export const HEADER_MIN_SCORE = 3;

/** Canonical field -> normalized alias list. */
export const FIELD_ALIASES: Record<string, string[]> = {
  description: [
    "generaldescriptionandobjectiveoftheprojecttobesupplied",
    "generaldescription",
    "itemdescription",
    "description",
    "particulars",
    "projecttitle",
  ],
  type: ["typeoftheprojecttobeprocured", "type", "goodesservices", "goodsservices", "goods"],
  quantity_text: [
    "quantityandsizeoftheprojecttobeprocured",
    "quantityandsize",
    "quantitysize",
    "quantity",
    "qty",
  ],
  qty: ["quantity", "qty", "column3"],
  unit: ["unit", "uom", "column3b"],
  price: ["price", "unitcost", "unitprice"],
  total: ["total", "totalcost", "amount", "totalabc"],
  mode: ["recommendedmodeofprocurement", "recommendedmode", "modeofprocurement", "mode"],
  preproc: ["preprocurementconference", "preproc"],
  start: ["startofprocurementactivity", "startofprocurement", "start"],
  end: ["endofprocurementactivity", "endofprocurement", "end"],
  delivery: ["expecteddeliveryimplementationperiod", "expecteddelivery", "deliveryperiod", "targetdate"],
  source_funds: ["sourceoffunds", "fundsource", "sourceoffund"],
  budget: [
    "estimatedbudgetauthorizedbudgetaryallotment",
    "estimatedbudgetauthorizedbudgetoryallotment",
    "estimatedbudget",
    "totalabc",
    "amount",
    "abc",
  ],
  docs: ["attachedsupportingdocuments", "supportingdocs", "supportingdocuments"],
  remarks: ["remarks", "schedule"],
  pap: ["papcode", "pap", "programactivityproject", "projectcode"],
  uacs: ["uacscode", "uacs", "accountcode", "accounttitle"],
  code: ["code", "itemno", "itemnumber"],
  office: ["office", "enduser", "enduserorimplementingunit", "implementingunit"],
};

/** Month header labels accepted for monthly-schedule layouts (Jan = 1). */
export const MONTH_ALIASES: Record<string, number[]> = {
  "1": [1],
  jan: [1],
  january: [1],
  feb: [2],
  february: [2],
  mar: [3],
  march: [3],
  apr: [4],
  april: [4],
  may: [5],
  jun: [6],
  june: [6],
  jul: [7],
  july: [7],
  aug: [8],
  august: [8],
  sep: [9],
  sept: [9],
  september: [9],
  oct: [10],
  october: [10],
  nov: [11],
  november: [11],
  dec: [12],
  december: [12],
};

/** Detect month-schedule columns from a header row (0-based indexes). */
export function monthColumns(headerRaw: string[]): Map<number, number> {
  const out = new Map<number, number>();
  headerRaw.forEach((raw, idx) => {
    const norm = normalizeHeader(raw).replace(/^(month|mo)/, "");
    const months = MONTH_ALIASES[norm];
    if (months && months.length === 1) out.set(idx, months[0]);
  });
  return out;
}

export function normalizeHeader(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return "";
  let s: string;
  if (typeof value === "string" || typeof value === "number") s = String(value);
  else if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (typeof v.text === "string") s = v.text;
    else if (Array.isArray(v.richText))
      s = (v.richText as Array<{ text?: string }>).map((r) => r.text ?? "").join("");
    else if (v.result !== undefined && v.result !== null) s = String(v.result);
    else return "";
  } else return "";
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Count of recognizable header tokens in a row's normalized cells. */
export function scoreHeaderRow(cells: string[], synonyms?: SynonymMap): number {
  const joined = ` ${cells.join(" ")} `;
  let score = 0;
  for (const token of SIGNATURE_TOKENS) {
    if (joined.includes(token)) score++;
  }
  // Renamed/split headers may miss every GPPB signature token. A row that
  // names at least three known fields (built-in aliases + editable synonyms)
  // also qualifies, without letting ordinary data rows through.
  const fields = new Set<string>();
  for (const cell of cells) {
    if (!cell) continue;
    const field = canonicalField(cell, synonyms);
    if (field) fields.add(field);
  }
  if (fields.size >= 3) score = Math.max(score, Math.min(fields.size, 6));
  return score;
}

/** True when the row looks like the "Column 1..12" helper row under the header. */
export function isHelperRow(cells: string[]): boolean {
  const hits = cells.filter((c) => /^column\d{1,2}$/.test(c)).length;
  return hits >= 3;
}

/** True when the first two cells are CODE/OFFICE-ish and the row is wide. */
export function isPivotHeaderRow(cells: string[], colCount: number): boolean {
  if (colCount < 10) return false;
  const a = cells[0] ?? "";
  const b = cells[1] ?? "";
  return (
    (a === "code" || a === "accountcode" || a === "itemno") &&
    (b === "office" || b === "enduser" || b.includes("office"))
  );
}

export function canonicalField(normalized: string, synonyms?: SynonymMap): string | null {
  if (!normalized) return null;
  if (synonyms) {
    const exact = synonyms[normalized];
    if (exact) return exact;
    for (const [key, field] of Object.entries(synonyms)) {
      if (normalized.startsWith(key)) return field;
    }
  }
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    if (aliases.some((a) => normalized === a || normalized.startsWith(a))) return field;
  }
  return null;
}

/**
 * Stable layout fingerprint from a header row. Blanks are preserved so two
 * layouts with the same labels in different columns do not collide.
 */
export function layoutFingerprint(labels: string[]): string {
  return createHash("sha256")
    .update(labels.map((label) => normalizeHeader(label)).join("|"))
    .digest("hex")
    .slice(0, 32);
}
