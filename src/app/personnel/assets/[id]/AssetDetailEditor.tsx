"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpRight,
  Boxes,
  CalendarDays,
  ClipboardList,
  Coins,
  Copy,
  FileText,
  History as HistoryIcon,
  Info,
  Loader2,
  Lock,
  MapPin,
  Pencil,
  QrCode,
  Save,
  Search,
  Tag,
  Trash2,
  User,
  Wallet,
  Wrench,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toaster";
import { useMasterData } from "@/hooks/use-master-data";
import { classifyCondition } from "@/lib/reporting";
import { patchRowInPage } from "@/lib/list-patch";
import { CLIENT_CACHE_KEYS, bustClientCache } from "@/lib/client-cache";
import { resourcePrefix } from "@/lib/query-keys";
import { updateUnifiedAsset, deleteAssetRecord, deleteStockRecord, type AssetHistory, type EditState, type UnifiedAssetRow } from "../actions";
import { CustomDetailSection } from "../custom-columns";
import { AssetHistorySection } from "./asset-history";
import { AssetUnitsList } from "@/components/personnel/AssetUnitsList";
import tabStyles from "../../inspections/air-section.module.css";
import qr from "../../issues/qr-record.module.css";
import d from "./detail.module.css";
import { cn } from "@/lib/utils";

type EditFieldType = {
  key: keyof UnifiedAssetRow;
  label: string;
  type: "text" | "number" | "currency" | "date" | "textarea" | "select" | "datalist";
  options?: string[];
  readOnly?: boolean;
};

const CONDITION_OPTIONS = ["serviceable", "unserviceable"];

const STATUS_OPTIONS = ["available", "disposed", "in use", "maintenance"];

const FUEL_TYPE_OPTIONS = ["gasoline", "diesel", "electric", "hybrid"];

const FIELD_SECTIONS: { title: string; fields: EditFieldType[] }[] = [
  {
    title: "Identification",
    fields: [
      { label: "Account Code", key: "account_code", type: "text" },
      { label: "Property No. (QR)", key: "qr_code", type: "text" },
      { label: "Identifier", key: "identifier", type: "text" },
      { label: "Account Title", key: "account_title", type: "select" },
      { label: "Account Name", key: "account_name", type: "text" },
      { label: "Asset Type", key: "category", type: "select" },
      { label: "Item Name", key: "article", type: "text" },
    ],
  },
  {
    title: "Item Details",
    fields: [
      { label: "Quantity", key: "quantity", type: "number" },
      { label: "Unit", key: "unit", type: "select" },
      { label: "Description", key: "description", type: "textarea" },
      { label: "Date Acquired", key: "date_acquired", type: "date" },
      { label: "Location", key: "location", type: "text" },
      { label: "End User", key: "end_user", type: "text" },
    ],
  },
  {
    title: "Financial",
    fields: [
      { label: "Total Cost", key: "total_cost", type: "currency" },
      { label: "Unit Cost", key: "unit_cost", type: "currency" },
      { label: "Condition", key: "condition", type: "select", options: CONDITION_OPTIONS },
      { label: "Status", key: "status", type: "select", options: STATUS_OPTIONS },
    ],
  },
  {
    title: "Vehicle / Equipment Details",
    fields: [
      { label: "Brand", key: "brand", type: "text" },
      { label: "Cylinders", key: "cylinders", type: "number" },
      { label: "Engine Displacement", key: "engine_displacement", type: "text" },
      { label: "Fuel Type", key: "fuel_type", type: "select", options: FUEL_TYPE_OPTIONS },
      { label: "Engine #", key: "engine_number", type: "text" },
      { label: "Chassis #", key: "chassis_number", type: "text" },
      { label: "Color", key: "color", type: "text" },
      { label: "Plate No.", key: "plate_number", type: "text" },
    ],
  },
  {
    title: "Funding & Documents",
    fields: [
      { label: "Fund", key: "fund", type: "text" },
      { label: "DV Tracking #", key: "dv_tracking_number", type: "text" },
      { label: "Supplier / Payee", key: "supplier_payee", type: "text" },
      { label: "Charge Account", key: "account_name_charge", type: "text" },
      { label: "Account Number", key: "account_number", type: "text" },
      { label: "OBR Number", key: "obr_number", type: "text" },
      { label: "DV Number", key: "dv_number", type: "text" },
      { label: "Date Received", key: "date_received", type: "date" },
    ],
  },
  {
    title: "Remarks",
    fields: [
      { label: "Remarks", key: "remarks", type: "textarea" },
    ],
  },
  {
    title: "System",
    fields: [
      { label: "Created", key: "created_at", type: "date", readOnly: true },
    ],
  },
];

/** Plain-language description + icon for each record section. */
type SectionIcon = typeof Boxes;

const SECTION_META: Record<string, { description: string; icon: SectionIcon }> = {
  Identification: {
    description: "Registry codes and names used on documents",
    icon: Tag,
  },
  "Item Details": {
    description: "What the item is, how many, and where it is kept",
    icon: Boxes,
  },
  Financial: {
    description: "Costs and the item's current condition and status",
    icon: Wallet,
  },
  "Vehicle / Equipment Details": {
    description: "Engine, plate, and other equipment information",
    icon: Wrench,
  },
  "Funding & Documents": {
    description: "Procurement, payment, and receiving references",
    icon: FileText,
  },
  Remarks: {
    description: "Notes recorded by personnel",
    icon: ClipboardList,
  },
  System: {
    description: "When this record was first created",
    icon: Info,
  },
};

const inputCls = cn(
  "w-full min-w-0 rounded-md border border-navy-200 bg-transparent px-3 py-2 text-sm text-navy-900",
  "focus-visible:border-navy-600 focus-visible:ring-navy-600/50 focus-visible:ring-[3px]",
  "disabled:cursor-not-allowed disabled:opacity-50",
);

