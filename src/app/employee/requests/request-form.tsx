"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Boxes, Package, Plus } from "lucide-react";
import { useToast } from "@/components/ui/toaster";
import { CLIENT_CACHE_KEYS, bustClientCache } from "@/lib/client-cache";
import { resourcePrefix } from "@/lib/query-keys";
import { Button } from "@/components/ui/button";
import { ActionButton } from "@/components/ui/action-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { requestTypeLabel } from "@/app/personnel/requests/request-types";
import type { RequestRow } from "@/app/personnel/requests/actions";
import { createMyRequest, type MyRequestOptions } from "../actions";

const TYPES = ["transfer", "new_assignment", "repair", "disposal", "return"] as const;

type RequestTypeValue = (typeof TYPES)[number];
type AssetOption = MyRequestOptions["assets"][number];
type ItemKind = AssetOption["kind"];

interface Line {
  key: number;
  /** Picked asset / stock id (optional for a free-text new-assignment line). */
  itemId: string;
  /** New assignments split the picker into Asset and Stock pools. */
  kind: ItemKind;
  /** Free-text item description — required for new assignment. */
  itemNeeded: string;
  quantity: string;
}

function blankLine(key: number): Line {
  return { key, itemId: "", kind: "asset", itemNeeded: "", quantity: "1" };
}

/** Keep digits only so a quantity field can never hold a sign or exponent. */
function digitsOnly(value: string): string {
  return value.replace(/[^\d]/g, "");
}

/** Clamp a typed quantity into [1, max]; empty stays empty while typing. */
function clampQuantity(value: string, max: number): string {
  const digits = digitsOnly(value);
  if (digits === "") return "";
  const ceiling = Math.max(1, Math.floor(max));
  const n = Math.min(Math.max(1, Number(digits)), ceiling);
  return String(Number.isFinite(n) ? n : 1);
}

function itemName(asset: AssetOption): string {
  const base = asset.label.split(" · ")[0] ?? asset.label;
  const firstSep = base.indexOf(" — ");
  return firstSep >= 0 ? base.slice(firstSep + 3) : base;
}

/** Catalog code shown under the selected item (e.g. "1-07-06-010"). */
function itemCode(asset: AssetOption): string {
  return asset.label.split(" · ")[0]?.split(" — ")[0]?.trim() ?? "";
}

function assetTone(asset: AssetOption): "ok" | "warn" | "bad" | "none" {
  if (asset.disabledReason) return "bad";
  if (asset.kind === "stock") {
    const qty = asset.quantity ?? 0;
    if (qty <= 0) return "bad";
    if (qty <= 5) return "warn";
    return "ok";
  }
  return "ok";
}

function assetBadge(asset: AssetOption): string {
  if (asset.disabledReason) return asset.disabledReason;
  if (asset.kind === "stock") return `${asset.quantity ?? 0} on hand`;
  return asset.heldByMe ? "In your hand" : "Asset";
}

/** Grouped dropdown row: icon, label, availability pill. */
function AssetChoice({ asset }: { asset: AssetOption }) {
  const code = itemCode(asset);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-navy-500" aria-hidden="true">
        {asset.kind === "stock" ? <Boxes size={14} /> : <Package size={14} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold text-navy-900">
          {itemName(asset)}
        </span>
        {code ? (
          <span className="block truncate text-[10px] font-medium text-navy-500">
            {code}
          </span>
        ) : null}
      </span>
      <span
        className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
        data-tone={assetTone(asset)}
        style={{
          background:
            assetTone(asset) === "bad"
              ? "#fee2e2"
              : assetTone(asset) === "warn"
                ? "#fef3c7"
                : "#dcfce7",
          color:
            assetTone(asset) === "bad"
              ? "#b91c1c"
              : assetTone(asset) === "warn"
                ? "#b45309"
                : "#15803d",
        }}
      >
        {assetBadge(asset)}
      </span>
    </span>
  );
}

