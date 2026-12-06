"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/ui/action-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  approveRequestWithIssuance,
  createDirectIssuance,
  getIssuanceFormOptions,
  getSuggestedIssuanceDocNo,
  updateEmployeePosting,
  type EvaluateLineInput,
  type IssuanceAssetOption,
  type IssuanceEmployeeOption,
} from "@/app/personnel/issuances/actions";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileText,
  Package,
  PackageOpen,
  UserRound,
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Info,
  Lock,
  X,
} from "lucide-react";
import {
  ISSUANCE_THRESHOLD,
  formatPeso,
  requiresRisCompanion,
  resolveIssuanceDocType,
  type IssuanceDocType,
} from "@/lib/issuance-rules";
import { cn } from "@/lib/utils";

/** Two-letter avatar initials ("Ms. dis m gris" → "MD"). */
function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "?"
  );
}

function Field({
  label,
  required,
  className,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  className?: string;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      <Label className="text-xs font-semibold text-navy-800">
        {label}
        {required ? (
          <span className="text-red-600" aria-hidden="true">
            {" "}
            *
          </span>
        ) : null}
      </Label>
      {children}
      {hint ? (
        <p className="text-[11px] leading-snug text-navy-500">{hint}</p>
      ) : null}
    </div>
  );
}

/** Compact section header: numbered chip + icon + title + one-line hint. */
function SectionHead({
  step,
  icon,
  title,
  hint,
}: {
  step: number;
  icon: React.ReactNode;
  title: string;
  hint?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-navy-100 text-[11px] font-bold text-navy-700">
        {step}
      </span>
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-navy-700">
          {icon}
          {title}
        </p>
        {hint ? (
          <p className="mt-0.5 text-[11px] leading-snug text-navy-500">{hint}</p>
        ) : null}
      </div>
    </div>
  );
}

/** Small read-only metric used inside the issuance banner. */
function Stat({
  label,
  value,
  emphasis,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
}) {
  return (
    <div
      className={cn(
        "min-w-[92px] rounded-lg bg-white/90 px-2.5 py-1.5 ring-1 ring-inset",
        emphasis ? "ring-amber-300" : "ring-navy-200/70"
      )}
    >
      <p className="text-[9px] font-bold uppercase tracking-[0.12em] text-navy-500">
        {label}
      </p>
      <p
        className={cn(
          "text-sm font-semibold tabular-nums",
          emphasis ? "text-amber-700" : "text-navy-900"
        )}
      >
        {value}
      </p>
    </div>
  );
}

/** "3 available" / "5 pcs on hand" — shown next to every pick-list entry. */
function availabilityLabel(a: IssuanceAssetOption): string {
  if (a.disabledReason) return a.disabledReason;
  if (a.kind === "stock")
    return `${a.quantity ?? 0}${a.unit ? ` ${a.unit}` : ""} on hand`;
  if (typeof a.quantity !== "number") return "Single unit";
  return a.quantity > 0 ? `${a.quantity} available` : "No units left";
}

function toIso(d: Date | undefined) {
  return d ? d.toISOString().slice(0, 10) : "";
}

