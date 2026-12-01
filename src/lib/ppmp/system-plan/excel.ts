"use client";

/**
 * PPMP template export for the system-data plan.
 *
 * The workbook is meant to be read by people, not only by a spreadsheet:
 *  - `PPMP FY…`        official GPPB 12-column template,
 *  - `Dashboard`      plain-language KPIs and summary tables,
 *  - `Visual Summary`  four print-ready charts generated from the same plan,
 *  - `Pareto (ABC)`    spend ranking with native Excel data bars,
 *  - `Kraljic`         quadrant, supply risk and guidance,
 *  - `Basis & Evidence` the numbers behind every quantity,
 *  - `Calculation Details` the plain-language computation behind each line,
 *  - `Evidence Trail`  one row per input behind each line,
 *  - `Data Quality`    what was read, what matched and what to check.
 *
 * ExcelJS cannot emit native Excel charts, so the charts are drawn on a canvas
 * and embedded as PNGs. Tables stay live: filters, frozen headers and data bars
 * all work. Every sheet is banded, frozen, filtered and print-ready.
 */

import { buildGppbWorkbook } from "@/app/personnel/ppmp/planning/gppb-excel";
import type {
  SystemPlanItem,
  SystemPlanResult,
} from "@/lib/ppmp/system-plan/types";
import { planToDraftRows } from "@/lib/ppmp/system-plan/draft";
import { buildSystemPlanCharts } from "@/lib/ppmp/system-plan/charts";

type ExcelJSNamespace = typeof import("exceljs");
type Workbook = import("exceljs").Workbook;
type Worksheet = import("exceljs").Worksheet;
type ConditionalFormattingRule = import("exceljs").ConditionalFormattingRule;

/* ------------------------------------------------------------------ */
/* Theme                                                               */
/* ------------------------------------------------------------------ */

const NAVY = "FF1E3A5F";
const NAVY_MID = "FF2E5077";
const NAVY_SOFT = "FFEEF4FB";
const TEAL = "FF0F766E";
const SLATE = "FF64748B";
const INK = "FF1F2937";
const BORDER_COLOR = "FFD8E0EA";
const BAND = "FFF7FAFC";
const WHITE = "FFFFFFFF";

const CLASS_FILL: Record<string, string> = {
  A: "FFDCFCE7",
  B: "FFFEF3C7",
  C: "FFF1F5F9",
};
const CLASS_TEXT: Record<string, string> = {
  A: "FF166534",
  B: "FF92400E",
  C: "FF334155",
};
const QUADRANT_FILL: Record<string, string> = {
  Strategic: "FFFEE2E2",
  Leverage: "FFDBEAFE",
  Bottleneck: "FFFEF3C7",
  Routine: "FFF1F5F9",
};
const QUADRANT_TEXT: Record<string, string> = {
  Strategic: "FF991B1B",
  Leverage: "FF1E40AF",
  Bottleneck: "FF92400E",
  Routine: "FF334155",
};
const QUADRANT_GUIDANCE: Record<string, string> = {
  Strategic: "Critical to operations and hard to source — compete early, qualify suppliers.",
  Leverage: "High spend, many sources — consolidate volume and negotiate price.",
  Bottleneck: "Low spend, few sources — secure supply and keep safety stock.",
  Routine: "Low spend, low risk — simplest mode and normal stock control.",
};

const CURRENCY = "#,##0.00";
const PERCENT = "0.0%";

function border() {
  return {
    top: { style: "thin" as const, color: { argb: BORDER_COLOR } },
    bottom: { style: "thin" as const, color: { argb: BORDER_COLOR } },
    left: { style: "thin" as const, color: { argb: BORDER_COLOR } },
    right: { style: "thin" as const, color: { argb: BORDER_COLOR } },
  };
}

function solid(argb: string) {
  return { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb } };
}

/* ------------------------------------------------------------------ */
/* Shared layout helpers                                               */
/* ------------------------------------------------------------------ */

function writeBanner(
  ws: Worksheet,
  title: string,
  subtitle: string,
  span: number
): void {
  ws.mergeCells(1, 1, 1, span);
  const heading = ws.getCell(1, 1);
  heading.value = title;
  heading.font = { bold: true, size: 16, color: { argb: WHITE } };
  heading.fill = solid(NAVY);
  heading.alignment = { vertical: "middle", indent: 1 };
  ws.getRow(1).height = 34;

  ws.mergeCells(2, 1, 2, span);
  const sub = ws.getCell(2, 1);
  sub.value = subtitle;
  sub.font = { size: 10, color: { argb: SLATE } };
  sub.fill = solid(NAVY_SOFT);
  sub.alignment = { vertical: "middle", indent: 1 };
  ws.getRow(2).height = 22;
  ws.getRow(3).height = 6;
}

function writeSection(
  ws: Worksheet,
  row: number,
  label: string,
  span: number
): void {
  ws.mergeCells(row, 1, row, span);
  const cell = ws.getCell(row, 1);
  cell.value = label;
  cell.font = { bold: true, size: 10, color: { argb: WHITE } };
  cell.fill = solid(NAVY);
  cell.alignment = { vertical: "middle", indent: 1 };
  ws.getRow(row).height = 22;
}

function writeHeader(
  ws: Worksheet,
  row: number,
  headers: string[],
  span: number
): void {
  headers.forEach((header, index) => {
    const cell = ws.getRow(row).getCell(index + 1);
    cell.value = header;
    cell.font = { bold: true, size: 10, color: { argb: WHITE } };
    cell.fill = solid(NAVY_MID);
    cell.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
    cell.border = border();
  });
  // Keep the band even when headers are fewer than the sheet width.
  for (let col = headers.length + 1; col <= span; col++) {
    const cell = ws.getRow(row).getCell(col);
    cell.fill = solid(NAVY_MID);
    cell.border = border();
  }
  ws.getRow(row).height = 32;
}

interface BodyOptions {
  align?: Array<"left" | "center" | "right">;
  formats?: Record<number, string>;
  band?: boolean;
  fills?: Record<number, { fill: string; text?: string }>;
  bold?: boolean;
  height?: number;
  size?: number;
}

type CellInput =
  | string
  | number
  | null
  | { formula: string; result?: string | number };

