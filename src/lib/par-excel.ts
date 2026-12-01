import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Official PAR (Property Acknowledgment Receipt) workbook builder.
 *
 * The printable sheet is the client's own `PAR.xlsx` template — logo,
 * merged cells, borders, fonts, paper size and layout all come from that
 * file. We only write values into the existing cells, so the PDF/XLSX
 * preview matches the spreadsheet.
 *
 * Template map (worksheet "PAR"):
 *   A7  LGU                     G8  "PAR No.:" label / H8 value
 *   A8  Fund
 *   row 9  table header (A..H)
 *   rows 10-12  item lines (the template ships three ruled rows)
 *   D13 "Nothing follows"
 *   C14 note: / D14 purpose
 *   A15 supplier / C15:E15 value
 *   A16 invoice / C16:D16 value / E16 date / F16:G16 value
 *   A17 PO / C17:D17 value / E17 date / F17:H17 value
 *   A18 PR / C18:D18 value / E18 date / F18 value
 *   A19 DV / C19:D19 value
 *   A20 CAFOA / C20 value
 *   A21 tracking / C21:D21 value
 *   A22 account code / C22 value
 *   E21 Governor name / E22 "Governor" designation
 *   A23 received by / E23 issued by
 *   A24 received name / E24 issued name
 *   A28 received position / E28 issued position
 *   A30 received date / E30 issued date
 *
 * When an issuance has more than three lines the footer block (rows 13-31)
 * is shifted down and the extra item rows copy the template's row style.
 */

export interface ParExcelItem {
  itemNo?: string | number;
  quantity: string | number;
  unit: string;
  description: string;
  propertyNo: string;
  dateAcquired: string;
  unitPrice?: string | number;
  amount: string | number;
}

export interface ParExcelInput {
  /** A7 — defaults to the province when omitted. */
  lgu?: string;
  fundCluster: string;
  parNo: string;
  items: ParExcelItem[];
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
  receivedName: string;
  receivedPosition: string;
  receivedDate: string;
  issuedName: string;
  issuedPosition: string;
  issuedDate: string;
}

const TEMPLATE_PATH = path.join(process.cwd(), "public", "templates", "PAR.xlsx");
const FIRST_ITEM_ROW = 10;
const TEMPLATE_ITEM_ROWS = 3;
const FOOTER_START = 13;
const FOOTER_END = 31;
const LAST_COL = 8;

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

