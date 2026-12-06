import "server-only";
import { buildIcsWorkbook, type IcsExcelInput } from "./ics-excel";
import { buildParWorkbook, type ParExcelInput } from "./par-excel";
import { buildRisWorkbook, type RisExcelInput } from "./ris-excel";
import { PDF_LAYOUT_VERSION } from "./xlsx-to-pdf";

/**
 * Single source of truth for turning an issuance record into an official
 * PAR/ICS workbook. Both the Excel download routes and the PDF preview route
 * call this, so the printable preview can never drift from the workbook.
 */

export interface IssuanceDocData {
  id: string;
  doc_type: string;
  doc_no: string | null;
  doc_date: string | null;
  employee_name: string;
  quantity: number;
  unit_cost: number | null;
  total_amount: number | null;
  item_label: string;
  issuance_data: Record<string, string> | null;
}

export type IssuanceDocType = "PAR" | "ICS" | "RIS";

/** `en-PH` short date, matching the workbooks. */
export function fmtDocDate(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

function val(v: string | null | undefined) {
  return v?.trim() ? v.trim() : "";
}

/** Safe file stem, e.g. `ICS-2026-001` (matches the old download names). */
export function issuanceFileBase(
  r: Pick<IssuanceDocData, "id" | "doc_no" | "doc_type">
) {
  const fallback = r.id.slice(0, 8).toUpperCase();
  const suffix = r.doc_no?.trim() || fallback;
  return `${r.doc_type}-${suffix}`.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60);
}

/**
 * `?open=1` (or `?inline=1`) asks a filled-workbook route to serve the file
 * inline. The "Open Excel" buttons use it so a new tab hands the sheet to the
 * spreadsheet app instead of forcing a Save dialog on every click.
 */
export function wantsInlineOpen(req: Request): boolean {
  try {
    const params = new URL(req.url).searchParams;
    return params.get("open") === "1" || params.get("inline") === "1";
  } catch {
    return false;
  }
}

/** Content-Disposition for a filled PAR/ICS workbook (never public). */
export function issuanceContentDisposition(name: string, inline: boolean) {
  return `${inline ? "inline" : "attachment"}; filename="${name}.xlsx"`;
}

interface DocumentLines {
  lines?: Array<{
    quantity?: number;
    unit?: string;
    unitCost?: number;
    total?: number;
    description?: string;
    label?: string;
    inventoryItemNo?: string;
    propertyNo?: string;
    dateAcquired?: string;
    estUsefulLife?: string;
    remarks?: string;
  }>;
  unit?: string;
  description?: string;
  inventoryItemNo?: string;
  propertyNo?: string;
  dateAcquired?: string;
  estUsefulLife?: string;
  /** RIS header fields. */
  division?: string;
  fppCode?: string;
  office?: string;
  /**
   * Companion RIS captured on the same record as a PAR/ICS. These override the
   * primary document's header fields so changing the RIS never edits the PAR.
   */
  risNo?: string;
  risDate?: string;
  risDivision?: string;
  risFppCode?: string;
  risOffice?: string;
  risPurpose?: string;
  /** PAR header / supplier-block values printed on the official sheet. */
  lgu?: string;
  supplier?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  poNo?: string;
  poDate?: string;
  prNo?: string;
  prDate?: string;
  dvNo?: string;
  cafoaNo?: string;
  trackingNo?: string;
  accountCode?: string;
  purpose?: string;
  governor?: string;
}

function docData(r: IssuanceDocData) {
  return (r.issuance_data ?? {}) as Record<string, unknown> & DocumentLines;
}