/** 32px yellow action button used across the record header + forms. */
const ACTION_BTN = cn(
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-[6px] border border-yellow-600 bg-yellow-500 px-3 text-xs font-semibold",
  "text-navy-900 no-underline opacity-[0.92] transition-colors hover:bg-yellow-400 hover:opacity-100",
  "disabled:opacity-40"
);

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || String(value).trim() === "";
}

function fmtEditValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  return String(value);
}

const NUMERIC_EDIT_KEYS = new Set(["quantity", "cylinders", "total_cost", "unit_cost"]);

/** Canonical form used to detect "nothing actually changed" on save. */
function editValueKey(key: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "string" ? value.trim() : String(value);
  if (raw === "") return "";
  if (
    key.endsWith("_at") ||
    key.includes("date") ||
    key.includes("acquired") ||
    key.includes("received")
  ) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? raw : d.toISOString().slice(0, 10);
  }
  if (NUMERIC_EDIT_KEYS.has(key)) {
    const n = Number(raw);
    return Number.isNaN(n) ? raw : String(n);
  }
  return raw.toLowerCase();
}

function fmtDisplayValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (key.includes("cost")) {
    return new Intl.NumberFormat("en-PH", {
      style: "currency",
      currency: "PHP",
      minimumFractionDigits: 2,
    }).format(Number(value));
  }
  if (key.includes("date") || key.includes("created") || key.includes("acquired") || key.includes("received")) {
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

function statusLabel(status: string | null): string {
  if (!status) return "Unknown";
  return status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
}

function statusTone(status: string | null): "ok" | "warn" | "info" {
  if (status === "available") return "ok";
  if (status === "disposed" || status === "retired" || status === "not available") return "warn";
  return "info";
}

function conditionTone(condition: string | null | undefined): "ok" | "bad" | "warn" {
  const cls = classifyCondition(condition);
  if (cls === "serviceable") return "ok";
  if (cls === "unserviceable") return "bad";
  return "warn";
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

/**
 * Display status for the record: an asset with a holder (or no units left)
 * reads "Assigned", never "Available" — there is nothing left to issue.
 * Unserviceable equipment reads "Not available"; other non-available states
 * (maintenance/disposed) are shown as stored.
 */
function effectiveStatus(asset: UnifiedAssetRow): string | null {
  // An open repair ticket outranks the stored status — a later issuance
  // may have flipped the column to "in use" while the item is still in
  // the repair queue.
  if (asset.open_repair) return "maintenance";
  const stored = (asset.status ?? "available").trim().toLowerCase();
  if (stored !== "available") return asset.status;
  // Unserviceable equipment is never Available — read "Not available" so the
  // badge agrees with the assignment gate (stored value stays maintenance).
  if (classifyCondition(asset.condition) === "unserviceable") return "not available";
  const qty = asset.quantity;
  if (asset.assigned_to || (typeof qty === "number" && qty <= 0)) {
    return "assigned";
  }
  return asset.status;
}

function QrCard({ asset }: { asset: UnifiedAssetRow }) {
  const { toast } = useToast();
  const code = asset.qr_code ?? asset.account_code ?? asset.id;

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast({ title: "Copied", description: "Property number copied to clipboard.", variant: "success" });
    } catch {
      toast({ title: "Copy failed", description: "Your browser blocked clipboard access.", variant: "error" });
    }
  };

  return (
    <div className={d.qrCard}>
      <div className={d.qrHead}>
        <span className={d.qrHeadLabel}>
          <QrCode size={13} aria-hidden="true" />
          Scannable tag
        </span>
        <button
          type="button"
          className={cn(ACTION_BTN, "h-7 px-2")}
          onClick={() => void copyCode()}
          title="Copy property number"
        >
          <Copy size={12} aria-hidden="true" />
          Copy
        </button>
      </div>
      {asset.qr_data_url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={asset.qr_data_url}
          alt={`QR code for ${asset.account_code}`}
          className={d.qrImage}
          width={120}
          height={120}
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className={d.qrPlaceholder}>No QR code</span>
      )}
      <p className={d.qrCode}>{code}</p>
      <p className={d.qrHint}>Scan to open this record and its history</p>
    </div>
  );
}

function DateEditField({ field, asset }: { field: EditFieldType; asset: UnifiedAssetRow }) {
  const { key, label, readOnly } = field;
  const rawValue = asset[key];
  const inputId = `field-${key}`;
  const [dateValue, setDateValue] = useState<Date | undefined>(
    rawValue ? new Date(String(rawValue)) : undefined
  );

  return (
    <div className={d.field}>
      <Label htmlFor={inputId} className={d.fieldLabel}>
        {label}
      </Label>
      {readOnly ? (
        <Input
          id={inputId}
          type="text"
          value={rawValue ? fmtDisplayValue(key, rawValue) : "—"}
          disabled
          className={cn(inputCls, "bg-navy-50")}
        />
      ) : (
        <DatePicker
          id={inputId}
          value={dateValue}
          onChange={(date) => setDateValue(date)}
          placeholder="Pick a date"
        />
      )}
      <input type="hidden" name={key} value={dateValue ? dateValue.toISOString().slice(0, 10) : ""} />
    </div>
  );
}

/** Fields that belong to the accountability record once an item is assigned. */
const LOCKED_WHEN_ASSIGNED = new Set<keyof UnifiedAssetRow>([
  "quantity",
  "unit",
  "status",
  "end_user",
]);