function money(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "";
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return new Intl.NumberFormat("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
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

/**
 * Move rows 13-31 down by `delta` rows, keeping values, styles, row
 * heights and merged ranges. Image anchors live on row 0 and are not
 * affected.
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

  // Clear the old block so no stray borders remain behind the new one.
  for (let r = FOOTER_START; r <= FOOTER_END; r++) {
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = ws.getRow(r).getCell(c);
      cell.value = null;
      cell.style = {};
    }
  }

  let i = 0;
  for (let r = FOOTER_START; r <= FOOTER_END; r++) {
    const targetRow = r + delta;
    const row = ws.getRow(targetRow);
    for (let c = 1; c <= LAST_COL; c++) {
      const snap = snaps[i++];
      const cell = row.getCell(c);
      cell.value = snap.value;
      cell.style = snap.style;
    }
    const height = snaps[i - 1]?.height;
    if (height !== undefined) row.height = height;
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

function putCell(ws: ExcelJS.Worksheet, address: string, value: string | number) {
  if (value === null || value === undefined || value === "") return;
  const cell = ws.getCell(address);
  cell.value = value;
}

/**
 * Keep operator-entered text inside its own column. Without this a long LGU,
 * supplier or reference number spills across the neighbouring cells (and off
 * the printed page), which is what made the preview look broken.
 */
function fitText(
  ws: ExcelJS.Worksheet,
  address: string,
  size?: number
) {
  const cell = ws.getCell(address);
  if (cell.value === null || cell.value === undefined || cell.value === "") {
    return;
  }
  cell.alignment = { ...cell.alignment, shrinkToFit: true, wrapText: false };
  if (size) cell.font = { ...cell.font, size };
}

export async function buildParWorkbook(
  input: ParExcelInput
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const template = await loadTemplate();
  await wb.xlsx.load(template as never);
  const ws = wb.getWorksheet("PAR") ?? wb.worksheets[0];
  if (!ws) throw new Error("PAR template is missing its worksheet.");

  const items = input.items.filter(Boolean);
  const extraRows = Math.max(0, items.length - TEMPLATE_ITEM_ROWS);

  // Make room for issuances with more than three lines before writing any
  // values, so the item rows and the footer never overlap.
  if (extraRows > 0) shiftFooter(ws, extraRows);

  // The template carries a stray broken formula outside the form; never let
  // it print in a generated document.
  ws.getCell("J13").value = null;

  // Scrub stray quote/backtick marks the template leaves behind so they never
  // show up in a generated receipt.
  for (let r = 1; r <= FOOTER_END + extraRows; r++) {
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = ws.getRow(r).getCell(c);
      if (
        typeof cell.value === "string" &&
        /^[`'’‘"“”]+$/.test(cell.value.trim())
      ) {
        cell.value = null;
      }
    }
  }

  // ── Header ────────────────────────────────────────────────────────────
  const lgu = val(input.lgu) || "PROVINCE OF DAVAO ORIENTAL";
  // The template leaves a stray backtick in E7 and keeps the LGU line in a
  // single narrow cell, so a long province name runs into the table edge.
  // Clear the stray mark and give the line the full width of the form.
  ws.getCell("E7").value = null;
  try {
    ws.mergeCells("A7:H7");
  } catch {
    // already merged
  }
  putCell(ws, "A7", `LGU : ${lgu}`);
  if (val(input.fundCluster)) {
    putCell(ws, "A8", `Fund : ${val(input.fundCluster)}`);
  }
  // The template prints the "PAR No.:" label in G8; the value belongs in H8.
  if (val(input.parNo)) {
    putCell(ws, "H8", val(input.parNo));
  }
  // PAR No. sits against the right edge, so clamp it inside its cell.
  fitText(ws, "H8");

  // The template's fixed 90% scale clips the "Total Amount" column in
  // LibreOffice, so print the form at a slightly smaller scale that still
  // fills the page. The template stores styling down to row 1000, so pin the
  // print area to the real form.
  ws.pageSetup.printArea = `A1:H${FOOTER_END + extraRows}`;
  ws.pageSetup.fitToPage = false;
  ws.pageSetup.scale = 85;
  // The form is narrower than the printable width, so without centring it sits
  // against the left edge and the right gutter is visibly wider. Equal left and
  // right margins keep the printed sheet balanced.
  ws.pageSetup.horizontalCentered = true;
  ws.pageSetup.margins = {
    ...ws.pageSetup.margins,
    left: 0.25,
    right: 0.25,
    top: 0.75,
    bottom: 0.75,
    header: 0,
    footer: 0,
  };

  // The template's header row is 14.25pt tall while several labels wrap to
  // two lines ("Property Number", "Date Acquired", "Total Amount"). Give it
  // enough height so the labels never overlap the first item row.
  const headerRow = ws.getRow(9);
  headerRow.height = 30;
  for (let c = 1; c <= LAST_COL; c++) {
    const cell = headerRow.getCell(c);
    cell.alignment = {
      ...cell.alignment,
      vertical: "middle",
      wrapText: true,
    };
  }

  // ── Item lines ────────────────────────────────────────────────────────
  items.forEach((item, i) => {
    const r = FIRST_ITEM_ROW + i;
    if (i >= TEMPLATE_ITEM_ROWS) copyItemRowStyle(ws, FIRST_ITEM_ROW, r);
    putCell(ws, `A${r}`, item.itemNo ?? i + 1);
    putCell(ws, `B${r}`, item.quantity);
    putCell(ws, `C${r}`, val(item.unit));
    putCell(ws, `D${r}`, val(item.description));
    putCell(ws, `E${r}`, val(item.propertyNo));
    putCell(ws, `F${r}`, val(item.dateAcquired));
    putCell(ws, `G${r}`, money(item.unitPrice));
    putCell(ws, `H${r}`, money(item.amount));
    // The template mixes 10pt, 11pt, 12pt and bold across the item columns, so
    // the operator's values ended up different sizes and weights. Use one
    // readable font for every value; long text shrinks inside its own cell
    // instead of changing the type size or spilling into the next column.
    for (let c = 1; c <= LAST_COL; c++) {
      const cell = ws.getRow(r).getCell(c);
      cell.font = { ...cell.font, name: "Century Gothic", size: 11, bold: false };
      cell.alignment =
        c === 4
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
  });

  // Every footer cell below the item table moves with the footer.
  const footer = (address: string) =>
    extraRows === 0 ? address : shiftRef(address, extraRows);

  // ── Purpose / use ─────────────────────────────────────────────────────
  // The template ships a sample line here; replace it with the real purpose
  // and clear the sample when the operator leaves it blank.
  ws.getCell(footer("D14")).value = val(input.purpose) || null;
  // The template's "Nothing follows" filler is not part of a real receipt.
  ws.getCell(footer("D13")).value = null;

  // ── Supplier block ────────────────────────────────────────────────────
  putCell(ws, footer("C15"), val(input.supplier));
  putCell(ws, footer("C16"), val(input.invoiceNo));
  putCell(ws, footer("F16"), val(input.invoiceDate));
  putCell(ws, footer("C17"), val(input.poNo));
  putCell(ws, footer("F17"), val(input.poDate));
  putCell(ws, footer("C18"), val(input.prNo));
  putCell(ws, footer("F18"), val(input.prDate));
  putCell(ws, footer("C19"), val(input.dvNo));
  putCell(ws, footer("C20"), val(input.cafoaNo));
  putCell(ws, footer("C21"), val(input.trackingNo));
  putCell(ws, footer("C22"), val(input.accountCode));

  // Keep every reference value inside its own box. Supplier names and long
  // PO/PR/DV numbers otherwise run into the DATE column or off the page.
  for (const ref of [
    "C15",
    "C16",
    "F16",
    "C17",
    "F17",
    "C18",
    "F18",
    "C19",
    "C20",
    "C21",
    "C22",
  ]) {
    fitText(ws, footer(ref));
  }

  // ── Signatures ────────────────────────────────────────────────────────
  // Names sit above the ruled signature lines; positions replace the ruled
  // position line (or keep the template's printed designation). The
  // Governor's printed name sits on the "Approved for Issuance" line and
  // keeps the template's printed "Governor" designation below it.
  if (val(input.governor)) putCell(ws, footer("E21"), val(input.governor));
  // Give each name the same full-width band as its signature line so it can
  // sit centred over the line instead of hugging the left edge. The template
  // merges only A:C on the left while the line spans A:D, so widen it.
  const nameRow = 24 + extraRows;
  try {
    ws.unMergeCells(`A${nameRow}:C${nameRow}`);
  } catch {
    // not merged
  }
  try {
    ws.mergeCells(`A${nameRow}:D${nameRow}`);
  } catch {
    // already merged
  }
  try {
    ws.mergeCells(`E${nameRow}:H${nameRow}`);
  } catch {
    // already merged
  }
  putCell(ws, footer("A24"), val(input.receivedName));
  putCell(ws, footer("E24"), val(input.issuedName));
  fitText(ws, footer("E21"));

  // Mirror the ruled signature line above "Signature Over Printed Name". The
  // template only draws it on the received-by side, so the issued-by side had
  // no line for the custodian to sign on.
  const signatureRule = ws.getCell(footer("A25")).value;
  if (signatureRule !== null && signatureRule !== undefined) {
    putCell(ws, footer("E25"), String(signatureRule));
    const source = ws.getCell(footer("A25"));
    const target = ws.getCell(footer("E25"));
    target.font = { ...source.font };
    target.alignment = { ...source.alignment };
  }

  // The name cells are single-height rows that let a normal name run across
  // the empty space; give both signatories the same type and centre them over
  // their ruled lines. Only clamp values long enough to leave the page.
  for (const ref of ["A24", "E24"]) {
    const cell = ws.getCell(footer(ref));
    cell.font = { ...cell.font, name: "Century Gothic", size: 12, bold: true };
    cell.alignment = {
      ...cell.alignment,
      horizontal: "center",
      // Seat the name on the ruled line below it instead of floating in the
      // middle of a tall row.
      vertical: "bottom",
    };
    if (typeof cell.value === "string" && cell.value.length > 22) {
      fitText(ws, footer(ref));
    }
  }
  if (val(input.receivedPosition)) {
    putCell(ws, footer("A28"), val(input.receivedPosition));
  }
  if (val(input.issuedPosition)) {
    putCell(ws, footer("E28"), val(input.issuedPosition));
  }
  fitText(ws, footer("A28"));
  fitText(ws, footer("E28"));

  // The received date is centred across the whole left block; the issued date
  // lived in one narrow cell, so it printed against the left edge. Give it the
  // same full-width merged cell so both dates line up under their signatures.
  const dateRow = 30 + extraRows;
  try {
    ws.mergeCells(`E${dateRow}:H${dateRow}`);
  } catch {
    // already merged
  }
  // Re-apply the outer edges: ExcelJS promotes the master cell's left border
  // when merging, which otherwise leaves the right edge of the form open. The
  // merged region draws from the master cell, so set both edges there.
  const dateFirst = ws.getCell(`E${dateRow}`);
  dateFirst.border = {
    ...dateFirst.border,
    left: { style: "thin" },
    right: { style: "thin" },
  };
  putCell(ws, footer("A30"), val(input.receivedDate));
  putCell(ws, footer("E30"), val(input.issuedDate));

  // The date row inherits the template's 16pt style but is only 14.25pt tall,
  // so a filled date collides with the "Position/Office" line above. Give the
  // row room and use the same size as the rest of the signature block.
  const dateRowNumber = 30 + extraRows;
  ws.getRow(dateRowNumber).height = 22;
  for (const address of [footer("A30"), footer("E30")]) {
    const cell = ws.getCell(address);
    cell.font = { ...cell.font, size: 12 };
    cell.alignment = {
      ...cell.alignment,
      vertical: "middle",
      horizontal: "center",
      shrinkToFit: true,
      wrapText: false,
    };
  }

  // Moving the footer (and materialising merged ranges) can drop the right edge
  // of the form. The sheet is a closed box, so re-assert the outer border on
  // every footer row — on the merged master when the row spans E:H.
  for (let r = FOOTER_START; r <= FOOTER_END + extraRows; r++) {
    const cell = ws.getCell(`H${r}`);
    const target = cell.isMerged ? ws.getCell(cell.master.address) : cell;
    target.border = { ...target.border, right: { style: "thin" } };
  }

  return wb;
}

export async function buildParBuffer(input: ParExcelInput): Promise<Buffer> {
  const wb = await buildParWorkbook(input);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

export const BLANK_PAR_INPUT: ParExcelInput = {
  lgu: "PROVINCE OF DAVAO ORIENTAL",
  fundCluster: "",
  parNo: "",
  items: [],
  supplier: "",
  invoiceNo: "",
  invoiceDate: "",
  poNo: "",
  poDate: "",
  prNo: "",
  prDate: "",
  dvNo: "",
  cafoaNo: "",
  trackingNo: "",
  accountCode: "",
  purpose: "",
  governor: "",
  receivedName: "",
  receivedPosition: "",
  receivedDate: "",
  issuedName: "",
  issuedPosition: "",
  issuedDate: "",
};
