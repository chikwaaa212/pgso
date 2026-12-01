/**
 * Shared evaluation rules for asset/stock assignment.
 *
 * Both entry paths — employee-initiated request and personnel-initiated
 * direct assignment — converge here:
 *
 *   1. Personnel reviews the request (employee path only). Denied → end.
 *   2. Issuance check: is the item meant for issuance at all?
 *      Not for issuance → stays in stock, process ends, no document.
 *   3. Value check: total amount > ₱50,000 → PAR, else ICS.
 *   4. Correct document is prepared + signed, then the item is assigned.
 *   5. Employee receives the item + the signed PAR/ICS.
 */

export const ISSUANCE_THRESHOLD = 50_000;

/** Asset accountability forms use the ₱50k rule. */
export type AccountabilityDocType = "PAR" | "ICS";

/** Accountable documents produced by an issuance (stock → RIS). */
export type IssuanceDocType = AccountabilityDocType | "RIS";

/**
 * Pick the document for a set of issuance lines.
 *
 * Stock-only issuances always use a Requisition and Issue Slip (RIS); the
 * ₱50,000 PAR/ICS threshold applies only to asset issuances. Mixed or
 * asset-only lines keep the existing value rule.
 */
export function resolveIssuanceDocType(
  kinds: ReadonlyArray<"asset" | "stock" | null | undefined>,
  totalAmount: number | null | undefined
): IssuanceDocType {
  if (kinds.length > 0 && kinds.every((k) => k === "stock")) return "RIS";
  return resolveDocType(totalAmount);
}

/** > ₱50,000 → PAR, ≤ ₱50,000 → ICS. */
export function resolveDocType(totalAmount: number | null | undefined): AccountabilityDocType {
  const n = Number(totalAmount);
  if (Number.isFinite(n) && n > ISSUANCE_THRESHOLD) return "PAR";
  return "ICS";
}

/** Human label used in confirmations and document headers. */
export function issuanceDocLabel(docType: string): string {
  if (docType === "PAR") return "Property Acknowledgment Receipt";
  if (docType === "RIS") return "Requisition and Issue Slip";
  if (docType === "ICS") return "Inventory Custodian Slip";
  return docType;
}

/** Download route slug for a filled accountability workbook. */
export function issuanceDocSlug(docType: string): "par-xlsx" | "ics-xlsx" | "ris-xlsx" {
  if (docType === "RIS") return "ris-xlsx";
  if (docType === "ICS") return "ics-xlsx";
  return "par-xlsx";
}

export function formatPeso(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value)))
    return "—";
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
  }).format(Number(value));
}

/** Snapshot total for threshold purposes. */
export function issuanceTotal(
  unitCost: number | null | undefined,
  quantity: number | null | undefined,
  fallbackTotal: number | null | undefined = null
): number {
  if (fallbackTotal !== null && fallbackTotal !== undefined && Number.isFinite(Number(fallbackTotal))) {
    return Number(fallbackTotal);
  }
  const u = Number(unitCost);
  const q = Math.max(1, Math.floor(Number(quantity) || 1));
  if (Number.isFinite(u) && u >= 0) return u * q;
  return 0;
}
