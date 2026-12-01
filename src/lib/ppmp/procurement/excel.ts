import "server-only";

import ExcelJS from "exceljs";
import type { NormalizedLine, ProcurementReport } from "./types";

const HEADER_FILL: ExcelJS.Fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF1B2A4A" },
};

function addSheet(wb: ExcelJS.Workbook, name: string, headers: string[], rows: (string | number | null)[][]) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.addRow(headers);
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
  header.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: "middle", wrapText: true };
  });
  for (const row of rows) ws.addRow(row);
  ws.columns.forEach((col, i) => {
    const width = Math.min(48, Math.max(12, String(headers[i] ?? "").length + 4));
    col.width = width;
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
  return ws;
}

const peso = (cents: number | null): number | null => (cents === null ? null : Math.round(cents) / 100);

function monthName(month: number | null): string {
  if (!month) return "Unscheduled";
  return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1] ?? "Unscheduled";
}

export function buildProcurementWorkbook(
  report: ProcurementReport,
  lines: NormalizedLine[] = []
): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = "PGSO";
  wb.title = "PPMP Procurement Analysis";
  wb.created = new Date();

  addSheet(
    wb,
    "Summary",
    ["Metric", "Value"],
    [
      ["Files analysed", report.overview.files],
      ["Line items", report.overview.lines],
      ["Lines with totals", report.overview.usableLines],
      ["Offices", report.overview.offices],
      ["Categories", report.overview.categories],
      ["Total ABC (PHP)", peso(report.overview.totalAbcCents)],
      ["Total calculation mismatches", report.overview.mismatchedLines],
      ["Blank procurement modes", report.overview.missingModeLines],
      ["Lines without a valid month", report.overview.invalidMonthLines],
      ["Q4 spend share (%)", report.schedule.q4SpendSharePct],
      ["Q4 bunching flag", report.schedule.q4Bunching ? "YES" : "NO"],
      ["Price outlier threshold (% above median)", report.settings.price_outlier_pct],
      ["Outlier minimum comparable lines", report.settings.outlier_min_lines],
      ["Large single-lot threshold (PHP)", peso(report.settings.large_lot_cents)],
      ["Line total tolerance (%)", report.settings.line_tolerance_pct],
      ["Pareto A / B cut-offs (%)", `${report.settings.pareto_a_pct} / ${report.settings.pareto_b_pct}`],
      ["Contract-splitting minimum line count", report.settings.splitting_min_count],
      ["Contract-splitting line cap (PHP)", peso(report.settings.splitting_max_amount_cents)],
      ["Risk model", report.risk.modelVersion],
      ["Risk training records", report.risk.trainingWindow.records],
      ["Risk training window", `${report.risk.trainingWindow.from ?? "—"} – ${report.risk.trainingWindow.to ?? "—"}`],
      ...report.limitations.map((l) => ["Limitation", l] as [string, string]),
    ]
  );

  addSheet(
    wb,
    "Normalized Lines",
    ["Office", "Fund", "PAP code", "UACS code", "Item", "Category", "Unit", "Quantity", "Unit price", "Total ABC", "Mode", "Month", "FY", "File", "Sheet", "Row"],
    lines.map((l) => [
      l.office,
      l.fund,
      l.papCode,
      l.uacsCode,
      l.item,
      l.category,
      l.unit,
      l.quantity,
      peso(l.unitPriceCents),
      peso(l.totalAbcCents),
      l.procurementMode,
      monthName(l.scheduledMonth),
      l.fiscalYear,
      l.source.filename,
      l.source.sheet,
      l.source.row,
    ])
  );

  addSheet(
    wb,
    "Pareto Categories",
    ["Category", "Spend", "Share %", "Cumulative %", "Class", "Lines"],
    report.pareto.categories.map((p) => [p.name, peso(p.spendCents), p.sharePct, p.cumulativePct, p.class, p.lines])
  );
  addSheet(
    wb,
    "Pareto Offices",
    ["Office", "Spend", "Share %", "Cumulative %", "Class", "Lines"],
    report.pareto.offices.map((p) => [p.name, peso(p.spendCents), p.sharePct, p.cumulativePct, p.class, p.lines])
  );
  addSheet(
    wb,
    "Pareto Items",
    ["Item", "Spend", "Share %", "Cumulative %", "Class", "Lines"],
    report.pareto.items.map((p) => [p.name, peso(p.spendCents), p.sharePct, p.cumulativePct, p.class, p.lines])
  );
  addSheet(
    wb,
    "Kraljic",
    ["Category", "Spend", "Spend share %", "Supply risk (1-5)", "Quadrant", "Lines"],
    report.kraljic.map((k) => [k.category, peso(k.spendCents), k.spendSharePct, k.supplyRisk, k.quadrant, k.lines])
  );
  addSheet(
    wb,
    "Consolidation",
    ["Item", "Unit", "Offices", "Office count", "Lines", "Total spend", "Total qty", "UACS codes"],
    report.consolidation.map((c) => [
      c.item,
      c.unit,
      c.offices.join("; "),
      c.officeCount,
      c.lines,
      peso(c.totalSpendCents),
      c.totalQuantity,
      c.uacsCodes.join("; "),
    ])
  );
  addSheet(
    wb,
    "Price Outliers",
    ["Item", "Office", "Unit", "Unit price", "Median price", "Deviation %", "Quantity", "Total ABC", "File", "Row"],
    report.outliers.map((o) => [
      o.item,
      o.office,
      o.unit,
      peso(o.unitPriceCents),
      peso(o.medianPriceCents),
      o.deviationPct,
      o.quantity,
      peso(o.totalAbcCents),
      o.source.filename,
      o.source.row,
    ])
  );
  addSheet(
    wb,
    "Schedule",
    ["Month", "Lines", "Spend", "Share %"],
    report.schedule.monthly.map((m) => [m.label, m.lines, peso(m.spendCents), m.sharePct])
  );
  addSheet(
    wb,
    "Quarters",
    ["Quarter", "Lines", "Spend", "Share %"],
    report.schedule.quarters.map((q) => [`Q${q.quarter}`, q.lines, peso(q.spendCents), q.sharePct])
  );
  addSheet(
    wb,
    "Q4 by Office",
    ["Office", "Lines", "Q4 lines", "Q4 spend share %", "Bunching"],
    report.schedule.byOffice.map((o) => [o.office, o.lines, o.q4Lines, o.q4SpendSharePct, o.bunching ? "YES" : "NO"])
  );
  addSheet(
    wb,
    "Splitting",
    ["Office", "Category", "Dominant mode", "Lines", "Total", "Largest line", "Items"],
    report.splitting.map((s) => [s.office, s.category, s.mode, s.lineCount, peso(s.totalCents), peso(s.largestLineCents), s.items.join("; ")])
  );
  addSheet(
    wb,
    "Spend by Office",
    ["Office", "Spend", "Lines", "Share %"],
    report.aggregates.byOffice.map((b) => [b.name, peso(b.spendCents), b.lines, b.sharePct])
  );
  addSheet(
    wb,
    "Spend by Category",
    ["Category", "Spend", "Lines", "Share %"],
    report.aggregates.byCategory.map((b) => [b.name, peso(b.spendCents), b.lines, b.sharePct])
  );
  addSheet(
    wb,
    "Spend by Mode",
    ["Mode", "Spend", "Lines", "Share %"],
    report.aggregates.byMode.map((b) => [b.name, peso(b.spendCents), b.lines, b.sharePct])
  );
  addSheet(
    wb,
    "Flagged Items",
    ["Priority", "Kind", "Rule", "Office", "Item", "Category", "Finding", "Impact (PHP)", "File", "Row", "Source rows"],
    report.flagged.map((f) => [
      f.priority,
      f.kind,
      f.ruleId,
      f.office,
      f.item,
      f.category,
      f.finding,
      peso(f.impactCents),
      f.source?.filename ?? "",
      f.source?.row ?? "",
      f.sources.map((s) => `${s.filename} · ${s.sheet} · row ${s.row}`).join("; "),
    ])
  );
  addSheet(
    wb,
    "Risk",
    ["Scope", "Name", "Overall score", "Overall level", "Samples", "Mean delay (days)", "Delay level", "Mean cost ratio", "Cost level", "Mean variation %", "Variation level", "Reasons"],
    [...report.risk.byCategory, ...report.risk.byItem].map((r) => [
      r.scope,
      r.name,
      r.overall.score,
      r.overall.level,
      r.sampleSize,
      r.schedule.mean,
      r.schedule.level,
      r.cost.mean,
      r.cost.level,
      r.variation.mean,
      r.variation.level,
      r.reasons.join(" "),
    ])
  );
  addSheet(
    wb,
    "Data Quality",
    ["Severity", "Code", "Office", "Item", "Row", "Message", "File"],
    report.dataQuality.issues.map((i) => [
      i.severity,
      i.code,
      i.office,
      i.item,
      i.rowNumber,
      i.message,
      i.source.filename,
    ])
  );
  addSheet(
    wb,
    "File Quality",
    ["File", "Lines", "Errors", "Warnings", "Notes", "Score"],
    report.dataQuality.files.map((f) => [f.filename, f.lines, f.errors, f.warnings, f.infos, f.score])
  );
  addSheet(
    wb,
    "Sheet Totals",
    ["File", "Sheet", "Declared", "Parsed", "Difference", "Status"],
    report.dataQuality.sheetChecks.map((c) => [
      c.filename,
      c.sheet,
      peso(c.declaredCents),
      peso(c.parsedCents),
      peso(c.differenceCents),
      c.ok ? "Matches" : "Review",
    ])
  );

  // Currency formats on the money columns of the main tables.
  for (const name of ["Normalized Lines", "Pareto Categories", "Pareto Offices", "Pareto Items", "Consolidation", "Price Outliers", "Splitting", "Spend by Office", "Spend by Category", "Spend by Mode", "Flagged Items", "Sheet Totals"]) {
    const ws = wb.getWorksheet(name);
    if (!ws) continue;
    ws.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      row.eachCell((cell) => {
        if (typeof cell.value === "number" && /price|spend|total|abc|impact|median/i.test(String(ws.getRow(1).getCell(cell.col).value ?? ""))) {
          cell.numFmt = '"₱"#,##0.00';
        }
      });
    });
  }

  return wb;
}