/**
 * Closed-select label for the picked item. The dropdown rows are two-line
 * cards, but the trigger is a fixed-height single line — reusing the card
 * there clips the code and pushes the badge out of place, so show one
 * truncated line plus the availability pill instead.
 */
function AssetValue({ asset }: { asset: AssetOption }) {
  const tone = assetTone(asset);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span className="shrink-0 text-navy-500" aria-hidden="true">
        {asset.kind === "stock" ? <Boxes size={14} /> : <Package size={14} />}
      </span>
      <span className="min-w-0 truncate text-sm font-medium text-navy-900">
        {itemName(asset)}
      </span>
      <span
        className="ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
        style={{
          background:
            tone === "bad" ? "#fee2e2" : tone === "warn" ? "#fef3c7" : "#dcfce7",
          color:
            tone === "bad" ? "#b91c1c" : tone === "warn" ? "#b45309" : "#15803d",
        }}
      >
        {assetBadge(asset)}
      </span>
    </span>
  );
}

/** Small numbered section header, mirroring the personnel request dialog. */
function SectionHead({
  step,
  title,
  hint,
}: {
  step: string;
  title: string;
  hint: string;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-navy-100 text-[11px] font-bold text-navy-700">
        {step}
      </span>
      <div className="min-w-0">
        <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-navy-700">
          {title}
        </p>
        <p className="mt-0.5 text-[11px] leading-snug text-navy-500">{hint}</p>
      </div>
    </div>
  );
}

/**
 * Employee "New request" overlay. One dialog files a transfer, new
 * assignment, repair, or disposal request, and every type can carry
 * multiple item lines in a single request.
 */
