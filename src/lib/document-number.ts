/**
 * Sequential document numbers for the property/supply forms.
 *
 * Every numbered form follows the same shape — `<TYPE>-<YYYY>-<NNN>` — so
 * PAR, ICS, RIS, IAR and invoice numbers stay consistent across portals:
 *
 *   PAR-2026-001, ICS-2026-014, RIS-2026-003, IAR-2026-007, INV-2026-002
 *
 * The number is assigned by the system (never typed from scratch), but the
 * operator may still override it on forms that are printed and signed by hand.
 */

export type DocumentNumberType = "PAR" | "ICS" | "RIS" | "IAR" | "INV";

/** Zero-padding for the running sequence (001 … 999 → 1000). */
export const DOCUMENT_SEQUENCE_PAD = 3;

/** Prefix for a document type/year, e.g. `PAR-2026-`. */
export function documentNumberPrefix(
  docType: DocumentNumberType,
  year: number
): string {
  return `${docType}-${year}-`;
}

/** Highest running number already used under `prefix` (0 when none). */
export function highestDocumentSequence(
  values: Iterable<string | null | undefined>,
  prefix: string
): number {
  let max = 0;
  for (const value of values) {
    const raw = value?.trim();
    if (!raw || !raw.startsWith(prefix)) continue;
    const n = Number(raw.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max;
}

/** Format a sequence as a full document number. */
export function formatDocumentNumber(
  docType: DocumentNumberType,
  year: number,
  sequence: number
): string {
  return `${documentNumberPrefix(docType, year)}${String(sequence).padStart(
    DOCUMENT_SEQUENCE_PAD,
    "0"
  )}`;
}

/**
 * Next number for `docType`/`year`, given every number already in use.
 * `values` may contain numbers from other types/years — they are ignored.
 */
export function nextDocumentNumber(
  values: Iterable<string | null | undefined>,
  docType: DocumentNumberType,
  year: number
): string {
  const prefix = documentNumberPrefix(docType, year);
  return formatDocumentNumber(
    docType,
    year,
    highestDocumentSequence(values, prefix) + 1
  );
}

/** Current year in Philippine time (document dates default to "today"). */
export function currentDocumentYear(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  return Number.isFinite(year) ? year : now.getFullYear();
}
