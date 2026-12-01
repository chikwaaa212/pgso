import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Official RIS (Requisition and Issue Slip, Appendix 48) workbook builder.
 *
 * Stock issuances use the client's own split template
 * (`public/new templates/split/RIS-Requisition-and-Issue-Slip.xlsx`): every
 * logo, border, merge, font and column width is preserved. We only write
 * values into the known cells.
 *
 * Template map (worksheet "RIS "):
 *   A6   LGU line                    G6   Fund line
 *   A8   Division line               E8   FPP Code line
 *   B9   Office value                F9   RIS No. value
 *   I9   Date value
 *   row 11-12  table header
 *   rows 13-17 item lines (stock no, unit, description, req qty, issue qty,
 *              remarks) — the template ships five ruled rows
 *   row 18     Purpose
 *   row 21     signatory headings (Requested / Approved and Issued / Received)
 *   row 22     signature lines
 *   row 23     printed names      (C / D:H / I)
 *   row 24     designations       (C / D:H / I)
 *   row 25     dates              (C / D:H / I)
 *
 * When an issuance has more than five lines the footer block (rows 18-26) is
 * shifted down and the extra item rows copy the template's row style, so a
 * multi-row issuance always prints every line instead of clipping the tail.
 */

export interface RisExcelItem {
  stockNo: string;
  unit: string;
  description: string;
  requisitionQty: string | number;
  issuanceQty: string | number;
  remarks?: string;
}

export interface RisExcelInput {
  lgu: string;
  fund: string;
  division: string;
  fppCode: string;
  office: string;
  risNo: string;
  date: string;
  items: RisExcelItem[];
  purpose?: string;
  requestedByName: string;
  requestedByDesignation: string;
  requestedByDate: string;
  issuedByName: string;
  issuedByDesignation: string;
  issuedByDate: string;
  receivedByName: string;
  receivedByDesignation: string;
  receivedByDate: string;
}

const TEMPLATE_PATH = path.join(
  process.cwd(),
  "public",
  "new templates",
  "split",
  "RIS-Requisition-and-Issue-Slip.xlsx"
);
const SHEET_NAME = "RIS ";
const FIRST_ITEM_ROW = 13;
const TEMPLATE_ITEM_ROWS = 5;
const FOOTER_START = 18;
const FOOTER_END = 26;
const LAST_COL = 9;

let templatePromise: Promise<Buffer> | null = null;

function loadTemplate(): Promise<Buffer> {
  if (!templatePromise) {
    templatePromise = readFile(TEMPLATE_PATH).catch((e) => {
      // Do not cache a rejected promise — a later request may succeed.
      templatePromise = null;
      throw e;
    });
  }
  return templatePromise;
}

function val(v: string | null | undefined): string {
  return v?.trim() ? v.trim() : "";
}

function rowOf(ref: string): number {
  const m = ref.match(/^[A-Z]+(\d+)(?::[A-Z]+\d+)?$/);
  return m ? Number(m[1]) : Number.NaN;
}

function shiftRef(ref: string, delta: number): string {
  return ref.replace(/([A-Z]+)(\d+)/g, (_, col: string, row: string) => {
    return `${col}${Number(row) + delta}`;
  });
}

interface CellSnap {
  value: ExcelJS.CellValue;
  style: Partial<ExcelJS.Style>;
  height: number | undefined;
}

/** Move rows 18-26 down by `delta`, keeping values, styles and merges. */
function shiftFooter(ws: ExcelJS.Worksheet, delta: number) {
  if (delta <= 0) return;

  const merges = (ws.model.merges ?? []).filter(
    (ref) => rowOf(ref) >= FOOTER_START
  );
  const snaps: CellSnap[] = [];
  for (let r = FOOTER_START; r <= FOOTER_END; r++) {
    const row = ws.getRow(r);
    const height = row.height;
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = row.getCell(c);
      snaps.push({
        value: cell.value ?? null,
        style: JSON.parse(JSON.stringify(cell.style ?? {})) as Partial<ExcelJS.Style>,
        height,
      });
    }
  }

  for (const ref of merges) ws.unMergeCells(ref);

  for (let r = FOOTER_START; r <= FOOTER_END; r++) {
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = ws.getRow(r).getCell(c);
      cell.value = null;
      cell.style = {};
    }
  }

  let i = 0;
  for (let r = FOOTER_START; r <= FOOTER_END; r++) {
    const targetRow = ws.getRow(r + delta);
    for (let c = 1; c <= LAST_COL; c++) {
      const snap = snaps[i++];
      const cell = targetRow.getCell(c);
      cell.value = snap.value;
      cell.style = snap.style;
    }
    const height = snaps[i - 1]?.height;
    if (height !== undefined) targetRow.height = height;
  }

  for (const ref of merges) ws.mergeCells(shiftRef(ref, delta));
}

