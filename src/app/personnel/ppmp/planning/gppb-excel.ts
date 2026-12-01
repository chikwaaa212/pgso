"use client";

import { qtyColumnText, type PpmpDraftRow } from "@/lib/ppmp/analytics/planning";

export const GPPB_HEADERS = [
  "General Description and Objective of the Project to be Procured",
  "Type of the Project to be Procured (whether Goods, Infrastructure and Consulting Services)",
  "Quantity and Size of the Project to be Procured",
  "Recommended Mode of Procurement",
  "Pre-Procurement Conference, if applicable (Yes/No)",
  "Start of Procurement Activity",
  "End of Procurement Activity",
  "Expected Delivery/ Implementation Period",
  "Source of Funds",
  "Estimated Budget / Authorized Budgetary Allocation (PhP)",
  "Attached Supporting Documents",
  "Remarks",
];

const NAVY = "FF1E3A5F";
const NAVY_MID = "FF2E5077";
const NAVY_SOFT = "FFEEF4FB";
const BAND = "FFF7FAFC";
const WHITE = "FFFFFFFF";
const BORDER = "FFD8E0EA";
const BUDGET_FILL = "FFE0F2FE";

const THIN_BORDER = {
  top: { style: "thin" as const, color: { argb: BORDER } },
  bottom: { style: "thin" as const, color: { argb: BORDER } },
  left: { style: "thin" as const, color: { argb: BORDER } },
  right: { style: "thin" as const, color: { argb: BORDER } },
};

function solid(argb: string) {
  return { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb } };
}

export function shortMode(mode: string): string {
  return (
    mode
      .replace(/ \(as recorded — confirm with BAC\)/, "")
      .replace(/ \(no mode in source\)/, "")
      .trim() || mode
  );
}

type ExcelJSNamespace = typeof import("exceljs");

/**
 * Build the GPPB workbook mirroring the on-screen GppbTable cell-for-cell:
 * fiscal year / end-user header, grouped headers, Column 1–12 sub-header,
 * data rows (budget column highlighted), TOTAL BUDGET footer.
 * Takes the exceljs namespace as a parameter so node tests can inject a
 * static import while the browser path lazy-loads it.
 */
