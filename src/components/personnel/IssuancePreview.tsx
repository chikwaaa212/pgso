"use client";

import { IssuancePdfFrame } from "./IssuancePdfFrame";
import { issuanceDocLabel } from "@/lib/issuance-rules";
import stockStyles from "@/app/personnel/stocks/page.module.css";

/**
 * Shared PAR/ICS/RIS preview used by both the personnel and super-admin
 * `issuances` overlays. Keeping the frame in one component guarantees the two
 * portals render the exact same filled template (the PDF is generated from the
 * official Excel workbook on the server).
 */
export function IssuancePreview({
  id,
  docType,
  docNo,
  pdfHref,
}: {
  id: string;
  docType: string;
  docNo: string | null;
  /** Portal-scoped PDF endpoint. Defaults to the personnel route. */
  pdfHref?: string;
}) {
  const title = `${issuanceDocLabel(docType)} ${docNo ?? ""}`.trim();

  // Stretch to the dialog width. As a flex child of the centered receipt
  // stack this wrapper would otherwise shrink to the width of its hint text,
  // squeezing the embedded PDF into a narrow column.
  return (
    <div
      className={stockStyles.toolbarInfo}
      style={{ display: "grid", gap: "0.75rem", width: "100%", minWidth: 0 }}
    >
      <IssuancePdfFrame
        href={pdfHref ?? `/api/personnel/issuances/${id}/pdf`}
        title={title}
      />
    </div>
  );
}
