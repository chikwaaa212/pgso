import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Official ICS (Inventory Custodian Slip) workbook builder.
 *
 * The printable sheet is the client's own ICS template — seal, merged cells,
 * borders, fonts, hidden approval rows, paper size and layout all come from
 * `public/templates/ICS.xlsx`. We only write values into the existing cells,
 * so the PDF/XLSX preview matches the spreadsheet exactly (the same approach
 * as the PAR workbook).
 *
 * Template map (worksheet "ICS"):
 *   A7  LGU                     G8  "ICS No :" label / value
 *   A8  Fund
 *   rows 10-11  table header (A..H)
 *   rows 12-14  item lines (rows 13-14 ship hidden, unhidden when used)
 *   row 15      "Nothing follows" + TOTAL formula
 *   C23 supplier / C24 invoice / E24 date
 *   C25 PO / E25 date
 *   C26 PR / E26 date
 *   C27 account code
 *   A28 Received by: / D28 Issued by:
 *   A31 received-by name / D31 issued-by name
 *   A34 received-by position / D34 issued-by position
 *   A37 received-by date / D37 issued-by date
 *
 * When an issuance has more than three lines the footer block (rows 15-45)
 * is shifted down and the extra item rows copy the template's row style.
 */

export interface IcsExcelItem {
  quantity: string | number;
  unit: string;
  unitCost: string | number;
  totalCost: string | number;
  description: string;
  inventoryItemNo: string;
  /** Printed in column E. */
  dateAcquired?: string;
  estUsefulLife: string;
}

export interface IcsExcelInput {
  /** A7 — the LGU line. Defaults to the province when omitted. */
  entity: string;
  fundCluster: string;
  icsNo: string;
  /** Kept for callers that still pass it; the reference form has no header date. */
  docDate?: string;
  items: IcsExcelItem[];
  /** Supplier block. */
  supplier?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  poNo?: string;
  poDate?: string;
  prNo?: string;
  prDate?: string;
  accountCode?: string;
  /** "NOTE" line below the table. */
  purpose?: string;
  /** Approving governor; the template keeps its printed default when omitted. */
  governor?: string;
  /** Custodian side — the "Issued by:" block. */
  receivedFromName: string;
  receivedFromPosition: string;
  receivedFromDate: string;
  /** End-user side — the "Received by:" block. */
  receivedByName: string;
  receivedByPosition: string;
  receivedByDate: string;
}

export const ICS_ITEM_ROWS = 3;

const TEMPLATE_PATH = path.join(process.cwd(), "public", "templates", "ICS.xlsx");
const FIRST_ITEM_ROW = 12;
const TEMPLATE_ITEM_ROWS = 3;
const FOOTER_START = 15;
const FOOTER_END = 45;
const LAST_COL = 8;
const LAST_COL_LETTER = "H";

let templatePromise: Promise<Buffer> | null = null;

function loadTemplate(): Promise<Buffer> {
  if (!templatePromise) {
    templatePromise = readFile(TEMPLATE_PATH).catch((e) => {
      // Do not cache a rejected promise — the next request may succeed.
      templatePromise = null;
      throw e;
    });
  }
  return templatePromise;
}

function val(v: string | null | undefined): string {
  return v?.trim() ? v.trim() : "";
}

