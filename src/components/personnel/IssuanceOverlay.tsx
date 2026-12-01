"use client";

import { Download, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { IssuancePreview } from "./IssuancePreview";
import { ReceiptLoading } from "./ReceiptLoading";
import { issuanceDocLabel, issuanceDocSlug } from "@/lib/issuance-rules";
import { cn } from "@/lib/utils";
import qr from "@/app/personnel/issues/qr-record.module.css";
import assetStyles from "@/app/personnel/assets/page.module.css";

/** The minimum facts every overlay needs to describe one PAR/ICS/RIS. */
export interface IssuanceOverlayDoc {
  id: string;
  doc_type: string;
  doc_no: string | null;
  doc_date: string | null;
  employee_name: string;
}

function fmtDate(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

/**
 * Official PAR / ICS / RIS preview overlay — the server-rendered PDF from the
 * client's workbook template, wrapped in the same document header. Shared by
 * the issues registry (`/personnel/issues`, `/super-admin/issues`) and the
 * Super Admin transactions ledger so every route opens an identical overlay.
 */
export function IssuanceOverlay({
  open,
  doc,
  loading = false,
  onClose,
}: {
  open: boolean;
  doc: IssuanceOverlayDoc | null;
  /** True while the record is being fetched — shows the shared spinner. */
  loading?: boolean;
  onClose: () => void;
}) {
  const title = doc ? issuanceDocLabel(doc.doc_type) : "Official document";

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className={cn(
          qr.dialogWide,
          qr.pdfDialog,
          "w-[min(1280px,96vw)] max-w-none sm:max-w-[min(1280px,96vw)]"
        )}
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">
          {doc
            ? `${title} — ${doc.doc_no ?? "no document number"} issued to ${doc.employee_name}`
            : "Official document preview"}
        </DialogTitle>
        {loading ? (
          <ReceiptLoading label="Loading report…" />
        ) : !doc ? (
          <p className="px-5 py-10 text-center text-sm font-medium text-zinc-500">
            This record is no longer available.
          </p>
        ) : (
          <div className={qr.record}>
            <header className={qr.header}>
              <div className={qr.headerBar}>
                <span className={qr.docTag} data-kind={doc.doc_type}>
                  {doc.doc_type}
                </span>
                <span className={qr.docNo}>
                  {doc.doc_no ? `No. ${doc.doc_no}` : "No document number"}
                </span>
                <button
                  type="button"
                  className={qr.closeBtn}
                  onClick={onClose}
                  aria-label="Close"
                  title="Close"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <h2 className={qr.headerTitle}>{title}</h2>
              <p className={qr.headerSub}>
                Issued to <strong>{doc.employee_name}</strong> on{" "}
                {fmtDate(doc.doc_date)}
              </p>
            </header>
            <div style={{ padding: "1rem 1.25rem 1.1rem" }}>
              <IssuancePreview
                id={doc.id}
                docType={doc.doc_type}
                docNo={doc.doc_no}
              />
              <p style={{ margin: "0.75rem 0 0" }}>
                <a
                  href={`/api/personnel/issuances/${doc.id}/${issuanceDocSlug(doc.doc_type)}`}
                  className={assetStyles.rowActionMuted}
                >
                  <Download size={13} aria-hidden="true" /> Download Excel
                </a>
              </p>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