export function NewRequestDialog({
  open,
  onOpenChange,
  assets,
  personnel,
  employees,
  optionsLoading = false,
  onFiled,
  onOptimisticFile,
  onOptimisticRollback,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assets: AssetOption[];
  personnel: MyRequestOptions["personnel"];
  /** Active employee accounts; when empty the transfer target is free text. */
  employees: MyRequestOptions["employees"];
  /** True while the picker catalog is still being fetched on first open. */
  optionsLoading?: boolean;
  /** Silent revalidation of the cached snapshot after a successful filing. */
  onFiled?: () => void;
  /** Optimistic paint: called with a temp row before the server round-trip. */
  onOptimisticFile?: (temp: RequestRow) => void;
  /** Rollback: called with the temp row id when the filing fails. */
  onOptimisticRollback?: (tempId: string) => void;
}) {
  const [type, setType] = useState<RequestTypeValue>("new_assignment");
  const [recipientId, setRecipientId] = useState<string>("");
  const [transferTo, setTransferTo] = useState("");
  const [transferToId, setTransferToId] = useState("");
  /** Typed fallback, or picked explicitly from the dropdown. */
  const [transferToManual, setTransferToManual] = useState(false);
  const [newLocation, setNewLocation] = useState("");
  const [reason, setReason] = useState("");
  const [lines, setLines] = useState<Line[]>([blankLine(1)]);
  const [lineSeq, setLineSeq] = useState(2);
  /**
   * One pool for the whole request. Picking Stock means every added line is a
   * stock lot (and only stock lots are offered); Asset works the same way.
   * Lines can never mix asset and stock in one request.
   */
  const [pool, setPool] = useState<ItemKind>("asset");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { toast } = useToast();
  const formRef = useRef<HTMLFormElement>(null);

  // Fresh form every time the overlay opens.
  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- reset the form on open */
    setType("new_assignment");
    setRecipientId("");
    setTransferTo("");
    setTransferToId("");
    setTransferToManual(false);
    setNewLocation("");
    setReason("");
    setLines([blankLine(1)]);
    setLineSeq(2);
    setPool("asset");
    setError(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open]);

  // Transfer / repair / disposal act on assets already in the employee's hand.
  const heldAssets = useMemo(
    () => assets.filter((a) => a.kind === "asset" && a.heldByMe),
    [assets]
  );
  const heldOnly = type !== "new_assignment";
  const noHeldItems = heldOnly && heldAssets.length === 0;

  function changeType(next: RequestTypeValue) {
    setType(next);
    setLines([blankLine(1)]);
    setLineSeq(2);
    setPool("asset");
    setError(null);
  }

  /** Switch the whole request between the Asset and Stock pools. */
  function changePool(next: ItemKind) {
    if (next === pool) return;
    setPool(next);
    setLines((prev) =>
      prev.map((l) => ({ ...l, kind: next, itemId: "", quantity: "1" }))
    );
  }

  function updateLine(key: number, patch: Partial<Line>) {
    setLines((prev) =>
      prev.map((l) => (l.key === key ? { ...l, ...patch } : l))
    );
  }

  function addLine() {
    setLines((prev) => [...prev, { ...blankLine(lineSeq), kind: pool }]);
    setLineSeq((s) => s + 1);
  }

  function removeLine(key: number) {
    setLines((prev) =>
      prev.length > 1 ? prev.filter((l) => l.key !== key) : prev
    );
  }

  // Held item types may only resolve against assets in the employee's hand;
  // new assignments follow the one Asset/Stock tab chosen for the request.
  // Items already picked on another line are dropped so one asset or stock
  // lot can never be filed twice on the same request (its own selection
  // stays so the trigger keeps showing it).
  const optionsForLine = (line: Line) => {
    const pool = heldOnly
      ? heldAssets
      : assets.filter((a) => a.kind === line.kind);
    const takenElsewhere = new Set(
      lines
        .filter((l) => l.key !== line.key && l.itemId !== "")
        .map((l) => l.itemId)
    );
    if (takenElsewhere.size === 0) return pool;
    return pool.filter(
      (a) => a.id === line.itemId || !takenElsewhere.has(a.id)
    );
  };
  const pickedFor = (line: Line) =>
    optionsForLine(line).find((a) => a.id === line.itemId) ?? null;

  const linesValid = lines.every((line) => {
    if (noHeldItems) return false;
    const picked = pickedFor(line);
    if (type === "new_assignment") {
      if (line.itemNeeded.trim() === "") return false;
      if (picked?.disabledReason) return false;
      if (picked?.kind === "stock") {
        const qty = Number(line.quantity);
        return (
          Number.isInteger(qty) && qty >= 1 && qty <= (picked.quantity ?? 0)
        );
      }
      return true;
    }
    // Held item types need a picked item from the employee's hand.
    if (!line.itemId || !picked) return false;
    if (type === "return") {
      const qty = Number(line.quantity);
      const max = picked.heldQuantity ?? 1;
      return Number.isInteger(qty) && qty >= 1 && qty <= max;
    }
    if (picked.kind === "stock") {
      const qty = Number(line.quantity);
      return Number.isInteger(qty) && qty >= 1 && qty <= (picked.quantity ?? 0);
    }
    return true;
  });

  // Transfer destinations: use the employee-account dropdown when any
  // account exists; otherwise (or when the employee chooses "type manually")
  // fall back to a free-text name.
  const hasEmployees = employees.length > 0;
  const useManualTransfer = transferToManual || !hasEmployees;
  const transferTargetName = useManualTransfer
    ? transferTo.trim()
    : (employees.find((e) => e.id === transferToId)?.full_name ?? "");

  const canSubmit =
    recipientId !== "" &&
    reason.trim() !== "" &&
    (type !== "transfer" || transferTargetName !== "") &&
    !noHeldItems &&
    linesValid;

  function handleSubmit() {
    if (!canSubmit || pending) return;
    setError(null);

    const pickedRows = lines.map((line) => ({
      line,
      picked: pickedFor(line),
    }));
    const firstPicked = pickedRows[0]?.picked ?? null;
    const lineQty = (line: Line, picked: AssetOption | null) =>
      type === "return" || picked?.kind === "stock"
        ? Number(line.quantity) || 1
        : 1;
    const firstDescription =
      lines[0]?.itemNeeded.trim() ||
      (firstPicked ? itemName(firstPicked) : "") ||
      requestTypeLabel(type);

    const tempId = `temp-${
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    }`;

    const tempLabel =
      lines.length > 1
        ? `${lines.length} items — ${firstDescription}`
        : firstPicked?.label ?? firstDescription;

    const temp: RequestRow = {
      id: tempId,
      request_type: type,
      description: reason.trim() || firstDescription,
      status: "pending",
      date_requested: new Date().toISOString().slice(0, 10),
      date_resolved: null,
      employee_id: "",
      employee_name: "",
      recipient_id: recipientId,
      recipient_name: personnel.find((p) => p.id === recipientId)?.label ?? null,
      asset_id: lines[0]?.itemId || null,
      asset_label: tempLabel,
      account_code: firstPicked?.label.split(" · ")[0]?.split(" — ")[0]?.trim() ?? null,
      lines: pickedRows.map(({ line, picked }, i) => ({
        id: `temp-line-${i}`,
        asset_id: line.itemId || null,
        description: line.itemNeeded.trim() || (picked ? itemName(picked) : ""),
        quantity: lineQty(line, picked ?? null),
        unit_cost: null,
      })),
      item_count: lines.length,
    };

    // Confirmed — close the overlay right away and paint the request
    // optimistically. The server round-trip then reconciles in the
    // background; if it fails the temp row rolls back and an error toast
    // explains why (the overlay is already gone, so no inline error).
    onOptimisticFile?.(temp);
    onOpenChange(false);

    start(async () => {
      const items = pickedRows.map(({ line, picked }) => ({
        assetId: line.itemId || undefined,
        description:
          line.itemNeeded.trim() || (picked ? itemName(picked) : undefined),
        quantity: lineQty(line, picked ?? null),
      }));

      const res = await createMyRequest({
        requestType: type,
        recipientId,
        assetId: lines[0]?.itemId || undefined,
        quantity:
          type === "return" ||
          pickedRows[0]?.picked?.kind === "stock"
            ? Number(lines[0]?.quantity) || 1
            : undefined,
        items,
        transferTo: type === "transfer" ? transferTargetName : undefined,
        newLocation: type === "transfer" ? newLocation.trim() : undefined,
        itemNeeded: type === "new_assignment" ? firstDescription : undefined,
        reason: reason.trim(),
      });

      if (res.success) {
        toast({
          title: "Request filed",
          description: `${lines.length} item${lines.length === 1 ? "" : "s"} sent to PGSO personnel.`,
          variant: "success",
        });
        // Own write — drop this page's snapshot (history table) and the
        // My Assets snapshot so both revalidate silently.
        bustClientCache([
          CLIENT_CACHE_KEYS.employeeRequests,
          CLIENT_CACHE_KEYS.employeeAssets,
          resourcePrefix("employee", "requests"),
          resourcePrefix("employee", "assets"),
        ]);
        formRef.current?.reset();
        onFiled?.();
        router.refresh();
      } else {
        // Roll the optimistic row back and surface the failure in a toast,
        // since the dialog has already closed.
        const message = res.error ?? "Failed to submit the request.";
        onOptimisticRollback?.(tempId);
        setError(message);
        toast({
          title: "Request not filed",
          description: message,
          variant: "error",
        });
      }
    });
  }

  const itemLabel =
    type === "transfer"
      ? "Items to transfer"
      : type === "repair"
        ? "Items to repair"
        : type === "disposal"
          ? "Items to dispose"
          : type === "return"
            ? "Items to return"
            : "Items requested";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="pgso-scrollbar max-h-[92dvh] overflow-x-hidden overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>New request</DialogTitle>
          <DialogDescription>
            File a transfer, new assignment, repair, disposal, or return. Add as
            many items as you need — they all travel on one request.
          </DialogDescription>
        </DialogHeader>

        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
          className="grid gap-4"
        >
          {/* 1 — Request */}
          <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
            <SectionHead
              step="1"
              title="Request"
              hint="Choose who reviews it and the kind of help needed."
            />
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="grid content-start gap-1.5">
                <Label className="text-xs font-semibold text-navy-800">
                  Send to (personnel) <span className="text-red-600">*</span>
                </Label>
                <Select value={recipientId || undefined} onValueChange={setRecipientId}>
                  <SelectTrigger className="w-full" aria-label="Personnel recipient">
                    <SelectValue placeholder="Select personnel…" />
                  </SelectTrigger>
                  <SelectContent>
                    {personnel.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.label}
                      </SelectItem>
                    ))}
                    {personnel.length === 0 && optionsLoading ? (
                      <p className="px-2 py-3 text-xs text-navy-500">
                        Loading personnel…
                      </p>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid content-start gap-1.5">
                <Label className="text-xs font-semibold text-navy-800">
                  Request type <span className="text-red-600">*</span>
                </Label>
                <Select
                  value={type}
                  onValueChange={(v) => changeType(v as RequestTypeValue)}
                >
                  <SelectTrigger className="w-full" aria-label="Request type">
                    <SelectValue placeholder="Select type…" />
                  </SelectTrigger>
                  <SelectContent>
                    {TYPES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {requestTypeLabel(t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </section>

          {/* 2 — Items */}
          <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
            <SectionHead
              step="2"
              title={itemLabel}
              hint={
                heldOnly
                  ? "Only items currently in your hand can be picked. Add one row per item."
                  : "Describe what you need, then pick a specific asset or stock item per line."
              }
            />

            <div className="mt-3 grid gap-2">
              {type === "new_assignment" ? (
                <div
                  className="inline-flex w-fit overflow-hidden rounded-md border border-navy-200 bg-white p-0.5"
                  role="tablist"
                  aria-label="Request item type"
                >
                  {(["asset", "stock"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      aria-selected={pool === k}
                      onClick={() => changePool(k)}
                      className={
                        pool === k
                          ? "rounded bg-yellow-500 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-navy-900"
                          : "rounded px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-navy-600 transition-colors hover:bg-navy-50"
                      }
                    >
                      {k === "asset" ? "Asset" : "Stock"}
                    </button>
                  ))}
                  <span className="ml-1.5 self-center pr-1.5 text-[11px] text-navy-500">
                    {pool === "stock"
                      ? "Stock lots only — RIS, quantity on hand."
                      : "Registered assets only — ICS/PAR."}
                  </span>
                </div>
              ) : null}
              {noHeldItems ? (
                <div
                  className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5"
                  role="status"
                >
                  <AlertCircle
                    size={16}
                    className="mt-0.5 shrink-0 text-amber-700"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-amber-900">
                      No items were issued to you
                    </p>
                    <p className="mt-0.5 text-[11px] leading-snug text-amber-800">
                      You can only{" "}
                      {type === "transfer"
                        ? "transfer"
                        : type === "repair"
                          ? "request repair for"
                          : type === "return"
                            ? "return"
                            : "request disposal of"}{" "}
                      items currently in your hand. Once PGSO issues an item to
                      you, it will appear here.
                    </p>
                    <button
                      type="button"
                      onClick={() => changeType("new_assignment")}
                      className="mt-1.5 cursor-pointer text-[11px] font-semibold text-navy-800 underline underline-offset-2 hover:text-navy-900"
                    >
                      Request a new assignment instead
                    </button>
                  </div>
                </div>
              ) : null}

              {!noHeldItems && lines.map((line, idx) => {
                const picked = pickedFor(line);
                const isStock = picked?.kind === "stock";
                const max =
                  type === "return"
                    ? picked?.heldQuantity ?? 1
                    : picked?.quantity ?? 0;
                return (
                  <div
                    key={line.key}
                    className="grid gap-2 rounded-lg border border-navy-100 bg-white p-3 transition-colors hover:border-navy-200 hover:bg-navy-50/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-[0.1em] text-navy-700">
                        Item {idx + 1}
                      </span>
                      <div className="flex items-center gap-2">
                        {lines.length > 1 ? (
                          <button
                            type="button"
                            className="cursor-pointer text-xs font-medium text-red-700 hover:underline"
                            onClick={() => removeLine(line.key)}
                          >
                            Remove
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {type === "new_assignment" ? (
                      <div className="grid gap-1.5">
                        <Input
                          type="text"
                          value={line.itemNeeded}
                          onChange={(e) =>
                            updateLine(line.key, { itemNeeded: e.target.value })
                          }
                          placeholder="e.g. Laptop for new hire"
                          aria-label={`Item ${idx + 1} description`}
                        />
                      </div>
                    ) : null}

                    <div className="grid gap-1.5">
                      <Label className="text-xs font-semibold text-navy-800">
                        {type === "new_assignment"
                          ? `Specific ${line.kind === "stock" ? "stock item" : "asset"} (optional)`
                          : "Your item"}{" "}
                        {type !== "new_assignment" ? (
                          <span className="text-red-600">*</span>
                        ) : null}
                      </Label>
                      <Select
                        value={line.itemId || undefined}
                        onValueChange={(v) =>
                          updateLine(line.key, { itemId: v, quantity: "1" })
                        }
                      >
                        <SelectTrigger className="w-full" aria-label={`Item ${idx + 1}`}>
                          <SelectValue
                            placeholder={
                              heldOnly
                                ? "Select one of your items…"
                                : line.kind === "stock"
                                  ? "Select a stock item…"
                                  : "Select an asset…"
                            }
                          >
                            {picked ? <AssetValue asset={picked} /> : null}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent className="pgso-no-scrollbar">
                          {optionsForLine(line).map((a) => (
                            <SelectItem
                              key={a.id}
                              value={a.id}
                              disabled={!heldOnly && !!a.disabledReason}
                            >
                              <AssetChoice asset={a} />
                            </SelectItem>
                          ))}
                          {optionsForLine(line).length === 0 ? (
                            <p className="px-2 py-3 text-xs text-navy-500">
                              {optionsLoading
                                ? "Loading items…"
                                : `No ${line.kind === "stock" ? "stock items" : "assets"} available.`}
                            </p>
                          ) : null}
                        </SelectContent>
                      </Select>
                      {picked ? (
                        <p className="text-[11px] text-navy-500">
                          {itemCode(picked) ? `${itemCode(picked)} · ` : ""}
                          {picked.disabledReason ? (
                            <span className="font-medium text-red-700">
                              {picked.disabledReason}
                            </span>
                          ) : isStock ? (
                            `${max} on hand`
                          ) : type === "return" ? (
                            `${max} in your hand`
                          ) : (
                            "Available"
                          )}
                        </p>
                      ) : null}
                    </div>

                    {isStock || type === "return" ? (
                      <div className="grid gap-1.5">
                        <Label className="text-xs font-semibold text-navy-800">
                          Quantity <span className="text-red-600">*</span>
                        </Label>
                        <Input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={max}
                          value={line.quantity}
                          onChange={(e) =>
                            updateLine(line.key, {
                              quantity: clampQuantity(e.target.value, max),
                            })
                          }
                          placeholder={
                            type === "return"
                              ? `Max ${max} in your hand`
                              : `Max ${max} on hand`
                          }
                          aria-label={`Item ${idx + 1} quantity`}
                        />
                        <p className="text-[11px] text-navy-500">
                          {max} {type === "return" ? "in your hand" : "available"}{" "}
                          — enter 1 to {max}.
                        </p>
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {!noHeldItems ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={addLine}
                    className="h-7 rounded-[4px] px-3 text-xs font-semibold"
                  >
                    <Plus size={13} aria-hidden="true" />
                    Add another item
                  </Button>
                  <span className="text-[11px] text-navy-500">
                    Every item is filed under one request.
                  </span>
                </div>
              ) : null}
            </div>
          </section>

          {/* 3 — Destination (transfer only) */}
          {type === "transfer" ? (
            <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
              <SectionHead
                step="3"
                title="Destination"
                hint="Where the items are going, and where they will be kept."
              />
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="grid content-start gap-1.5">
                  <Label className="text-xs font-semibold text-navy-800">
                    Transfer to (person / office){" "}
                    <span className="text-red-600">*</span>
                  </Label>
                  {hasEmployees ? (
                    <>
                      <Select
                        value={
                          transferToManual ? "__manual" : transferToId || undefined
                        }
                        onValueChange={(v) => {
                          if (v === "__manual") {
                            setTransferToManual(true);
                            setTransferToId("");
                          } else {
                            setTransferToManual(false);
                            setTransferToId(v);
                          }
                        }}
                      >
                        <SelectTrigger
                          className="w-full"
                          aria-label="Transfer to employee"
                        >
                          <SelectValue placeholder="Select employee…" />
                        </SelectTrigger>
                        <SelectContent>
                          {employees.map((e) => (
                            <SelectItem key={e.id} value={e.id}>
                              {e.full_name}
                            </SelectItem>
                          ))}
                          <SelectItem value="__manual">
                            Type name manually…
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      {transferToManual ? (
                        <Input
                          type="text"
                          value={transferTo}
                          onChange={(e) => setTransferTo(e.target.value)}
                          placeholder="e.g. Juan Dela Cruz — Accounting"
                          aria-label="Transfer to (manual name)"
                        />
                      ) : null}
                    </>
                  ) : (
                    <Input
                      type="text"
                      value={transferTo}
                      onChange={(e) => setTransferTo(e.target.value)}
                      placeholder="e.g. Juan Dela Cruz — Accounting"
                      aria-label="Transfer to (person / office)"
                    />
                  )}
                </div>
                <div className="grid content-start gap-1.5">
                  <Label className="text-xs font-semibold text-navy-800">
                    New location
                  </Label>
                  <Input
                    type="text"
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                    placeholder="Optional"
                  />
                </div>
              </div>
            </section>
          ) : null}

          {/* Reason */}
          <section className="rounded-xl border border-navy-100 bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)]">
            <SectionHead
              step={type === "transfer" ? "4" : "3"}
              title={
                type === "repair"
                  ? "Issue details"
                  : type === "disposal"
                    ? "Disposal justification"
                    : type === "return"
                      ? "Return details"
                      : "Reason"
              }
              hint="A short note helps whoever reviews this request act faster."
            />
            <div className="mt-3 grid gap-1.5">
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                placeholder={
                  type === "disposal"
                    ? "Why should these items be disposed? e.g. beyond repair, obsolete, condemned…"
                    : type === "repair"
                      ? "What is wrong with the items? e.g. screen flickering, won't power on…"
                      : type === "return"
                        ? "Why are you returning these items? e.g. no longer needed, project completed…"
                        : "Why do you need this?"
                }
                className="border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 flex w-full rounded-md border bg-transparent px-3 py-2 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
              />
            </div>
          </section>

          {error ? (
            <p
              role="alert"
              className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
            >
              {error}
            </p>
          ) : null}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={pending}
              className="h-7 rounded-[4px] px-3 text-xs font-semibold"
            >
              Cancel
            </Button>
            <ActionButton
              type="button"
              variant="warning"
              onClick={handleSubmit}
              disabled={!canSubmit || pending}
              loadingLabel="Filing…"
              className="h-7 rounded-[4px] px-3 text-xs font-semibold"
            >
              File request
            </ActionButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