export async function buildGppbWorkbook(
  ExcelJS: ExcelJSNamespace,
  rows: PpmpDraftRow[],
  targetYear: number | null,
  agency: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PGSO-PSMS Planning";
  const ws = workbook.addWorksheet(`PPMP FY${targetYear ?? "TBD"}`);
  ws.properties.tabColor = { argb: NAVY };

  ws.columns = [
    { width: 42 },
    { width: 20 },
    { width: 26 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 16 },
    { width: 20 },
    { width: 18 },
    { width: 22 },
    { width: 26 },
    { width: 30 },
  ];

  // ── Document heading ────────────────────────────────────────────────
  const fy = ws.getRow(1);
  fy.getCell(1).value = "Fiscal Year:";
  fy.getCell(1).font = { bold: true, size: 11, color: { argb: NAVY } };
  fy.getCell(2).value = targetYear ?? "TBD";
  fy.getCell(2).font = { bold: true, size: 11, color: { argb: NAVY } };
  fy.getCell(1).fill = solid(NAVY_SOFT);
  fy.getCell(2).fill = solid(NAVY_SOFT);
  fy.height = 22;

  ws.mergeCells("A2:L2");
  const eu = ws.getRow(2).getCell(1);
  eu.value = `End-User or Implementing Unit: ${agency || "General"}`;
  eu.font = { bold: true, size: 10.5, color: { argb: NAVY } };
  eu.fill = solid(NAVY_SOFT);
  eu.alignment = { vertical: "middle", indent: 1 };
  ws.getRow(2).height = 24;

  // ── Group headers ───────────────────────────────────────────────────
  const groups: [string, string, string][] = [
    ["A3", "E3", "PROCUREMENT PROJECT DETAILS"],
    ["F3", "H3", "PROJECTED TIMELINE (MM/YYYY)"],
    ["I3", "J3", "FUNDING DETAILS"],
    ["K3", "L3", ""],
  ];
  for (const [from, to, label] of groups) {
    ws.mergeCells(`${from}:${to}`);
    const c = ws.getCell(from);
    c.value = label || undefined;
    c.font = { bold: true, size: 10, color: { argb: WHITE } };
    c.alignment = { horizontal: "center", vertical: "middle" };
    c.fill = solid(NAVY);
  }
  for (let col = 1; col <= 12; col++) {
    const c = ws.getRow(3).getCell(col);
    c.border = THIN_BORDER;
    if (!c.fill) c.fill = solid(NAVY);
  }
  ws.getRow(3).height = 24;

  // ── Column headers ──────────────────────────────────────────────────
  const head = ws.getRow(4);
  GPPB_HEADERS.forEach((header, index) => {
    const c = head.getCell(index + 1);
    c.value = header;
    c.font = { bold: true, size: 9, color: { argb: WHITE } };
    c.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
    c.fill = solid(NAVY_MID);
    c.border = THIN_BORDER;
  });
  head.height = 62;

  const sub = ws.getRow(5);
  for (let i = 1; i <= 12; i++) {
    const c = sub.getCell(i);
    c.value = `Column ${i}`;
    c.font = { bold: true, size: 9, color: { argb: NAVY } };
    c.alignment = { horizontal: "center", vertical: "middle" };
    c.fill = solid(NAVY_SOFT);
    c.border = THIN_BORDER;
  }
  sub.height = 20;

  // ── Data rows ───────────────────────────────────────────────────────
  let r = 6;
  rows.forEach((d, index) => {
    const row = ws.getRow(r);
    const cells: (string | number)[] = [
      d.item,
      d.proj_type,
      qtyColumnText(d),
      shortMode(d.mode),
      d.preproc,
      d.start_activity,
      d.end_activity,
      d.delivery_period,
      d.source_funds,
      (d.total_cents ?? 0) / 100,
      d.docs,
      d.remarks,
    ];
    cells.forEach((v, i) => {
      const c = row.getCell(i + 1);
      c.value = v;
      c.alignment = { wrapText: true, vertical: "top" };
      c.border = THIN_BORDER;
      c.font = { size: 9.5 };
      if (i === 1 || i === 3 || i === 4 || i === 5 || i === 6 || i === 7 || i === 8) {
        c.alignment = { wrapText: true, vertical: "top", horizontal: "center" };
      }
      if (i === 11) {
        c.font = { size: 9, color: { argb: "FF334155" } };
      }
      if (index % 2 === 1) {
        c.fill = solid(BAND);
      }
    });
    const budget = row.getCell(10);
    budget.numFmt = "#,##0.00";
    budget.fill = solid(BUDGET_FILL);
    budget.font = { bold: true, size: 10, color: { argb: NAVY } };
    budget.alignment = { vertical: "top", horizontal: "right" };
    // Remarks carry the compact Pareto/Kraljic/quarter split, so give long
    // lines enough room to wrap instead of clipping the text.
    row.height = (d.remarks?.length ?? 0) > 64 ? 46 : 30;
    r++;
  });

  // ── Total row ───────────────────────────────────────────────────────
  const total = rows.reduce((a, d) => a + (d.total_cents ?? 0), 0);
  const trow = ws.getRow(r);
  for (let col = 1; col <= 12; col++) {
    const c = trow.getCell(col);
    c.border = THIN_BORDER;
    c.fill = solid(NAVY);
  }
  const label = trow.getCell(9);
  label.value = "TOTAL BUDGET:";
  label.font = { bold: true, size: 10, color: { argb: WHITE } };
  label.alignment = { horizontal: "right", vertical: "middle", indent: 1 };
  const tval = trow.getCell(10);
  tval.value = total / 100;
  tval.numFmt = "#,##0.00";
  tval.font = { bold: true, size: 10.5, color: { argb: WHITE } };
  tval.alignment = { horizontal: "right", vertical: "middle" };
  trow.height = 24;

  // ── Sheet behaviour ─────────────────────────────────────────────────
  ws.views = [{ state: "frozen", ySplit: 5, showGridLines: false }];
  ws.pageSetup = {
    orientation: "landscape",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.35, right: 0.35, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
    printTitlesRow: "3:5",
  };
  ws.pageSetup.printArea = `A1:L${r}`;
  ws.headerFooter = {
    oddFooter: `&LPGSO-PSMS - PPMP FY${targetYear ?? "TBD"}&CPage &P of &N&R${agency || "General"}`,
  };

  return workbook;
}

/** Browser download: lazy-loads exceljs so the solver-sized chunk stays out of the initial bundle. */
export async function downloadGppbExcel(
  rows: PpmpDraftRow[],
  targetYear: number | null,
  agency: string
): Promise<void> {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = await buildGppbWorkbook(ExcelJS, rows, targetYear, agency);
  const buf = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `PPMP_GPPB_FY${targetYear ?? "TBD"}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
