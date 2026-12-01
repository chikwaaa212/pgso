import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Official AIR (Acceptance and Inspection Report, Appendix 50) workbook.
 *
 * The printable sheet is the client's own ACCEPTANCE template — title, LGU /
 * Fund bar, ruled header block, item grid, purpose line and the
 * Acceptance/Inspection signature block all come from
 * `public/templates/AIR.xlsx` (the client's ACCEPTANCE sheet).
 * We only write values into the existing cells, so the XLSX/PDF preview matches
 * the spreadsheet exactly (same approach as the PAR and ICS workbooks).
 *
 * 6 columns: A = Stock/Property No. · B = Description · C = Unit ·
 * D = Quantity · E = Unit Cost · F = Total Cost.
 *
 * The template ships with three item rows (12-14). A delivery with more lines
 * inserts extra rows before the Purpose row, copying the ruled item style, so
 * a 20-item delivery prints 20 rows instead of being clipped.
 */

export interface AirExcelItem {
  stockNo: string;
  description: string;
  unit: string;
  qty: string | number;
  /** Unit cost; numbers print right-aligned with 2 decimals. */
  unitCost?: string | number;
  /** Line total (unit cost × received qty). Recomputed when absent. */
  totalCost?: string | number;
}

export interface AirExcelInput {
  entity: string;
  supplier: string;
  poNoDate: string;
  department: string;
  rcCode: string;
  fundCluster: string;
  iarNo: string;
  iarDate: string;
  invoiceNo: string;
  invoiceDate: string;
  items: AirExcelItem[];
  /** Printed on the "Purpose:" line. */
  purpose?: string;
  dateInspected: string;
  inspectorName: string;
  inspectionPassed: boolean;
  dateReceived: string;
  complete: boolean;
  partial: boolean;
  custodianName: string;
}

/** Minimum ruled item rows kept even for a 1–2 line delivery. */
export const AIR_ITEM_ROWS = 10;

const TEMPLATE_PATH = path.join(
  process.cwd(),
  "public",
  "templates",
  "AIR.xlsx"
);

const FIRST_ITEM_ROW = 12;
const TEMPLATE_ITEM_ROWS = 3;
const PURPOSE_ROW = 15;
const LAST_COL = 6;
const LAST_COL_LETTER = "F";
const MONEY_FMT = "#,##0.00";

const BORDER_COLOR: Partial<ExcelJS.Color> = { argb: "FF000000" };
const MEDIUM: Partial<ExcelJS.Border> = {
  style: "medium",
  color: BORDER_COLOR,
};
const THIN: Partial<ExcelJS.Border> = { style: "thin", color: BORDER_COLOR };

/** Item-row grid: medium edges, thin rules, exactly like the template. */
function itemBorders(col: number) {
  return {
    left: col === 1 ? MEDIUM : THIN,
    right: col === LAST_COL ? MEDIUM : THIN,
    top: THIN,
    bottom: THIN,
  };
}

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

function num(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(v.replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

function putValue(
  ws: ExcelJS.Worksheet,
  address: string,
  value: string | number | null | undefined
) {
  const cell = ws.getCell(address);
  cell.value =
    value === null || value === undefined
      ? null
      : (value as ExcelJS.CellValue);
  return cell;
}

/** Write text without letting long values spill into the next column. */
function putText(
  ws: ExcelJS.Worksheet,
  address: string,
  value: string,
  opts: { shrink?: boolean } = {}
) {
  const cell = putValue(ws, address, value || null);
  if (value && opts.shrink) {
    cell.alignment = { ...cell.alignment, shrinkToFit: true, wrapText: false };
  }
  return cell;
}

function putMoney(
  ws: ExcelJS.Worksheet,
  address: string,
  value: number | null
) {
  const cell = ws.getCell(address);
  if (value === null) {
    cell.value = null;
    return cell;
  }
  cell.value = value;
  cell.numFmt = MONEY_FMT;
  return cell;
}

/**
 * The shipped sheet keeps a few stray B:C / E:F merges inside the blank item
 * lines (left over from the filled sample). Item values would land in merged
 * cells, so drop those merges and repaint a consistent 6-column grid.
 */
function normalizeItemRow(ws: ExcelJS.Worksheet, row: number) {
  for (const ref of [`B${row}:C${row}`, `E${row}:F${row}`]) {
    if ((ws.model.merges ?? []).includes(ref)) ws.unMergeCells(ref);
  }
  for (let col = 1; col <= LAST_COL; col++) {
    const cell = ws.getRow(row).getCell(col);
    cell.border = itemBorders(col);
    cell.alignment = {
      vertical: "middle",
      wrapText: true,
      horizontal: col === 2 ? "left" : col === 5 || col === 6 ? "right" : "center",
    };
  }
}

/** Copy one finished item row's look onto an inserted row. */
function copyItemRowStyle(
  ws: ExcelJS.Worksheet,
  sourceRow: number,
  targetRow: number
) {
  const source = ws.getRow(sourceRow);
  const target = ws.getRow(targetRow);
  for (let col = 1; col <= LAST_COL; col++) {
    const cell = source.getCell(col);
    target.getCell(col).style = JSON.parse(
      JSON.stringify(cell.style ?? {})
    ) as Partial<ExcelJS.Style>;
  }
  target.height = source.height;
}

function rowOf(ref: string): number {
  const m = ref.match(/^[A-Z]+(\d+)(?::[A-Z]+\d+)?$/);
  return m ? Number(m[1]) : Number.NaN;
}

/** Deleted sample rows are merged and only reserved for the sample form. */

/**
 * Insert `count` blank rows at `at`, moving values, styles, heights and the
 * merges below the insertion point down. ExcelJS shifts merges itself but
 * leaves the anchors stale, so rebuild them from the saved ranges.
 */
function insertRows(ws: ExcelJS.Worksheet, at: number, count: number) {
  if (count <= 0) return;
  const shifted = (ws.model.merges ?? []).filter((ref) => rowOf(ref) >= at);
  for (const ref of shifted) ws.unMergeCells(ref);
  ws.spliceRows(at, 0, ...Array.from({ length: count }, () => []));
  for (const ref of shifted) {
    ws.mergeCells(
      ref.replace(/([A-Z]+)(\d+)/g, (_, col: string, row: string) => {
        return `${col}${Number(row) + count}`;
      })
    );
  }
}

function wrappedLines(value: string, perLine: number): number {
  if (!value) return 1;
  return value
    .split(/\r?\n/)
    .reduce(
      (total, part) => total + Math.max(1, Math.ceil(part.length / perLine)),
      0
    );
}

/** The template date cells carry underscores; replace, never append. */
function dateLine(label: string, value: string) {
  return `${label} ${value || "________________________"}`;
}

export async function buildAirWorkbook(
  input: AirExcelInput
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const template = await loadTemplate();
  await wb.xlsx.load(template as never);
  const ws = wb.getWorksheet("ACCEPTANCE ") ?? wb.worksheets[0];
  if (!ws) throw new Error("AIR template is missing its worksheet.");

  const items = input.items.filter(Boolean);
  const totalRows = Math.max(AIR_ITEM_ROWS, items.length);
  const extraRows = Math.max(0, totalRows - TEMPLATE_ITEM_ROWS);

  // Drop the sample's stray item merges before shifting anything, then make
  // room for deliveries with more than three lines.
  for (let i = 0; i < TEMPLATE_ITEM_ROWS; i++) {
    normalizeItemRow(ws, FIRST_ITEM_ROW + i);
  }
  if (extraRows > 0) insertRows(ws, PURPOSE_ROW, extraRows);

  // ── Header ────────────────────────────────────────────────────────────
  putText(ws, "A4", `LGU : ${val(input.entity) || "PROVINCE OF DAVAO ORIENTAL"}`, {
    shrink: true,
  });
  putText(ws, "D4", `Fund  : ${val(input.fundCluster)}`, { shrink: true });
  putText(ws, "B6", val(input.supplier), { shrink: true });
  putText(ws, "E6", val(input.iarNo), { shrink: true });
  putText(ws, "B7", val(input.poNoDate), { shrink: true });
  putText(ws, "E7", val(input.iarDate), { shrink: true });
  putText(
    ws,
    "A8",
    ` Requisitioning Office/Dept. : ${val(input.department) || "PGSO"}`,
    { shrink: true }
  );
  putText(ws, "E8", val(input.invoiceNo), { shrink: true });
  putText(ws, "E9", val(input.invoiceDate), { shrink: true });

  // ── Item lines ────────────────────────────────────────────────────────
  const lastItemRow = FIRST_ITEM_ROW + totalRows - 1;
  for (let i = 0; i < totalRows; i++) {
    const r = FIRST_ITEM_ROW + i;
    const row = ws.getRow(r);
    if (r > FIRST_ITEM_ROW + TEMPLATE_ITEM_ROWS - 1) {
      copyItemRowStyle(ws, FIRST_ITEM_ROW, r);
    }
    row.hidden = false;

    const item = items[i];
    if (!item) {
      for (let col = 1; col <= LAST_COL; col++) row.getCell(col).value = null;
      row.height = 26;
      continue;
    }

    putText(ws, `A${r}`, val(item.stockNo), { shrink: true });
    putText(ws, `B${r}`, val(item.description));
    putText(ws, `C${r}`, val(item.unit), { shrink: true });
    putValue(ws, `D${r}`, item.qty);

    const unitCost = num(item.unitCost);
    const qty = num(item.qty);
    putMoney(ws, `E${r}`, unitCost);
    const total = num(item.totalCost) ??
      (unitCost !== null && qty !== null ? unitCost * qty : null);
    const totalCell = ws.getCell(`F${r}`);
    if (total !== null) {
      totalCell.value = {
        formula: `SUM(E${r}*D${r})`,
        result: total,
      } as ExcelJS.CellValue;
      totalCell.numFmt = MONEY_FMT;
    } else {
      totalCell.value = null;
    }

    const lines = wrappedLines(val(item.description), 46);
    row.height = Math.max(26, lines * 13 + 6);
    if (r === lastItemRow) {
      for (let col = 1; col <= LAST_COL; col++) {
        const cell = row.getCell(col);
        cell.border = { ...cell.border, bottom: MEDIUM };
      }
    }
  }

  // ── Purpose + footer (shifted with the item rows) ─────────────────────
  const at = (address: string) =>
    extraRows === 0
      ? address
      : address.replace(/([A-Z]+)(\d+)/g, (_, col: string, row: string) => {
          return `${col}${Number(row) + extraRows}`;
        });

  putText(ws, at("A15"), `Purpose: ${val(input.purpose)}`.trim(), {
    shrink: true,
  });

  putText(ws, at("A18"), dateLine("Date Received :", val(input.dateReceived)), {
    shrink: true,
  });
  putText(
    ws,
    at("C18"),
    dateLine("Date Inspected :", val(input.dateInspected)),
    { shrink: true }
  );

  putText(ws, at("A20"), `${input.complete ? "☑" : "☐"}  Complete`, {
    shrink: true,
  });
  putText(
    ws,
    at("A22"),
    `${input.partial ? "☑" : "☐"}  Partial (pls. specify)`,
    { shrink: true }
  );

  // Keep the ruled signature lines when no name is recorded (never print the
  // template's sample custodian).
  putText(
    ws,
    at("A25"),
    val(input.custodianName) || "____________________________________________",
    { shrink: true }
  );
  putText(
    ws,
    at("C25"),
    val(input.inspectorName) || "___________________________________",
    { shrink: true }
  );
  if (input.inspectionPassed) {
    const cell = ws.getCell(at("C20"));
    cell.value = `☑  Inspected, verified and found in order as to quantity and specifications`;
  } else {
    // Returned to supplier — the box must stay unchecked (the template has no
    // box glyph, so draw an explicit empty one).
    putText(
      ws,
      at("C20"),
      "☐  Inspected, verified and found in order as to quantity and specifications",
      { shrink: true }
    );
  }

  // ── Print setup ──────────────────────────────────────────────────────
  const lastRow = 26 + extraRows;
  ws.pageSetup.printArea = `A1:${LAST_COL_LETTER}${lastRow}`;
  ws.pageSetup.paperSize = 9; // A4
  ws.pageSetup.orientation = "portrait";
  ws.pageSetup.fitToPage = true;
  ws.pageSetup.fitToWidth = 1;
  ws.pageSetup.fitToHeight = 0;
  ws.pageSetup.horizontalCentered = true;
  ws.pageSetup.showGridLines = false;
  ws.pageSetup.printTitlesRow = "11:11";

  return wb;
}

export async function buildAirBuffer(input: AirExcelInput): Promise<Buffer> {
  const wb = await buildAirWorkbook(input);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

export const BLANK_AIR_INPUT: AirExcelInput = {
  entity: "",
  supplier: "",
  poNoDate: "",
  department: "",
  rcCode: "",
  fundCluster: "",
  iarNo: "",
  iarDate: "",
  invoiceNo: "",
  invoiceDate: "",
  items: [],
  purpose: "",
  dateInspected: "",
  inspectorName: "",
  inspectionPassed: false,
  dateReceived: "",
  complete: false,
  partial: false,
  custodianName: "",
};