function writeBodyRow(
  ws: Worksheet,
  row: number,
  values: CellInput[],
  options: BodyOptions = {}
): void {
  values.forEach((value, index) => {
    const cell = ws.getRow(row).getCell(index + 1);
    cell.value = value ?? "";
    cell.border = border();
    cell.alignment = {
      wrapText: true,
      vertical: "middle",
      horizontal: options.align?.[index] ?? (index === 0 ? "left" : "center"),
    };
    const format = options.formats?.[index];
    if (format) cell.numFmt = format;
    if (options.bold) cell.font = { ...cell.font, bold: true };
    if (options.size) cell.font = { ...cell.font, size: options.size };
    const paint = options.fills?.[index];
    if (paint) {
      cell.fill = solid(paint.fill);
      if (paint.text) cell.font = { ...cell.font, color: { argb: paint.text } };
    } else if (options.band) {
      cell.fill = solid(BAND);
    }
  });
  if (options.height) ws.getRow(row).height = options.height;
}

function finishSheet(
  ws: Worksheet,
  freezeRow: number,
  printTitlesRow: string,
  lastColumn: number,
  tabColor: string,
  footerLabel: string
): void {
  ws.properties.tabColor = { argb: tabColor };
  ws.views = [{ state: "frozen", ySplit: freezeRow, showGridLines: false }];
  ws.pageSetup = {
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.35, right: 0.35, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
  };
  if (printTitlesRow) ws.pageSetup.printTitlesRow = printTitlesRow;
  ws.pageSetup.printArea = `A1:${columnLetter(lastColumn)}${ws.rowCount}`;
  ws.headerFooter = {
    oddFooter: `&LPGSO-PSMS - ${footerLabel}&CPage &P of &N&RGenerated plan`,
  };
}