function money(v: string | number | null | undefined): number | string {
  if (v === null || v === undefined || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) ? n : String(v);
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

function colNumber(col: string): number {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Parse "A31" / "D31:H31" into 1-based row/column bounds. */
function parseRange(ref: string): {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
} {
  const [start, end = start] = ref.split(":");
  const a = start.match(/^([A-Z]+)(\d+)$/);
  const b = end.match(/^([A-Z]+)(\d+)$/);
  if (!a || !b) return { r1: Number.NaN, c1: Number.NaN, r2: Number.NaN, c2: Number.NaN };
  return {
    r1: Number(a[2]),
    c1: colNumber(a[1]),
    r2: Number(b[2]),
    c2: colNumber(b[1]),
  };
}

interface CellSnap {
  value: ExcelJS.CellValue;
  style: Partial<ExcelJS.Style>;
  height: number | undefined;
  hidden: boolean;
}

/**
 * Move rows 15-45 down by `delta` rows, keeping values, styles, row heights,
 * hidden flags and merged ranges. Image anchors live above this block and are
 * not affected.
 */
function shiftFooter(ws: ExcelJS.Worksheet, delta: number) {
  if (delta <= 0) return;

  const merges = (ws.model.merges ?? []).filter(
    (ref) => rowOf(ref) >= FOOTER_START
  );
  const snaps: CellSnap[] = [];
  for (let r = FOOTER_START; r <= FOOTER_END; r++) {
    const row = ws.getRow(r);
    const height = row.height;
    const hidden = Boolean(row.hidden);
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = row.getCell(c);
      snaps.push({
        value: cell.value ?? null,
        style: JSON.parse(JSON.stringify(cell.style ?? {})) as Partial<ExcelJS.Style>,
        height,
        hidden,
      });
    }
  }

  for (const ref of merges) ws.unMergeCells(ref);

  // Clear the old block so no stray borders remain behind the new one.
  for (let r = FOOTER_START; r <= FOOTER_END; r++) {
    const row = ws.getRow(r);
    row.hidden = false;
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = row.getCell(c);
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
    const last = snaps[i - 1];
    if (last?.height !== undefined) targetRow.height = last.height;
    targetRow.hidden = last?.hidden ?? false;
  }

  for (const ref of merges) ws.mergeCells(shiftRef(ref, delta));

  // ExcelJS drops the borders of a merged range's non-master cells when the
  // range is rebuilt, which broke the signature block's centre divider and the
  // form's right edge whenever the footer was shifted down for extra items.
  // Re-apply the original outer edges to the (shifted) master cell: the range
  // renders from the master, so it must carry its own left/right/top/bottom.
  const snapAt = (r: number, c: number): CellSnap | undefined =>
    snaps[(r - FOOTER_START) * LAST_COL + (c - 1)];
  for (const ref of merges) {
    const { r1, c1, r2, c2 } = parseRange(ref);
    if (!Number.isFinite(r1)) continue;
    const master = ws.getCell(shiftRef(ref.split(":")[0], delta));
    const border = { ...master.border };
    const left = snapAt(r1, c1)?.style.border?.left;
    const right = snapAt(r2, c2)?.style.border?.right ?? snapAt(r1, c2)?.style.border?.right;
    const top = snapAt(r1, c1)?.style.border?.top;
    const bottom = snapAt(r2, c1)?.style.border?.bottom;
    if (left) border.left = left;
    if (right) border.right = right;
    if (top) border.top = top;
    if (bottom) border.bottom = bottom;
    master.border = border;
  }
}

/** Copy one template item row's style and height to a new row. */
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
  target.hidden = false;
}

/**
 * Keep operator-entered text inside its own column instead of letting a long
 * supplier or reference number spill across the neighbouring cells.
 */
function fitText(ws: ExcelJS.Worksheet, address: string) {
  const cell = ws.getCell(address);
  if (cell.value === null || cell.value === undefined || cell.value === "") {
    return;
  }
  cell.alignment = { ...cell.alignment, shrinkToFit: true, wrapText: false };
}

function putCell(ws: ExcelJS.Worksheet, address: string, value: string | number) {
  if (value === null || value === undefined || value === "") return;
  ws.getCell(address).value = value;
}

function putMoney(ws: ExcelJS.Worksheet, address: string, value: number | string) {
  if (value === "") return;
  const cell = ws.getCell(address);
  cell.value = value;
  cell.numFmt = "#,##0.00";
}

function wrappedLines(value: string, perLine: number): number {
  if (!value) return 1;
  return value.split(/\r?\n/).reduce((total, part) => {
    return total + Math.max(1, Math.ceil(part.length / perLine));
  }, 0);
}

