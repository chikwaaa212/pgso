"use client";

import { useState } from "react";
import { Download, QrCode, ScanLine, ShieldCheck, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { getMyAssetUnitQr, type MyAssetUnit } from "@/app/employee/actions";
import qr from "@/app/personnel/issues/qr-record.module.css";

export interface UnitQrParent {
  article: string | null;
  description: string | null;
  account_code: string | null;
  property_number: string | null;
  location: string | null;
  unit: string | null;
}

function fmtDate(value: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

/**
 * "View QR" trigger + record overlay for a tracked piece, matching the
 * employee requests QR button and dialog exactly (same trigger class, same
 * dialog chrome) so both tables read the same way.
 */
export function UnitQrButton({
  unit,
  parent,
}: {
  unit: MyAssetUnit;
  parent: UnitQrParent;
}) {
  const [open, setOpen] = useState(false);
  // The bulk Assigned read no longer ships a QR for every piece; fetch this
  // one on demand the first time the overlay opens.
  const [qrUrl, setQrUrl] = useState(unit.qr_data_url ?? "");
  const [qrLoading, setQrLoading] = useState(false);
  const status = unit.status ? unit.status.toUpperCase() : "ASSIGNED";

  const handleOpen = () => {
    setOpen(true);
    if (qrUrl || qrLoading) return;
    setQrLoading(true);
    getMyAssetUnitQr(unit.id)
      .then((url) => setQrUrl(url))
      .catch(() => setQrUrl(""))
      .finally(() => setQrLoading(false));
  };

  const rows = [
    { key: "Article", value: parent.article?.trim() || "—" },
    { key: "Description", value: parent.description?.trim() || "—" },
    { key: "Account code", value: parent.account_code?.trim() || "—" },
    { key: "Property no.", value: parent.property_number?.trim() || "—" },
    { key: "Custodian", value: unit.holder_name?.trim() || "—" },
    { key: "Issued by", value: unit.issued_by?.trim() || "—" },
    { key: "Assigned", value: fmtDate(unit.assigned_at) },
    { key: "Location", value: parent.location?.trim() || "—" },
    { key: "Status", value: status },
  ];

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        className={qr.trigger}
        title={`View the QR record for ${unit.item_code}`}
      >
        <QrCode size={14} aria-hidden="true" />
        View QR
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className={`${qr.dialogWide} sm:max-w-2xl`} showCloseButton={false}>
          <DialogTitle className="sr-only">
            QR record for {parent.article ?? unit.item_code}
          </DialogTitle>
          <article className={`${qr.record} ${qr.printArea}`} aria-label="Item QR record">
            <header className={qr.header}>
              <div className={qr.headerBar}>
                <span className={qr.docTag}>QR</span>
                <span className={qr.docNo}>No. {unit.item_code}</span>
                <button
                  type="button"
                  className={qr.closeBtn}
                  onClick={() => setOpen(false)}
                  aria-label="Close"
                  title="Close"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <h2 className={qr.headerTitle}>{parent.article ?? "Item"}</h2>
              <p className={qr.headerSub}>
                {status.toLowerCase()} · assigned {fmtDate(unit.assigned_at)}
              </p>
            </header>

            <div className={qr.body}>
              <div className={qr.qrPanel}>
                <div className={qr.qrFrame}>
                  {qrUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={qrUrl}
                      alt={`QR record for ${unit.item_code}`}
                      width={168}
                      height={168}
                      loading="lazy"
                      decoding="async"
                    />
                  ) : qrLoading ? (
                    <span className="text-xs text-navy-500">Loading QR…</span>
                  ) : null}
                </div>
                <p className={qr.scanHint}>
                  <ScanLine size={14} aria-hidden="true" />
                  Scan to verify
                </p>
                <p className={qr.refCode}>Item {unit.item_code}</p>
              </div>

              <dl className={qr.details}>
                {rows.map((row) => (
                  <div key={row.key} className={qr.detailRow}>
                    <dt className={qr.detailKey}>{row.key}</dt>
                    <dd className={qr.detailValue}>{row.value}</dd>
                  </div>
                ))}
              </dl>
            </div>

            <footer className={qr.footer}>
              <p className={qr.note}>
                <ShieldCheck size={15} aria-hidden="true" />
                <span>
                  <strong>Verified record.</strong> The QR contains identification
                  fields only — no cost or supplier data.
                </span>
              </p>
              <div className={`${qr.actions} ${qr.noPrint}`}>
                {qrUrl ? (
                  <a
                    href={qrUrl}
                    download={`${unit.item_code}.svg`}
                    className={qr.btnPrimary}
                  >
                    <Download size={14} aria-hidden="true" />
                    Download QR
                  </a>
                ) : null}
              </div>
            </footer>
          </article>
        </DialogContent>
      </Dialog>
    </>
  );
}