function SelectEditField({
  field,
  asset,
  disabled = false,
  noun = "asset",
  valueOverride,
  onValueChange,
}: {
  field: EditFieldType;
  asset: UnifiedAssetRow;
  disabled?: boolean;
  /** Record noun shown in placeholders ("asset" / "stock"). */
  noun?: string;
  /** Forces the selection (used when condition makes a status invalid). */
  valueOverride?: string;
  onValueChange?: (value: string | undefined) => void;
}) {
  const { key, label, options } = field;
  const rawValue = asset[key];
  const inputId = `field-${key}`;
  const rawString = rawValue !== null && rawValue !== undefined ? String(rawValue) : "";
  const [value, setValue] = useState<string | undefined>(
    rawString.trim() ? rawString : undefined
  );
  // Keep a forced value in sync (e.g. Available → Maintenance when the item
  // is marked unserviceable). Only runs when the override itself changes so a
  // manual selection is never stomped.
  useEffect(() => {
    if (valueOverride === undefined) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync forced selection
    setValue((current) => (current === valueOverride ? current : valueOverride));
  }, [valueOverride]);

  return (
    <div className={d.field}>
      <Label htmlFor={inputId} className={d.fieldLabel}>
        {label}
      </Label>
      <Select
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onValueChange?.(next);
        }}
        disabled={disabled}
      >
        <SelectTrigger
          id={inputId}
          className={cn(inputCls, disabled && "bg-navy-50")}
        >
          <SelectValue
            placeholder={
              key === "category"
                ? `Select ${noun} type`
                : key === "condition"
                  ? "Select condition"
                  : `Select ${label.toLowerCase()}`
            }
          />
        </SelectTrigger>
        <SelectContent>
          {options?.map((opt) => (
            <SelectItem key={opt} value={opt}>
              {opt.charAt(0).toUpperCase() + opt.slice(1)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <input type="hidden" name={key} value={value ?? ""} />
    </div>
  );
}

function EditField({
  field,
  asset,
  disabled = false,
  noun = "asset",
  selectValueOverride,
  onSelectChange,
}: {
  field: EditFieldType;
  asset: UnifiedAssetRow;
  disabled?: boolean;
  /** Record noun shown in placeholders ("asset" / "stock"). */
  noun?: string;
  selectValueOverride?: string;
  onSelectChange?: (value: string | undefined) => void;
}) {
  const { key, label, type } = field;
  const rawValue = asset[key];
  const inputId = `field-${key}`;
  const commonProps = {
    id: inputId,
    name: key,
    defaultValue: fmtEditValue(key, rawValue),
    disabled,
  };

  if (type === "textarea") {
    return (
      <div className={d.field}>
        <Label htmlFor={inputId} className={d.fieldLabel}>
          {label}
        </Label>
        <textarea
          {...commonProps}
          rows={3}
          className={cn(inputCls, disabled && "bg-navy-50")}
        />
      </div>
    );
  }

  if (type === "select") {
    return (
      <SelectEditField
        field={field}
        asset={asset}
        disabled={disabled}
        noun={noun}
        valueOverride={selectValueOverride}
        onValueChange={onSelectChange}
      />
    );
  }

  // Free-text with suggestions: an existing Master Data value can be picked,
  // but a new Asset Type can also be typed. The server adds it to Master Data
  // automatically, so a new type doesn't need to wait for a Super Admin.
  if (type === "datalist") {
    const listId = `${inputId}-options`;
    return (
      <div className={d.field}>
        <Label htmlFor={inputId} className={d.fieldLabel}>
          {label}
        </Label>
        <Input
          {...commonProps}
          type="text"
          list={listId}
          className={cn(disabled && "bg-navy-50")}
        />
        <datalist id={listId}>
          {field.options?.map((opt) => (
            <option key={opt} value={opt} />
          ))}
        </datalist>
      </div>
    );
  }

  if (type === "date") {
    return <DateEditField field={field} asset={asset} />;
  }

  const htmlType = type === "number" ? "number" : type === "currency" ? "number" : "text";
  const step = type === "currency" ? "0.01" : undefined;
  // Total cost is derived from quantity × unit cost, never typed by hand.
  const autoTotal = key === "total_cost";

  return (
    <div className={d.field}>
      <Label htmlFor={inputId} className={d.fieldLabel}>
        {label}
      </Label>
      <Input
        {...commonProps}
        type={htmlType}
        step={step}
        readOnly={autoTotal}
        aria-readonly={autoTotal || undefined}
        title={autoTotal ? "Calculated automatically from quantity × unit cost" : undefined}
        className={cn((disabled || autoTotal) && "bg-navy-50", autoTotal && "cursor-default")}
      />
      {autoTotal ? (
        <p className={d.fieldNote}>Calculated from quantity × unit cost</p>
      ) : null}
    </div>
  );
}

/** A read-only label/value pair; status and condition render as pills. */
function ReadField({ field, asset }: { field: EditFieldType; asset: UnifiedAssetRow }) {
  const { key, label } = field;

  if (key === "status") {
    const value = effectiveStatus(asset);
    return (
      <div className={d.field}>
        <span className={d.fieldLabel}>{label}</span>
        <span>
          <span className={d.badge} data-tone={statusTone(value)}>
            {statusLabel(value)}
          </span>
        </span>
      </div>
    );
  }

  if (key === "condition") {
    return (
      <div className={d.field}>
        <span className={d.fieldLabel}>{label}</span>
        <span>
          {asset.condition ? (
            <span className={d.badge} data-tone={conditionTone(asset.condition)}>
              {statusLabel(asset.condition)}
            </span>
          ) : (
            <span className={cn(d.fieldValue, d.fieldEmpty)}>Not recorded</span>
          )}
        </span>
      </div>
    );
  }

  const display = fmtDisplayValue(key, asset[key]);
  const blank = display === "—";
  return (
    <div className={d.field}>
      <span className={d.fieldLabel}>{label}</span>
      <span className={cn(d.fieldValue, blank && d.fieldEmpty)}>
        {blank ? "Not recorded" : display}
      </span>
    </div>
  );
}

/** Shown when the field-label search matches nothing on this record. */
function FieldSearchEmpty({
  query,
  onClear,
}: {
  query: string;
  onClear: () => void;
}) {
  return (
    <div className={d.emptySearch} role="status">
      <p className={d.emptySearchText}>
        No field labels match “{query.trim()}”.
      </p>
      <button type="button" className={d.emptySearchClear} onClick={onClear}>
        Clear search
      </button>
    </div>
  );
}

/** One labelled record section (identification, costs, funding, …). */
function RecordSection({
  title,
  fields,
  asset,
  count,
}: {
  title: string;
  fields: EditFieldType[];
  asset: UnifiedAssetRow;
  count: number;
}) {
  const meta = SECTION_META[title];
  const Icon = meta?.icon ?? Info;
  return (
    <section className={d.card}>
      <div className={d.cardHead}>
        <span className={d.cardIcon} aria-hidden="true">
          <Icon size={15} />
        </span>
        <div className={d.cardTitles}>
          <h2 className={d.cardTitle}>{title}</h2>
          {meta?.description ? <p className={d.cardSub}>{meta.description}</p> : null}
        </div>
        <span className={d.cardCount}>
          {count} {count === 1 ? "field" : "fields"}
        </span>
      </div>
      <div className={d.cardBody}>
        <div className={d.fields}>
          {fields.map((f) => (
            <ReadField key={f.key} field={f} asset={asset} />
          ))}
        </div>
      </div>
    </section>
  );
}

export function AssetDetailEditor({
  asset,
  categories,
  readOnly = false,
  backHref,
  crumbBase,
  history = null,
  noun = "asset",
}: {
  asset: UnifiedAssetRow;
  categories: string[];
  /** Hides the Edit action for oversight (read-only) views. */
  readOnly?: boolean;
  /** Overrides the back link (defaults to the personnel list). */
  backHref?: string;
  /** Leading crumb segments; omit to render no breadcrumb. */
  crumbBase?: string;
  /** Assignment + repair timeline; each event opens its receipt. */
  history?: AssetHistory | null;
  /** Record noun used in copy ("asset" on the registry, "stock" in stocks). */
  noun?: string;
}) {
  const { toast } = useToast();
  const nounLabel = noun.charAt(0).toUpperCase() + noun.slice(1);
  const listHref = backHref ?? "/personnel/assets";
  const listLabel = crumbBase ?? `${nounLabel}s`;
  const [isEditing, setIsEditing] = useState(false);
  const [tab, setTab] = useState<"information" | "history">("information");
  const [isPending, startTransition] = useTransition();
  const [isDeleting, startDelete] = useTransition();
  const router = useRouter();
  // Optimistic overlay: submitted values paint instantly (<100ms feel);
  // rolled back on failure, kept on success. Cleared on record change.
  const [optimistic, setOptimistic] = useState<Record<string, string | null> | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale optimistic overlay on record change
    setOptimistic(null);
  }, [asset.id]);
  const displayed = useMemo(
    () => (optimistic ? ({ ...asset, ...optimistic } as UnifiedAssetRow) : asset),
    [asset, optimistic]
  );
  // The route decides the presentation, not the source table: an asset URL
  // always renders asset fields (even when the lot is backed by inventory),
  // and the stocks route passes noun="stock". Stock lots have no Asset Type of
  // their own — their title comes from Master Data → Stock titles, and the
  // catalog-derived "category" field is hidden (the stored value is preserved
  // on save).
  const isStock = noun === "stock";

  function handleDelete() {
    if (isDeleting) return;
    const ok = window.confirm(
      `Delete this ${noun}? It is removed from every list and picker, but its history stays in the database.`
    );
    if (!ok) return;
    startDelete(async () => {
      const res =
        asset.source === "stock"
          ? await deleteStockRecord(asset.id)
          : await deleteAssetRecord(asset.id);
      if (res.success) {
        bustClientCache([
          CLIENT_CACHE_KEYS.assets,
          CLIENT_CACHE_KEYS.inventory,
          CLIENT_CACHE_KEYS.adminAssets,
          CLIENT_CACHE_KEYS.adminInventory,
          CLIENT_CACHE_KEYS.dashboard,
          resourcePrefix("personnel", "assets"),
          resourcePrefix("personnel", "stocks"),
          resourcePrefix("super-admin", "assets"),
          resourcePrefix("super-admin", "stocks"),
        ]);
        toast({ title: `${nounLabel} deleted`, variant: "success" });
        router.push(listHref);
        router.refresh();
      } else {
        toast({ title: "Could not delete", description: res.error, variant: "error" });
      }
    });
  }

  // Strict-mode lookups: pick titles, types, and units from active Master Data
  // instead of retyping them, while still showing an existing value that is no
  // longer in the catalog.
  const master = useMasterData();
  const accountTitleOptions = useMemo(() => {
    const titles = new Set<string>();
    if (displayed.account_title?.trim()) titles.add(displayed.account_title.trim());
    if (isStock) {
      for (const title of master.stockTitles ?? []) {
        if (title.trim()) titles.add(title.trim());
      }
    } else {
      for (const entry of master.catalog) {
        const title = (entry.account_title ?? "").trim();
        if (title) titles.add(title);
      }
    }
    return [...titles].sort((a, b) => a.localeCompare(b));
  }, [displayed.account_title, isStock, master.catalog, master.stockTitles]);
  const categoryOptions = useMemo(() => {
    const types = new Set<string>();
    if (displayed.category?.trim()) types.add(displayed.category.trim());
    for (const type of categories) {
      if (type.trim()) types.add(type.trim());
    }
    return [...types].sort((a, b) => a.localeCompare(b));
  }, [displayed.category, categories]);
  const unitOptions = useMemo(() => {
    const units = new Set<string>();
    if (displayed.unit?.trim()) units.add(displayed.unit.trim());
    for (const unit of master.units) {
      if (unit.trim()) units.add(unit.trim());
    }
    return [...units].sort((a, b) => a.localeCompare(b));
  }, [displayed.unit, master.units]);

  // Total cost is derived: keep it in step with what is typed in Quantity and
  // Unit Cost. The field itself is read-only (see EditField).
  const formRef = useRef<HTMLFormElement>(null);
  function recomputeTotalCost() {
    const form = formRef.current;
    if (!form) return;
    const quantity = form.elements.namedItem("quantity") as HTMLInputElement | null;
    const unitCost = form.elements.namedItem("unit_cost") as HTMLInputElement | null;
    const totalCost = form.elements.namedItem("total_cost") as HTMLInputElement | null;
    if (!quantity || !unitCost || !totalCost) return;
    const qty = quantity.value.trim();
    const unit = unitCost.value.trim();
    if (qty === "" || unit === "") return;
    const qtyNum = Number(qty);
    const unitNum = Number(unit);
    if (!Number.isFinite(qtyNum) || !Number.isFinite(unitNum)) return;
    totalCost.value = String(Number((qtyNum * unitNum).toFixed(2)));
  }
  useEffect(() => {
    if (!isEditing) return;
    recomputeTotalCost();
    // Only on open: later quantity/unit-cost edits are handled by the form's
    // onInput handler, which avoids a re-render on every keystroke.
  }, [isEditing]);

  // Live draft of the condition while editing, so Status can drop "Available"
  // the moment the item is marked unserviceable (before the server round-trip).
  const [draftCondition, setDraftCondition] = useState<string | null>(asset.condition);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resync draft on record change
    setDraftCondition(asset.condition);
  }, [asset.id, asset.condition]);
  const draftUnserviceable = classifyCondition(draftCondition) === "unserviceable";

  // Discard the live condition draft when the overlay closes so a cancelled
  // edit never narrows the Status options on the next open.
  const closeEditor = () => {
    setDraftCondition(displayed.condition);
    setIsEditing(false);
  };

  // The stock view drops the Asset Type field entirely; everything else is
  // shared with the asset registry. `preservedFields` still submits the stored
  // category so a hidden field is never cleared on save.
  const baseSections = useMemo(
    () =>
      FIELD_SECTIONS.map((s) => ({
        ...s,
        fields: s.fields.filter((f) => !(isStock && f.key === "category")),
      })),
    [isStock]
  );

  const sections = baseSections.map((s) =>
    s.fields.map((f) => {
      if (f.key === "account_title") {
        return { ...f, type: "select" as const, options: accountTitleOptions };
      }
      if (f.key === "category") {
        return { ...f, type: "select" as const, options: categoryOptions };
      }
      if (f.key === "unit") {
        return { ...f, type: "select" as const, options: unitOptions };
      }
      // Unserviceable equipment cannot be Available — hide that option so the
      // edit form itself enforces the rule (the server enforces it too).
      if (f.key === "status" && draftUnserviceable) {
        return { ...f, options: STATUS_OPTIONS.filter((o) => o !== "available") };
      }
      return f;
    })
  );

  // Field search: filters the labeled inputs/sections in place. Pure client
  // state — no fetch, no debounce, no stale results. Fields stay mounted so
  // any in-progress edits survive while filtering.
  const [fieldQuery, setFieldQuery] = useState("");
  const fieldNeedle = fieldQuery.trim().toLowerCase();
  const fieldMatches = useMemo(() => {
    const perSection = baseSections.map((s) => {
      const sectionHit =
        fieldNeedle !== "" && s.title.toLowerCase().includes(fieldNeedle);
      const hits = s.fields.map(
        (f) =>
          fieldNeedle === "" ||
          sectionHit ||
          f.label.toLowerCase().includes(fieldNeedle) ||
          String(f.key).replace(/_/g, " ").includes(fieldNeedle)
      );
      const matched = hits.filter(Boolean).length;
      return { hits, matched, total: s.fields.length };
    });
    return {
      perSection,
      total: perSection.reduce((n, s) => n + s.matched, 0),
      active: fieldNeedle !== "",
    };
  }, [baseSections, fieldNeedle]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    // Snapshot submitted values as the optimistic overlay ("" → null matches
    // the server's normalization, so the display converges on save).
    const overrides: Record<string, string | null> = {};
    for (const [k, v] of formData.entries()) {
      if (k === "id" || k === "source") continue;
      const s = typeof v === "string" ? v.trim() : "";
      overrides[k] = s === "" ? null : s.slice(0, 500);
    }
    // Mirror the server rule locally so the optimistic read view is already
    // consistent: unserviceable equipment cannot stay Available.
    const nowUnserviceable = classifyCondition(overrides.condition) === "unserviceable";
    if (nowUnserviceable && (overrides.status ?? "").toLowerCase() === "available") {
      overrides.status = "maintenance";
    }
    // No-op save: a form that matches the stored record must not fire a
    // request or a success toast. Just close the editor.
    const changed = Object.keys(overrides).some(
      (key) =>
        editValueKey(key, displayed[key as keyof UnifiedAssetRow]) !==
        editValueKey(key, overrides[key])
    );
    if (!changed) {
      closeEditor();
      return;
    }
    // Optimistic-first: close the editor and paint the new values right away,
    // while the server action runs in the background. On failure the overlay
    // rolls back to server truth and a message explains what happened.
    // NOTE: this must be a plain submit handler (not `<form action>`), because
    // React treats form actions as transitions and would defer these updates
    // until the server action resolves — leaving the editor open on "Saving…".
    setOptimistic(overrides);
    setIsEditing(false);
    startTransition(async () => {
      try {
        const result: EditState = await updateUnifiedAsset({} as EditState, formData);
        if (result.success) {
          toast({
            title: "Success",
            description: nowUnserviceable
              ? `${nounLabel} updated. Unserviceable items are kept in Maintenance and cannot be assigned until marked serviceable.`
              : `${nounLabel} updated successfully.`,
            variant: "success",
          });
          // Patch every cached registry window holding this row (personnel +
          // admin lists) — no refetch. Next revalidation converges any
          // server-side normalization (catalog title snap, unit canonicalization).
          void import("@/lib/client-cache").then((m) =>
            import("@/lib/query-keys").then(({ resourcePrefix }) =>
              m.patchClientCache(
                [
                  "pgso:assets:unified",
                  "pgso:admin-assets:unified",
                  resourcePrefix("personnel", "assets"),
                  resourcePrefix("super-admin", "assets"),
                ],
                (data) => patchRowInPage(data, asset.id, overrides)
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
      } catch {
        // Network/action failure: roll back and say so instead of leaving the
        // optimistic values on screen.
        setOptimistic(null);
        toast({
          title: "Error",
          description: `Could not save ${noun}. Please try again.`,
          variant: "error",
        });
      }
    });
  };

  const displayStatus = effectiveStatus(displayed);
  // Once a unit is issued the accountability record owns the quantity, unit,
  // status and end user — editing them here would desync the PAR/ICS.
  const assigned = displayStatus === "assigned";
  const lockField = (key: keyof UnifiedAssetRow) =>
    assigned && LOCKED_WHEN_ASSIGNED.has(key);
  const historyCount = history
    ? history.issuances.length +
      history.repairs.length +
      history.requests.length +
      // A holder with no linked issuance still renders an assignment card.
      (history.assignedToName && history.issuances.length === 0 ? 1 : 0)
    : 0;
  const holderName = history?.assignedToName ?? null;
  const assignments = history?.issuances ?? [];
  const assigneeCount = new Set(assignments.map((i) => i.employee_name)).size;
  const holderNote =
    holderName === null
      ? null
      : history?.assignedToName
        ? "Current holder of this item"
        : assigneeCount > 1
          ? `Most recent of ${assignments.length} assignments · ${assigneeCount} assignees`
          : assignments.length > 1
            ? `Most recent of ${assignments.length} assignments`
            : "Assigned through PAR/ICS";

  const qtyValue =
    displayed.quantity !== null && displayed.quantity !== undefined
      ? `${displayed.quantity}${displayed.unit ? ` ${displayed.unit}` : ""}`
      : "—";
  const stats = [
    {
      label: "On hand",
      value: qtyValue,
      hint: "Units available to issue",
      icon: Boxes,
    },
    {
      label: "Unit cost",
      value: fmtDisplayValue("unit_cost", displayed.unit_cost),
      hint: "Price per unit",
      icon: Coins,
    },
    {
      label: "Total cost",
      value: fmtDisplayValue("total_cost", displayed.total_cost),
      hint: "Acquisition value",
      icon: Wallet,
    },
    {
      label: "Date acquired",
      value: fmtDisplayValue("date_acquired", displayed.date_acquired),
      hint: "When the item was acquired",
      icon: CalendarDays,
    },
  ];

  const openHistory = () => {
    setIsEditing(false);
    setTab("history");
    // Wait for the history panel to mount before scrolling to it.
    window.requestAnimationFrame(() => {
      document
        .getElementById("asset-history")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const editableSections = sections.map((fields, i) => {
    const match = fieldMatches.perSection[i];
    return { fields, match, title: baseSections[i].title };
  });

  // The edit overlay only surfaces details this record already carries (plus
  // status/condition, which always matter). Empty sections such as vehicle or
  // funding blocks stay hidden instead of presenting a wall of blank inputs.
  const editSections = editableSections
    .filter(({ title }) => title !== "System")
    .map(({ fields, match, title }) => {
      const visible = fields.filter((f, idx) => {
        if (!match.hits[idx]) return false;
        if (fieldMatches.active) return true;
        // Assets show their full field set so nothing is silently missing;
        // stocks keep hiding blanks (their lot only carries a few fields).
        if (!isStock) return true;
        if (f.key === "status" || f.key === "condition") return true;
        // A stock's Account Title is its key identity field — always offer the
        // Stock titles pick-list even when the stored value is still blank.
        if (f.key === "account_title") return true;
        return !isBlank(displayed[f.key]);
      });
      return { title, fields: visible };
    })
    .filter(({ fields }) => fields.length > 0);

  // Fields hidden from the overlay still submit their stored value so a
  // filtered edit never clears data the user did not see.
  const editVisibleKeys = new Set(
    editSections.flatMap(({ fields }) => fields.map((f) => f.key))
  );
  const preservedFields = FIELD_SECTIONS.flatMap(({ fields }) => fields).filter(
    (f) => !f.readOnly && !editVisibleKeys.has(f.key)
  );

  return (
    <section className={d.page}>
      <nav className={d.crumbs} aria-label="Breadcrumb">
        <Link href={listHref} className={d.crumbLink}>
          <ArrowLeft size={13} aria-hidden="true" />
          {listLabel}
        </Link>
        <span className={d.crumbSep} aria-hidden="true">/</span>
        <span className={d.crumbCurrent}>
          {displayed.article ?? displayed.description ?? nounLabel}
        </span>
      </nav>

      {/* ── Identity header ─────────────────────────────────────────── */}
      <header className={d.hero}>
        <div className={d.heroTop}>
          <span className={d.heroIcon} aria-hidden="true">
            <Boxes size={22} />
          </span>
          <div className={d.heroText}>
            <p className={d.eyebrow}>
              {nounLabel} record · {displayed.account_code ?? "No account code"}
            </p>
            <h1 className={d.title}>
              {displayed.article ?? displayed.description ?? nounLabel}
            </h1>
            <p className={d.subtitle}>
              {!isStock && displayed.category ? (
                <span className={d.subtitleItem}>
                  <Tag size={12} aria-hidden="true" />
                  {statusLabel(displayed.category)}
                </span>
              ) : null}
              {displayed.location ? (
                <span className={d.subtitleItem}>
                  <MapPin size={12} aria-hidden="true" />
                  {displayed.location}
                </span>
              ) : null}
              {displayed.account_title ? (
                <span className={d.subtitleItem}>
                  <ClipboardList size={12} aria-hidden="true" />
                  {displayed.account_title}
                </span>
              ) : null}
              {(isStock || !displayed.category) && !displayed.location && !displayed.account_title ? (
                <span className={d.subtitleItem}>
                  <Info size={12} aria-hidden="true" />
                  No extra details recorded yet
                </span>
              ) : null}
            </p>
          </div>

          <div className={d.heroActions}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={openHistory}
            >
              <HistoryIcon size={13} aria-hidden="true" />
              History
              {historyCount > 0 ? (
                <span className="rounded-full bg-navy-100 px-1.5 text-[10px] font-bold">
                  {historyCount}
                </span>
              ) : null}
            </Button>
            {!readOnly ? (
              <Button
                type="button"
                variant="primary"
                className={ACTION_BTN}
                onClick={() => setIsEditing(true)}
              >
                <Pencil size={13} aria-hidden="true" />
                Edit {noun}
              </Button>
            ) : null}
            {!readOnly ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 border-red-200 text-xs text-red-600 hover:bg-red-50"
                disabled={isDeleting}
                onClick={handleDelete}
                title={`Delete this ${noun}`}
              >
                {isDeleting ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 size={13} aria-hidden="true" />
                )}
                Delete
              </Button>
            ) : null}
          </div>
        </div>

        <div className={d.badgeRow}>
          <span className={d.badge} data-tone={statusTone(displayStatus)}>
            <Info size={12} aria-hidden="true" />
            {statusLabel(displayStatus)}
          </span>
          <span className={d.badge} data-tone={displayed.condition ? conditionTone(displayed.condition) : "neutral"}>
            <Wrench size={12} aria-hidden="true" />
            {displayed.condition ? statusLabel(displayed.condition) : "Condition not recorded"}
          </span>
        </div>
      </header>

      {/* ── Key numbers ─────────────────────────────────────────────── */}
      <div className={d.statGrid}>
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <div key={stat.label} className={d.statCard}>
              <span className={d.statIcon} aria-hidden="true">
                <Icon size={17} />
              </span>
              <div className={d.statBody}>
                <span className={d.statLabel}>{stat.label}</span>
                <span className={d.statValue}>{stat.value}</span>
                <span className={d.statHint}>{stat.hint}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Tabs + field search ─────────────────────────────────────── */}
      <div className={d.toolbar}>
        <div className={tabStyles.tabs} role="tablist" aria-label={`${nounLabel} sections`}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "information"}
            data-active={tab === "information"}
            className={tabStyles.tab}
            onClick={() => setTab("information")}
          >
            <ClipboardList size={13} aria-hidden="true" className="mr-1.5" />
            Information
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "history"}
            data-active={tab === "history"}
            className={tabStyles.tab}
            onClick={() => setTab("history")}
          >
            <HistoryIcon size={13} aria-hidden="true" className="mr-1.5" />
            History
            <span className={d.tabCount}>{historyCount}</span>
          </button>
        </div>
        <div className={d.toolbarTools}>
          {fieldMatches.active && tab === "information" ? (
            <span className={d.toolbarMeta}>
              {fieldMatches.total} field{fieldMatches.total === 1 ? "" : "s"} match “{fieldQuery.trim()}”
            </span>
          ) : null}
          {tab === "information" ? (
            <div className={d.fieldSearch}>
              <Search size={13} className={d.fieldSearchIcon} aria-hidden="true" />
              <Input
                type="search"
                value={fieldQuery}
                onChange={(e) => setFieldQuery(e.target.value)}
                placeholder="Find a field — e.g. supplier, cost, plate…"
                aria-label={`Search ${noun} fields by label`}
                className={d.fieldSearchInput}
              />
              {fieldQuery !== "" ? (
                <button
                  type="button"
                  className={d.fieldSearchClear}
                  onClick={() => setFieldQuery("")}
                  aria-label="Clear field search"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {tab === "history" ? (
        <div id="asset-history">
          {history ? (
            <AssetHistorySection asset={displayed} history={history} embedded noun={noun} />
          ) : (
            <Card className={d.card}>
              <div className={d.cardBody}>
                <p className={d.cardSub}>No history available for this {noun}.</p>
              </div>
            </Card>
          )}
        </div>
      ) : (
        /* ── Read mode: main facts + action rail ───────────────────── */
        <div className={d.layout}>
          <div className={d.main}>
            <div className={d.holderCard}>
              <span
                className={cn(d.holderAvatar, !holderName && d.holderAvatarEmpty)}
                aria-hidden="true"
              >
                {holderName ? initials(holderName) : <User size={16} />}
              </span>
              <div className={d.holderText}>
                <span className={d.holderKicker}>Accountability</span>
                <span className={d.holderName}>
                  {holderName ?? "Not assigned"}
                </span>
                <span className={d.holderNote}>
                  {holderName
                    ? (holderNote ?? "Assigned through PAR/ICS")
                    : "No employee currently holds this item."}
                </span>
              </div>
              <button type="button" className={ACTION_BTN} onClick={openHistory}>
                <HistoryIcon size={13} aria-hidden="true" />
                View history
                {historyCount > 0 ? (
                  <span className="rounded-full bg-navy-900/10 px-1.5 text-[10px] font-bold">
                    {historyCount}
                  </span>
                ) : null}
              </button>
            </div>

            {fieldMatches.active && fieldMatches.total === 0 ? (
              <Card className={d.card}>
                <FieldSearchEmpty query={fieldQuery} onClear={() => setFieldQuery("")} />
              </Card>
            ) : null}

            {editableSections.map(({ fields, match, title }) => {
              // Skip the System block here — "created" lives in the rail —
              // unless the reader is actively searching for it.
              if ((title === "System" && !fieldMatches.active) || match.matched === 0) return null;
              const visible = fields.filter((f, idx) => {
                if (!match.hits[idx]) return false;
                if (fieldMatches.active) return true;
                // Asset rows list every field (blank ones read "Not
                // recorded"); stock rows keep hiding blanks.
                if (!isStock) return true;
                return (
                  f.key === "status" ||
                  f.key === "condition" ||
                  f.key === "account_title" ||
                  !isBlank(displayed[f.key])
                );
              });
              if (visible.length === 0) return null;
              return (
                <RecordSection
                  key={title}
                  title={title}
                  fields={visible}
                  asset={displayed}
                  count={visible.length}
                />
              );
            })}

            <CustomDetailSection
              row={displayed}
              readOnly={readOnly}
              searchNeedle={fieldQuery}
            />
          </div>

          <aside className={d.rail}>
            <QrCard asset={displayed} />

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
                  fallbackCode={displayed.qr_code ?? displayed.account_code}
                />
              </div>
            </div>

            <div className={d.card}>
              <div className={d.cardHead}>
                <span className={d.cardIcon} aria-hidden="true">
                  <ArrowUpRight size={14} />
                </span>
                <div className={d.cardTitles}>
                  <h2 className={d.cardTitle}>Quick actions</h2>
                </div>
              </div>
              <div className={d.quickList}>
                <button type="button" className={d.quickItem} onClick={openHistory}>
                  <HistoryIcon size={14} aria-hidden="true" />
                  View history
                  {historyCount > 0 ? (
                    <span className={d.quickCount}>{historyCount}</span>
                  ) : null}
                </button>
                {!readOnly ? (
                  <button
                    type="button"
                    className={d.quickItem}
                    onClick={() => setIsEditing(true)}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    Edit {noun}
                  </button>
                ) : null}
                <Link href={listHref} className={d.quickItem}>
                  <ArrowLeft size={14} aria-hidden="true" />
                  Back to {listLabel}
                </Link>
                <div className={d.quickItem} aria-hidden="true">
                  <Info size={14} />
                  <span className={d.fieldNote}>
                    Created {fmtDisplayValue("created_at", displayed.created_at)}
                  </span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* ── Edit overlay: same record sheet as the Issues dialog ───── */}
      <Dialog
        open={isEditing}
        onOpenChange={(open) => {
          if (!open) closeEditor();
        }}
      >
        <DialogContent className={cn(qr.dialogWide, "sm:max-w-3xl")} showCloseButton={false}>
          <DialogTitle className="sr-only">Edit {noun}</DialogTitle>
          <article className={qr.record}>
            <header className={qr.header}>
              <div className={qr.headerBar}>
                <span className={qr.docTag}>EDIT</span>
                <span className={qr.docNo}>
                  {displayed.account_code ?? displayed.qr_code ?? "No account code"}
                </span>
                <button
                  type="button"
                  className={qr.closeBtn}
                  onClick={closeEditor}
                  aria-label="Close"
                  title="Close"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <h2 className={qr.headerTitle}>Edit {noun}</h2>
              <p className={qr.headerSub}>
                <strong>{displayed.article ?? displayed.description ?? nounLabel}</strong> ·
                only the details already recorded on this {noun} are shown.
              </p>
            </header>

            <form
              id="asset-edit-form"
              ref={formRef}
              onSubmit={handleSubmit}
              onInput={recomputeTotalCost}
              className={d.editOverlayBody}
            >
              <input type="hidden" name="id" value={asset.id} />
              <input type="hidden" name="source" value={isStock ? "stock" : asset.source} />
              {preservedFields.map((f) => (
                <input
                  key={f.key}
                  type="hidden"
                  name={f.key}
                  value={fmtEditValue(f.key, displayed[f.key])}
                />
              ))}

              {assigned ? (
                <p className={d.lockNotice}>
                  <Lock size={14} aria-hidden="true" />
                  <span>
                    This item is <strong>assigned</strong>. Quantity, unit, status,
                    and end user are locked to the issued PAR/ICS and cannot be
                    edited here.
                  </span>
                </p>
              ) : null}

              {fieldMatches.active && fieldMatches.total === 0 ? (
                <FieldSearchEmpty query={fieldQuery} onClear={() => setFieldQuery("")} />
              ) : null}

              {editSections.map(({ title, fields }) => {
                const meta = SECTION_META[title];
                const Icon = meta?.icon ?? Info;
                return (
                  <section key={title} className={d.card}>
                    <div className={d.cardHead}>
                      <span className={d.cardIcon} aria-hidden="true">
                        <Icon size={15} />
                      </span>
                      <div className={d.cardTitles}>
                        <h2 className={d.cardTitle}>{title}</h2>
                        {meta?.description ? (
                          <p className={d.cardSub}>{meta.description}</p>
                        ) : null}
                      </div>
                    </div>
                    <div className={d.cardBody}>
                      <div className={d.editFields}>
                        {fields.map((f) => (
                          <EditField
                            key={f.key}
                            field={f}
                            asset={displayed}
                            disabled={lockField(f.key)}
                            noun={noun}
                            onSelectChange={
                              f.key === "condition"
                                ? (value) => setDraftCondition(value ?? null)
                                : undefined
                            }
                            selectValueOverride={
                              f.key === "status" &&
                              draftUnserviceable &&
                              (displayed.status ?? "").trim().toLowerCase() === "available"
                                ? "maintenance"
                                : undefined
                            }
                          />
                        ))}
                      </div>
                    </div>
                  </section>
                );
              })}

              <section className={d.card}>
                <div className={d.cardBody}>
                  <CustomDetailSection
                    row={displayed}
                    readOnly={readOnly}
                    editMode
                    searchNeedle={fieldQuery}
                  />
                </div>
              </section>
            </form>

            <footer className={qr.footer}>
              <p className={qr.note}>
                <Info size={15} aria-hidden="true" />
                <span>
                  Blank sections are hidden so existing {noun} details are never
                  overwritten. Changes apply to every record view.
                </span>
              </p>
              <div className={qr.actions}>
                <button
                  type="button"
                  className={qr.btnOutline}
                  onClick={closeEditor}
                >
                  <X size={14} aria-hidden="true" /> Cancel
                </button>
                <button
                  type="submit"
                  form="asset-edit-form"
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