/** Build the ICS template input from an issuance record. */
export function buildIcsInput(r: IssuanceDocData): IcsExcelInput {
  const d = docData(r);
  const lines = Array.isArray(d.lines) && d.lines.length > 0 ? d.lines : null;
  const items = lines
    ? lines.map((l) => ({
        quantity: l.quantity ?? 1,
        unit: val(l.unit),
        unitCost: l.unitCost ?? "",
        totalCost: l.total ?? "",
        description: val(l.description) || val(l.label) || r.item_label,
        inventoryItemNo: val(l.inventoryItemNo),
        dateAcquired: fmtDocDate(val(l.dateAcquired) || undefined),
        estUsefulLife: val(l.estUsefulLife),
      }))
    : [
        {
          quantity: r.quantity,
          unit: val(d.unit),
          unitCost: r.unit_cost ?? "",
          totalCost: r.total_amount ?? "",
          description: val(d.description) || r.item_label,
          inventoryItemNo: val(d.inventoryItemNo),
          dateAcquired: fmtDocDate(val(d.dateAcquired) || undefined),
          estUsefulLife: val(d.estUsefulLife),
        },
      ];

  return {
    entity:
      val(d.entity as string | null | undefined) ||
      val(d.lgu as string | null | undefined) ||
      "Province of Davao Oriental",
    fundCluster: val(d.fundCluster as string | null | undefined),
    icsNo: val(r.doc_no),
    docDate: fmtDocDate(r.doc_date),
    items,
    supplier: val(d.supplier),
    invoiceNo: val(d.invoiceNo),
    invoiceDate: fmtDocDate(val(d.invoiceDate) || undefined),
    poNo: val(d.poNo),
    poDate: fmtDocDate(val(d.poDate) || undefined),
    prNo: val(d.prNo),
    prDate: fmtDocDate(val(d.prDate) || undefined),
    accountCode: val(d.accountCode),
    purpose: val(d.purpose),
    governor: val(d.governor),
    receivedFromName: val(d.fromName as string | null | undefined),
    receivedFromPosition: val(d.fromPosition as string | null | undefined),
    receivedFromDate: fmtDocDate(
      val(d.fromDate as string | null | undefined) || r.doc_date || undefined
    ),
    receivedByName: val(d.toName as string | null | undefined) || r.employee_name,
    receivedByPosition: val(d.toPosition as string | null | undefined),
    receivedByDate: fmtDocDate(
      val(d.toDate as string | null | undefined) || r.doc_date || undefined
    ),
  };
}

/** Build the PAR template input from an issuance record. */
export function buildParInput(r: IssuanceDocData): ParExcelInput {
  const d = docData(r);
  const lines = Array.isArray(d.lines) && d.lines.length > 0 ? d.lines : null;
  const items = lines
    ? lines.map((l, i) => ({
        itemNo: i + 1,
        quantity: l.quantity ?? 1,
        unit: val(l.unit),
        description: val(l.description) || val(l.label) || r.item_label,
        propertyNo: val(l.propertyNo),
        dateAcquired: fmtDocDate(val(l.dateAcquired) || undefined),
        unitPrice:
          l.unitCost ??
          (l.total && l.quantity ? l.total / l.quantity : ""),
        amount: l.total ?? "",
      }))
    : [
        {
          itemNo: 1,
          quantity: r.quantity,
          unit: val(d.unit),
          description: val(d.description) || r.item_label,
          propertyNo: val(d.propertyNo),
          dateAcquired: fmtDocDate(val(d.dateAcquired) || undefined),
          unitPrice:
            r.unit_cost ??
            (r.total_amount && r.quantity ? r.total_amount / r.quantity : ""),
          amount: r.total_amount ?? "",
        },
      ];

  return {
    lgu:
      val(d.lgu) ||
      val(d.entity as string | null | undefined) ||
      "PROVINCE OF DAVAO ORIENTAL",
    fundCluster: val(d.fundCluster as string | null | undefined),
    parNo: val(r.doc_no),
    items,
    supplier: val(d.supplier),
    invoiceNo: val(d.invoiceNo),
    invoiceDate: fmtDocDate(val(d.invoiceDate) || undefined),
    poNo: val(d.poNo),
    poDate: fmtDocDate(val(d.poDate) || undefined),
    prNo: val(d.prNo),
    prDate: fmtDocDate(val(d.prDate) || undefined),
    dvNo: val(d.dvNo),
    cafoaNo: val(d.cafoaNo),
    trackingNo: val(d.trackingNo),
    accountCode: val(d.accountCode),
    purpose: val(d.purpose),
    governor: val(d.governor),
    receivedName: val(d.toName as string | null | undefined) || r.employee_name,
    receivedPosition: val(d.toPosition as string | null | undefined),
    receivedDate: fmtDocDate(
      val(d.toDate as string | null | undefined) || r.doc_date || undefined
    ),
    issuedName: val(d.fromName as string | null | undefined),
    issuedPosition: val(d.fromPosition as string | null | undefined),
    issuedDate: fmtDocDate(
      val(d.fromDate as string | null | undefined) || r.doc_date || undefined
    ),
  };
}