function columnLetter(index: number): string {
  let n = index;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function money(cents: number | null | undefined): number {
  return (cents ?? 0) / 100;
}

function addDataBar(ws: Worksheet, ref: string, color: string): void {
  ws.addConditionalFormatting({
    ref,
    rules: [
      {
        type: "dataBar",
        priority: 1,
        minLength: 0,
        maxLength: 100,
        showValue: true,
        gradient: true,
        cfvo: [{ type: "min" }, { type: "max" }],
        color: { argb: color },
      } as unknown as ConditionalFormattingRule,
    ],
  });
}

function addColorScale(ws: Worksheet, ref: string): void {
  ws.addConditionalFormatting({
    ref,
    rules: [
      {
        type: "colorScale",
        priority: 2,
        cfvo: [{ type: "min" }, { type: "percentile", value: 50 }, { type: "max" }],
        color: [{ argb: "FFFFFFFF" }, { argb: "FFFDE68A" }, { argb: "FFBFDBFE" }],
      } as unknown as ConditionalFormattingRule,
    ],
  });
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

const QUADRANTS = ["Strategic", "Leverage", "Bottleneck", "Routine"] as const;
const CLASSES = ["A", "B", "C"] as const;

function sumQuarter(item: SystemPlanItem, index: number): number {
  return item.quarters[index] ?? 0;
}

function quarterAmount(item: SystemPlanItem, index: number): number {
  if (!item.totalCents || item.qtyBase <= 0) return 0;
  return Math.round((item.totalCents * sumQuarter(item, index)) / item.qtyBase);
}

function writeKpiRow(
  ws: Worksheet,
  row: number,
  label: string,
  value: string | number,
  note: string,
  format?: string,
  noteEnd = 5
): void {
  ws.mergeCells(row, 3, row, noteEnd);

  const labelCell = ws.getRow(row).getCell(1);
  labelCell.value = label;
  labelCell.font = { bold: true, size: 10, color: { argb: NAVY } };
  labelCell.fill = solid(BAND);
  labelCell.alignment = { vertical: "middle", indent: 1 };

  const valueCell = ws.getRow(row).getCell(2);
  valueCell.value = value;
  if (format) valueCell.numFmt = format;
  valueCell.font = { bold: true, size: 13, color: { argb: TEAL } };
  valueCell.alignment = { vertical: "middle", horizontal: "right" };
  valueCell.fill = solid(BAND);

  const noteCell = ws.getRow(row).getCell(3);
  noteCell.value = note;
  noteCell.font = { size: 9, color: { argb: SLATE } };
  noteCell.alignment = { vertical: "middle", indent: 1, wrapText: true };

  for (let col = 1; col <= noteEnd; col++) {
    ws.getRow(row).getCell(col).border = border();
  }
  ws.getRow(row).height = 26;
}

function addDashboard(workbook: Workbook, result: SystemPlanResult): void {
  const ws = workbook.addWorksheet("Dashboard");
  ws.columns = [
    { width: 38 },
    { width: 16 },
    { width: 22 },
    { width: 13 },
    { width: 46 },
  ];
  const span = 5;
  const totalCents = result.totals.budgetCents;
  const lineCount = result.totals.items;

  writeBanner(
    ws,
    `PPMP FY ${result.options.targetYear} — Planning dashboard`,
    `${result.officeLabel}  •  generated ${new Date(result.generatedAt).toLocaleDateString("en-PH", { year: "numeric", month: "long", day: "numeric" })}  •  history ${result.years.join(", ")}`,
    span
  );

  // ── Plan at a glance ────────────────────────────────────────────────
  let row = 4;
  writeSection(ws, row, "PLAN AT A GLANCE", span);
  row += 1;
  const kpis: Array<[string, string | number, string, string?]> = [
    ["Total planned budget (PHP)", money(totalCents), "Sum of every procurement line", CURRENCY],
    ["Procurement lines", lineCount, "Items that need to be bought", undefined],
    ["Lines with issuance history", result.totals.withHistory, "Backed by actual usage data", undefined],
    [
      "Average budget per line (PHP)",
      lineCount > 0 ? money(totalCents) / lineCount : 0,
      "Useful sanity check for outliers",
      CURRENCY,
    ],
  ];
  for (const [label, value, note, format] of kpis) {
    writeKpiRow(ws, row, label, value, note, format);
    row += 1;
  }

  // ── Spend by expense class ──────────────────────────────────────────
  row += 1;
  writeSection(ws, row, "SPEND BY EXPENSE CLASS", span);
  row += 1;
  writeHeader(ws, row, ["Expense class", "Lines", "Planned budget (PHP)", "Share", "What it means"], span);
  row += 1;
  const expenseStart = row;
  const classRows: Array<["supply" | "semi_expendable" | "ppe", string, string]> = [
    ["supply", "Supplies", "Day-to-day consumables"],
    ["semi_expendable", "Semi-Expendable Property", "Durable items below the PPE threshold"],
    ["ppe", "Property, Plant & Equipment", "Capitalised property and equipment"],
  ];
  for (const [key, label, note] of classRows) {
    const bucket = result.totals.byClass[key];
    const share = totalCents > 0 ? bucket.budgetCents / totalCents : 0;
    writeBodyRow(
      ws,
      row,
      [label, bucket.items, money(bucket.budgetCents), share, note],
      {
        align: ["left", "center", "right", "center", "left"],
        formats: { 2: CURRENCY, 3: PERCENT },
      }
    );
    ws.getRow(row).getCell(5).font = { size: 9, color: { argb: SLATE } };
    row += 1;
  }
  const expenseEnd = row - 1;
  writeBodyRow(ws, row, ["TOTAL", lineCount, money(totalCents), 1, "Whole plan"], {
    align: ["left", "center", "right", "center", "left"],
    formats: { 2: CURRENCY, 3: PERCENT },
    bold: true,
    fills: {
      0: { fill: NAVY_SOFT },
      1: { fill: NAVY_SOFT },
      2: { fill: NAVY_SOFT },
      3: { fill: NAVY_SOFT },
      4: { fill: NAVY_SOFT },
    },
  });
  addDataBar(ws, `D${expenseStart}:D${expenseEnd}`, TEAL);
  row += 1;

  // ── Pareto / ABC ────────────────────────────────────────────────────
  row += 1;
  writeSection(ws, row, "PARETO / ABC — WHERE THE MONEY GOES", span);
  row += 1;
  writeHeader(ws, row, ["ABC class", "Items", "Planned spend (PHP)", "Share", "How to use it"], span);
  row += 1;
  const pareto = result.analysis.paretoItems;
  const paretoTotal = pareto.reduce((sum, entry) => sum + entry.spendCents, 0);
  const paretoStart = row;
  const classNotes: Record<string, string> = {
    A: "Top 80% of spend — negotiate first",
    B: "Next 15% — standard competition",
    C: "Long tail — simplest suitable mode",
  };
  for (const klass of CLASSES) {
    const entries = pareto.filter((entry) => entry.class === klass);
    const spend = entries.reduce((sum, entry) => sum + entry.spendCents, 0);
    const share = paretoTotal > 0 ? spend / paretoTotal : 0;
    writeBodyRow(
      ws,
      row,
      [
        klass === "A" ? "A — top 80% of spend" : klass === "B" ? "B — next 15%" : "C — long tail",
        entries.length,
        money(spend),
        share,
        classNotes[klass],
      ],
      {
        align: ["left", "center", "right", "center", "left"],
        formats: { 2: CURRENCY, 3: PERCENT },
        fills: { 0: { fill: CLASS_FILL[klass], text: CLASS_TEXT[klass] } },
      }
    );
    ws.getRow(row).getCell(5).font = { size: 9, color: { argb: SLATE } };
    row += 1;
  }
  addDataBar(ws, `D${paretoStart}:D${row - 1}`, TEAL);
  row += 1;

  // ── Kraljic ─────────────────────────────────────────────────────────
  row += 1;
  writeSection(ws, row, "KRALJIC QUADRANTS — HOW TO BUY IT", span);
  row += 1;
  writeHeader(ws, row, ["Quadrant", "Categories", "Lines", "Spend (PHP)", "What it means"], span);
  row += 1;
  const kraljicStart = row;
  for (const quadrant of QUADRANTS) {
    const entries = result.analysis.kraljic.filter((entry) => entry.quadrant === quadrant);
    const spend = entries.reduce((sum, entry) => sum + entry.spendCents, 0);
    const lines = entries.reduce((sum, entry) => sum + entry.lines, 0);
    writeBodyRow(
      ws,
      row,
      [quadrant, entries.length, lines, money(spend), QUADRANT_GUIDANCE[quadrant]],
      {
        align: ["left", "center", "center", "right", "left"],
        formats: { 3: CURRENCY },
        fills: { 0: { fill: QUADRANT_FILL[quadrant], text: QUADRANT_TEXT[quadrant] } },
      }
    );
    ws.getRow(row).getCell(5).font = { size: 9, color: { argb: SLATE } };
    row += 1;
  }
  addDataBar(ws, `D${kraljicStart}:D${row - 1}`, TEAL);
  row += 1;

  // ── Quarterly schedule ──────────────────────────────────────────────
  row += 1;
  writeSection(ws, row, "QUARTERLY PROCUREMENT SCHEDULE", span);
  row += 1;
  writeHeader(ws, row, ["Quarter", "Quantity", "Planned amount (PHP)", "Share", "Note"], span);
  row += 1;
  const quarterQty = [0, 0, 0, 0];
  const quarterValue = [0, 0, 0, 0];
  for (const item of result.items) {
    for (let q = 0; q < 4; q++) {
      quarterQty[q] += sumQuarter(item, q);
      quarterValue[q] += quarterAmount(item, q);
    }
  }
  const quarterTotal = quarterValue.reduce((a, b) => a + b, 0);
  const quarterStart = row;
  const quarterNotes = [
    "Start strategic sourcing early",
    "Mid-year replenishment",
    "Pre-year-end deliveries",
    "Close out the fiscal year",
  ];
  for (let q = 0; q < 4; q++) {
    const share = quarterTotal > 0 ? quarterValue[q] / quarterTotal : 0;
    writeBodyRow(
      ws,
      row,
      [
        `Q${q + 1} ${result.options.targetYear}`,
        Number(quarterQty[q].toFixed(2)),
        money(quarterValue[q]),
        share,
        quarterNotes[q],
      ],
      {
        align: ["left", "right", "right", "center", "left"],
        formats: { 1: "#,##0.##", 2: CURRENCY, 3: PERCENT },
      }
    );
    ws.getRow(row).getCell(5).font = { size: 9, color: { argb: SLATE } };
    row += 1;
  }
  addDataBar(ws, `D${quarterStart}:D${row - 1}`, TEAL);
  writeBodyRow(
    ws,
    row,
    ["TOTAL", Number(quarterQty.reduce((a, b) => a + b, 0).toFixed(2)), money(quarterTotal), 1, "Whole plan"],
    {
      align: ["left", "right", "right", "center", "left"],
      formats: { 1: "#,##0.##", 2: CURRENCY, 3: PERCENT },
      bold: true,
      fills: {
        0: { fill: NAVY_SOFT },
        1: { fill: NAVY_SOFT },
        2: { fill: NAVY_SOFT },
        3: { fill: NAVY_SOFT },
        4: { fill: NAVY_SOFT },
      },
    }
  );
  row += 2;

  // ── Footnote ────────────────────────────────────────────────────────
  ws.mergeCells(row, 1, row, span);
  const note = ws.getCell(row, 1);
  note.value =
    "How to read this file: the tables are live and filterable, and the bars are native Excel data bars. " +
    "Open the Visual Summary tab for charts you can screenshot or print. Quantities come from each item's " +
    "issuance trend plus approved backlog minus usable stock. Pareto ranks lines by planned spend; Kraljic " +
    "decides the procurement mode and lead time.";
  note.font = { size: 9, italic: true, color: { argb: SLATE } };
  note.alignment = { wrapText: true, vertical: "top", indent: 1 };
  ws.getRow(row).height = 56;

  finishSheet(ws, 3, "", span, TEAL, `Dashboard · FY ${result.options.targetYear}`);
  ws.pageSetup.printArea = `A1:E${row}`;
}

/* ------------------------------------------------------------------ */
/* Visual Summary                                                      */
/* ------------------------------------------------------------------ */

function addVisualSummary(workbook: Workbook, result: SystemPlanResult): void {
  const ws = workbook.addWorksheet("Visual Summary");
  ws.columns = [{ width: 3 }, { width: 104 }];
  ws.properties.tabColor = { argb: NAVY_MID };

  writeBanner(
    ws,
    `Visual summary — FY ${result.options.targetYear}`,
    "Charts generated from the same numbers as the tables. Use them in briefings, screenshots and printed copies.",
    2
  );

  const charts = buildSystemPlanCharts(result);
  if (charts.length === 0) {
    ws.mergeCells(4, 1, 4, 2);
    const cell = ws.getCell(4, 1);
    cell.value = "Charts are generated in the browser. Open the workbook from the PPMP page to include them.";
    cell.font = { italic: true, size: 10, color: { argb: SLATE } };
    cell.alignment = { wrapText: true, vertical: "middle" };
  } else {
    let anchorRow = 3; // zero-based row: Excel row 4
    for (const chart of charts) {
      const imageId = workbook.addImage({
        base64: chart.base64,
        extension: "png",
      });
      ws.addImage(imageId, {
        tl: { col: 1, row: anchorRow },
        ext: { width: 700, height: 387 },
      });
      anchorRow += 21;
    }
  }

  ws.views = [{ showGridLines: false }];
  ws.pageSetup = {
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
  };
  ws.pageSetup.printArea = "A1:B90";
  ws.headerFooter = {
    oddFooter: `&LPGSO-PSMS - Visual Summary - FY ${result.options.targetYear}&CPage &P of &N&RGenerated plan`,
  };
}

/* ------------------------------------------------------------------ */
/* Data sheets                                                         */
/* ------------------------------------------------------------------ */

interface SheetSpec {
  name: string;
  tabColor: string;
  title: string;
  subtitle: string;
  headers: string[];
  rows: CellInput[][];
  widths: number[];
  align?: Array<"left" | "center" | "right">;
  formats?: Record<number, string>;
  colorBy?: "class" | "quadrant";
  colorColumn?: number;
  dataBars?: Array<{ column: number; color: string }>;
  colorScales?: number[];
  paint?: (
    value: CellInput,
    rowIndex: number,
    columnIndex: number
  ) => { fill?: string; text?: string; bold?: boolean } | undefined;
  totals?: CellInput[];
  note?: string;
}

function addDataSheet(workbook: Workbook, spec: SheetSpec): void {
  const ws = workbook.addWorksheet(spec.name);
  ws.columns = spec.widths.map((width) => ({ width }));
  const span = spec.headers.length;

  writeBanner(ws, spec.title, spec.subtitle, span);
  const headerRow = 4;
  writeHeader(ws, headerRow, spec.headers, span);

  let row = headerRow + 1;
  const firstDataRow = row;
  spec.rows.forEach((values, index) => {
    writeBodyRow(ws, row, values, {
      align: spec.align,
      formats: spec.formats,
      band: index % 2 === 1,
    });

    if (spec.colorBy && spec.colorColumn !== undefined) {
      const key = String(values[spec.colorColumn] ?? "");
      const fill = spec.colorBy === "class" ? CLASS_FILL[key] : QUADRANT_FILL[key];
      const text = spec.colorBy === "class" ? CLASS_TEXT[key] : QUADRANT_TEXT[key];
      if (fill) {
        const cell = ws.getRow(row).getCell(spec.colorColumn + 1);
        cell.fill = solid(fill);
        cell.font = { bold: true, color: { argb: text ?? NAVY } };
      }
    }

    if (spec.paint) {
      values.forEach((value, columnIndex) => {
        const paint = spec.paint?.(value, index, columnIndex);
        if (!paint) return;
        const cell = ws.getRow(row).getCell(columnIndex + 1);
        if (paint.fill) cell.fill = solid(paint.fill);
        if (paint.text) cell.font = { ...cell.font, color: { argb: paint.text } };
        if (paint.bold) cell.font = { ...cell.font, bold: true };
      });
    }

    row += 1;
  });
  const lastDataRow = row - 1;

  if (spec.totals) {
    const totalFills: Record<number, { fill: string }> = {};
    spec.totals.forEach((_, index) => {
      totalFills[index] = { fill: NAVY_SOFT };
    });
    writeBodyRow(ws, row, spec.totals, {
      align: spec.align,
      formats: spec.formats,
      bold: true,
      fills: totalFills,
    });
    row += 1;
  }

  ws.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: Math.max(headerRow, lastDataRow), column: span },
  };

  if (spec.rows.length > 0) {
    if (spec.dataBars) {
      for (const bar of spec.dataBars) {
        const letter = columnLetter(bar.column + 1);
        addDataBar(ws, `${letter}${firstDataRow}:${letter}${lastDataRow}`, bar.color);
      }
    }
    if (spec.colorScales) {
      for (const column of spec.colorScales) {
        const letter = columnLetter(column + 1);
        addColorScale(ws, `${letter}${firstDataRow}:${letter}${lastDataRow}`);
      }
    }
  }

  if (spec.note) {
    row += 1;
    ws.mergeCells(row, 1, row, span);
    const cell = ws.getCell(row, 1);
    cell.value = spec.note;
    cell.font = { size: 9, italic: true, color: { argb: SLATE } };
    cell.alignment = { wrapText: true, vertical: "top", indent: 1 };
    ws.getRow(row).height = 38;
  }

  finishSheet(
    ws,
    headerRow,
    `${headerRow}:${headerRow}`,
    span,
    spec.tabColor,
    spec.name
  );
}