/** Copy one template item row (style + height) to a new row. */
function copyItemRowStyle(ws: ExcelJS.Worksheet, fromRow: number, toRow: number) {
  const source = ws.getRow(fromRow);
  const target = ws.getRow(toRow);
  for (let c = 1; c <= LAST_COL; c++) {
    const cell = source.getCell(c);
    target.getCell(c).style = JSON.parse(
      JSON.stringify(cell.style ?? {})
    ) as Partial<ExcelJS.Style>;
  }
  target.height = source.height;
}

function putCell(
  ws: ExcelJS.Worksheet,
  address: string,
  value: string | number | null | undefined
) {
  if (value === null || value === undefined || value === "") return;
  ws.getCell(address).value = value;
}

function fitText(ws: ExcelJS.Worksheet, address: string, size?: number) {
  const cell = ws.getCell(address);
  if (cell.value === null || cell.value === undefined || cell.value === "") return;
  cell.alignment = { ...cell.alignment, shrinkToFit: true, wrapText: false };
  if (size) cell.font = { ...cell.font, size };
}

function wrappedLines(value: string, perLine: number): number {
  if (!value) return 1;
  return value.split(/\r?\n/).reduce((total, part) => {
    return total + Math.max(1, Math.ceil(part.length / perLine));
  }, 0);
}

