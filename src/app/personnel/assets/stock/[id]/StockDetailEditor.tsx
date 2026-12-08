"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Info, Loader2, Save, Tag, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toaster";
import { AssetUnitsList } from "@/components/personnel/AssetUnitsList";
import { patchRowInPage } from "@/lib/list-patch";
import { CLIENT_CACHE_KEYS, bustClientCache } from "@/lib/client-cache";
import { updateStock, deleteStockRecord, type EditState, type StockRow } from "../../actions";
import styles from "../../../dashboard/page.module.css";
import assetStyles from "../../page.module.css";
import qr from "@/app/personnel/issues/qr-record.module.css";
import d from "@/app/personnel/assets/[id]/detail.module.css";
import { cn } from "@/lib/utils";

const EDIT_FIELDS: {
  key: keyof StockRow;
  label: string;
  type: "text" | "number" | "date" | "textarea";
}[] = [
  { label: "Item Name", key: "item_name", type: "text" },
  { label: "Category", key: "category", type: "text" },
  { label: "Account Code", key: "account_code", type: "text" },
  { label: "Quantity", key: "quantity", type: "number" },
  { label: "Unit", key: "unit", type: "text" },
  { label: "Location", key: "location", type: "text" },
  { label: "Updated At", key: "updated_at", type: "date" },
];

// Display-only: personnel cannot edit the threshold — Super Admin sets it.
const READONLY_FIELDS: {
  key: keyof StockRow;
  label: string;
  note: string;
}[] = [
  { label: "Reorder Threshold", key: "reorder_threshold", note: "Set by Super Admin" },
];

const inputCls = cn(
  "w-full min-w-0 rounded-md border border-navy-200 bg-transparent px-3 py-2 text-sm text-navy-900",
  "focus-visible:border-navy-600 focus-visible:ring-navy-600/50 focus-visible:ring-[3px]",
  "disabled:cursor-not-allowed disabled:opacity-50",
);

function fmtDateInput(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().split("T")[0];
}

function fmtEditValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  return String(value);
}

const STOCK_PRESERVE_KEYS = [
  "item_name",
  "category",
  "account_code",
  "quantity",
  "unit",
  "unit_cost",
  "location",
  "updated_at",
] as const;

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || String(value).trim() === "";
}

/** Canonical form used to detect "nothing actually changed" on save. */
function stockValueKey(key: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "string" ? value.trim() : String(value);
  if (raw === "") return "";
  if (key.includes("date") || key.includes("updated")) {
    const date = new Date(raw);
    return Number.isNaN(date.getTime()) ? raw : date.toISOString().slice(0, 10);
  }
  if (key === "quantity" || key === "unit_cost" || key === "total_cost") {
    const n = Number(raw);
    return Number.isNaN(n) ? raw : String(n);
  }
  return raw.toLowerCase();
}

function fmtDisplayValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (key.includes("date") || key.includes("updated")) {
    const d = new Date(String(value));
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleDateString("en-PH", {
      year: "numeric",
      month: "short",
      day: "numeric",
      timeZone: "Asia/Manila",
    });
  }
  return String(value);
}

function QrCard({ stock }: { stock: StockRow }) {
  return (
    <div className={assetStyles.qrCard}>
      {stock.qr_data_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={stock.qr_data_url}
          alt={`QR code for ${stock.item_name}`}
          className={assetStyles.qrImgLarge}
          width={96}
          height={96}
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className={assetStyles.qrPlaceholder}>No QR code</span>
      )}
      <p className={assetStyles.qrLabel}>QR Data</p>
      <p className={assetStyles.qrValue}>
        {stock.item_name ?? stock.id}
      </p>
    </div>
  );
}

function EditField({ field, stock }: { field: (typeof EDIT_FIELDS)[number]; stock: StockRow }) {
  const { key, label, type } = field;
  const rawValue = stock[key];
  const inputId = `field-${key}`;
  const commonProps = {
    id: inputId,
    name: key,
    defaultValue: fmtEditValue(rawValue),
  };

  if (type === "date") {
    return (
      <div className={assetStyles.detailField}>
        <Label htmlFor={inputId} className={assetStyles.detailLabel}>
          {label}
        </Label>
        <input
          {...commonProps}
          type="date"
          defaultValue={fmtDateInput(typeof rawValue === "string" ? rawValue : null)}
          className={inputCls}
        />
      </div>
    );
  }

  const htmlType = type === "number" ? "number" : "text";

  return (
    <div className={assetStyles.detailField}>
      <Label htmlFor={inputId} className={assetStyles.detailLabel}>
        {label}
      </Label>
      <Input
        {...commonProps}
        type={htmlType}
      />
    </div>
  );
}

