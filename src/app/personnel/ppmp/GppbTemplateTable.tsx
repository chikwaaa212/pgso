"use client";

import { qtyColumnText, type PpmpDraftRow } from "@/lib/ppmp/analytics/planning";
import { GPPB_HEADERS, shortMode } from "./planning/gppb-excel";

function pesos(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return (cents / 100).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// Percentages keep all 12 official columns on screen without a horizontal
// scrollbar; the long description and remarks share the remaining room and
// every cell wraps anywhere so a long unbroken word cannot widen the table.
const COLUMN_WIDTHS = [
  "15%",
  "8%",
  "7%",
  "8%",
  "5.5%",
  "7%",
  "7%",
  "7.5%",
  "7%",
  "8%",
  "8%",
  "12%",
];

/**
 * The official GPPB 12-column PPMP layout rendered directly on screen. Cell
 * values come from the same draft rows the XLSX exporter uses, so the page and
 * the downloaded file never disagree.
 */
export function GppbTemplateTable({
  rows,
  targetYear,
  agency,
}: {
  rows: PpmpDraftRow[];
  targetYear: number;
  agency: string;
}) {
  const totalCents = rows.reduce((sum, row) => sum + (row.total_cents ?? 0), 0);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-8 gap-y-1 text-sm font-semibold text-navy-900">
        <span>
          Fiscal Year: <span className="font-normal">{targetYear}</span>
        </span>
        <span>
          End-User or Implementing Unit: <span className="font-normal">{agency || "General"}</span>
        </span>
      </div>

      <div className="w-full max-w-full overflow-hidden rounded-md border border-navy-200">
        <table className="w-full table-fixed border-collapse text-left text-[10px] leading-snug [&_td]:[overflow-wrap:anywhere] [&_th]:[overflow-wrap:anywhere]">
          <colgroup>
            {COLUMN_WIDTHS.map((width, index) => (
              <col key={index} style={{ width }} />
            ))}
          </colgroup>
          <thead>
            <tr className="bg-navy-50 text-center text-[9px] font-bold uppercase tracking-[0.04em] text-navy-700">
              <th colSpan={5} className="border border-navy-200 px-1 py-1.5">
                Procurement Project Details
              </th>
              <th colSpan={3} className="border border-navy-200 px-1 py-1.5">
                Projected Timeline (MM/YYYY)
              </th>
              <th colSpan={2} className="border border-navy-200 px-1 py-1.5">
                Funding Details
              </th>
              <th colSpan={2} className="border border-navy-200 px-1 py-1.5" />
            </tr>
            <tr className="bg-zinc-50 text-[8.5px] font-semibold text-navy-700">
              {GPPB_HEADERS.map((header, index) => (
                <th
                  key={header}
                  className="break-words border border-navy-200 px-1 py-1.5 align-top"
                >
                  <span className="block text-center font-bold text-navy-500">
                    Column {index + 1}
                  </span>
                  <span className="mt-0.5 block text-center leading-tight">{header}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              return (
                <tr
                  key={`${row.item}-${index}`}
                  className={`align-top ${index % 2 === 1 ? "bg-navy-50/30" : ""}`}
                >
                  <td className="break-words border border-navy-100 px-1 py-1.5 font-medium text-navy-900">
                    {row.item}
                  </td>
                  <td className="border border-navy-100 px-1 py-1.5 text-center">{row.proj_type}</td>
                  <td className="border border-navy-100 px-1 py-1.5">{qtyColumnText(row)}</td>
                  <td className="border border-navy-100 px-1 py-1.5 text-center">
                    {shortMode(row.mode)}
                  </td>
                  <td className="border border-navy-100 px-1 py-1.5 text-center">{row.preproc}</td>
                  <td className="border border-navy-100 px-1 py-1.5 text-center">
                    {row.start_activity}
                  </td>
                  <td className="border border-navy-100 px-1 py-1.5 text-center">
                    {row.end_activity}
                  </td>
                  <td className="border border-navy-100 px-1 py-1.5 text-center">
                    {row.delivery_period}
                  </td>
                  <td className="border border-navy-100 px-1 py-1.5">{row.source_funds}</td>
                  <td className="break-words border border-navy-100 bg-sky-50 px-1 py-1.5 text-right font-semibold tabular-nums text-navy-900">
                    {pesos(row.total_cents)}
                  </td>
                  <td className="border border-navy-100 px-1 py-1.5">{row.docs}</td>
                  <td className="border border-navy-100 px-1 py-1.5">{row.remarks}</td>
                </tr>
              );
            })}
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={12}
                  className="border border-navy-100 px-3 py-6 text-center text-sm text-zinc-500"
                >
                  No items matched the selected range and type.
                </td>
              </tr>
            ) : null}
          </tbody>
          <tfoot>
            <tr className="bg-navy-50 font-bold text-navy-900">
              <td colSpan={9} className="border border-navy-200 px-2 py-1.5 text-right">
                TOTAL BUDGET:
              </td>
              <td className="border border-navy-200 px-1.5 py-1.5 text-right tabular-nums">
                {pesos(totalCents)}
              </td>
              <td colSpan={2} className="border border-navy-200 px-1.5 py-1.5" />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