/* ------------------------------------------------------------------ */
/* Basis helper                                                        */
/* ------------------------------------------------------------------ */

function compactBasis(item: SystemPlanItem): string {
  const parts: string[] = [];
  switch (item.status) {
    case "replacement":
      parts.push("Replacement-driven");
      break;
    case "overstocked":
      parts.push("Defer — stock already sufficient");
      break;
    case "new":
      parts.push("No history — backlog/manual");
      break;
    case "declining":
      parts.push("Usage declining");
      break;
    case "spiking":
      parts.push("Usage rising — confirm");
      break;
    default:
      parts.push("Issuance-based");
  }
  const years = item.usage.filter((year) => year.quantity > 0).length;
  if (years > 0) parts.push(`${years}-yr history`);
  if (item.onHand > 0) parts.push(`on hand ${item.onHand}`);
  if (item.backlog > 0) parts.push(`backlog ${item.backlog}`);
  if (item.replacement > 0) parts.push(`${item.replacement} replacement`);
  return parts.join(" · ");
}

/* ------------------------------------------------------------------ */
/* Calculation details helper                                          */
/* ------------------------------------------------------------------ */

function annualDemandText(item: SystemPlanItem): string {
  return (
    item.evidence.find((entry) => entry.label.startsWith("Trend projection"))?.value ??
    item.evidence.find((entry) => entry.label === "Weighted annual usage")?.value ??
    "—"
  );
}