function ReadOnlyField({ field, stock }: { field: { key: keyof StockRow; label: string; note?: string }; stock: StockRow }) {
  const { key, label } = field;
  const note = "note" in field ? (field as { note?: string }).note : undefined;

  return (
    <div className={assetStyles.detailField}>
      <span className={assetStyles.detailLabel}>{label}</span>
      <span className={assetStyles.detailValue}>
        {fmtDisplayValue(key, stock[key])}
      </span>
      {note ? (
        <span className={assetStyles.detailLabel} style={{ fontSize: "0.6875rem" }}>
          {note}
        </span>
      ) : null}
    </div>
  );
}

export function StockDetailEditor({
  stock,
  readOnly = false,
  backHref,
  crumbBase,
}: {
  stock: StockRow;
  /** Hides the Edit action for oversight (read-only) views. */
  readOnly?: boolean;
  /** Overrides the back link (defaults to the personnel list). */
  backHref?: string;
  /** Leading crumb segments; omit to render no breadcrumb. */
  crumbBase?: string;
}) {
  const { toast } = useToast();
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [isDeleting, startDelete] = useTransition();
  // Optimistic overlay: submitted values paint instantly (<100ms feel);
  // rolled back on failure, kept on success. Cleared on record change.
  const [optimistic, setOptimistic] = useState<Record<string, string | null> | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale optimistic overlay on record change
    setOptimistic(null);
  }, [stock.id]);
  const displayed = useMemo(
    () => (optimistic ? ({ ...stock, ...optimistic } as StockRow) : stock),
    [stock, optimistic]
  );

  const handleDelete = () => {
    if (isDeleting) return;
    const ok = window.confirm(
      "Delete this stock item? It is removed from every list and picker, but its history stays in the database."
    );
    if (!ok) return;
    startDelete(async () => {
      const result = await deleteStockRecord(stock.id);
      if (result.success) {
        bustClientCache([
          CLIENT_CACHE_KEYS.assets,
          CLIENT_CACHE_KEYS.inventory,
          CLIENT_CACHE_KEYS.adminAssets,
          CLIENT_CACHE_KEYS.adminInventory,
          CLIENT_CACHE_KEYS.dashboard,
        ]);
        toast({ title: "Stock deleted", variant: "success" });
        router.push(backHref ?? "/personnel/assets");
        router.refresh();
      } else {
        toast({
          title: "Could not delete",
          description: result.error,
          variant: "error",
        });
      }
    });
  };

  const handleSubmit = (formData: FormData) => {
    const overrides: Record<string, string | null> = {};
    for (const [k, v] of formData.entries()) {
      if (k === "id") continue;
      const s = typeof v === "string" ? v.trim() : "";
      overrides[k] = s === "" ? null : s.slice(0, 500);
    }
    // No-op save: close quietly instead of firing a request and a toast.
    const changed = Object.keys(overrides).some(
      (key) =>
        stockValueKey(key, displayed[key as keyof StockRow]) !==
        stockValueKey(key, overrides[key])
    );
    if (!changed) {
      setIsEditing(false);
      return;
    }
    setOptimistic(overrides);
    startTransition(async () => {
      const result: EditState = await updateStock({} as EditState, formData);
      if (result.success) {
        toast({
          title: "Success",
          description: "Stock item updated successfully.",
          variant: "success",
        });
        setIsEditing(false);
        // Patch every cached registry window holding this row (union windows
        // carry stock rows too) — no refetch.
        void import("@/lib/client-cache").then((m) =>
          import("@/lib/query-keys").then(({ resourcePrefix }) =>
            m.patchClientCache(
              [
                "pgso:assets:unified",
                "pgso:admin-assets:unified",
                resourcePrefix("personnel", "assets"),
                resourcePrefix("super-admin", "assets"),
              ],
              (data) => patchRowInPage(data, stock.id, overrides)
            )
          )
        );
      }
      if (result.error) {
        // Roll back the optimistic overlay to server truth.
        setOptimistic(null);
        toast({
          title: "Error",
          description: result.error,
          variant: "error",
        });
      }
    });
  };

  // Only details this stock already carries are shown for editing; every
  // hidden editable key still submits its stored value.
  const editFields = EDIT_FIELDS.filter((f) => !isBlank(displayed[f.key]));
  const visibleEditKeys = new Set(editFields.map((f) => f.key));
  const preservedStockKeys = STOCK_PRESERVE_KEYS.filter(
    (key) => !visibleEditKeys.has(key)
  );

  return (
    <section className={styles.section}>
      {crumbBase ? (
        <p className={styles.crumb}>
          {crumbBase} / {displayed.item_name ?? displayed.id}
        </p>
      ) : null}

      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.title}>Stock Detail</h1>
          <p className={styles.subtitle}>
            {displayed.item_name ?? "Item"} — {displayed.account_code ?? "—"}
          </p>
        </div>
        <div className={styles.actions}>
          <Link href={backHref ?? "/personnel/assets"}>
            <Button type="button" variant="outline" size="sm">
              Back to Assets
            </Button>
          </Link>
          {!readOnly ? (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setIsEditing(true)}
            >
              Edit
            </Button>
          ) : null}
          {!readOnly ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 border-red-200 text-red-600 hover:bg-red-50"
              disabled={isDeleting}
              onClick={handleDelete}
              title="Delete this stock item"
            >
              {isDeleting ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 size={14} aria-hidden="true" />
              )}
              Delete
            </Button>
          ) : null}
        </div>
      </div>

      <Card className={styles.panel}>
        <div className={assetStyles.detailGrid}>
          <QrCard stock={displayed} />
          <div className={assetStyles.detailFields}>
            {EDIT_FIELDS.map((f) => (
              <ReadOnlyField key={f.key} field={f} stock={displayed} />
            ))}
            {READONLY_FIELDS.map((f) => (
              <ReadOnlyField key={f.key} field={f} stock={displayed} />
            ))}
          </div>
        </div>
      </Card>

      {/* Per-piece tags: the QR belongs to the assigned piece, never the
          stock-level tag. */}
      <div className={d.unitCard}>
        <div className={d.unitHead}>
          <span className={d.cardIcon} aria-hidden="true">
            <Tag size={14} />
          </span>
          <span className={d.unitTitle}>Per-piece tags</span>
        </div>
        <div className={d.unitBody}>
          <AssetUnitsList
            recordId={displayed.id}
            fallbackQr={displayed.qr_data_url}
            fallbackCode={displayed.account_code ?? displayed.item_name}
          />
        </div>
      </div>

      {/* ── Edit overlay: same record sheet as the Issues dialog ───── */}
      <Dialog
        open={isEditing}
        onOpenChange={(open) => {
          if (!open) setIsEditing(false);
        }}
      >
        <DialogContent className={cn(qr.dialogWide, "sm:max-w-3xl")} showCloseButton={false}>
          <DialogTitle className="sr-only">Edit stock</DialogTitle>
          <article className={qr.record}>
            <header className={qr.header}>
              <div className={qr.headerBar}>
                <span className={qr.docTag}>EDIT</span>
                <span className={qr.docNo}>
                  {displayed.account_code ?? displayed.item_name ?? "No account code"}
                </span>
                <button
                  type="button"
                  className={qr.closeBtn}
                  onClick={() => setIsEditing(false)}
                  aria-label="Close"
                  title="Close"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <h2 className={qr.headerTitle}>Edit stock</h2>
              <p className={qr.headerSub}>
                <strong>{displayed.item_name ?? "Stock item"}</strong> · only the
                details already recorded on this item are shown.
              </p>
            </header>

            <form
              id="stock-edit-form"
              action={handleSubmit}
              className={d.editOverlayBody}
            >
              <input type="hidden" name="id" value={displayed.id} />
              {preservedStockKeys.map((key) => (
                <input
                  key={key}
                  type="hidden"
                  name={key}
                  value={fmtEditValue(displayed[key])}
                />
              ))}

              <div className={assetStyles.detailFields}>
                {editFields.map((f) => (
                  <EditField key={f.key} field={f} stock={displayed} />
                ))}
              </div>
            </form>

            <footer className={qr.footer}>
              <p className={qr.note}>
                <Info size={15} aria-hidden="true" />
                <span>
                  Blank sections are hidden so existing stock details are never
                  overwritten. Changes apply to every record view.
                </span>
              </p>
              <div className={qr.actions}>
                <button
                  type="button"
                  className={qr.btnOutline}
                  onClick={() => setIsEditing(false)}
                >
                  <X size={14} aria-hidden="true" /> Cancel
                </button>
                <button
                  type="submit"
                  form="stock-edit-form"
                  className={qr.btnPrimary}
                  disabled={isPending}
                  aria-busy={isPending}
                >
                  {isPending ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      Saving…
                    </>
                  ) : (
                    <>
                      <Save size={14} aria-hidden="true" />
                      Save changes
                    </>
                  )}
                </button>
              </div>
            </footer>
          </article>
        </DialogContent>
      </Dialog>
    </section>
  );
}
