"use client";

import { useState } from "react";
import { FileText } from "lucide-react";
import { ReceiptOverlay } from "@/app/personnel/documents/receipt-overlay";
import { IssuancePreview } from "@/components/personnel/IssuancePreview";
import { issuanceDocLabel } from "@/lib/issuance-rules";
import req from "./page.module.css";

export interface RequestIssuanceRef {
  id: string;
  doc_type: string;
  doc_no: string | null;
}

/**
 * "See RIS" (or PAR / ICS) row action for a request whose approval already
 * produced an issuance document. Opens the official form in an overlay —
 * the same preview used by the Issuances page, so there is only one renderer.
 */
export function RequestIssuanceButton({
  issuance,
  pdfHref,
}: {
  issuance: RequestIssuanceRef;
  /** Override the PDF endpoint (the employee portal serves its own scoped
   *  route; personnel / super admin use the personnel route by default). */
  pdfHref?: string;
}) {
  const [open, setOpen] = useState(false);
  const href = pdfHref ?? `/api/personnel/issuances/${issuance.id}/pdf`;
  const label = issuance.doc_type === "RIS" ? "See RIS" : `See ${issuance.doc_type}`;
  // Overlay header stays the document name only — the doc number is already
  // printed on the form, so it should not be appended to the title.
  const title = issuanceDocLabel(issuance.doc_type);

  return (
    <>
      <button
        type="button"
        className={req.rowActionMuted}
        title={`Open the ${issuanceDocLabel(issuance.doc_type)} issued for this request`}
        onClick={() => setOpen(true)}
      >
        <FileText size={13} aria-hidden="true" />
        {label}
      </button>
      <ReceiptOverlay
        open={open}
        title={title}
        onClose={() => setOpen(false)}
        printable
        printHref={href}
      >
        <IssuancePreview
          id={issuance.id}
          docType={issuance.doc_type}
          docNo={issuance.doc_no}
          pdfHref={href}
        />
      </ReceiptOverlay>
    </>
  );
}