function usableStock(item: SystemPlanItem): number {
  const safety = item.assetClass === "ppe" ? 0 : item.averageAnnual * (15 / 365);
  return Math.max(0, item.onHand - safety);
}

function pesoText(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "no recorded cost";
  return `₱${(cents / 100).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function budgetText(item: SystemPlanItem): string {
  if (item.unitCostCents === null || item.totalCents === null) {
    return `${item.qtyBase} ${item.unit ?? "unit(s)"} × no recorded unit cost — enter a price before finalizing.`;
  }
  return `${item.qtyBase} ${item.unit ?? "unit(s)"} × ${pesoText(item.unitCostCents)} = ${pesoText(item.totalCents)}`;
}

const CONFIDENCE_STYLE: Record<string, { fill: string; text: string }> = {
  high: { fill: "FFDCFCE7", text: "FF166534" },
  medium: { fill: "FFFEF3C7", text: "FF92400E" },
  low: { fill: "FFFEE2E2", text: "FF991B1B" },
  none: { fill: "FFF1F5F9", text: "FF334155" },
};

const STATUS_STYLE: Record<string, { fill: string; text: string }> = {
  ok: { fill: "FFDCFCE7", text: "FF166534" },
  replacement: { fill: "FFFEE2E2", text: "FF991B1B" },
  spiking: { fill: "FFFEF3C7", text: "FF92400E" },
  declining: { fill: "FFFEF3C7", text: "FF92400E" },
  overstocked: { fill: "FFDBEAFE", text: "FF1E40AF" },
  new: { fill: "FFF1F5F9", text: "FF334155" },
  "no-history": { fill: "FFF1F5F9", text: "FF334155" },
};

function classLabel(assetClass: SystemPlanItem["assetClass"]): string {
  return assetClass === "supply"
    ? "Supply"
    : assetClass === "semi_expendable"
      ? "Semi-Exp."
      : "PPE";
}

function paintBadge(
  ws: Worksheet,
  row: number,
  column: number,
  style: { fill: string; text: string } | undefined
): void {
  if (!style) return;
  const cell = ws.getRow(row).getCell(column);
  cell.fill = solid(style.fill);
  cell.font = { ...cell.font, bold: true, color: { argb: style.text } };
}

/**
 * One clean summary row per planned item. Numeric columns stay numeric so the
 * reader can sort, filter and re-total them; long prose (the budget arithmetic)
 * gets its own wide column instead of being crammed into a cell.
 */
function addCalculationDetails(
  workbook: Workbook,
  items: SystemPlanItem[],
  targetYear: number
): void {
  const ws = workbook.addWorksheet("Calculation Details");
  const headers = [
    "Item",
    "Class",
    "Unit",
    "Projected annual demand",
    "Usable stock after buffer",
    "Approved backlog",
    "Replacement floor",
    "Qty low",
    "Qty base",
    "Qty high",
    "Unit cost (PHP)",
    "Total budget (PHP)",
    "Quarterly split (Q1–Q4)",
    "Budget computation",
    "Confidence",
    "Status",
  ];
  const span = headers.length;
  ws.columns = [
    { width: 44 },
    { width: 11 },
    { width: 9 },
    { width: 20 },
    { width: 15 },
    { width: 12 },
    { width: 13 },
    { width: 9 },
    { width: 9 },
    { width: 9 },
    { width: 15 },
    { width: 16 },
    { width: 20 },
    { width: 34 },
    { width: 11 },
    { width: 14 },
  ];

  writeBanner(
    ws,
    `Calculation details — FY ${targetYear}`,
    "How each planned line was computed, from demand and stock through price and budget.",
    span
  );

  // ── Formula key ────────────────────────────────────────────────────
  let row = 4;
  ws.mergeCells(row, 1, row, span);
  const key = ws.getCell(row, 1);
  key.value =
    "Qty base = projected annual demand + approved backlog − usable on-hand stock.  " +
    "Unit cost = latest recorded issuance, delivery or inventory cost adjusted to the target year.  " +
    "Budget = qty base × unit cost.";
  key.font = { size: 9.5, italic: true, color: { argb: INK } };
  key.fill = solid(NAVY_SOFT);
  key.alignment = { wrapText: true, vertical: "middle", indent: 1 };
  key.border = border();
  ws.getRow(row).height = 32;

  // ── Summary table ──────────────────────────────────────────────────
  row = 6;
  writeSection(ws, row, "LINE SUMMARY", span);
  row += 1;
  const headerRow = row;
  writeHeader(ws, headerRow, headers, span);
  row += 1;
  const firstDataRow = row;

  items.forEach((item, index) => {
    const budget = budgetText(item);
    const split = item.quarters.join(" · ");
    const annual = annualDemandText(item);
    const usable = Math.round(usableStock(item) * 100) / 100;
    writeBodyRow(
      ws,
      row,
      [
        item.description,
        classLabel(item.assetClass),
        item.unit ?? "unit(s)",
        annual,
        usable,
        item.backlog,
        item.assetClass === "supply" ? "Not applicable" : item.replacement,
        item.qtyLow,
        item.qtyBase,
        item.qtyHigh,
        item.unitCostCents === null ? null : money(item.unitCostCents),
        item.totalCents === null ? null : money(item.totalCents),
        split,
        budget,
        item.confidence,
        item.status,
      ],
      {
        align: [
          "left", "center", "center", "left", "right", "right", "right",
          "right", "right", "right", "right", "right", "center", "left",
          "center", "center",
        ],
        formats: {
          4: "#,##0.00",
          5: "#,##0.##",
          6: "#,##0.##",
          7: "#,##0.##",
          8: "#,##0.##",
          9: "#,##0.##",
          10: CURRENCY,
          11: CURRENCY,
        },
        band: index % 2 === 1,
        size: 10,
        height: Math.max(
          32,
          Math.min(
            90,
            Math.ceil(
              Math.max(
                item.description.length / 44,
                annual.length / 20,
                budget.length / 34
              )
            ) * 15
          )
        ),
      }
    );
    paintBadge(ws, row, 15, CONFIDENCE_STYLE[item.confidence]);
    paintBadge(ws, row, 16, STATUS_STYLE[item.status]);
    row += 1;
  });

  const lastDataRow = row - 1;
  const totalCents = items.reduce((sum, item) => sum + (item.totalCents ?? 0), 0);

  if (items.length > 0) {
    const totalFills: Record<number, { fill: string }> = {};
    for (let col = 0; col < span; col++) totalFills[col] = { fill: NAVY_SOFT };
    writeBodyRow(
      ws,
      row,
      [
        "TOTAL", "", "", "", "", "", "", "", "", "",
        null, money(totalCents), "",
        "Sum of every planned line", "", "",
      ],
      {
        align: [
          "left", "center", "center", "left", "right", "right", "right",
          "right", "right", "right", "right", "right", "center", "left",
          "center", "center",
        ],
        formats: { 11: CURRENCY },
        bold: true,
        size: 10,
        fills: totalFills,
        height: 24,
      }
    );
    addDataBar(ws, `L${firstDataRow}:L${lastDataRow}`, TEAL);
    ws.autoFilter = {
      from: { row: headerRow, column: 1 },
      to: { row: lastDataRow, column: span },
    };
    row += 1;
  }

  row += 1;
  ws.mergeCells(row, 1, row, span);
  const note = ws.getCell(row, 1);
  note.value =
    "Every figure here is copied from the same plan used to build the GPPB sheet, so the two " +
    "cannot disagree. The input-by-input trail behind each line is on the Evidence Trail sheet. " +
    "Use the header filters to isolate a class, confidence level or status.";
  note.font = { size: 9, italic: true, color: { argb: SLATE } };
  note.alignment = { wrapText: true, vertical: "top", indent: 1 };
  note.border = border();
  ws.getRow(row).height = 40;

  finishSheet(
    ws,
    headerRow,
    `${headerRow}:${headerRow}`,
    span,
    NAVY_MID,
    `Calculation Details · FY ${targetYear}`
  );
}

/**
 * The long-format companion: one row per evidence input, so a ten-item trace
 * reads as a table instead of a wall of semicolon-joined text.
 */
function addEvidenceTrail(
  workbook: Workbook,
  items: SystemPlanItem[],
  targetYear: number
): void {
  const ws = workbook.addWorksheet("Evidence Trail");
  const headers = ["Item", "Input", "Value", "Unit"];
  const span = headers.length;
  ws.columns = [{ width: 46 }, { width: 36 }, { width: 78 }, { width: 11 }];

  writeBanner(
    ws,
    `Evidence used — FY ${targetYear}`,
    "Every input behind each planned line, one row per input.",
    span
  );

  const headerRow = 4;
  writeHeader(ws, headerRow, headers, span);

  let row = headerRow + 1;
  items.forEach((item, index) => {
    const unit = item.unit ?? "unit(s)";
    const entries =
      item.evidence.length > 0
        ? item.evidence
        : [{ label: "No evidence recorded", value: "—" }];
    entries.forEach((entry) => {
      writeBodyRow(ws, row, [item.description, entry.label, entry.value, unit], {
        align: ["left", "left", "left", "center"],
        band: index % 2 === 1,
        size: 10,
        height: Math.max(
          22,
          Math.min(
            90,
            Math.ceil(Math.max(entry.value.length / 78, entry.label.length / 36)) * 14
          )
        ),
      });
      row += 1;
    });
    if (item.note) {
      writeBodyRow(ws, row, [item.description, "Note", item.note, ""], {
        align: ["left", "left", "left", "center"],
        band: index % 2 === 1,
        size: 10,
        height: Math.max(24, Math.min(90, Math.ceil(item.note.length / 78) * 14)),
      });
      ws.getRow(row).getCell(2).font = { bold: true, color: { argb: NAVY } };
      row += 1;
    }
  });

  const lastDataRow = row - 1;
  if (items.length > 0) {
    ws.autoFilter = {
      from: { row: headerRow, column: 1 },
      to: { row: lastDataRow, column: span },
    };
  }

  row += 1;
  ws.mergeCells(row, 1, row, span);
  const note = ws.getCell(row, 1);
  note.value =
    "A line with no history is not an error: it may be a new item, or one whose issuance was " +
    "recorded only as an asset assignment. Confirm those lines before finalizing the PPMP.";
  note.font = { size: 9, italic: true, color: { argb: SLATE } };
  note.alignment = { wrapText: true, vertical: "top", indent: 1 };
  note.border = border();
  ws.getRow(row).height = 34;

  finishSheet(
    ws,
    headerRow,
    `${headerRow}:${headerRow}`,
    span,
    SLATE,
    `Evidence Trail · FY ${targetYear}`
  );
}


/* ------------------------------------------------------------------ */
/* Workbook                                                            */
/* ------------------------------------------------------------------ */

export async function buildSystemPlanWorkbook(
  ExcelJS: ExcelJSNamespace,
  result: SystemPlanResult,
  meta: { fingerprint?: string; finalizedAt?: string } = {}
): Promise<Workbook> {
  const targetYear = result.options.targetYear;
  const workbook = await buildGppbWorkbook(
    ExcelJS,
    planToDraftRows(result),
    targetYear,
    result.officeLabel
  );

  workbook.creator = "PGSO-PSMS Planning";
  workbook.lastModifiedBy = "PGSO-PSMS Planning";
  workbook.title = `PPMP FY ${targetYear}`;
  workbook.subject = "Project Procurement Management Plan";
  workbook.company = "Provincial Government Services Office";
  workbook.created = new Date(result.generatedAt);

  addDashboard(workbook, result);
  addVisualSummary(workbook, result);

  const paretoTotal = result.analysis.paretoItems.reduce(
    (sum, entry) => sum + entry.spendCents,
    0
  );
  const paretoLines = result.analysis.paretoItems.reduce(
    (sum, entry) => sum + entry.lines,
    0
  );

  addDataSheet(workbook, {
    name: "Pareto (ABC)",
    tabColor: "FF15803D",
    title: `Pareto / ABC — FY ${targetYear}`,
    subtitle: `Ranked by planned spend · ${result.analysis.concentrationNote}`,
    headers: [
      "Rank",
      "Item",
      "Class",
      "Lines",
      "Planned spend (PHP)",
      "Share",
      "Cumulative",
    ],
    rows: result.analysis.paretoItems.map((entry, index) => [
      index + 1,
      entry.name,
      entry.class,
      entry.lines,
      money(entry.spendCents),
      entry.sharePct / 100,
      entry.cumulativePct / 100,
    ]),
    widths: [7, 46, 8, 8, 21, 10, 12],
    align: ["center", "left", "center", "center", "right", "center", "center"],
    formats: { 4: CURRENCY, 5: PERCENT, 6: PERCENT },
    colorBy: "class",
    colorColumn: 2,
    dataBars: [{ column: 4, color: TEAL }],
    colorScales: [6],
    totals: ["", "TOTAL", "", paretoLines, money(paretoTotal), paretoTotal > 0 ? 1 : 0, ""],
    note:
      "Class A items carry roughly the first 80% of planned spend. Start negotiation and " +
      "competition with these; the long C tail can use simpler modes. The spend bars and the " +
      "cumulative colour scale are native Excel conditional formatting, so they update if a " +
      "price or quantity is edited.",
  });

  const kraljicLines = result.analysis.kraljic.reduce((sum, entry) => sum + entry.lines, 0);
  const kraljicSpend = result.analysis.kraljic.reduce((sum, entry) => sum + entry.spendCents, 0);

  addDataSheet(workbook, {
    name: "Kraljic",
    tabColor: "FFB45309",
    title: `Kraljic supply positioning — FY ${targetYear}`,
    subtitle: "Quadrant, supply risk and the buying strategy behind each category",
    headers: [
      "Category",
      "Quadrant",
      "Supply risk",
      "Lines",
      "Planned spend (PHP)",
      "Share",
      "Drivers",
    ],
    rows: result.analysis.kraljic.map((entry) => [
      entry.category,
      entry.quadrant,
      entry.supplyRisk,
      entry.lines,
      money(entry.spendCents),
      entry.spendSharePct / 100,
      entry.drivers.join("; "),
    ]),
    widths: [32, 14, 11, 8, 21, 10, 60],
    align: ["left", "center", "center", "center", "right", "center", "left"],
    formats: { 4: CURRENCY, 5: PERCENT },
    colorBy: "quadrant",
    colorColumn: 1,
    dataBars: [
      { column: 2, color: "FFF59E0B" },
      { column: 4, color: TEAL },
    ],
    totals: ["TOTAL", "", "", kraljicLines, money(kraljicSpend), kraljicSpend > 0 ? 1 : 0, ""],
    note:
      "Supply risk combines the number of recorded suppliers, price variation and purchase " +
      "frequency. Strategic and bottleneck categories get the longest procurement lead. " +
      "Risk bars run left-to-right from 1 (low) to 5 (high).",
  });

  addDataSheet(workbook, {
    name: "Basis & Evidence",
    tabColor: SLATE,
    title: `Basis and evidence — FY ${targetYear}`,
    subtitle:
      "Every quantity in the plan, the inputs behind it and the quarterly split",
    headers: [
      "Item",
      "Class",
      "Unit",
      "On hand",
      "Backlog",
      "Replacement",
      "Qty low",
      "Qty base",
      "Qty high",
      "Q1",
      "Q2",
      "Q3",
      "Q4",
      "Unit cost (PHP)",
      "Total (PHP)",
      "Confidence",
      "Status",
      "Basis",
    ],
    rows: result.items.map((item) => [
      item.description,
      item.assetClass === "supply"
        ? "Supply"
        : item.assetClass === "semi_expendable"
          ? "Semi-exp."
          : "PPE",
      item.unit,
      item.onHand,
      item.backlog,
      item.replacement,
      item.qtyLow,
      item.qtyBase,
      item.qtyHigh,
      item.quarters[0],
      item.quarters[1],
      item.quarters[2],
      item.quarters[3],
      item.unitCostCents === null ? null : money(item.unitCostCents),
      item.totalCents === null ? null : money(item.totalCents),
      item.confidence,
      item.status,
      compactBasis(item),
    ]),
    widths: [40, 11, 9, 9, 9, 11, 9, 9, 9, 7, 7, 7, 7, 14, 15, 11, 12, 44],
    align: [
      "left", "center", "center", "right", "right", "right", "right", "right",
      "right", "right", "right", "right", "right", "right", "right", "center",
      "center", "left",
    ],
    formats: { 13: CURRENCY, 14: CURRENCY },
    dataBars: [{ column: 7, color: TEAL }],
    colorScales: [14],
    paint: (value, _rowIndex, column) => {
      const text = String(value ?? "").toLowerCase();
      if (column === 15) {
        if (text === "high") return { fill: "FFDCFCE7", text: "FF166534", bold: true };
        if (text === "medium") return { fill: "FFFEF3C7", text: "FF92400E", bold: true };
        if (text === "low") return { fill: "FFFEE2E2", text: "FF991B1B", bold: true };
        return { fill: "FFF1F5F9", text: "FF334155", bold: true };
      }
      if (column === 16) {
        if (text === "replacement") return { fill: "FFFEE2E2", text: "FF991B1B" };
        if (text === "spiking") return { fill: "FFFEF3C7", text: "FF92400E" };
        if (text === "declining") return { fill: "FFFEF3C7", text: "FF92400E" };
        if (text === "overstocked") return { fill: "FFDBEAFE", text: "FF1E40AF" };
        if (text === "new") return { fill: "FFF1F5F9", text: "FF334155" };
        return { fill: "FFDCFCE7", text: "FF166534" };
      }
      return undefined;
    },
    note:
      "Qty base = projected annual usage + approved backlog − usable on-hand. Qty low/high use " +
      "the lowest and highest usable year. Q1–Q4 split the base using the item's own quarter " +
      "history, or the year-round default when the history is too thin to trust. The Basis column " +
      "is a short label; the full arithmetic and source documents stay on the analysis screens.",
  });

  const computedItems = result.items.filter((item) => item.qtyBase > 0);

  addCalculationDetails(workbook, computedItems, targetYear);
  addEvidenceTrail(workbook, computedItems, targetYear);

  addDataQuality(workbook, result, meta, targetYear);

  return workbook;
}

/* ------------------------------------------------------------------ */
/* Data Quality                                                        */
/* ------------------------------------------------------------------ */

function addDataQuality(
  workbook: Workbook,
  result: SystemPlanResult,
  meta: { fingerprint?: string; finalizedAt?: string },
  targetYear: number
): void {
  const quality = workbook.addWorksheet("Data Quality");
  quality.columns = [{ width: 44 }, { width: 26 }, { width: 72 }];
  quality.properties.tabColor = { argb: SLATE };

  writeBanner(
    quality,
    `Data quality — FY ${targetYear}`,
    "What was read, what matched, and what to check before submitting the plan.",
    3
  );

  const issuance = result.dataQuality.issuanceLines;
  const matched = result.dataQuality.matchedLines;
  const coverage = issuance > 0 ? matched / issuance : 1;

  let row = 4;
  writeSection(quality, row, "COVERAGE AT A GLANCE", 3);
  row += 1;
  const coverageRows: Array<[string, string | number, string, string?]> = [
    ["Issuance lines matched to a fiscal year", coverage, "Share of issuance history the plan could use", PERCENT],
    ["Plan lines with usable history", result.totals.withHistory, "Backed by at least one usable fiscal year"],
    ["Plan lines without history", result.totals.withoutHistory, "Driven by backlog, replacement flags or master data"],
  ];
  coverageRows.forEach(([label, value, note, format]) => {
    writeKpiRow(quality, row, label, value, note, format, 3);
    row += 1;
  });

  row += 1;
  writeSection(quality, row, "SOURCE RECORDS READ", 3);
  row += 1;
  writeHeader(quality, row, ["Check", "Value", "What it means"], 3);
  row += 1;

  const qualityRows: Array<[string, string, string]> = [
    [
      "Generated at",
      new Date(result.generatedAt).toLocaleString("en-PH", {
        year: "numeric",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }),
      "Use this timestamp when comparing two exports",
    ],
    ["Office / scope", result.officeLabel, "Office or record scope included in the plan"],
    ["Fiscal year planned", String(targetYear), "Year the quantities and prices are prepared for"],
    ["History window", result.years.join(", "), "Fiscal years inspected for demand"],
    ["Plan lines", String(result.totals.items), "Procurement lines in the plan"],
    ["Lines with history", String(result.totals.withHistory), "Lines backed by issuance records"],
    ["Lines without history", String(result.totals.withoutHistory), "Confirm these manually before finalizing"],
    ["Issuance lines read", String(result.dataQuality.issuanceLines), "Issuance records considered"],
    ["Issuance lines matched to a year", String(result.dataQuality.matchedLines), "Records that fell inside the history window"],
    ["Issuance lines outside the window", String(result.dataQuality.unmatchedLines), "Older records or lines without a usable year"],
    [
      "Issuance lines without an inventory/asset link",
      String(result.dataQuality.unlinkedLines),
      "Counted as demand but cannot be traced to a stock row",
    ],
    ["Approved request lines considered", String(result.dataQuality.requestsConsidered), "Approved but not yet issued — added as backlog"],
    ["Inventory rows", String(result.dataQuality.inventoryRows), "Stock rows used for on-hand and unit cost"],
    ["Delivery lines", String(result.dataQuality.deliveryRows), "Purchase lines used for supplier, price and risk"],
    ["Asset rows", String(result.dataQuality.assetRows), "Assets used for replacement and repair-heavy demand"],
    ...(meta.finalizedAt
      ? ([
          ["Finalized at", meta.finalizedAt, "When the plan was locked"],
          ["Plan fingerprint (SHA-256)", meta.fingerprint ?? "", "Identifies the exact plan version"],
        ] as Array<[string, string, string]>)
      : []),
  ];

  qualityRows.forEach(([check, value, meaning], index) => {
    writeBodyRow(quality, row, [check, value, meaning], {
      align: ["left", "center", "left"],
      band: index % 2 === 1,
    });
    const warn = /without|outside|unmatched/i.test(check);
    if (warn) {
      quality.getRow(row).getCell(2).font = { bold: true, color: { argb: "FFB45309" } };
    }
    quality.getRow(row).getCell(3).font = { size: 9, color: { argb: SLATE } };
    row += 1;
  });

  row += 1;
  writeSection(quality, row, "LIMITATIONS TO REVIEW", 3);
  row += 1;
  result.limitations.forEach((text, index) => {
    quality.mergeCells(row, 1, row, 3);
    const cell = quality.getCell(row, 1);
    cell.value = `${index + 1}. ${text}`;
    cell.font = { size: 9.5, color: { argb: INK } };
    cell.alignment = { wrapText: true, vertical: "middle", indent: 1 };
    cell.border = border();
    cell.fill = solid(index % 2 === 1 ? BAND : WHITE);
    quality.getRow(row).height = 32;
    row += 1;
  });

  row += 1;
  quality.mergeCells(row, 1, row, 3);
  const note = quality.getCell(row, 1);
  note.value =
    "A line with no history is not an error: it may be a new item, or one whose issuance was " +
    "recorded only as an asset assignment. Check the counts above before submitting. The full " +
    "evidence trail stays on the analysis screen and in the Basis & Evidence sheet.";
  note.font = { size: 9, italic: true, color: { argb: SLATE } };
  note.alignment = { wrapText: true, vertical: "top", indent: 1 };
  quality.getRow(row).height = 48;

  finishSheet(quality, 4, "4:4", 3, SLATE, `Data Quality · FY ${targetYear}`);
}

/* ------------------------------------------------------------------ */
/* Download                                                            */
/* ------------------------------------------------------------------ */

export async function downloadSystemPlanExcel(
  result: SystemPlanResult,
  meta: { fingerprint?: string; finalizedAt?: string } = {}
): Promise<void> {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = await buildSystemPlanWorkbook(ExcelJS, result, meta);
  const buf = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `PPMP_SystemData_FY${result.options.targetYear}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
