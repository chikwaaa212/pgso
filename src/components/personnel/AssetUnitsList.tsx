"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, QrCode, ScanLine } from "lucide-react";
import { getAssetUnitQr, getAssetUnits, type AssetUnitRow } from "@/app/personnel/assets/actions";
import { cn } from "@/lib/utils";
import qr from "@/app/personnel/issues/qr-record.module.css";

interface Props {
  recordId: string;
  /** Shown only when the record has no per-piece rows (legacy data). */
  fallbackQr?: string;
  fallbackCode?: string | null;
  className?: string;
}

/** Assigned pieces lead so the QR on screen belongs to the current holder. */
function sortUnits(rows: AssetUnitRow[]): AssetUnitRow[] {
  const time = (value: string | null) => {
    if (!value) return 0;
    const t = Date.parse(value);
    return Number.isNaN(t) ? 0 : t;
  };
  return [...rows].sort((a, b) => {
    const aAssigned = a.assigned_to || a.status === "assigned" ? 1 : 0;
    const bAssigned = b.assigned_to || b.status === "assigned" ? 1 : 0;
    if (aAssigned !== bAssigned) return bAssigned - aAssigned;
    const byAssigned = time(b.assigned_at) - time(a.assigned_at);
    if (byAssigned !== 0) return byAssigned;
    return time(a.created_at) - time(b.created_at);
  });
}

function fmtDate(value: string | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

/**
 * Per-piece tag list: every unit's immutable item code, its QR tag, and the
 * current holder. Used on the asset list QR dialog and the detail page, so
 * personnel and super-admin read the same piece-level record.
 */
export function AssetUnitsList({ recordId, fallbackQr, fallbackCode, className }: Props) {
  // State is keyed by record id so switching records shows a loader without a
  // synchronous setState reset inside the effect.
  const [state, setState] = useState<{
    recordId: string;
    units: AssetUnitRow[] | null;
    error: boolean;
  }>({ recordId, units: null, error: false });
  const current =
    state.recordId === recordId
      ? state
      : { recordId, units: null as AssetUnitRow[] | null, error: false };

  // One QR at a time, like the issued-items record. The record id is part of
  // the state so a page from the previous asset never carries over.
  const [pager, setPager] = useState({ recordId, index: 0 });
  const unitIndex = pager.recordId === recordId ? pager.index : 0;
  const setUnitIndex = (index: number) => setPager({ recordId, index });

  useEffect(() => {
    let alive = true;
    getAssetUnits(recordId)
      .then((rows) => {
        if (alive) setState({ recordId, units: sortUnits(rows), error: false });
      })
      .catch(() => {
        if (alive) setState((prev) => ({ ...prev, recordId, units: [], error: true }));
      });
    return () => {
      alive = false;
    };
  }, [recordId]);

  const { units, error } = current;
  const currentUnit =
    units && units.length > 0
      ? units[Math.min(unitIndex, units.length - 1)]
      : null;

  // The bulk reader no longer ships a QR for every piece; fetch the visible
  // piece's tag once and remember it while the dialog stays open.
  const [qrByUnit, setQrByUnit] = useState<Record<string, string>>({});
  const currentQr = currentUnit
    ? qrByUnit[currentUnit.id] ?? currentUnit.qr_data_url
    : "";
  useEffect(() => {
    if (!currentUnit || currentQr) return;
    let alive = true;
    getAssetUnitQr(currentUnit.id)
      .then((url) => {
        if (!alive || !url) return;
        setQrByUnit((prev) =>
          prev[currentUnit.id] ? prev : { ...prev, [currentUnit.id]: url }
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [currentUnit, currentQr]);

  if (units === null) {
    return (
      <div className={cn("flex items-center justify-center gap-2 py-6 text-xs text-slate-500", className)}>
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        Loading unit tags…
      </div>
    );
  }

  if (error) {
    return <p className={cn("py-4 text-center text-xs text-rose-600", className)}>Could not load unit tags.</p>;
  }

  if (units.length === 0) {
    return (
      <div className={cn("flex flex-col items-center gap-2 py-4 text-center", className)}>
        {fallbackQr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={fallbackQr}
            alt={`QR code for ${fallbackCode ?? "asset"}`}
            width={96}
            height={96}
            className="h-24 w-24"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <span className="flex h-24 w-24 items-center justify-center rounded-md border border-dashed border-slate-300 text-slate-400">
            <QrCode size={22} aria-hidden="true" />
          </span>
        )}
        <p className="text-xs font-semibold text-navy-900">{fallbackCode ?? "—"}</p>
        <p className="text-[11px] text-slate-500">
          No per-piece tags yet — this record predates unit tracking.
        </p>
      </div>
    );
  }

  const safeIndex = Math.min(unitIndex, units.length - 1);
  const unit = units[safeIndex];
  if (!unit) return null;
  const hasPager = units.length > 1;

  return (
    <div className={cn(qr.unitsRoot, "flex w-full flex-col self-stretch", className)}>
      {hasPager ? (
        <div className={qr.lineNav}>
          <button
            type="button"
            className={qr.lineNavBtn}
            onClick={() => setUnitIndex(Math.max(0, safeIndex - 1))}
            disabled={safeIndex === 0}
            aria-label="Previous item"
            title="Previous item"
          >
            <ChevronLeft size={14} aria-hidden="true" />
            Prev
          </button>
          <span className={qr.lineNavCount} aria-live="polite">
            Item <strong>{safeIndex + 1}</strong> of {units.length}
          </span>
          <button
            type="button"
            className={qr.lineNavBtn}
            onClick={() => setUnitIndex(Math.min(units.length - 1, safeIndex + 1))}
            disabled={safeIndex >= units.length - 1}
            aria-label="Next item"
            title="Next item"
          >
            Next
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className={qr.body}>
        <div className={qr.qrPanel}>
          <div className={qr.qrFrame}>
            {currentQr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={currentQr}
                alt={`QR code for ${unit.item_code}`}
                width={120}
                height={120}
                loading="lazy"
                decoding="async"
              />
            ) : (
              <span className="flex h-[7.5rem] w-[7.5rem] items-center justify-center text-slate-400">
                <QrCode size={28} aria-hidden="true" />
              </span>
            )}
          </div>
          <p className={qr.scanHint}>
            <ScanLine size={14} aria-hidden="true" /> Scan to verify
          </p>
          <p className={qr.refCode} title={unit.item_code}>
            {unit.item_code}
          </p>
        </div>

        <dl className={qr.details}>
          {(
            [
              { key: "Item code", value: unit.item_code },
              { key: "Status", value: unit.status ?? "available" },
              { key: "Holder", value: unit.holder_name ?? "Unassigned — on hand" },
              {
                key: "Assigned",
                value: unit.assigned_at ? fmtDate(unit.assigned_at) : "—",
              },
              { key: "Condition", value: unit.condition ?? "—" },
            ] as const
          ).map(({ key, value }) => (
            <div key={key} className={qr.detailRow}>
              <dt className={qr.detailKey}>{key}</dt>
              <dd
                className={cn(
                  qr.detailValue,
                  (value === "—" || !value) && qr.detailValueMuted,
                  key === "Status" && "capitalize"
                )}
              >
                {value || "—"}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
