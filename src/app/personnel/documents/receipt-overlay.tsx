"use client";

import { Printer } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import overlay from "./receipt-overlay.module.css";
import { useDialogPrintMode } from "@/hooks/use-dialog-print-mode";
import { printPdf } from "@/lib/print-pdf";

/**
 * Shared document-preview dialog.
 *
 * `printable` adds a Print button and a page-scoped print mode: while the
 * overlay is open the body carries `data-print-active`, so the print
 * stylesheet can hide the app chrome + dialog shell and print only the
 * official form (PAR / ICS / IAR) at full page width.
 *
 * `printHref` is for previews that embed a PDF (PAR / ICS / RIS). Printing
 * the host page would give blank sheets because browsers do not paginate an
 * embedded PDF with its parent, so the button prints the PDF document itself.
 */
export function ReceiptOverlay({
  open,
  title,
  onClose,
  printable = false,
  printHref,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  printable?: boolean;
  /** Same-origin PDF URL the preview shows; prints the PDF instead of the page. */
  printHref?: string;
  children: React.ReactNode;
}) {
  // Flag the document so print CSS can scope itself to this overlay. PDF
  // previews print their own document, so the page-scoped mode is skipped.
  useDialogPrintMode(open && printable && !printHref);

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <DialogContent
        data-print-root={printable ? "true" : undefined}
        className={`${overlay.overlayContent} w-full sm:max-w-5xl`}
      >
        <div
          className={`${overlay.headRow} ${
            printable ? overlay.headRowPrintable : ""
          }`}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          {printable ? (
            <button
              type="button"
              className={overlay.printButton}
              onClick={() =>
                printHref ? printPdf(printHref) : window.print()
              }
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              Print
            </button>
          ) : null}
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