export async function buildRisWorkbook(
  input: RisExcelInput
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await loadTemplate()) as never);
  const ws = wb.getWorksheet(SHEET_NAME) ?? wb.worksheets[0];
  if (!ws) throw new Error("RIS template is missing its worksheet.");

  const items = input.items.filter(Boolean);
  const delta = Math.max(0, items.length - TEMPLATE_ITEM_ROWS);

  if (delta > 0) {
    shiftFooter(ws, delta);
    // The template only ships five ruled item rows; clone the last one for the
    // overflow and restore its three merged value cells.
    for (let r = FIRST_ITEM_ROW + TEMPLATE_ITEM_ROWS; r < FIRST_ITEM_ROW + items.length; r++) {
      copyItemRowStyle(ws, FIRST_ITEM_ROW + TEMPLATE_ITEM_ROWS - 1, r);
      for (const range of [`C${r}:D${r}`, `E${r}:F${r}`, `H${r}:I${r}`]) {
        try {
          ws.mergeCells(range);
        } catch {
          // already merged
        }
      }
    }
  }

  // Clear every item slot first — the template carries a sample row plus the
  // "nothing follows" filler that must never leak into a generated slip.
  for (let r = FIRST_ITEM_ROW; r < FIRST_ITEM_ROW + Math.max(TEMPLATE_ITEM_ROWS, items.length); r++) {
    for (const col of ["A", "B", "C", "D", "E", "F", "G", "H", "I"]) {
      ws.getCell(`${col}${r}`).value = null;
    }
  }

  // ── Header ────────────────────────────────────────────────────────────
  putCell(ws, "A6", `LGU : ${val(input.lgu) || "PROVINCE OF DAVAO ORIENTAL"}`);
  putCell(ws, "G6", `Fund : ${val(input.fund)}`);
  putCell(ws, "A8", `Division : ${val(input.division)}`);
  putCell(ws, "E8", `FPP Code: ${val(input.fppCode)}`);
  ws.getCell("A9").value = "Office :";
  putCell(ws, "B9", val(input.office) || "PGSO");
  ws.getCell("E9").value = "RIS No. : ";
  putCell(ws, "F9", val(input.risNo));
  ws.getCell("H9").value = "Date:";
  putCell(ws, "I9", val(input.date));
  fitText(ws, "F9");
  fitText(ws, "I9");

  // ── Item lines ────────────────────────────────────────────────────────
  items.forEach((item, i) => {
    const r = FIRST_ITEM_ROW + i;
    putCell(ws, `A${r}`, val(item.stockNo));
    putCell(ws, `B${r}`, val(item.unit));
    putCell(ws, `C${r}`, val(item.description));
    putCell(ws, `E${r}`, item.requisitionQty);
    putCell(ws, `G${r}`, item.issuanceQty);
    putCell(ws, `H${r}`, val(item.remarks));

    // Keep every value on one readable type size. Descriptions wrap inside
    // their merged C:D cell; everything else shrinks rather than spilling.
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = ws.getRow(r).getCell(c);
      const isDescription = c === 3 || c === 4;
      cell.font = { ...cell.font, name: "Century Gothic", size: 10, bold: false };
      cell.alignment = isDescription
        ? {
            ...cell.alignment,
            horizontal: "left",
            vertical: "middle",
            wrapText: true,
            shrinkToFit: false,
          }
        : {
            ...cell.alignment,
            horizontal: "center",
            vertical: "middle",
            wrapText: false,
            shrinkToFit: true,
          };
    }
    const lines = wrappedLines(val(item.description), 52);
    ws.getRow(r).height = Math.max(28, Math.min(72, lines * 12 + 12));
  });

  // "Nothing follows" marker directly under the last item when it fits in the
  // ruled item block; the template uses the merged description cell for it.
  const marker = FIRST_ITEM_ROW + items.length;
  if (items.length > 0 && marker <= FIRST_ITEM_ROW + TEMPLATE_ITEM_ROWS - 1) {
    putCell(ws, `C${marker}`, "****NOTHING FOLLOWS****");
    const cell = ws.getCell(`C${marker}`);
    cell.alignment = { ...cell.alignment, horizontal: "center", vertical: "middle" };
  }

  // ── Footer (shifted with the item overflow) ──────────────────────────
  const footer = (address: string) =>
    delta === 0 ? address : shiftRef(address, delta);

  ws.getCell(footer("A18")).value = val(input.purpose)
    ? `Purpose: ${val(input.purpose)}`
    : "Purpose: ";

  // Cleared template sample row 19-20 stays blank.
  for (const ref of ["C19", "B20"]) ws.getCell(footer(ref)).value = null;

  // Signatories — C = requested, D:H = approved and issued, I = received.
  ws.getCell(footer("C23")).value = val(input.requestedByName) || null;
  ws.getCell(footer("D23")).value = val(input.issuedByName) || null;
  ws.getCell(footer("I23")).value = val(input.receivedByName) || null;
  ws.getCell(footer("C24")).value = val(input.requestedByDesignation) || null;
  ws.getCell(footer("D24")).value = val(input.issuedByDesignation) || null;
  ws.getCell(footer("I24")).value = val(input.receivedByDesignation) || null;
  ws.getCell(footer("C25")).value = val(input.requestedByDate) || null;
  ws.getCell(footer("D25")).value = val(input.issuedByDate) || null;
  ws.getCell(footer("I25")).value = val(input.receivedByDate) || null;

  for (const ref of ["C23", "D23", "I23"]) {
    const cell = ws.getCell(footer(ref));
    cell.font = { ...cell.font, name: "Century Gothic", size: 10, bold: true };
    cell.alignment = {
      ...cell.alignment,
      horizontal: "center",
      vertical: "middle",
      shrinkToFit: true,
      wrapText: false,
    };
  }
  for (const ref of ["C24", "D24", "I24", "C25", "D25", "I25"]) {
    const cell = ws.getCell(footer(ref));
    cell.font = { ...cell.font, name: "Century Gothic", size: 9 };
    cell.alignment = {
      ...cell.alignment,
      horizontal: "center",
      vertical: "middle",
      shrinkToFit: true,
      wrapText: false,
    };
  }

  // ── Print setup ──────────────────────────────────────────────────────
  const lastRow = FOOTER_END + delta;
  ws.pageSetup.printArea = `A1:I${lastRow}`;
  ws.pageSetup.fitToPage = false;
  ws.pageSetup.scale = 85;
  ws.pageSetup.horizontalCentered = true;
  ws.pageSetup.margins = {
    ...ws.pageSetup.margins,
    left: 0.25,
    right: 0.25,
    top: 0.6,
    bottom: 0.6,
    header: 0,
    footer: 0,
  };

  return wb;
}

export async function buildRisBuffer(input: RisExcelInput): Promise<Buffer> {
  const wb = await buildRisWorkbook(input);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

export const BLANK_RIS_INPUT: RisExcelInput = {
  lgu: "PROVINCE OF DAVAO ORIENTAL",
  fund: "",
  division: "",
  fppCode: "",
  office: "PGSO",
  risNo: "",
  date: "",
  items: [],
  purpose: "",
  requestedByName: "",
  requestedByDesignation: "",
  requestedByDate: "",
  issuedByName: "",
  issuedByDesignation: "",
  issuedByDate: "",
  receivedByName: "",
  receivedByDesignation: "",
  receivedByDate: "",
};