/** Local YYYY-MM-DD (no UTC shift — toISOString would move the day back). */
function formatLocalDate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Parse a YYYY-MM-DD string as a local date (no UTC shift). */
function parseLocalDate(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Keep digits only so number fields cannot hold a negative value. */
function digitsOnly(value: string): string {
  return value.replace(/[^\d]/g, "");
}

/** Sentinel value for the "type a name" option in employee pickers. */
const MANUAL_EMPLOYEE = "__manual_employee";

/** Clamp a typed quantity into [1, max]; empty stays empty while typing. */
function clampQuantity(value: string, max: number): string {
  const digits = digitsOnly(value);
  if (digits === "") return "";
  const n = Math.min(Math.max(1, Number(digits)), Math.max(1, max));
  return String(Number.isFinite(n) ? n : 1);
}

export interface IssuanceRequestLinePrefill {
  asset_id: string | null;
  /** Asset registry row vs stock lot — set by the request reader. */
  kind?: "asset" | "stock" | null;
  quantity: number;
  unit_cost: number | null;
  description: string;
}

export interface IssuanceRequestPrefill {
  id: string;
  employee_id: string;
  employee_name: string;
  asset_id: string | null;
  /** `transfer` requests default their purpose to the transfer message and
   *  preselect the destination employee. */
  request_type?: string;
  transfer_to?: string | null;
  new_location?: string | null;
  lines?: IssuanceRequestLinePrefill[];
}

interface EvalRow {
  key: number;
  itemId: string;
  /** Asset registry item vs stock/inventory lot. The picker filters to this. */
  kind: "asset" | "stock";
  quantity: string;
  override: string;
  lineDesc: string;
  /** Snapshot from the request line — used when the item is no longer in the
   *  assignable options list (e.g. an unavailable asset or a depleted stock). */
  snapshotUnitCost: number | null;
}

function initialRows(
  request: IssuanceRequestPrefill | null | undefined,
  presetAssetId: string | null | undefined,
  lockedKind?: "asset" | "stock"
): EvalRow[] {
  if (request?.lines && request.lines.length > 0) {
    return request.lines.map((l, i) => ({
      key: i + 1,
      itemId: l.asset_id ?? "",
      kind:
        l.kind === "stock"
          ? ("stock" as const)
          : l.kind === "asset"
            ? ("asset" as const)
            : (lockedKind ?? ("asset" as const)),
      quantity: String(Math.max(1, Math.floor(Number(l.quantity) || 1))),
      override: "",
      lineDesc: l.description ?? "",
      snapshotUnitCost: l.unit_cost ?? null,
    }));
  }
  return [
    {
      key: 1,
      itemId: request?.asset_id ?? presetAssetId ?? "",
      kind: lockedKind ?? ("asset" as const),
      quantity: "1",
      override: "",
      lineDesc: "",
      snapshotUnitCost: null,
    },
  ];
}

/**
 * Shared evaluation dialog (steps 2–4). Used by BOTH entry paths:
 * - approve-request: employee-initiated new_assignment → approval runs the
 *   same issuance check → ₱50k PAR/ICS → sign → assign as direct issues.
 *   Multi-line requests produce ONE consolidated document per approval:
 *   line totals are summed to a grand total and a single PAR (over ₱50k)
 *   or ICS (₱50k or less) is issued for all lines together.
 * - direct: personnel-initiated assignment with no request at all (1 row).
 */
/** What the dialog is about to change — lets lists paint optimistically. */
export interface IssuanceOptimisticLine {
  itemId: string;
  kind: "asset" | "stock";
  quantity: number;
  employeeId: string;
  /** Recipient name, so lists can paint the assignee immediately. */
  employeeName?: string;
}

export function IssuanceEvaluateDialog({
  open,
  onOpenChange,
  mode,
  request,
  presetAssetId,
  lockedKind,
  onSuccess,
  onOptimisticSubmit,
  onFailure,
  onReject,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  mode: "approve-request" | "direct";
  request?: IssuanceRequestPrefill | null;
  /** Pre-select this asset/stock (e.g. from the Assets row). */
  presetAssetId?: string | null;
  /**
   * When opened from the Assets or Stocks page, fix the item type to that
   * page so the operator never has to pick between asset and stock.
   */
  lockedKind?: "asset" | "stock";
  onSuccess?: () => void;
  /**
   * Fired the moment the user confirms (before the server answers) so the
   * owning list can decrement quantities / mark the row assigned instantly.
   * `onFailure` tells the list to roll back to server truth.
   */
  onOptimisticSubmit?: (lines: IssuanceOptimisticLine[]) => void;
  onFailure?: () => void;
  /** Request approvals offer a Reject choice in the footer. The owning page
   *  opens its remarks dialog and rejects without touching item assignment. */
  onReject?: () => void;
}) {
  const now = new Date();
  const today = formatLocalDate(now);
  const [employees, setEmployees] = useState<IssuanceEmployeeOption[]>([]);
  const [items, setItems] = useState<IssuanceAssetOption[]>([]);
  const [optionsError, setOptionsError] = useState("");

  /**
   * Asset transfers still produce a PAR/ICS, but the document records where
   * the item is going. The destination comes from the request's
   * machine-readable first line (passed in by the requests page).
   */
  const transferPrefill =
    request?.request_type === "transfer"
      ? {
          name: request.transfer_to?.trim() ?? "",
          location: request.new_location?.trim() ?? "",
        }
      : null;
  /** Transfers and new assignments are evaluated (issuance check → PAR/ICS →
   *  sign → record), never approved in one click — keep the wording aligned. */
  const isTransferRequest = request?.request_type === "transfer";

  // Fresh mount per opening (parents render conditionally with a key), so
  // prop-derived initializers below run with the correct request/preset.
  const [employeeId, setEmployeeId] = useState(request?.employee_id ?? "");
  /** Direct assignments may target an employee with no account yet. */
  const [manualRecipient, setManualRecipient] = useState(false);
  const [manualRecipientName, setManualRecipientName] = useState("");
  /**
   * A request is either entirely asset or entirely stock. When every stored
   * line agrees, lock the picker to that kind so evaluation cannot turn a
   * stock request into an asset issuance (or the reverse).
   */
  const requestKindLock = (() => {
    const kinds = new Set(
      (request?.lines ?? [])
        .map((l) => l.kind)
        .filter((k): k is "asset" | "stock" => k === "asset" || k === "stock")
    );
    return kinds.size === 1 ? [...kinds][0] : undefined;
  })();
  const rowKindLock = lockedKind ?? requestKindLock;
  // Multi-line approval rows (direct mode always keeps exactly one).
  const [rows, setRows] = useState<EvalRow[]>(() =>
    initialRows(request, presetAssetId, rowKindLock)
  );
  const [rowSeq, setRowSeq] = useState(
    () => initialRows(request, presetAssetId, rowKindLock).length + 1
  );
  const [isForIssuance, setIsForIssuance] = useState(true);
  /** Explicit operator choice; null = use the suggested PAR/ICS from the ₱50k
   *  total-value rule. Every issuance also captures a companion RIS. */
  const [docTypeChoice, setDocTypeChoice] = useState<IssuanceDocType | null>(
    null
  );
  const [entity, setEntity] = useState("PROVINCE OF DAVAO ORIENTAL");
  const [fundCluster, setFundCluster] = useState("");
  // RIS header fields (stock issuances).
  const [division, setDivision] = useState("");
  const [fppCode, setFppCode] = useState("");
  const [office, setOffice] = useState("PGSO");
  // Companion RIS (second document step) — every PAR/ICS needs one.
  const [risNo, setRisNo] = useState("");
  const [risNoTouched, setRisNoTouched] = useState(false);
  const [risDate, setRisDate] = useState(today);
  const [risDivision, setRisDivision] = useState("");
  const [risFppCode, setRisFppCode] = useState("");
  const [risOffice, setRisOffice] = useState("PGSO");
  const [risPurpose, setRisPurpose] = useState("");
  const [docNo, setDocNo] = useState("");
  // True once the operator edits the number — stop overriding their value with
  // the system suggestion.
  const [docNoTouched, setDocNoTouched] = useState(false);
  const [docDate, setDocDate] = useState(today);
  const [description, setDescription] = useState("");
  const [propertyNo, setPropertyNo] = useState("");
  const [inventoryItemNo, setInventoryItemNo] = useState("");
  const [estUsefulLife, setEstUsefulLife] = useState("");
  const [dateAcquired, setDateAcquired] = useState("");
  // PAR supplier block + purpose, printed on the official template.
  const [supplier, setSupplier] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [poNo, setPoNo] = useState("");
  const [poDate, setPoDate] = useState("");
  const [prNo, setPrNo] = useState("");
  const [prDate, setPrDate] = useState("");
  const [dvNo, setDvNo] = useState("");
  const [cafoaNo, setCafoaNo] = useState("");
  const [trackingNo, setTrackingNo] = useState("");
  const [accountCode, setAccountCode] = useState("");
  // Transfers start with a readable default that personnel can still edit.
  const [purpose, setPurpose] = useState(() =>
    transferPrefill
      ? `For transfer${
          transferPrefill.name ? ` to ${transferPrefill.name}` : ""
        }${
          transferPrefill.location ? ` — ${transferPrefill.location}` : ""
        }.`
      : ""
  );
  const [governor, setGovernor] = useState("");
  const [receivedDate, setReceivedDate] = useState(today);
  const [issuedDate, setIssuedDate] = useState(today);
  const [fromName, setFromName] = useState("");
  const [fromPosition, setFromPosition] = useState("");
  const [toPosition, setToPosition] = useState("");
  const [positionDirty, setPositionDirty] = useState(false);
  const [savePosting, setSavePosting] = useState(false);
  const [remarks, setRemarks] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  /**
   * Direct assignment is a four-step wizard — receiving, items, document
   * choice, then the accountability sheet — so a non-technical operator sees
   * one small decision at a time instead of every field at once.
   */
  const [step, setStep] = useState(1);

  // Multi-line mode applies to BOTH entry paths: a direct assignment can cover
  // several items and they all print on one PAR/ICS, exactly like an approval.
  const multi = rows.length > 1;

  const loadOptions = useCallback(() => {
    // Kick off asynchronously so the effect body never calls setState
    // synchronously (avoids a cascading render on open).
    void Promise.resolve()
      .then(() => {
        setOptionsError("");
        return getIssuanceFormOptions();
      })
      .then((opts) => {
        setEmployees(opts.employees);
        // Guard against duplicate options: the same lot can be offered as an
        // Asset and as a Stock (super-admin full ledger), so uniqueness is per
        // (kind, id) — never per id alone.
        const seenIds = new Set<string>();
        setItems(
          opts.items.filter((it) => {
            const key = `${it.kind}:${it.id}`;
            if (seenIds.has(key)) return false;
            seenIds.add(key);
            return true;
          })
        );
        if (opts.items.length === 0) {
          setOptionsError(
            "No assignable items loaded — close and reopen the evaluation. If this persists, check that deliveries were inspected and stocked."
          );
        }
      })
      .catch((e) => {
        console.error("Failed to load issuance form options:", e);
        setOptionsError(
          "Failed to load employees and items — close and reopen the evaluation."
        );
      });
  }, []);

  // Load options when the modal opens
  useEffect(() => {
    loadOptions();
  }, [open, loadOptions]);

  const selectedEmployee =
    employees.find((e) => e.id === employeeId) ?? null;
  const postingGuess = [
    selectedEmployee?.position,
    selectedEmployee?.office,
  ]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join(", ");
  const displayedToPosition = positionDirty ? toPosition : postingGuess;

  function selectEmployee(id: string) {
    if (id === MANUAL_EMPLOYEE) {
      setManualRecipient(true);
      setEmployeeId("");
      setPositionDirty(false);
      setToPosition("");
      return;
    }
    setManualRecipient(false);
    const selected = employees.find((e) => e.id === id) ?? null;
    const guess = [selected?.position, selected?.office]
      .map((s) => (s ?? "").trim())
      .filter(Boolean)
      .join(", ");
    setEmployeeId(id);
    setPositionDirty(false);
    setToPosition(guess);
  }

  // Transfer destination: once the employee list arrives, default the
  // receiving employee to the person named on the request. Never override a
  // receiver the operator already changed.
  useEffect(() => {
    if (!open || !transferPrefill?.name || employees.length === 0) return;
    if (manualRecipient) return;
    const wanted = transferPrefill.name.trim().toLowerCase();
    const match = employees.find(
      (e) => e.full_name.trim().toLowerCase() === wanted
    );
    if (!match) return;
    /* eslint-disable react-hooks/set-state-in-effect -- preselect on load */
    setEmployeeId((cur) =>
      cur && cur !== request?.employee_id ? cur : match.id
    );
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open, employees, transferPrefill?.name, request?.employee_id, manualRecipient]);

  function updateRow(key: number, patch: Partial<EvalRow>) {
    setRows((prev) =>
      prev.map((r) => (r.key === key ? { ...r, ...patch } : r))
    );
  }

  function addRow() {
    setRows((prev) => [
      ...prev,
      {
        key: rowSeq,
        itemId: "",
        kind: rowKindLock ?? "asset",
        quantity: "1",
        override: "",
        lineDesc: "",
        snapshotUnitCost: null,
      },
    ]);
    setRowSeq((s) => s + 1);
  }

  function removeRow(key: number) {
    setRows((prev) =>
      prev.length > 1 ? prev.filter((r) => r.key !== key) : prev
    );
  }

  interface RowCalc {
    picked: IssuanceAssetOption | null;
    kind: "asset" | "stock" | null;
    qty: number;
    onHand: number;
    recordedTotal: number | null;
    recordedUnit: number | null;
    overrideNum: number | null;
    /** Effective unit cost: on-record wins, override fills the gap. */
    effUnit: number | null;
    needsOverride: boolean;
    lineTotal: number;
    docType: IssuanceDocType;
    qtyValid: boolean;
    costValid: boolean;
    /** False when the picked item is already assigned / out of stock. */
    assignable: boolean;
    disabledReason: string | null;
  }

  const calcs: RowCalc[] = useMemo(
    () =>
      rows.map((row) => {
        const picked =
          items.find((i) => i.id === row.itemId && i.kind === row.kind) ??
          items.find((i) => i.id === row.itemId) ??
          null;
        // The declared kind drives the document (a stock request is always a
        // RIS); the picked option only supplies the item details. This keeps
        // the evaluation honest when a stocked lot is also listed as an asset.
        const kind = row.kind ?? picked?.kind ?? null;
        const qty = Math.max(1, Math.floor(Number(row.quantity) || 1));
        const onHand = picked?.quantity ?? 0;
        const recordedTotal =
          kind === "asset" ? (picked?.total_cost ?? null) : null;
        const recordedUnit = picked?.unit_cost ?? null;
        const o = Number(row.override);
        const overrideNum =
          row.override.trim() !== "" && Number.isFinite(o) && o >= 0
            ? o
            : null;
        /** Fall back to the cost stored on the request line when the
         *  item is no longer in the assignable options list. */
        const fallbackUnit = row.snapshotUnitCost;
        const effUnit = recordedUnit ?? overrideNum ?? fallbackUnit;
        /** Show the override field only when an item is picked and the cost is
         *  truly missing:
         *  - For stock items, override is needed if there's no unit_cost.
         *  - For asset items, total_cost on record is sufficient; override is
         *    only required when both unit_cost and total_cost are absent. */
        const needsOverride =
          picked !== null &&
          recordedUnit === null &&
          overrideNum === null &&
          (kind === "stock" || recordedTotal === null);
        const lineTotal =
          kind === "asset"
            ? recordedTotal ?? (effUnit !== null ? effUnit * 1 : null) ?? 0
            : kind === "stock"
              ? effUnit !== null
                ? effUnit * qty
                : 0
              : 0;
        // Transfers move an item its requester already holds, so the usual
        // "Already assigned" refusal does not apply. A foreign holder or a
        // broken item still blocks (the server re-checks both).
        const disabledReason =
          isTransferRequest && picked?.kind === "asset"
            ? picked.disabledReason === "Unserviceable"
              ? picked.disabledReason
              : picked.assigned_to &&
                  request?.employee_id &&
                  picked.assigned_to !== request.employee_id
                ? "Held by another employee"
                : null
            : (picked?.disabledReason ?? null);
        return {
          picked,
          kind,
          qty,
          onHand,
          recordedTotal,
          recordedUnit,
          overrideNum,
          effUnit,
          needsOverride,
          lineTotal,
          docType: resolveIssuanceDocType([kind], lineTotal),
          qtyValid:
            picked !== null &&
            (kind !== "stock" ||
              (Number.isInteger(qty) && qty >= 1 && qty <= onHand)),
          costValid: picked !== null && (kind !== "stock" || effUnit !== null),
          assignable: picked !== null && disabledReason == null,
          disabledReason,
        };
      }),
    [rows, items, isTransferRequest, request]
  );

  const grandTotal = calcs.reduce((s, c) => s + c.lineTotal, 0);
  // Suggested document: the ₱50k total rule (ICS/PAR). Every issuance also
  // captures a companion RIS in the next step.
  const headerDocType = resolveIssuanceDocType(
    calcs.map((c) => c.kind),
    grandTotal
  );

  // Single-line (legacy) totals used by the direct-assignment submit path.
  const picked = calcs[0]?.picked ?? null;
  const qty = calcs[0]?.qty ?? 1;
  const total = grandTotal;
  const docType: IssuanceDocType = docTypeChoice ?? headerDocType;
  // Document numbers are system-assigned (PAR/ICS/RIS-YYYY-NNN). Suggest the
  // next one so the operator never invents a value; a typed override wins.
  useEffect(() => {
    if (!open || !isForIssuance || docNoTouched) return;
    let cancelled = false;
    getSuggestedIssuanceDocNo(docType)
      .then((next) => {
        if (!cancelled && next) setDocNo(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, isForIssuance, docType, docNoTouched]);

  /** PAR/ICS issuances must also capture a RIS before saving. */
  const needsRisStep = isForIssuance && requiresRisCompanion(docType);

  // Suggest the RIS number (separate RIS-YYYY-NNN series) once a PAR/ICS is
  // picked. The operator may still type a pre-printed number.
  useEffect(() => {
    if (!open || !needsRisStep || risNoTouched) return;
    let cancelled = false;
    getSuggestedIssuanceDocNo("RIS")
      .then((next) => {
        if (!cancelled && next) setRisNo(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, needsRisStep, risNoTouched]);

  // Prefill the RIS division from the receiving employee's office; the
  // operator can always edit it on the RIS step.
  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- prefill on load */
    setRisDivision((cur) => cur || selectedEmployee?.office?.trim() || "");
    setRisPurpose((cur) => cur || purpose.trim());
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedEmployee?.office]);

  /** True once at least one line has a selected item (drives live totals). */
  const hasPickedItems = calcs.some((c) => c.picked !== null);

  const employeeName = manualRecipient
    ? manualRecipientName.trim()
    : employees.find((e) => e.id === employeeId)?.full_name ??
      request?.employee_name ??
      "";

  // Transfer requests move an item from the requester to a different person:
  // the dialog shows both ends side by side so personnel can verify the move.
  const requesterEmployee = request
    ? (employees.find((e) => e.id === request.employee_id) ?? null)
    : null;
  const requesterDisplayName =
    request?.employee_name?.trim() ||
    requesterEmployee?.full_name?.trim() ||
    "—";
  const requesterDisplayPosition = [
    requesterEmployee?.position,
    requesterEmployee?.office,
  ]
    .map((s) => (s ?? "").trim())
    .filter(Boolean)
    .join(", ");
  const transferToEmployee =
    employees.find((e) => e.id === employeeId) ?? null;
  const transferToDisplayName =
    isTransferRequest && transferPrefill?.name?.trim()
      ? transferPrefill.name.trim()
      : employeeName;
  /** A destination typed by hand has no employee account to assign to. */
  const transferToMatchesProfile =
    !transferPrefill?.name ||
    (transferToEmployee?.full_name.trim().toLowerCase() ?? "") ===
      transferPrefill.name.trim().toLowerCase();
  const transferToDisplayPosition = transferToMatchesProfile
    ? displayedToPosition.trim()
    : "";

  const rowsValid = calcs.every(
    (c) => c.qtyValid && c.costValid && c.assignable
  );

  /** Initials for the requester / recipient avatar circles. */
  const requesterInitials = initialsOf(requesterDisplayName);
  const recipientInitials = initialsOf(transferToDisplayName);

  const hasRecipient =
    employeeId !== "" || (manualRecipient && manualRecipientName.trim() !== "");

  const risFieldsValid =
    !needsRisStep ||
    (risDate !== "" && risDivision.trim() !== "" && risFppCode.trim() !== "");

  const risPayload = needsRisStep
    ? {
        risNo: risNo.trim(),
        risDate,
        risDivision: risDivision.trim(),
        risFppCode: risFppCode.trim(),
        risOffice: risOffice.trim(),
        risPurpose: risPurpose.trim() || purpose.trim(),
      }
    : {};

  const canSubmit =
    hasRecipient &&
    (isForIssuance
      ? entity.trim() !== "" &&
        (docType !== "RIS" ||
          (division.trim() !== "" && fppCode.trim() !== "")) &&
        docDate !== "" &&
        fromName.trim() !== "" &&
        risFieldsValid &&
        rowsValid &&
        (mode === "direct" || remarks.trim() !== "")
      : mode === "direct" || remarks.trim() !== "");

  // Footer summary — tells the operator exactly what the next click does.
  const footerHint = !hasRecipient
    ? "Select the receiving employee (or type a name) to continue."
    : !calcs.some((c) => c.picked)
      ? "Select an asset or stock lot to issue."
      : !rowsValid
        ? (calcs.find((c) => c.disabledReason)?.disabledReason
            ? `${calcs.find((c) => c.disabledReason)?.disabledReason} — pick a substitute item.`
            : "Complete the item details to continue.")
        : !isForIssuance
          ? "Item stays in stock — no document, no assignment."
          : `${rows.length} item${rows.length > 1 ? "s" : ""} · ${docType} ${formatPeso(grandTotal)} → ${employeeName || "employee"}`;

  // ── Wizard — every mode walks the same step rail, one screen at a time ────
  /** The rail adapts to the path: accountability only when issuing, and the
   *  approval remarks become their own final step on a request approval. */
  const WIZARD_STEPS: string[] = [
    "Receiving",
    "Items",
    "Document",
    ...(isForIssuance
      ? ["Accountability", ...(needsRisStep ? ["RIS"] : [])]
      : []),
    ...(mode === "approve-request" ? ["Evaluation"] : []),
  ];
  /** No accountability sheet is needed when the item simply stays in stock. */
  const lastStep = WIZARD_STEPS.length;
  const currentStep = Math.min(step, lastStep);
  const isLastStep = currentStep >= lastStep;
  const approvalStep = mode === "approve-request" ? lastStep : 0;

  const stepReady =
    currentStep === 1
      ? hasRecipient &&
        (!isTransferRequest || transferToMatchesProfile)
      : currentStep === 2
        ? rowsValid
        : currentStep === approvalStep
          ? remarks.trim() !== ""
          : currentStep === 4
            ? entity.trim() !== "" &&
              (docType !== "RIS" ||
                (division.trim() !== "" && fppCode.trim() !== "")) &&
              docDate !== "" &&
              fromName.trim() !== ""
            : currentStep === 5 && needsRisStep
              ? risFieldsValid
              : true;

  const stepHint =
    currentStep === 1
      ? isTransferRequest
        ? !transferToMatchesProfile
          ? "The transfer recipient has no employee account — reject the request or refile it with a registered recipient."
          : `${requesterDisplayName} → ${transferToDisplayName} — continue to pick what is issued.`
        : hasRecipient
          ? `${employeeName} receives the item — continue to pick what is issued.`
          : "Select who receives the item to continue."
      : currentStep === 2
        ? rowsValid
          ? `${rows.length} item${rows.length === 1 ? "" : "s"} ready · ${formatPeso(grandTotal)}`
          : calcs.find((c) => c.disabledReason)?.disabledReason
            ? `${calcs.find((c) => c.disabledReason)?.disabledReason} — ${
                mode === "approve-request"
                  ? "reject the request instead."
                  : "pick a substitute item."
              }`
            : mode === "approve-request"
              ? "A requested item or quantity is no longer available — reject the request instead."
              : "Pick the item and quantity to continue."
        : currentStep === 3
          ? isForIssuance
            ? `A ${docType} will be prepared — next, fill in its details.`
            : "Item stays in stock — no document and no assignment."
          : currentStep === approvalStep
            ? remarks.trim() !== ""
              ? "Remarks recorded — finish the evaluation."
              : "Add evaluation remarks to finish."
            : currentStep === 4
              ? stepReady
                ? footerHint
                : "Fill the required document fields to continue."
              : currentStep === 5 && needsRisStep
                ? risFieldsValid
                  ? "RIS ready — finish the issuance."
                  : "Fill the RIS Division and FPP Code to continue."
                : footerHint;

  function goNext() {
    if (!stepReady) return;
    setError("");
    setStep((s) => Math.min(s + 1, lastStep));
  }

  function goBack() {
    setError("");
    setStep((s) => Math.max(1, s - 1));
  }

  async function submit() {
    if (!canSubmit || saving) return;
    setSaving(true);
    setError("");

    // Optimistic UX: close the dialog and paint the list right away, then
    // report the outcome with a single toast when the server answers.
    if (isForIssuance) {
      const lines: IssuanceOptimisticLine[] = [];
      rows.forEach((row, i) => {
        const kind = calcs[i]?.kind;
        if (!kind || !row.itemId) return;
        lines.push({
          itemId: row.itemId,
          kind,
          quantity: calcs[i].qty,
          employeeId,
          employeeName: employeeName || undefined,
        });
      });
      if (lines.length > 0) onOptimisticSubmit?.(lines);
    }

    const toastId = toast.loading(
      mode === "approve-request"
        ? "Evaluating the request…"
        : isForIssuance
          ? "Assigning the item…"
          : "Saving the item…",
      { closeButton: false }
    );
    onOpenChange(false);

    const fail = (message?: string) => {
      setError(message ?? "Failed to save the issuance.");
      // Put the list back to server truth after an optimistic paint.
      onFailure?.();
      toast.error("Couldn't complete this assignment", {
        id: toastId,
        description:
          message ?? "Something went wrong while saving. Please try again.",
        duration: 5000,
        closeButton: true,
      });
    };

    try {
      // Optionally persist a hand-typed posting back to the employee profile
      // so the next evaluation auto-fills it. "Position, Office" round-trips
      // through the same join used for the guess above.
      if (savePosting && displayedToPosition.trim() !== "" && employeeId !== "") {
        const [pos, ...rest] = displayedToPosition.split(",");
        const res = await updateEmployeePosting(
          employeeId,
          (pos ?? "").trim(),
          rest.join(",").trim()
        );
        if (!res.success) {
          fail(res.error ?? "We couldn't save the employee's position/office.");
          return;
        }
        setSavePosting(false);
      }

      if (mode === "approve-request" && request) {
        const lines: EvaluateLineInput[] = rows.map((row, i) => ({
          kind: calcs[i].kind ?? undefined,
          assetId:
            calcs[i].kind === "asset" ? row.itemId || undefined : undefined,
          inventoryId:
            calcs[i].kind === "stock" ? row.itemId || undefined : undefined,
          quantity: calcs[i].qty,
          unitCostOverride:
            row.override.trim() === ""
              ? (row.snapshotUnitCost ?? null)
              : Number(row.override),
          lineDescription: row.lineDesc.trim() || undefined,
        }));
        const res = await approveRequestWithIssuance(
          request.id,
          {
            employeeId,
            employeeName: employeeName.trim() || undefined,
            quantity: qty,
            lines,
            isForIssuance,
            docType,
            entity: entity.trim(),
            lgu: entity.trim(),
            fundCluster: fundCluster.trim(),
            division: division.trim(),
            fppCode: fppCode.trim(),
            office: office.trim(),
            docNo: docNo.trim(),
            docDate,
            description: description.trim(),
            propertyNo: propertyNo.trim(),
            inventoryItemNo: inventoryItemNo.trim(),
            estUsefulLife: estUsefulLife.trim(),
            dateAcquired,
            supplier: supplier.trim(),
            invoiceNo: invoiceNo.trim(),
            invoiceDate,
            poNo: poNo.trim(),
            poDate,
            prNo: prNo.trim(),
            prDate,
            dvNo: dvNo.trim(),
            cafoaNo: cafoaNo.trim(),
            trackingNo: trackingNo.trim(),
            accountCode: accountCode.trim(),
            purpose: purpose.trim(),
            governor: governor.trim(),
            fromName: fromName.trim(),
            fromPosition: fromPosition.trim(),
            fromDate: issuedDate,
            toName: employeeName,
            toPosition: displayedToPosition.trim(),
            toDate: receivedDate,
            ...risPayload,
          },
          remarks
        );
        if (!res.success) {
          fail(res.error);
          return;
        }
        onSuccess?.();
        toast.success(
          isForIssuance
            ? isTransferRequest
              ? "Request completed — the transfer is recorded."
              : "Request completed — the item is now assigned."
            : "Request completed — the item stays in stock.",
          { id: toastId, duration: 2500, closeButton: true }
        );
        return;
      }

      // Direct path. One item keeps the legacy per-record fields; two or more
      // lines send `lines` so the server creates ONE consolidated PAR/ICS
      // whose template grows a row per item (same as request approvals).
      const directLines: EvaluateLineInput[] = rows.map((row, i) => ({
        assetId:
          calcs[i].kind === "asset" ? row.itemId || undefined : undefined,
        inventoryId:
          calcs[i].kind === "stock" ? row.itemId || undefined : undefined,
        quantity: calcs[i].qty,
        unitCostOverride:
          row.override.trim() === ""
            ? (row.snapshotUnitCost ?? null)
            : Number(row.override),
        lineDescription: row.lineDesc.trim() || undefined,
      }));
      const [assetId, inventoryId] =
        !multi && picked?.kind === "asset"
          ? [rows[0]?.itemId, undefined]
          : !multi && picked?.kind === "stock"
            ? [undefined, rows[0]?.itemId]
            : [undefined, undefined];
      const input = {
        employeeId,
        employeeName: employeeName.trim() || undefined,
        ...(multi
          ? { lines: directLines }
          : { assetId, inventoryId, quantity: qty }),
        isForIssuance,
        docType,
        entity: entity.trim(),
        lgu: entity.trim(),
        fundCluster: fundCluster.trim(),
        division: division.trim(),
        fppCode: fppCode.trim(),
        office: office.trim(),
        docNo: docNo.trim(),
        docDate,
        description:
          description.trim() ||
          rows[0]?.lineDesc.trim() ||
          picked?.label ||
          "",
        propertyNo: propertyNo.trim(),
        inventoryItemNo: inventoryItemNo.trim(),
        estUsefulLife: estUsefulLife.trim(),
        dateAcquired,
        supplier: supplier.trim(),
        invoiceNo: invoiceNo.trim(),
        invoiceDate,
        poNo: poNo.trim(),
        poDate,
        prNo: prNo.trim(),
        prDate,
        dvNo: dvNo.trim(),
        cafoaNo: cafoaNo.trim(),
        trackingNo: trackingNo.trim(),
        accountCode: accountCode.trim(),
        purpose: purpose.trim(),
        governor: governor.trim(),
        fromName: fromName.trim(),
        fromPosition: fromPosition.trim(),
        fromDate: issuedDate,
        toName: employeeName,
        toPosition: displayedToPosition.trim(),
        toDate: receivedDate,
        ...risPayload,
      };
      const res = await createDirectIssuance(input);
      if (!res.success) {
        fail(res.error);
        return;
      }
      onSuccess?.();
      toast.success(
        isForIssuance ? "Item assigned successfully." : "Item saved to stock.",
        { id: toastId, duration: 2500, closeButton: true }
      );
    } catch {
      fail();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="pgso-no-scrollbar flex max-h-[94dvh] w-[min(1080px,calc(100vw-1.5rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1080px,calc(100vw-1.5rem))]">
        {/* Header band: title, path badge and the four-step rail. */}
        <div className="shrink-0 border-b border-navy-100 bg-gradient-to-r from-white via-white to-amber-50/70 px-5 py-4 sm:px-6">
          <DialogHeader className="gap-1 pr-10 text-left">
            <DialogTitle className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <span className="inline-flex size-7 items-center justify-center rounded-lg bg-yellow-500 text-navy-900 shadow-sm">
                <PackageOpen size={15} aria-hidden="true" />
              </span>
              <span className="text-sm leading-tight font-semibold">
                {mode === "approve-request"
                  ? "Evaluate request & issue"
                  : "Assign / issue item"}
              </span>
              <span className="rounded-full border border-navy-200 bg-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.1em] text-navy-600">
                {mode === "approve-request"
                  ? "Request evaluation"
                  : "Direct assignment"}
              </span>
            </DialogTitle>
            <DialogDescription className="text-[11px] leading-relaxed">
              {mode === "approve-request" && request
                ? `Shared evaluation for ${request.employee_name}: issuance check → value-based document → sign → ${isTransferRequest ? "record the transfer" : "assign"}. Denials still use Reject and end with no assignment.`
                : "No request needed. Four short steps: who receives it, what is issued, which document, then the accountability document."}
            </DialogDescription>
          </DialogHeader>
          <ol className="mt-2.5 flex flex-wrap items-center gap-x-1 gap-y-1 text-[11px] font-semibold text-navy-500">
            {WIZARD_STEPS.map((label, i) => {
              const index = i + 1;
              const done = index < currentStep;
              const active = index === currentStep;
              return (
                <li key={label} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!done}
                    onClick={() => {
                      if (done) setStep(index);
                    }}
                    aria-current={active ? "step" : undefined}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded px-1 py-0.5",
                      done
                        ? "cursor-pointer text-navy-700 hover:text-navy-900 hover:underline"
                        : "cursor-default",
                      active && "text-navy-900"
                    )}
                  >
                    <span
                      className={cn(
                        "inline-flex size-4 items-center justify-center rounded-full text-[9px] font-bold",
                        active
                          ? "bg-yellow-500 text-navy-900"
                          : done
                            ? "bg-navy-200 text-navy-700"
                            : "bg-navy-100 text-navy-500"
                      )}
                    >
                      {index}
                    </span>
                    {label}
                  </button>
                  {i < WIZARD_STEPS.length - 1 ? (
                    <ChevronRight
                      className="size-3 text-navy-300"
                      aria-hidden="true"
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>

        {/* Scroll body — header and footer stay pinned. */}
        <div className="pgso-no-scrollbar flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
          {optionsError ? (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>{optionsError}</span>
            </p>
          ) : null}

          {error ? (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
            >
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>{error}</span>
            </p>
          ) : null}

          {currentStep === 1 ? (
          <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
            <SectionHead
              step={1}
              icon={<UserRound size={12} aria-hidden="true" />}
              title="Who receives it"
              hint={
                mode === "approve-request" && request
                  ? isTransferRequest
                    ? "Verify the move: the requester hands the item over, and the transfer recipient receives and signs for it."
                    : "The employee who filed the request receives and signs for the item."
                  : "Choose the employee who will sign for the item."
              }
            />
            <div className="mt-3 grid gap-4 md:grid-cols-6 xl:grid-cols-12">
              {mode === "approve-request" && request ? (
                isTransferRequest ? (
                  <div className="md:col-span-6 xl:col-span-12">
                    <div className="grid gap-3 lg:grid-cols-2">
                      {/* FROM — the employee who filed the transfer request. */}
                      <div className="relative overflow-hidden rounded-xl border border-navy-200 bg-gradient-to-r from-navy-50 via-white to-white px-4 py-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
                        <span
                          className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-navy-300 via-navy-400 to-navy-500"
                          aria-hidden="true"
                        />
                        <div className="flex items-start gap-3.5 pl-2">
                          <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-white text-sm font-bold text-navy-700 shadow-sm ring-4 ring-navy-50">
                            {requesterInitials}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-navy-500">
                                From — requesting employee
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-full border border-navy-200 bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-navy-600">
                                <Lock size={10} aria-hidden="true" />
                                Current holder
                              </span>
                            </div>
                            <p className="mt-1 truncate text-base font-semibold leading-tight text-navy-900">
                              {requesterDisplayName}
                            </p>
                            {requesterDisplayPosition ? (
                              <p className="text-xs text-navy-600">
                                {requesterDisplayPosition}
                              </p>
                            ) : null}
                            <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-navy-500">
                              <BadgeCheck
                                className="mt-px size-3.5 shrink-0 text-navy-400"
                                aria-hidden="true"
                              />
                              <span>Releases the item for transfer.</span>
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* TO — the destination named on the transfer request. */}
                      <div className="relative overflow-hidden rounded-xl border border-amber-200/80 bg-gradient-to-r from-amber-50 via-white to-white px-4 py-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
                        <span
                          className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-yellow-400 via-yellow-500 to-amber-500"
                          aria-hidden="true"
                        />
                        <div className="flex items-start gap-3.5 pl-2">
                          <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-yellow-400 to-amber-500 text-sm font-bold text-navy-900 shadow-sm ring-4 ring-white">
                            {recipientInitials}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.14em] text-amber-700">
                                <ArrowRight size={11} aria-hidden="true" />
                                To — transfer recipient
                              </span>
                            </div>
                            <p className="mt-1 truncate text-base font-semibold leading-tight text-navy-900">
                              {transferToDisplayName || "—"}
                            </p>
                            {transferToDisplayPosition ? (
                              <p className="text-xs text-navy-600">
                                {transferToDisplayPosition}
                              </p>
                            ) : null}
                            <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-navy-500">
                              <BadgeCheck
                                className="mt-px size-3.5 shrink-0 text-emerald-600"
                                aria-hidden="true"
                              />
                              <span>
                                Receives the item and signs the accountability
                                document.
                              </span>
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                    {!transferToMatchesProfile ? (
                      <p
                        role="alert"
                        className="mt-2 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900"
                      >
                        <Info
                          className="mt-px size-3.5 shrink-0 text-amber-600"
                          aria-hidden="true"
                        />
                        <span>
                          “{transferPrefill?.name}” has no matching active
                          employee account, so the transfer cannot be issued
                          yet. Ask the employee to refile the transfer with a
                          registered recipient, or reject this request.
                        </span>
                      </p>
                    ) : null}
                  </div>
                ) : (
                  // A new-assignment request is always received by its
                  // requester — never re-assigned during approval.
                  <div className="md:col-span-6 xl:col-span-12">
                    <div className="relative overflow-hidden rounded-xl border border-amber-200/80 bg-gradient-to-r from-amber-50 via-white to-white px-4 py-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
                      <span
                        className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-yellow-400 via-yellow-500 to-amber-500"
                        aria-hidden="true"
                      />
                      <div className="flex items-start gap-3.5 pl-2">
                        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-yellow-400 to-amber-500 text-sm font-bold text-navy-900 shadow-sm ring-4 ring-white">
                          {requesterInitials}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-amber-700">
                              Requesting employee
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                              <Lock size={10} aria-hidden="true" />
                              Locked to requester
                            </span>
                          </div>
                          <p className="mt-1 truncate text-base font-semibold leading-tight text-navy-900">
                            {employeeName || request.employee_name || "—"}
                          </p>
                          <p className="text-xs text-navy-600">
                            {displayedToPosition.trim() ||
                              "Position / office not on the employee profile yet."}
                          </p>
                          <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-navy-500">
                            <BadgeCheck
                              className="mt-px size-3.5 shrink-0 text-emerald-600"
                              aria-hidden="true"
                            />
                            <span>
                              Signs the accountability document and receives the
                              item. This cannot be changed during approval.
                            </span>
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              ) : (
                <>
                  <Field
                    label="Receiving employee"
                    required
                    className="md:col-span-3 xl:col-span-4"
                  >
                    <Select
                      value={manualRecipient ? MANUAL_EMPLOYEE : employeeId || undefined}
                      onValueChange={selectEmployee}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select employee" />
                      </SelectTrigger>
                      <SelectContent className="pgso-no-scrollbar">
                        {employees.map((e) => (
                          <SelectItem key={e.id} value={e.id}>
                            {e.full_name}
                          </SelectItem>
                        ))}
                        <SelectItem value={MANUAL_EMPLOYEE}>
                          Type a name (no account yet)…
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    {manualRecipient ? (
                      <Input
                        value={manualRecipientName}
                        onChange={(e) => setManualRecipientName(e.target.value)}
                        placeholder="e.g. Juan Dela Cruz"
                        aria-label="Receiving employee name"
                        className="mt-2"
                      />
                    ) : null}
                  </Field>
                  {/* Offset by the label row (12px text + 6px gap) so the note
                      lines up with the select box, not the field label. */}
                  <div className="md:col-span-6 md:pt-[1.125rem] xl:col-span-8">
                    {employeeName ? (
                      <div className="rounded-lg border border-navy-100 bg-navy-50/40 px-3 py-2.5">
                        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-navy-500">
                          Receiving details
                        </p>
                        <p className="mt-1 text-sm font-semibold text-navy-900">
                          {employeeName}
                        </p>
                        <p className="text-xs text-navy-600">
                          {displayedToPosition.trim() ||
                            "Position / office not on the employee profile yet."}
                        </p>
                        <p className="mt-1 text-[11px] leading-relaxed text-navy-500">
                          This employee signs the accountability document and
                          receives the item.
                        </p>
                      </div>
                    ) : (
                      <div
                        role="note"
                        className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5"
                      >
                        <Info
                          className="mt-0.5 size-3.5 shrink-0 text-amber-600"
                          aria-hidden="true"
                        />
                        <p className="text-xs leading-relaxed text-amber-900">
                          <span className="font-semibold">Note:</span> nothing is
                          assigned until an employee is selected. Pick who will
                          sign for the item to continue.
                        </p>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </section>
          ) : null}

          {currentStep === 2 ? (
          <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
            <SectionHead
              step={2}
              icon={<Package size={12} aria-hidden="true" />}
              title={
                mode === "approve-request" && isTransferRequest
                  ? "What is transferred"
                  : "What is issued"
              }
              hint={
                mode === "approve-request"
                  ? isTransferRequest
                    ? "These are the items and quantities from the employee's transfer request — review only, nothing can be changed here."
                    : "These are the items and quantities from the employee's request — review only, nothing can be changed here."
                  : rowKindLock === "stock"
                    ? "Pick the stock lot leaving the shelf, then the quantity."
                    : rowKindLock === "asset"
                      ? "Pick the asset leaving the registry, then review the details."
                      : "Pick the asset or stock lot leaving the shelf, then the quantity."
              }
            />
            <div className="mt-3 grid gap-3">
              {rows.map((row, i) => (
                <ItemRowEditor
                  key={row.key}
                  index={i}
                  row={row}
                  calc={calcs[i]}
                  items={items}
                  lockedKind={rowKindLock}
                  removable={mode === "direct" && rows.length > 1}
                  readOnly={mode === "approve-request"}
                  onChange={updateRow}
                  onRemove={removeRow}
                />
              ))}

              {mode === "approve-request" ? (
                isTransferRequest ? (
                  <p className="flex items-start gap-2 rounded-lg border border-navy-100 bg-navy-50/40 px-3 py-2 text-[11px] leading-relaxed text-navy-600">
                    <Info
                      className="mt-px size-3.5 shrink-0 text-navy-400"
                      aria-hidden="true"
                    />
                    <span>
                      The transferred item and quantity come from the
                      employee&apos;s request. The asset leaves its current
                      holder and moves to the transfer recipient.
                    </span>
                  </p>
                ) : (
                  <p className="flex items-start gap-2 rounded-lg border border-navy-100 bg-navy-50/40 px-3 py-2 text-[11px] leading-relaxed text-navy-600">
                    <Lock
                      className="mt-px size-3.5 shrink-0 text-navy-400"
                      aria-hidden="true"
                    />
                    <span>
                      Item, description, and quantity are locked to the
                      employee&apos;s request. Reject the request if it needs a
                      different item or quantity.
                    </span>
                  </p>
                )
              ) : (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={addRow}
                    className="h-8 rounded-[4px] px-3.5 text-xs font-semibold"
                  >
                    Add another item
                  </Button>
                  <span className="ml-2 text-[11px] text-navy-500">
                    All items share one {docType} document.
                  </span>
                </div>
              )}
            </div>
            </section>
          ) : null}

          {/* Step 3 — document choice: assign now? and PAR or ICS. */}
          {currentStep === 3 ? (
          <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
            <SectionHead
              step={3}
              icon={<ClipboardCheck size={12} aria-hidden="true" />}
              title="Which document"
              hint={
                `The system suggests ${headerDocType} from the total. Every issuance is saved with a Requisition and Issue Slip (RIS) as well.`
              }
            />
            <div className="mt-3 grid gap-4 lg:grid-cols-12">
              <div className="grid content-start gap-3 lg:col-span-7">
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-navy-100 bg-navy-50/40 px-3 py-2.5">
                  <input
                    type="checkbox"
                    checked={isForIssuance}
                    disabled={transferPrefill !== null}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIsForIssuance(next);
                      if (!next && step > 3) setStep(3);
                    }}
                    className="mt-0.5 size-4 shrink-0 cursor-pointer accent-amber-600 disabled:cursor-not-allowed"
                  />
                  <span className="text-xs leading-relaxed">
                    <span className="font-semibold text-navy-900">
                      {transferPrefill
                        ? "Record the transfer"
                        : "Assign this item now"}
                    </span>
                    <span className="mt-0.5 block text-navy-500">
                      {transferPrefill
                        ? `Every transfer needs a PAR/ICS. This one documents the move${
                            transferPrefill.name
                              ? ` to ${transferPrefill.name}`
                              : ""
                          } and closes the request.`
                        : `Prepares the document and hands the item to ${
                            employeeName || "the employee"
                          }. Uncheck to keep it in stock — no document, no assignment.`}
                    </span>
                  </span>
                </label>

                {isForIssuance ? (
                  <div className="rounded-lg border border-navy-100 p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-navy-500">
                        Document type
                      </p>
                      <p className="text-[11px] text-navy-500">
                        Suggested:{" "}
                        <strong className="text-navy-700">
                          {headerDocType}
                        </strong>
                      </p>
                    </div>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      {(["ICS", "PAR"] as const).map((t) => {
                        const active = docType === t;
                        return (
                          <button
                            key={t}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setDocTypeChoice(t)}
                            className={cn(
                              "rounded-lg border px-3 py-2 text-left transition-colors",
                              active
                                ? "border-amber-400 bg-amber-50 shadow-sm ring-1 ring-amber-300/60"
                                : "border-navy-200 bg-white hover:border-navy-300 hover:bg-navy-50/50"
                            )}
                          >
                            <span className="flex items-baseline justify-between gap-2">
                              <span className="text-xs font-bold text-navy-900">
                                {t}
                              </span>
                              {active ? (
                                <CheckCircle2
                                  size={13}
                                  className="text-amber-600"
                                  aria-hidden="true"
                                />
                              ) : null}
                            </span>
                            <span className="mt-0.5 block text-[11px] leading-snug text-navy-500">
                              {t === "PAR"
                                ? "Property Acknowledgement Receipt"
                                : "Inventory Custodian Slip"}
                            </span>
                            <span className="mt-1 block text-[10px] leading-snug text-navy-400">
                              {t === "PAR"
                                ? `Above ₱${ISSUANCE_THRESHOLD.toLocaleString()}`
                                : `At or below ₱${ISSUANCE_THRESHOLD.toLocaleString()}`}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="mt-1.5 text-[11px] text-navy-500">
                      {docTypeChoice ? (
                        <>
                          Using your choice:{" "}
                          <strong className="text-navy-700">{docType}</strong>
                          {" · "}
                          <button
                            type="button"
                            onClick={() => setDocTypeChoice(null)}
                            className="font-semibold underline underline-offset-2 hover:text-navy-800"
                          >
                            use the suggestion
                          </button>
                        </>
                      ) : (
                        "Following the suggestion — pick any of the three to override it."
                      )}
                    </p>
                  </div>
                ) : (
                  <p className="rounded-lg border border-navy-200 bg-navy-50/50 px-3 py-2 text-[11px] leading-relaxed text-navy-600">
                    The item stays in stock. Nothing is assigned and no document
                    is prepared when you confirm.
                  </p>
                )}
              </div>

              {isForIssuance && hasPickedItems ? (
                multi ? (
                  <div className="w-full rounded-lg border border-navy-100 bg-navy-50/40 p-2.5 lg:col-span-5">
                    <div className="space-y-1">
                      {rows.map((row, i) => (
                        <div
                          key={row.key}
                          className="flex items-center justify-between gap-3 text-xs"
                        >
                          <span className="truncate text-navy-600">
                            Item {i + 1}
                            {calcs[i].needsOverride ? " (override)" : ""}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums text-navy-900">
                            {formatPeso(calcs[i].lineTotal)}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-3 border-t border-navy-200 pt-2 text-xs">
                      <span className="font-bold uppercase tracking-wide text-navy-600">
                        Grand total
                      </span>
                      <span className="font-bold tabular-nums text-amber-700">
                        {formatPeso(grandTotal)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-start gap-2 self-start lg:col-span-5">
                    <Stat
                      label="Unit cost"
                      value={
                        calcs[0]?.recordedUnit !== null &&
                        calcs[0]?.recordedUnit !== undefined
                          ? formatPeso(calcs[0].recordedUnit)
                          : calcs[0]?.effUnit != null
                            ? formatPeso(calcs[0].effUnit)
                            : "—"
                      }
                    />
                    <Stat
                      label={calcs[0]?.kind === "stock" ? "Quantity" : "Units"}
                      value={calcs[0]?.kind === "stock" ? `× ${qty}` : "1"}
                    />
                    <Stat
                      label={`${docType} total`}
                      value={formatPeso(total)}
                      emphasis
                    />
                  </div>
                )
              ) : null}
            </div>
          </section>
          ) : null}

          {isForIssuance && currentStep === 4 ? (
            <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <SectionHead
                  step={4}
                  icon={<FileText size={12} aria-hidden="true" />}
                  title="Accountability document"
                  hint={`These fields print on the signed ${docType} sheet. Only the starred fields are required.`}
                />
                <span className="rounded-full bg-navy-50 px-2 py-0.5 text-[10px] font-semibold text-navy-600 ring-1 ring-navy-200">
                  {docType} · {formatPeso(total)}
                </span>
              </div>
              <div className="mt-3 grid gap-3 md:grid-cols-6 xl:grid-cols-12">
                <Field
                  label="LGU / Entity name"
                  required
                  className="md:col-span-3 xl:col-span-4"
                >
                  <Input
                    className="w-full"
                    value={entity}
                    onChange={(e) => setEntity(e.target.value)}
                    placeholder="e.g. PROVINCE OF DAVAO ORIENTAL"
                  />
                </Field>
                <Field label="Fund Cluster" className="md:col-span-3 xl:col-span-3">
                  <Input
                    className="w-full"
                    value={fundCluster}
                    onChange={(e) => setFundCluster(e.target.value)}
                    placeholder="e.g. GF-0100"
                  />
                </Field>
                {docType === "RIS" ? (
                  <>
                    <Field
                      label="Division"
                      required
                      className="md:col-span-3 xl:col-span-4"
                    >
                      <Input
                        className="w-full"
                        value={division}
                        onChange={(e) => setDivision(e.target.value)}
                        placeholder="e.g. Provincial General Services Office"
                      />
                    </Field>
                    <Field
                      label="FPP Code"
                      required
                      className="md:col-span-3 xl:col-span-4"
                    >
                      <Input
                        className="w-full"
                        value={fppCode}
                        onChange={(e) => setFppCode(e.target.value)}
                        placeholder="e.g. 1-01-02-010"
                      />
                    </Field>
                    <Field label="Office" className="md:col-span-3 xl:col-span-4">
                      <Input
                        className="w-full"
                        value={office}
                        onChange={(e) => setOffice(e.target.value)}
                        placeholder="PGSO"
                      />
                    </Field>
                  </>
                ) : null}
                <Field
                  label={`${docType} No.`}
                  className={
                    multi ? "md:col-span-3 xl:col-span-5" : "md:col-span-3 xl:col-span-2"
                  }
                  hint="Assigned automatically. Edit only to match a pre-printed form."
                >
                  <Input
                    className="w-full"
                    value={docNo}
                    onChange={(e) => {
                      setDocNo(e.target.value);
                      setDocNoTouched(true);
                    }}
                    placeholder={`e.g. ${docType}-${now.getFullYear()}-001`}
                  />
                </Field>
                {!multi ? (
                  <Field label="Description" className="md:col-span-6 xl:col-span-3">
                    <Input
                      className="w-full"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder={
                        picked?.label ?? "Item description on the form"
                      }
                    />
                  </Field>
                ) : null}
                {docType === "PAR" ? (
                  <Field label="Property No." className="md:col-span-3 xl:col-span-6">
                    <Input
                      className="w-full"
                      value={propertyNo}
                      onChange={(e) => setPropertyNo(e.target.value)}
                      placeholder="Property / QR no."
                    />
                  </Field>
                ) : docType === "ICS" ? (
                  <>
                    <Field
                      label="Inventory Item No."
                      className="md:col-span-3 xl:col-span-6"
                    >
                      <Input
                        className="w-full"
                        value={inventoryItemNo}
                        onChange={(e) => setInventoryItemNo(e.target.value)}
                        placeholder="Inventory item no."
                      />
                    </Field>
                    <Field
                      label="Estimated Useful Life"
                      className="md:col-span-3 xl:col-span-6"
                    >
                      <Input
                        className="w-full"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1}
                        value={estUsefulLife}
                        onKeyDown={(e) => {
                          if (["-", "+", "e", "E", ".", ","].includes(e.key)) {
                            e.preventDefault();
                          }
                        }}
                        onChange={(e) => setEstUsefulLife(digitsOnly(e.target.value))}
                        placeholder="e.g. 5 (years)"
                      />
                    </Field>
                  </>
                ) : null}
                <div className="md:col-span-6 xl:col-span-12">
                  <p className="border-t border-dashed border-navy-100 pt-3 text-[10px] font-bold uppercase tracking-[0.12em] text-navy-500">
                    {docType} sheet details
                  </p>
                </div>
                <Field
                  label="Purpose / note"
                  className="md:col-span-6 xl:col-span-12"
                  hint={
                    docType === "RIS"
                      ? "Prints on the RIS Purpose line, e.g. for office use."
                      : docType === "ICS"
                        ? 'Prints on the ICS note line. Transfers start with "For transfer to …" — edit it as needed.'
                        : 'Prints on the "note:" line of the PAR, e.g. "FOR THE USE OF CAPITOL WHITE BUILDING".'
                  }
                >
                  <Input
                    className="w-full"
                    value={purpose}
                    onChange={(e) => setPurpose(e.target.value)}
                    placeholder={
                      docType === "RIS"
                        ? "Purpose of this requisition"
                        : "FOR THE USE OF …"
                    }
                  />
                </Field>
                {docType !== "RIS" ? (
                  <>
                    <Field label="Supplier" className="md:col-span-6 xl:col-span-8">
                      <Input
                        className="w-full"
                        value={supplier}
                        onChange={(e) => setSupplier(e.target.value)}
                        placeholder="Supplier / establishment"
                      />
                    </Field>
                    <Field label="Invoice #" className="md:col-span-3 xl:col-span-4">
                      <Input
                        className="w-full"
                        value={invoiceNo}
                        onChange={(e) => setInvoiceNo(e.target.value)}
                        placeholder="Invoice no."
                      />
                    </Field>
                    <Field label="PO #" className="md:col-span-4 xl:col-span-4">
                      <Input
                        className="w-full"
                        value={poNo}
                        onChange={(e) => setPoNo(e.target.value)}
                        placeholder="Purchase order no."
                      />
                    </Field>
                    <Field label="PR #" className="md:col-span-4 xl:col-span-4">
                      <Input
                        className="w-full"
                        value={prNo}
                        onChange={(e) => setPrNo(e.target.value)}
                        placeholder="Purchase request no."
                      />
                    </Field>
                  </>
                ) : null}
                {docType === "PAR" ? (
                  <>
                    <Field label="DV #" className="md:col-span-3 xl:col-span-3">
                      <Input
                        className="w-full"
                        value={dvNo}
                        onChange={(e) => setDvNo(e.target.value)}
                        placeholder="Disbursement voucher no."
                      />
                    </Field>
                    <Field label="CAFOA #" className="md:col-span-3 xl:col-span-3">
                      <Input
                        className="w-full"
                        value={cafoaNo}
                        onChange={(e) => setCafoaNo(e.target.value)}
                        placeholder="CAFOA no."
                      />
                    </Field>
                    <Field label="Tracking No." className="md:col-span-3 xl:col-span-3">
                      <Input
                        className="w-full"
                        value={trackingNo}
                        onChange={(e) => setTrackingNo(e.target.value)}
                        placeholder="Tracking no."
                      />
                    </Field>
                  </>
                ) : null}
                <Field label="Account code" className="md:col-span-3 xl:col-span-4">
                  <Input
                    className="w-full"
                    value={accountCode}
                    onChange={(e) => setAccountCode(e.target.value)}
                    placeholder="Account code"
                  />
                </Field>
                {docType === "PAR" ? (
                  <Field label="Governor" className="md:col-span-3 xl:col-span-3">
                    <Input
                      className="w-full"
                      value={governor}
                      onChange={(e) => setGovernor(e.target.value)}
                      placeholder="Governor"
                    />
                  </Field>
                ) : null}
                <div className="md:col-span-6 xl:col-span-12">
                  <p className="border-t border-dashed border-navy-100 pt-3 text-[10px] font-bold uppercase tracking-[0.12em] text-navy-500">
                    Signatories
                  </p>
                </div>
                <Field
                  label="Custodian name (issued by / received from)"
                  required
                  className="md:col-span-3 xl:col-span-4"
                >
                  <Input
                    className="w-full"
                    value={fromName}
                    onChange={(e) => setFromName(e.target.value)}
                    placeholder="Supply and/or Property Custodian"
                  />
                </Field>
                <Field
                  label="Custodian position/office"
                  className="md:col-span-3 xl:col-span-4"
                >
                  <Input
                    className="w-full"
                    value={fromPosition}
                    onChange={(e) => setFromPosition(e.target.value)}
                    placeholder="Position / Office"
                  />
                </Field>
                <Field
                  label="End-user position/office"
                  className="md:col-span-3 xl:col-span-4"
                  hint={
                    postingGuess
                      ? "Auto-filled from the employee profile."
                      : undefined
                  }
                >
                  <Input
                    className="w-full"
                    value={displayedToPosition}
                    onChange={(e) => {
                      setToPosition(e.target.value);
                      setPositionDirty(true);
                    }}
                    placeholder="Position / Office"
                  />
                </Field>
                <div className="grid content-end gap-1 md:col-span-3 xl:col-span-8">
                  <p className="text-xs text-navy-500">
                    Receiving employee:{" "}
                    <span className="font-semibold text-navy-800">
                      {employeeName || "select one above"}
                    </span>
                    {employeeName ? (
                      <>
                        {" "}
                        <span className="text-navy-500">
                          (receives the item + signed {docType})
                        </span>
                      </>
                    ) : null}
                    .
                  </p>
                  {!postingGuess && displayedToPosition.trim() !== "" ? (
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-navy-600">
                      <input
                        type="checkbox"
                        checked={savePosting}
                        onChange={(e) => setSavePosting(e.target.checked)}
                        className="size-3.5 accent-navy-700"
                      />
                      Save position/office to the employee profile
                    </label>
                  ) : null}
                </div>
                <div className="md:col-span-6 xl:col-span-12">
                  <p className="border-t border-dashed border-navy-100 pt-3 text-[10px] font-bold uppercase tracking-[0.12em] text-navy-500">
                    Dates on the document
                  </p>
                </div>
                <Field
                  label="Document date"
                  required
                  className="md:col-span-3 xl:col-span-3"
                >
                  <DatePicker
                    value={parseLocalDate(docDate)}
                    onChange={(d) => setDocDate(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
                <Field
                  label="Date acquired"
                  className="md:col-span-3 xl:col-span-3"
                  hint="Prints in the Date Acquired column. Left blank, the asset's recorded date is used."
                >
                  <DatePicker
                    value={parseLocalDate(dateAcquired)}
                    onChange={(d) => setDateAcquired(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
                <Field label="Invoice date" className="md:col-span-3 xl:col-span-3">
                  <DatePicker
                    value={parseLocalDate(invoiceDate)}
                    onChange={(d) => setInvoiceDate(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
                <Field label="PO date" className="md:col-span-3 xl:col-span-3">
                  <DatePicker
                    value={parseLocalDate(poDate)}
                    onChange={(d) => setPoDate(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
                <Field label="PR date" className="md:col-span-3 xl:col-span-3">
                  <DatePicker
                    value={parseLocalDate(prDate)}
                    onChange={(d) => setPrDate(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
                <Field label="Received date" className="md:col-span-3 xl:col-span-3">
                  <DatePicker
                    value={parseLocalDate(receivedDate)}
                    onChange={(d) => setReceivedDate(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
                <Field label="Issued date" className="md:col-span-3 xl:col-span-3">
                  <DatePicker
                    value={parseLocalDate(issuedDate)}
                    onChange={(d) => setIssuedDate(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
              </div>
            </section>
          ) : null}

          {/* Step 5 — companion RIS. Every PAR/ICS issuance also records one. */}
          {needsRisStep && currentStep === 5 ? (
            <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
              <SectionHead
                step={5}
                icon={<ClipboardCheck size={12} aria-hidden="true" />}
                title="Requisition and Issue Slip (RIS)"
                hint={`Every ${docType} issuance also needs a filled RIS. It prints as its own sheet and is saved with this issuance.`}
              />
              <div className="mt-3 grid gap-3 md:grid-cols-6 xl:grid-cols-12">
                <Field
                  label="RIS No."
                  className="md:col-span-3 xl:col-span-4"
                  hint="Assigned automatically if left blank. Edit only to match a pre-printed form."
                >
                  <Input
                    className="w-full"
                    value={risNo}
                    onChange={(e) => {
                      setRisNo(e.target.value);
                      setRisNoTouched(true);
                    }}
                    placeholder={`e.g. RIS-${now.getFullYear()}-001`}
                  />
                </Field>
                <Field
                  label="RIS date"
                  required
                  className="md:col-span-3 xl:col-span-4"
                >
                  <DatePicker
                    value={parseLocalDate(risDate)}
                    onChange={(d) => setRisDate(d ? formatLocalDate(d) : "")}
                    placeholder="Pick a date"
                    className="w-full whitespace-nowrap"
                  />
                </Field>
                <Field
                  label="Division"
                  required
                  className="md:col-span-3 xl:col-span-4"
                >
                  <Input
                    className="w-full"
                    value={risDivision}
                    onChange={(e) => setRisDivision(e.target.value)}
                    placeholder="e.g. Provincial General Services Office"
                  />
                </Field>
                <Field
                  label="FPP Code"
                  required
                  className="md:col-span-3 xl:col-span-4"
                >
                  <Input
                    className="w-full"
                    value={risFppCode}
                    onChange={(e) => setRisFppCode(e.target.value)}
                    placeholder="e.g. 1-01-02-010"
                  />
                </Field>
                <Field label="Office" className="md:col-span-3 xl:col-span-4">
                  <Input
                    className="w-full"
                    value={risOffice}
                    onChange={(e) => setRisOffice(e.target.value)}
                    placeholder="PGSO"
                  />
                </Field>
                <Field
                  label="RIS purpose"
                  className="md:col-span-6 xl:col-span-12"
                  hint="Prints on the RIS Purpose line. Defaults to the accountability note when left blank."
                >
                  <Input
                    className="w-full"
                    value={risPurpose}
                    onChange={(e) => setRisPurpose(e.target.value)}
                    placeholder="Purpose of this requisition"
                  />
                </Field>
              </div>
            </section>
          ) : null}

          {mode === "approve-request" && currentStep === approvalStep ? (
            <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
              <SectionHead
                step={approvalStep}
                icon={<CheckCircle2 size={12} aria-hidden="true" />}
                title="Evaluation record"
                hint="Stored on the request and visible to the employee."
              />
              <div className="mt-3">
                <Field label="Remarks" required>
                  <textarea
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder="Evaluation remarks — recorded on the request…"
                    rows={2}
                    className="border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex w-full rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
                  />
                </Field>
              </div>
            </section>
          ) : null}
        </div>

        {/* Pinned footer: one next action at a time. */}
        <div className="flex shrink-0 flex-col gap-2 border-t border-navy-100 bg-slate-50/80 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="text-[11px] leading-snug text-navy-500">{stepHint}</p>
          <DialogFooter className="gap-2">
            {mode === "approve-request" && onReject ? (
              <Button
                type="button"
                variant="outline"
                onClick={onReject}
                disabled={saving}
                className="h-6 gap-1 rounded-[4px] border-red-200 px-3 text-xs font-semibold text-red-700 hover:bg-red-50 hover:text-red-800"
              >
                <X size={13} aria-hidden="true" />
                Reject
              </Button>
            ) : null}
            {currentStep > 1 ? (
              <Button
                type="button"
                variant="outline"
                onClick={goBack}
                className="h-6 gap-1 rounded-[4px] px-3 text-xs font-semibold"
              >
                <ChevronLeft size={14} aria-hidden="true" />
                Back
              </Button>
            ) : null}
            {!isLastStep ? (
              <ActionButton
                type="button"
                disabled={!stepReady}
                onClick={goNext}
                className="h-6 gap-1.5 rounded-[4px] border border-yellow-500 bg-yellow-500 px-3 text-xs font-semibold text-navy-900 hover:bg-yellow-400"
              >
                Next
                <ChevronRight size={14} aria-hidden="true" />
              </ActionButton>
            ) : (
              <ActionButton
                type="button"
                disabled={!canSubmit || saving}
                onClick={() => submit()}
                loadingLabel={
                  isForIssuance
                    ? isTransferRequest
                      ? "Transferring…"
                      : "Assigning…"
                    : "Saving…"
                }
                className="h-6 gap-1.5 rounded-[4px] border border-yellow-500 bg-yellow-500 px-3 text-xs font-semibold text-navy-900 hover:bg-yellow-400"
              >
                {isForIssuance
                  ? `Prepare ${docType} & ${isTransferRequest ? "transfer" : "assign"}`
                  : "Keep in stock"}
              </ActionButton>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ItemRowEditor({
  index,
  row,
  calc,
  items,
  lockedKind,
  removable,
  readOnly,
  onChange,
  onRemove,
}: {
  index: number;
  row: EvalRow;
  calc: {
    picked: IssuanceAssetOption | null;
    kind: "asset" | "stock" | null;
    qty: number;
    onHand: number;
    recordedUnit: number | null;
    effUnit: number | null;
    needsOverride: boolean;
    lineTotal: number;
    docType: IssuanceDocType;
    qtyValid: boolean;
    costValid: boolean;
    assignable: boolean;
    disabledReason: string | null;
  };
  items: IssuanceAssetOption[];
  /** Fixes the item type when opened from the Assets or Stocks page. */
  lockedKind?: "asset" | "stock";
  removable: boolean;
  /** Request approvals show the requester's lines exactly as filed. */
  readOnly?: boolean;
  onChange: (key: number, patch: Partial<EvalRow>) => void;
  onRemove: (key: number) => void;
}) {
  const rowKind = calc.picked?.kind ?? lockedKind ?? row.kind;
  return (
    <div className="grid gap-3 rounded-lg border border-navy-100 bg-white p-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.05)] md:grid-cols-12">
      <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-12">
        <span className="text-xs font-bold uppercase tracking-[0.1em] text-navy-700">
          Item {index + 1}
        </span>
        <div className="flex items-center gap-3">
          {lockedKind || readOnly ? (
            <span className="rounded-md bg-navy-50 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-navy-700 ring-1 ring-inset ring-navy-200">
              {(lockedKind ?? rowKind) === "stock" ? "Stock" : "Asset"}
            </span>
          ) : (
            <div className="inline-flex w-fit overflow-hidden rounded-md border border-navy-200 bg-white p-0.5">
              {(["asset", "stock"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={rowKind === k}
                  onClick={() => {
                    if (rowKind === k) return;
                    onChange(row.key, {
                      kind: k,
                      itemId: "",
                      quantity: "1",
                      override: "",
                    });
                  }}
                  className={cn(
                    "rounded px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide transition-colors",
                    rowKind === k
                      ? "bg-yellow-500 text-navy-900"
                      : "text-navy-600 hover:bg-navy-50"
                  )}
                >
                  {k === "asset" ? "Asset" : "Stock"}
                </button>
              ))}
            </div>
          )}
          {removable ? (
            <button
              type="button"
              className="cursor-pointer text-xs font-medium text-red-700 hover:underline"
              onClick={() => onRemove(row.key)}
            >
              Remove
            </button>
          ) : null}
        </div>
      </div>
      <div className="grid content-start gap-1.5 md:col-span-5">
        <Label>
          {lockedKind === "stock"
            ? "Stock item"
            : lockedKind === "asset"
              ? "Asset"
              : "Asset / Stock"}{" "}
          {readOnly ? null : <span className="text-red-600">*</span>}
        </Label>
        {readOnly ? (
          <div className="flex min-h-9 items-center rounded-md border border-navy-100 bg-navy-50/40 px-3 py-2 text-sm font-medium text-navy-900">
            <span className="truncate">
              {calc.picked
                ? (calc.picked.account_code ?? calc.picked.label)
                : row.lineDesc || "Item no longer available"}
            </span>
          </div>
        ) : (
        <Select
          value={row.itemId}
          onValueChange={(v) =>
            onChange(row.key, {
              kind: rowKind,
              itemId: v,
              quantity: "1",
              override: "",
            })
          }
        >
          <SelectTrigger className="w-full">
            {(() => {
              const selected =
                items.find((i) => i.id === row.itemId && i.kind === rowKind) ??
                items.find((i) => i.id === row.itemId) ??
                null;
              return selected ? (
                <span className="truncate">
                  {selected.account_code ?? selected.label}
                </span>
              ) : (
                <SelectValue
                  placeholder={
                    rowKind === "stock"
                      ? "Select stock lot to issue"
                      : "Select asset to issue"
                  }
                />
              );
            })()}
          </SelectTrigger>
          <SelectContent className="pgso-no-scrollbar">
            {items
              .filter((a) => a.kind === rowKind)
              .map((a) => (
                <SelectItem
                  key={a.id}
                  value={a.id}
                  disabled={a.disabledReason != null}
                >
                  <span className="flex w-full items-center justify-between gap-4">
                    <span className="truncate">{a.label}</span>
                    <span
                      className={cn(
                        "shrink-0 text-[10px] font-semibold uppercase tracking-wide",
                        a.disabledReason ? "text-red-600" : "text-navy-500"
                      )}
                    >
                      {a.kind === "stock" ? "Stock" : "Asset"}
                      {" · "}
                      {availabilityLabel(a)}
                    </span>
                  </span>
                </SelectItem>
              ))}
            {items.filter((a) => a.kind === rowKind).length === 0 ? (
              <p className="px-2 py-3 text-xs text-navy-500">
                No {rowKind === "stock" ? "stock lots" : "assets"} available.
              </p>
            ) : null}
          </SelectContent>
        </Select>
        )}
      </div>
      <div className="grid content-start gap-1.5 md:col-span-4">
        <Label>Item description</Label>
        {readOnly ? (
          <div className="flex min-h-9 items-center rounded-md border border-navy-100 bg-navy-50/40 px-3 py-2 text-sm text-navy-900">
            <span className="truncate">
              {row.lineDesc || calc.picked?.label || "—"}
            </span>
          </div>
        ) : (
          <Input
            className="w-full"
            value={row.lineDesc}
            onChange={(e) => onChange(row.key, { lineDesc: e.target.value })}
            placeholder={calc.picked?.label ?? "Item description on the form"}
          />
        )}
      </div>
      {calc.kind === "stock" ? (
        <div className="grid content-start gap-1.5 md:col-span-3">
          <Label>
            Quantity (max {calc.onHand}){" "}
            {readOnly ? null : <span className="text-red-600">*</span>}
          </Label>
          {readOnly ? (
            <div className="flex min-h-9 items-center rounded-md border border-navy-100 bg-navy-50/40 px-3 py-2 text-sm font-medium text-navy-900">
              {calc.qty}
            </div>
          ) : (
            <Input
              className="w-full"
              type="number"
              inputMode="numeric"
              min={1}
              max={calc.onHand}
              step={1}
              value={row.quantity}
              onKeyDown={(e) => {
                if (["-", "+", "e", "E", ".", ","].includes(e.key)) {
                  e.preventDefault();
                }
              }}
              onChange={(e) =>
                onChange(row.key, {
                  quantity: clampQuantity(e.target.value, calc.onHand),
                })
              }
            />
          )}
        </div>
      ) : (
        <div className="grid content-start gap-1.5 md:col-span-3">
          <Label>Quantity</Label>
          <p className="flex h-9 items-center text-xs text-zinc-500">
            Qty 1 (asset)
          </p>
        </div>
      )}
      {calc.picked ? (
        <p className="text-xs text-zinc-500 md:col-span-12">
          {calc.picked.account_code ? `${calc.picked.account_code} · ` : ""}
          {calc.disabledReason ? (
            <span className="font-medium text-red-700">
              {calc.disabledReason}
              {readOnly
                ? " — reject this request instead of substituting."
                : " — pick a substitute"}
            </span>
          ) : calc.kind === "stock" ? (
            calc.onHand <= 0 ? (
              <span className="font-medium text-red-700">Out of stock</span>
            ) : (
              `${calc.onHand} on hand`
            )
          ) : (
            "Asset · qty 1"
          )}
          {calc.recordedUnit !== null
            ? ` · Unit cost ${formatPeso(calc.recordedUnit)}`
            : " · No unit cost on record"}
          {row.lineDesc ? ` · Requested: ${row.lineDesc}` : ""}
        </p>
      ) : row.lineDesc ? (
        <p className="text-xs text-zinc-500 md:col-span-12">
          Requested: {row.lineDesc}
        </p>
      ) : null}
      {calc.needsOverride ? (
        <div className="grid gap-1.5 md:col-span-12">
          <Label>
            Unit cost override (required — no cost on record){" "}
            <span className="text-red-600">*</span>
          </Label>
          <Input className="w-full"
            type="number"
            min={0}
            step="0.01"
            value={row.override}
            onChange={(e) => onChange(row.key, { override: e.target.value })}
            placeholder="e.g. 1250.00"
          />
        </div>
      ) : null}
      <p className="text-xs font-medium text-zinc-700 md:col-span-12">
        {calc.recordedUnit !== null ? (
          <>
            Unit cost {formatPeso(calc.recordedUnit)}
            {calc.kind === "stock" ? ` × ${calc.qty} requested` : ""} ={" "}
          </>
        ) : (
          <>
            Override {formatPeso(calc.effUnit)} × {calc.qty} ={" "}
          </>
        )}
        Line total {formatPeso(calc.lineTotal)}
      </p>
    </div>
  );
}

export { toIso };