export async function buildIcsWorkbook(
  input: IcsExcelInput
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const template = await loadTemplate();
  await wb.xlsx.load(template as never);
  const ws = wb.getWorksheet("ICS") ?? wb.worksheets[0];
  if (!ws) throw new Error("ICS template is missing its worksheet.");

  const items = input.items.filter(Boolean);
  const extraRows = Math.max(0, items.length - TEMPLATE_ITEM_ROWS);

  // Make room for issuances with more than three lines before writing any
  // values, so the item rows and the footer never overlap.
  if (extraRows > 0) shiftFooter(ws, extraRows);

  // ── Header ────────────────────────────────────────────────────────────
  const lgu = val(input.entity) || "Province of Davao Oriental";
  putCell(ws, "A7", `LGU:  ${lgu}`);
  if (val(input.fundCluster)) {
    putCell(ws, "A8", `Fund : ${val(input.fundCluster)}`);
  }
  if (val(input.icsNo)) {
    putCell(ws, "G8", `ICS No : ${val(input.icsNo)}`);
  }
  fitText(ws, "G8");

  // ── Item lines ────────────────────────────────────────────────────────
  const totalRows = Math.max(TEMPLATE_ITEM_ROWS, items.length);
  let grandTotal = 0;
  for (let i = 0; i < totalRows; i++) {
    const r = FIRST_ITEM_ROW + i;
    if (i >= TEMPLATE_ITEM_ROWS) copyItemRowStyle(ws, FIRST_ITEM_ROW, r);
    // Rows 13-14 ship hidden in the template; reveal them when they carry a
    // line so multi-item documents print every row.
    ws.getRow(r).hidden = false;

    const item = items[i];
    if (!item) {
      for (let c = 1; c <= LAST_COL; c++) {
        ws.getRow(r).getCell(c).value = null;
      }
      ws.getRow(r).height = ws.getRow(FIRST_ITEM_ROW).height ?? 32.25;
      continue;
    }

    putCell(ws, `A${r}`, item.quantity);
    putCell(ws, `B${r}`, val(item.unit));
    putCell(ws, `C${r}`, val(item.description));
    putCell(ws, `D${r}`, val(item.inventoryItemNo));
    putCell(ws, `E${r}`, val(item.dateAcquired));
    putMoney(ws, `F${r}`, money(item.unitCost));
    putMoney(ws, `G${r}`, money(item.totalCost));
    putCell(ws, `H${r}`, val(item.estUsefulLife));

    const qty = Number(item.quantity);
    const unitCost = Number(item.unitCost);
    if (Number.isFinite(qty) && Number.isFinite(unitCost)) {
      ws.getCell(`G${r}`).value = {
        formula: `SUM(F${r}*A${r})`,
        result: qty * unitCost,
      };
    }
    grandTotal += Number(item.totalCost) || qty * (unitCost || 0) || 0;

    // Long descriptions wrap inside column C; grow the ruled row just enough
    // that every wrapped line stays inside it.
    const lines = wrappedLines(val(item.description), 38);
    ws.getRow(r).height = Math.max(32.25, lines * 13 + 6);
  }

  // ── TOTAL row ─────────────────────────────────────────────────────────
  const footer = FOOTER_START + extraRows;
  const totalCell = ws.getCell(`G${footer}`);
  if (items.length > 0) {
    totalCell.value = {
      formula: `SUM(G${FIRST_ITEM_ROW}:G${footer - 1})`,
      result: grandTotal,
    };
    totalCell.numFmt = "#,##0.00";
  } else {
    totalCell.value = null;
  }

  // Every footer cell below the item table moves with the footer.
  const at = (address: string) =>
    extraRows === 0 ? address : shiftRef(address, extraRows);

  // ── NOTE line ─────────────────────────────────────────────────────────
  ws.getCell(at("C16")).value = val(input.purpose) || null;

  // The template keeps the approving authority hidden on the printed sheet.
  if (val(input.governor)) {
    const governorCell = ws.getCell(at("D19"));
    governorCell.value = val(input.governor);
  }

  // ── Supplier block ────────────────────────────────────────────────────
  // Client preference: the supplier / invoice / PO / PR / account-code block
  // reads as one continuous label → value row. The supplied sheet keeps a
  // vertical divider between the label and the value (and only merges A:B on
  // the PR# / ACCOUNT CODE rows), which looks like a stray rule cutting the
  // labels. Join A:B on every label row and drop the label/value divider.
  for (const row of [23, 24, 25]) {
    const ref = `A${row + extraRows}:B${row + extraRows}`;
    if (!(ws.model.merges ?? []).includes(ref)) ws.mergeCells(ref);
  }
  for (const row of [23, 24, 25, 26, 27]) {
    const r = row + extraRows;
    const labelEnd = ws.getCell(`B${r}`);
    labelEnd.border = {
      left: labelEnd.border?.left,
      top: labelEnd.border?.top,
      bottom: labelEnd.border?.bottom,
    };
    const valueStart = ws.getCell(`C${r}`);
    valueStart.border = {
      top: valueStart.border?.top,
      right: valueStart.border?.right,
      bottom: valueStart.border?.bottom,
    };
  }

  putCell(ws, at("C23"), val(input.supplier));
  fitText(ws, at("C23"));
  putCell(ws, at("C24"), val(input.invoiceNo));
  fitText(ws, at("C24"));
  putCell(ws, at("E24"), val(input.invoiceDate));
  fitText(ws, at("E24"));
  putCell(ws, at("C25"), val(input.poNo));
  fitText(ws, at("C25"));
  putCell(ws, at("E25"), val(input.poDate));
  fitText(ws, at("E25"));
  putCell(ws, at("C26"), val(input.prNo));
  fitText(ws, at("C26"));
  putCell(ws, at("E26"), val(input.prDate));
  fitText(ws, at("E26"));
  putCell(ws, at("C27"), val(input.accountCode));
  fitText(ws, at("C27"));

  // ── Signatures ────────────────────────────────────────────────────────
  // Received by (end user) sits on the left; Issued by (custodian) on the
  // right. Names replace the ruled lines only when the record has one.
  if (val(input.receivedByName)) {
    putCell(ws, at("A31"), val(input.receivedByName));
    fitText(ws, at("A31"));
  }
  if (val(input.receivedFromName)) {
    putCell(ws, at("D31"), val(input.receivedFromName));
    fitText(ws, at("D31"));
  }
  if (val(input.receivedByPosition)) {
    putCell(ws, at("A34"), val(input.receivedByPosition));
    fitText(ws, at("A34"));
  }
  if (val(input.receivedFromPosition)) {
    putCell(ws, at("D34"), val(input.receivedFromPosition));
    fitText(ws, at("D34"));
  }
  if (val(input.receivedByDate)) {
    putCell(ws, at("A36"), val(input.receivedByDate));
    fitText(ws, at("A36"));
  }
  if (val(input.receivedFromDate)) {
    putCell(ws, at("D36"), val(input.receivedFromDate));
    fitText(ws, at("D36"));
  }

  // ── Print setup ──────────────────────────────────────────────────────
  const lastRow = FOOTER_END + extraRows;
  ws.pageSetup.printArea = `A1:${LAST_COL_LETTER}${lastRow}`;
  ws.pageSetup.fitToPage = true;
  ws.pageSetup.fitToWidth = 1;
  ws.pageSetup.fitToHeight = 1;
  ws.pageSetup.horizontalCentered = true;

  return wb;
}

export async function buildIcsBuffer(input: IcsExcelInput): Promise<Buffer> {
  const wb = await buildIcsWorkbook(input);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

export const BLANK_ICS_INPUT: IcsExcelInput = {
  entity: "",
  fundCluster: "",
  icsNo: "",
  docDate: "",
  items: [],
  supplier: "",
  invoiceNo: "",
  invoiceDate: "",
  poNo: "",
  poDate: "",
  prNo: "",
  prDate: "",
  accountCode: "",
  purpose: "",
  governor: "",
  receivedFromName: "",
  receivedFromPosition: "",
  receivedFromDate: "",
  receivedByName: "",
  receivedByPosition: "",
  receivedByDate: "",
};
