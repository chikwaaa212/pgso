import fs from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";

/**
 * Helpers for filling the client's official Excel templates instead of
 * re-drawing the forms in code. Reading the workbook keeps every logo, border,
 * merge, font and column width exactly as the client supplied it; we only
 * write values into the known cells.
 */

const TEMPLATE_DIR = path.join(process.cwd(), "public", "new templates");

const bufferCache = new Map<string, Buffer>();

export async function readTemplateBuffer(fileName: string): Promise<Buffer> {
  const cached = bufferCache.get(fileName);
  if (cached) return cached;
  const buf = await fs.readFile(path.join(TEMPLATE_DIR, fileName));
  bufferCache.set(fileName, buf);
  return buf;
}

export async function loadTemplateWorkbook(
  fileName: string
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  type XlsxBuffer = Parameters<ExcelJS.Workbook["xlsx"]["load"]>[0];
  await wb.xlsx.load(
    (await readTemplateBuffer(fileName)) as unknown as XlsxBuffer
  );
  return wb;
}

type MergeRect = {
  top: number;
  left: number;
  bottom: number;
  right: number;
};

function sheetMerges(ws: ExcelJS.Worksheet): MergeRect[] {
  const merges =
    (ws as unknown as { _merges?: Record<string, MergeRect> })._merges ?? {};
  return Object.values(merges).map((m) => ({
    top: m.top,
    left: m.left,
    bottom: m.bottom,
    right: m.right,
  }));
}

/**
 * Insert blank rows at `at`, moving every following row (values, styles and
 * heights) down. ExcelJS shifts merges itself but leaves them pointing at the
 * old anchors, so we un-merge below the insertion point first and rebuild them
 * afterwards.
 */
export function insertTemplateRows(
  ws: ExcelJS.Worksheet,
  at: number,
  count: number
) {
  if (count <= 0) return;
  const shifted = sheetMerges(ws).filter((m) => m.top >= at);
  for (const m of shifted) {
    ws.unMergeCells(m.top, m.left, m.bottom, m.right);
  }
  ws.spliceRows(at, 0, ...Array.from({ length: count }, () => []));
  for (const m of shifted) {
    ws.mergeCells(m.top + count, m.left, m.bottom + count, m.right);
  }
}

/** Copy a row's height and per-cell style onto another row. */
export function copyRowStyle(
  ws: ExcelJS.Worksheet,
  sourceRow: number,
  targetRow: number
) {
  const src = ws.getRow(sourceRow);
  const dst = ws.getRow(targetRow);
  if (src.height !== undefined) dst.height = src.height;
  src.eachCell({ includeEmpty: true }, (cell, col) => {
    dst.getCell(col).style = cell.style;
  });
}

/**
 * Make a range of template rows visible. The client workbooks ship with
 * sample/blank rows hidden to keep the blank form compact; writing data into a
 * hidden row would print nothing, so callers unhide every row they fill.
 */
export function showTemplateRows(
  ws: ExcelJS.Worksheet,
  from: number,
  to: number
) {
  for (let row = from; row <= to; row++) {
    ws.getRow(row).hidden = false;
  }
}

/**
 * Force a cell's text to a visible colour. A few cells in the client template
 * carry white (theme "background") text because they sit inside collapsed
 * blocks; when we fill and unhide those blocks the text must be readable.
 */
export function setFontColor(
  ws: ExcelJS.Worksheet,
  address: string,
  argb = "FF000000"
) {
  const cell = ws.getCell(address);
  if (!cell.font) return cell;
  cell.font = { ...cell.font, color: { argb } };
  return cell;
}

/** Write a value without touching the template's formatting. */
export function put(
  ws: ExcelJS.Worksheet,
  address: string,
  value: string | number | Date | null | undefined
) {
  const cell = ws.getCell(address);
  cell.value =
    value === undefined || value === null || value === ""
      ? null
      : (value as ExcelJS.CellValue);
  return cell;
}

export function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Prefer a real date; fall back to the original text when it cannot parse. */
export function putDate(
  ws: ExcelJS.Worksheet,
  address: string,
  value: string | null | undefined
) {
  const d = parseDate(value);
  return put(ws, address, d ?? value ?? null);
}

/** Drop every worksheet except `keepName`. */
export function keepOnlySheet(
  wb: ExcelJS.Workbook,
  keepName: string
): ExcelJS.Worksheet {
  const keep = wb.getWorksheet(keepName);
  if (!keep) throw new Error(`Template sheet not found: ${keepName}`);
  const keepId = keep.id;
  const dropIds = wb.worksheets
    .filter((ws) => ws.id !== keepId)
    .map((ws) => ws.id);
  for (const id of dropIds) wb.removeWorksheet(id);
  return keep;
}

/** Delete rows below `lastRow` (sample forms stacked in the template). */
export function truncateTemplateSheet(ws: ExcelJS.Worksheet, lastRow: number) {
  const merges = sheetMerges(ws).filter((m) => m.bottom > lastRow);
  for (const m of merges) {
    const top = Math.min(m.top, lastRow);
    if (top <= lastRow) ws.unMergeCells(top, m.left, lastRow, m.right);
    else ws.unMergeCells(m.top, m.left, m.bottom, m.right);
  }
  const rows = (ws as unknown as { _rows?: unknown[] })._rows;
  if (Array.isArray(rows) && rows.length > lastRow) rows.length = lastRow;
}

/** Remove every image anchored below `lastRow` (stacked sample forms). */
export function dropImagesBelow(ws: ExcelJS.Worksheet, lastRow: number) {
  const media =
    (ws as unknown as {
      _media?: Array<{
        type?: string;
        range?: { tl?: { nativeRow?: number }; br?: { nativeRow?: number } };
      }>;
    })._media;
  if (!Array.isArray(media)) return;
  (ws as unknown as { _media: unknown[] })._media = media.filter((m) => {
    const top = m.range?.tl?.nativeRow ?? 0;
    return top < lastRow;
  });
}

/**
 * Append `output` formatting after the template's own page setup.
 *
 * `fitToHeight` defaults to 0 (fit the width, paginate vertically) so long
 * documents never get crushed onto one sheet. Pass 1 for a standard form that
 * fits on a single page — this keeps the printed PDF identical to the
 * template while guarding against a stray second page.
 */
export function finishSheet(
  ws: ExcelJS.Worksheet,
  lastColumn: string,
  lastRow: number,
  fitToHeight = 0
) {
  ws.pageSetup.printArea = `A1:${lastColumn}${lastRow}`;
  ws.pageSetup.fitToPage = true;
  ws.pageSetup.fitToWidth = 1;
  ws.pageSetup.fitToHeight = fitToHeight;
  ws.pageSetup.horizontalCentered = true;
  ws.pageSetup.showGridLines = false;
}