/** Build the RIS template input from a stock issuance record. */
export function buildRisInput(r: IssuanceDocData): RisExcelInput {
  const d = docData(r);
  const lines = Array.isArray(d.lines) && d.lines.length > 0 ? d.lines : null;
  const items = lines
    ? lines.map((l) => ({
        stockNo: val(l.inventoryItemNo) || val(l.propertyNo),
        unit: val(l.unit),
        description: val(l.description) || val(l.label) || r.item_label,
        requisitionQty: l.quantity ?? 1,
        issuanceQty: l.quantity ?? 1,
        remarks: val(l.remarks),
      }))
    : [
        {
          stockNo: val(d.inventoryItemNo) || val(d.propertyNo),
          unit: val(d.unit),
          description: val(d.description) || r.item_label,
          requisitionQty: r.quantity,
          issuanceQty: r.quantity,
          remarks: "",
        },
      ];

  // A companion RIS stores its own number/header on the PAR/ICS record so the
  // two sheets can be filled independently. Genuine RIS issuances fall back to
  // the record's own columns.
  const risNo = val(d.risNo as string | null | undefined) || val(r.doc_no);
  const docDate = fmtDocDate(
    val(d.risDate as string | null | undefined) || r.doc_date
  );
  const employeeName = val(d.toName as string | null | undefined) || r.employee_name;
  const employeePosition = val(d.toPosition as string | null | undefined);
  const issuedName = val(d.fromName as string | null | undefined);
  const issuedPosition = val(d.fromPosition as string | null | undefined);

  return {
    lgu:
      val(d.entity as string | null | undefined) ||
      val(d.lgu as string | null | undefined) ||
      "PROVINCE OF DAVAO ORIENTAL",
    fund: val(d.fundCluster as string | null | undefined),
    division:
      val(d.risDivision as string | null | undefined) ||
      val(d.division as string | null | undefined),
    fppCode:
      val(d.risFppCode as string | null | undefined) ||
      val(d.fppCode as string | null | undefined),
    office:
      val(d.risOffice as string | null | undefined) ||
      val(d.office as string | null | undefined) ||
      "PGSO",
    risNo,
    date: docDate,
    items,
    purpose:
      val(d.risPurpose as string | null | undefined) || val(d.purpose),
    requestedByName: employeeName,
    requestedByDesignation: employeePosition,
    requestedByDate: fmtDocDate(
      val(d.toDate as string | null | undefined) || r.doc_date || undefined
    ),
    issuedByName: issuedName,
    issuedByDesignation: issuedPosition,
    issuedByDate: fmtDocDate(
      val(d.fromDate as string | null | undefined) || r.doc_date || undefined
    ),
    receivedByName: employeeName,
    receivedByDesignation: employeePosition,
    receivedByDate: fmtDocDate(
      val(d.toDate as string | null | undefined) || r.doc_date || undefined
    ),
  };
}

/** Build the filled workbook for a PAR or ICS issuance. */
export async function buildIssuanceWorkbook(r: IssuanceDocData) {
  const baseName = issuanceFileBase(r);
  if (r.doc_type === "PAR") {
    const input = buildParInput(r);
    const wb = await buildParWorkbook(input);
    const raw = await wb.xlsx.writeBuffer();
    return {
      docType: "PAR" as const,
      buffer: Buffer.from(raw as ArrayBuffer),
      baseName,
      // Stable identity of the printed content. The workbook bytes carry zip
      // timestamps that change on every build, so they cannot be used to
      // recognise an unchanged document.
      signature: JSON.stringify({
        docType: "PAR",
        layout: PDF_LAYOUT_VERSION,
        input,
      }),
    };
  }
  if (r.doc_type === "ICS") {
    const input = buildIcsInput(r);
    const wb = await buildIcsWorkbook(input);
    const raw = await wb.xlsx.writeBuffer();
    return {
      docType: "ICS" as const,
      buffer: Buffer.from(raw as ArrayBuffer),
      baseName,
      signature: JSON.stringify({
        docType: "ICS",
        layout: PDF_LAYOUT_VERSION,
        input,
      }),
    };
  }
  if (r.doc_type === "RIS") {
    const input = buildRisInput(r);
    const wb = await buildRisWorkbook(input);
    const raw = await wb.xlsx.writeBuffer();
    return {
      docType: "RIS" as const,
      buffer: Buffer.from(raw as ArrayBuffer),
      baseName,
      signature: JSON.stringify({
        docType: "RIS",
        layout: PDF_LAYOUT_VERSION,
        input,
      }),
    };
  }
  throw new Error(`Unsupported issuance document type: ${r.doc_type}`);
}

/**
 * Build the companion RIS saved alongside a PAR/ICS issuance. The RIS number
 * lives in `issuance_data.risNo`; a record without one has no RIS to print.
 */
export async function buildCompanionRisWorkbook(r: IssuanceDocData) {
  const d = (r.issuance_data ?? {}) as Record<string, unknown>;
  if (typeof d.risNo !== "string" || !d.risNo.trim()) {
    throw new Error("This issuance has no companion RIS.");
  }
  const input = buildRisInput(r);
  const wb = await buildRisWorkbook(input);
  const raw = await wb.xlsx.writeBuffer();
  return {
    docType: "RIS" as const,
    buffer: Buffer.from(raw as ArrayBuffer),
    baseName: issuanceFileBase({
      id: r.id,
      doc_no: String(d.risNo),
      doc_type: "RIS",
    }),
    signature: JSON.stringify({
      docType: "RIS",
      layout: PDF_LAYOUT_VERSION,
      input,
    }),
  };
}
