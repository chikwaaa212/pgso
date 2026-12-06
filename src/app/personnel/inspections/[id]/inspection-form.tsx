"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import {
  CheckCircle2,
  AlertCircle,
  PackageCheck,
  ClipboardList,
  ImagePlus,
  LockKeyhole,
  Loader2,
  X,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { useToast } from "@/components/ui/toaster";
import { toast as toastSonner } from "sonner";
import { CLIENT_CACHE_KEYS, bustClientCache } from "@/lib/client-cache";
import { resourcePrefix } from "@/lib/query-keys";
import { recordInspection } from "../../deliveries/actions";
import type { DeliveryDetails } from "../../deliveries/actions";
import { DeliveryReceipt } from "../../deliveries/[id]/delivery-receipt";
import type { DeliveryForInspection } from "../actions";
import {
  removePendingInspectionResult,
  upsertPendingInspectionResult,
} from "../optimistic-inspections";
import { isPassedAllowed, remainingOf, toCumulative } from "@/lib/inspection-rules";
import { inspectionHref } from "@/lib/inspection-ref";
import { portalFromPathname } from "@/lib/portal-path";
import { IarDialog } from "@/components/personnel/IarDialog";
import { cn } from "@/lib/utils";
import styles from "./page.module.css";

// ─── Local types ──────────────────────────────────────────────────────────────

type ItemCheckStatus = "ok" | "short" | "damaged" | "missing" | "";

interface ItemCheck {
  id: string;
  status: ItemCheckStatus;
  actualQty: string;
  remarks: string;
}

type Verdict = "passed" | "failed" | "";

const ITEM_STATUS_OPTIONS: {
  value: Exclude<ItemCheckStatus, "">;
  label: string;
  tone: "ok" | "warn" | "bad";
}[] = [
  { value: "ok", label: "OK", tone: "ok" },
  { value: "short", label: "Short", tone: "warn" },
  { value: "damaged", label: "Damaged", tone: "bad" },
  { value: "missing", label: "Missing", tone: "bad" },
];

interface InspectionDraft {
  itemChecks: ItemCheck[];
  inspectorName: string;
  inspectionDate: string;
  overallRemarks: string;
  verdict: Verdict;
  photoUrls: string[];
}

const MAX_PHOTOS = 5;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_BUCKET = "iar-attachments";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function peso(n: number) {
  return `₱${n.toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function SectionHeading({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
}) {
  return (
    <div className={styles.sectionHead}>
      <span className={styles.sectionIcon}>{icon}</span>
      <div>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {subtitle && <p className={styles.sectionSub}>{subtitle}</p>}
      </div>
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export function InspectionForm({
  delivery,
}: {
  delivery: DeliveryForInspection;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const portal = portalFromPathname(pathname);
  const listHref = `/${portal}/inspections`;
  const { toast } = useToast();

  const alreadyInspected = delivery.inspection_status !== 'pending'
  // Updates stay open for legacy partial inspections and returned deliveries
  // (failed) so old rows can still be completed or confirmed as sent back.
  // New inspections are Passed or Return to Supplier only.
  // Mirror the list predicate (`canEditInspection` in inspections/page.tsx):
  // either the delivery-level status OR the latest inspection result being
  // Partial/Failed keeps the form editable, so the two can never disagree.
  const statusOf = (v: string | null | undefined) => (v ?? '').toLowerCase()
  const isPartial =
    statusOf(delivery.inspection_status) === 'partial' ||
    statusOf(delivery.inspection_data?.result) === 'partial'
  const isLegacyFailed =
    statusOf(delivery.inspection_status) === 'failed' ||
    statusOf(delivery.inspection_data?.result) === 'failed'
  const isEditable = isPartial || isLegacyFailed

// Item-level checks — the input collects THIS ROUND's received quantity
// (prefilled with the outstanding Remaining balance).
  const [itemChecks, setItemChecks] = useState<ItemCheck[]>(() =>
    delivery.items.map((item) => {
      const existingCheck = delivery.inspection_data?.item_checks?.find(
        (c) => c.itemId === item.id
      )
      return {
        id: item.id,
        status: (existingCheck?.status as ItemCheckStatus) || ('' as ItemCheckStatus),
        actualQty: String(remainingOf(item)),
        remarks: existingCheck?.remarks || '',
      }
    })
  )

  const [inspectorName, setInspectorName] = useState("")
  const [inspectionDate, setInspectionDate] = useState(
    new Date().toISOString().slice(0, 10)
  )
  const [overallRemarks, setOverallRemarks] = useState("")
  const [verdict, setVerdict] = useState<Verdict>("")
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  // Documentary photos (optional): uploaded immediately to storage (same
  // bucket + rules as IAR scans); their URLs ride the hidden photoUrlsJson
  // input into recordInspection, which files them as inspection documents.
  // Uploads orphan only if the inspector abandons the form — same tradeoff
  // as the standalone IAR attach button.
  const [photos, setPhotos] = useState<string[]>([])
  const [uploading, setUploading] = useState(false)
  const [photoError, setPhotoError] = useState("")
  const photoInputRef = useRef<HTMLInputElement>(null)
  // Guards against a double click before the optimistic navigation lands.
  const submittingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  // Auto-opens the AIR header overlay right after a Passed verdict is saved so
  // the report can be generated without leaving the page.
  const [airPrompt, setAirPrompt] = useState(false)

  const [hydrated, setHydrated] = useState(false)
  const storageKey = `pgso:inspection-draft:${delivery.id}`

  // Warm the list route so submitting closes the form immediately instead of
  // waiting for the target route to load over the network.
  useEffect(() => {
    router.prefetch(listHref)
  }, [router, listHref])

  // Restore the user's in-progress answers (local draft) so a refresh
  // continues where they left off instead of restarting the questions.
  // localStorage is only available post-mount; seeding defers to a microtask.
  useEffect(() => {
    queueMicrotask(() => {
      let existing = delivery.inspection_data ?? null
      try {
        const raw = window.localStorage.getItem(storageKey)
        if (raw) {
          const draft = JSON.parse(raw) as Partial<InspectionDraft>
          if (Array.isArray(draft.itemChecks) && draft.itemChecks.length > 0) {
            // Rebuild from the delivery's current lines so a stale draft can
            // never leave ghost entries (which would keep the verdict card
            // locked even though every visible item is verified).
            const saved = new Map(draft.itemChecks.map((c) => [c.id, c]))
            setItemChecks(
              delivery.items.map((item) => {
                const c = saved.get(item.id)
                return c
                  ? { ...c }
                  : {
                      id: item.id,
                      status: '' as ItemCheckStatus,
                      actualQty: String(remainingOf(item)),
                      remarks: '',
                    }
              })
            )
          }
          if (typeof draft.inspectorName === 'string') setInspectorName(draft.inspectorName)
          if (typeof draft.inspectionDate === 'string') setInspectionDate(draft.inspectionDate)
          if (typeof draft.overallRemarks === 'string') setOverallRemarks(draft.overallRemarks)
          if (
            draft.verdict === 'passed' ||
            draft.verdict === 'failed' ||
            draft.verdict === ''
          ) {
            setVerdict(draft.verdict)
          }
          if (Array.isArray(draft.photoUrls)) {
            setPhotos(
              draft.photoUrls
                .filter((u): u is string => typeof u === 'string')
                .map((u) => u.trim())
                .filter((u) => u.startsWith('https://'))
                .slice(0, MAX_PHOTOS)
            )
          }
          existing = null
        }
      } catch {
        // ignore corrupt drafts
      }

      // Initialize the form from the latest inspection. Legacy Partial rows
      // start with no verdict selected — Partial is no longer offered, and
      // the delivery must pass in full or be returned to the supplier.
      if (existing) {
        setInspectorName(existing.inspector_name || '')
        setInspectionDate(existing.inspection_date)
        setOverallRemarks(existing.remarks || '')
        setVerdict(
          existing.result === 'passed' || existing.result === 'failed'
            ? (existing.result as Verdict)
            : ''
        )

      }
      setHydrated(true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [delivery.id, storageKey])

  // Persist the draft locally so a refresh never loses answers.
  useEffect(() => {
    if (!hydrated) return
    try {
      const draft: InspectionDraft = {
        itemChecks,
        inspectorName,
        inspectionDate: inspectionDate || '',
        overallRemarks,
        verdict,
        photoUrls: photos,
      }
      window.localStorage.setItem(storageKey, JSON.stringify(draft))
    } catch {
      // storage may be unavailable
    }
  }, [
    hydrated,
    storageKey,
    itemChecks,
    inspectorName,
    inspectionDate,
    overallRemarks,
    verdict,
    photos,
  ])

  // ── Derived state ────────────────────────────────────────────────────────────

  // A draft restored from localStorage (or an item added after the draft was
  // written) may not cover every delivery line yet; synthesize a blank check so
  // the verification table never crashes on `undefined.status`.
  const checkFor = (item: (typeof delivery.items)[number]): ItemCheck =>
    itemChecks.find((c) => c.id === item.id) ?? {
      id: item.id,
      status: "",
      actualQty: String(remainingOf(item)),
      remarks: "",
    };

  // Count only the delivery's own lines — a ghost entry from an old draft must
  // never keep the verdict card locked while every visible item is verified.
  const allItemsChecked =
    delivery.items.length > 0 &&
    delivery.items.every((item) => checkFor(item).status !== "");
  // The inspector/verdict card stays locked until every item has a status.
  const itemsVerified = allItemsChecked;

  const itemsDone = delivery.items.filter(
    (item) => checkFor(item).status !== ""
  ).length;
  const totalSteps = delivery.items.length + 1;
  const doneSoFar = itemsDone + (verdict ? 1 : 0);
  const progressPct = Math.round((doneSoFar / totalSteps) * 100);

  // Effective cumulative totals (already-counted + this round's input).
  // These are what the Passed gate, the saved record, and stocks use.
  const cumulativeChecks = toCumulative(
    itemChecks.map((c) => ({ id: c.id, actualQty: c.actualQty })),
    delivery.items
  );

  // Passed is only allowed when every effective total equals its PO
  // quantity — i.e. the Remaining balance is fully collected AND every item
  // was cross-verified as OK.
  const canPass = isPassedAllowed(cumulativeChecks, delivery.items);
  const allItemsOk =
    itemChecks.length > 0 && itemChecks.every((c) => c.status === "ok");
  const hasMissingOrDamaged = itemChecks.some(
    (c) => c.status === "missing" || c.status === "damaged"
  );
  // Verdict gates:
  //  • Passed / Complete — only when every item is OK and fully received.
  //  • Return to Supplier — only when at least one item is missing/damaged.
  const canComplete = allItemsOk && canPass;
  const canReturn = hasMissingOrDamaged;
  // A verdict is only submittable when its item-status gate allows it.
  const verdictAllowed =
    (verdict === "passed" && canComplete) ||
    (verdict === "failed" && canReturn);
  const canSubmit =
    itemsVerified &&
    inspectorName.trim() !== "" &&
    verdictAllowed &&
    !uploading;

  // ── Handlers ──────────────────────────────────────────────────────────────

  // Incomplete submissions surface as top-center sonner toasts so the
  // guidance lands where the inspector is looking. Valid submissions navigate
  // back to the list immediately and paint the new result optimistically;
  // the server action keeps running in the background.
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submittingRef.current) return;

    if (!canSubmit) {
      const topCenter = {
        position: "top-center" as const,
        duration: 2500,
        closeButton: true,
      };
      if (uploading)
        toastSonner.error("Photos are still uploading — wait a moment.", topCenter);
      if (!allItemsChecked)
        toastSonner.error("All items must have a status set.", topCenter);
      if (inspectorName.trim() === "")
        toastSonner.error("Inspector name is required.", topCenter);
      if (verdict === "")
        toastSonner.error("Select an inspection verdict.", topCenter);
      else if (verdict === "passed" && !canComplete)
        toastSonner.error(
          allItemsOk
            ? "Passed requires the remaining quantity to be fully received for every item."
            : "Passed is only allowed when every item status is OK.",
          topCenter
        );
      else if (verdict === "failed" && !canReturn)
        toastSonner.error(
          "Return to Supplier is only allowed when an item is missing or damaged.",
          topCenter
        );
      return;
    }

    submittingRef.current = true;
    const formData = new FormData(e.currentTarget);
    const ref = delivery.id.slice(0, 8).toUpperCase();
    const result = verdict as "passed" | "failed";

    // Paint the list row now; the write runs behind it. Stay on this page so a
    // Passed verdict can open the AIR header overlay instead of bouncing the
    // user back to the list.
    upsertPendingInspectionResult({
      deliveryId: delivery.id,
      result,
      inspectorName: inspectorName.trim(),
      inspectionDate,
      at: Date.now(),
    });
    setSaving(true);

    setTimeout(() => {
      void (async () => {
        let res: Awaited<ReturnType<typeof recordInspection>>;
        try {
          res = await recordInspection({}, formData);
        } catch {
          res = {
            error: "Could not reach the server. Please try again.",
          };
        }

        if (res.error) {
          // Roll the row back to Pending and keep the form open with answers.
          removePendingInspectionResult(delivery.id);
          setSaving(false);
          toast({
            title: "Save failed",
            description: res.error,
            variant: "error",
            duration: 8000,
          });
          submittingRef.current = false;
          return;
        }

        // Committed — the draft is no longer needed.
        try {
          window.localStorage.removeItem(storageKey);
        } catch {
          // ignore
        }
        // Statuses changed — drop the cached lists + dashboard + stocks so
        // the visible list refetches instead of serving pre-inspection data.
        bustClientCache([
          CLIENT_CACHE_KEYS.inspections,
          CLIENT_CACHE_KEYS.deliveries,
          CLIENT_CACHE_KEYS.dashboard,
          CLIENT_CACHE_KEYS.inventory,
          resourcePrefix("personnel", "inspections"),
          resourcePrefix("personnel", "inspections-air"),
          resourcePrefix("personnel", "inspections-counts"),
          resourcePrefix("personnel", "deliveries"),
          resourcePrefix("personnel", "dashboard"),
          resourcePrefix("personnel", "inventory"),
          resourcePrefix("personnel", "inventory-stats"),
        ]);
        toast({
          title: "Inspection recorded",
          description: `Delivery ${ref} has been saved.${res.stockWarning ? ` ${res.stockWarning}` : ""}`,
          variant: "success",
        });
        // Safety net: the refetched row now matches, drop the overlay.
        setTimeout(() => removePendingInspectionResult(delivery.id), 8_000);

        setSaving(false);
        if (result === "passed") {
          // Passed → the delivery is accepted, so prompt for the AIR header
          // details that fill the printed Acceptance and Inspection Report.
          setAirPrompt(true);
          toastSonner.success(
            "Inspection recorded — fill in the AIR header to generate the report.",
            { position: "top-center", duration: 4000, closeButton: true }
          );
        } else {
          // Returned to supplier — no AIR to generate; back to the list.
          router.push(listHref);
        }
      })();
    }, 0);
  }

  function updateItem(
    itemId: string,
    field: keyof Omit<ItemCheck, "id">,
    value: string
  ) {
    let v = value;
    if (field === "actualQty" && v !== "") {
      // This round's input can never exceed the outstanding Remaining.
      const item = delivery.items.find((i) => i.id === itemId);
      const remaining = item ? remainingOf(item) : 0;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) v = "0";
      else if (n > remaining) v = String(remaining);
    }
    const deliveryItem = delivery.items.find((i) => i.id === itemId);
    // Drop ghost entries left behind by an old draft before applying the edit.
    const visible = itemChecks.filter((c) =>
      delivery.items.some((i) => i.id === c.id)
    );
    const base = visible.some((c) => c.id === itemId)
      ? visible
      : [
          ...visible,
          {
            id: itemId,
            status: "" as ItemCheckStatus,
            actualQty: deliveryItem ? String(remainingOf(deliveryItem)) : "0",
            remarks: "",
          },
        ];
    const next = base.map((c) =>
      c.id === itemId ? { ...c, [field]: v } : c
    );
    setItemChecks(next);
    // Drop a verdict the new item data no longer supports:
    //  • Passed needs every item OK and every PO quantity covered.
    //  • Return to Supplier needs at least one missing/damaged item.
    if (verdict === "passed") {
      const nextAllOk =
        next.length > 0 && next.every((c) => c.status === "ok");
      const nextCanPass = isPassedAllowed(
        toCumulative(
          next.map((c) => ({ id: c.id, actualQty: c.actualQty })),
          delivery.items
        ),
        delivery.items
      );
      if (!nextAllOk || !nextCanPass) setVerdict("");
    } else if (verdict === "failed") {
      const nextHasMissingOrDamaged = next.some(
        (c) => c.status === "missing" || c.status === "damaged"
      );
      if (!nextHasMissingOrDamaged) setVerdict("");
    }
  }

  async function onPickPhotos(files: FileList | null) {
    if (!files || files.length === 0) return;
    setPhotoError("");
    const picked = Array.from(files);
    if (photos.length + picked.length > MAX_PHOTOS) {
      setPhotoError(`At most ${MAX_PHOTOS} photos — remove one first.`);
      return;
    }
    for (const f of picked) {
      if (!f.type.startsWith("image/")) {
        setPhotoError("Please choose image files (JPG or PNG).");
        return;
      }
      if (f.size > MAX_PHOTO_BYTES) {
        setPhotoError("Each photo must be 8 MB or smaller.");
        return;
      }
    }
    setUploading(true);
    try {
      const { createClient } = await import("@/lib/supabase/client");
      const supabase = createClient();
      const uploaded: string[] = [];
      for (const file of picked) {
        const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, "_") || "photo";
        const path = `inspection-photos/${delivery.id}/${Date.now()}-${safeName}`;
        const { error: upErr } = await supabase.storage
          .from(PHOTO_BUCKET)
          .upload(path, file, { cacheControl: "3600", upsert: false });
        if (upErr) throw new Error(upErr.message);
        const {
          data: { publicUrl },
        } = supabase.storage.from(PHOTO_BUCKET).getPublicUrl(path);
        uploaded.push(publicUrl);
      }
      setPhotos((prev) => [...prev, ...uploaded].slice(0, MAX_PHOTOS));
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : "Photo upload failed.");
    } finally {
      setUploading(false);
      if (photoInputRef.current) photoInputRef.current.value = "";
    }
  }

  async function onRemovePhoto(url: string) {
    setPhotos((prev) => prev.filter((u) => u !== url));
    // Best-effort: delete the orphaned upload too.
    try {
      const marker = `/${PHOTO_BUCKET}/`;
      const i = url.indexOf(marker);
      if (i >= 0) {
        const path = url.slice(i + marker.length);
        const { createClient } = await import("@/lib/supabase/client");
        await createClient()
          .storage.from(PHOTO_BUCKET)
          .remove([path])
          .catch(() => undefined);
      }
    } catch {
      /* orphan stays — harmless */
    }
  }

const deliveryRef = delivery.id.slice(0, 8).toUpperCase();

  // Outstanding balance still to be delivered. Received is the larger of what
  // is stocked and what the latest inspection counted — both are cumulative,
  // so the balance can never understate what already arrived.
  const checkedQty = new Map(
    (delivery.inspection_data?.item_checks ?? []).map((check) => [
      check.itemId,
      Number(check.actualQty) || 0,
    ])
  );
  const totalQty = delivery.items.reduce((sum, item) => sum + item.quantity, 0);
  const receivedQty = delivery.items.reduce((sum, item) => {
    const received = Math.max(
      item.stocked_qty ?? 0,
      checkedQty.get(item.id) ?? 0
    );
    return sum + Math.min(Math.max(received, 0), item.quantity);
  }, 0);
  const remainingQty = Math.max(0, totalQty - receivedQty);
  const hasAir = Boolean(
    delivery.inspection_data?.iar_no || delivery.inspection_data?.iar_image_url
  );
  const showBalance =
    remainingQty > 0 &&
    (delivery.inspection_status === "partial" ||
      delivery.inspection_data?.result === "partial");

  // Same record the deliveries list shows in its View Details modal — rendered
  // inline here so the inspector sees the full delivery without opening one.
  const receiptDelivery: DeliveryDetails = {
    id: delivery.id,
    delivery_ref: deliveryRef,
    supplier: delivery.supplier,
    po_reference: delivery.po_reference,
    date_delivered: delivery.date_delivered,
    expected_arrival_date: delivery.expected_arrival_date,
    delivery_kind: delivery.delivery_kind,
    delivery_status: delivery.delivery_status,
    inspection_status: delivery.inspection_status,
    asset_type: delivery.asset_type,
    stock_type: delivery.stock_type,
    account_code: delivery.account_code,
    account_title: delivery.account_title,
    recipient_role: delivery.recipient_role,
    recipient_name: delivery.recipient_name,
    received_by: delivery.received_by,
    logged_by_name: delivery.logged_by_name,
    created_at: delivery.created_at,
    items: delivery.items.map((item) => ({
      id: item.id,
      item_name: item.item_name,
      item_description: item.item_description,
      item_code: item.item_code,
      unit: item.unit,
      quantity: item.quantity,
      unit_cost: item.unit_cost,
    })),
  };

  // ── Already inspected (read-only) banner ──────────────────────

  // Never swap to the read-only banner while the AIR overlay is open: the
  // server revalidates the page right after recording, and unmounting this
  // branch would tear the overlay down before the user can fill it in.
  if (alreadyInspected && !isEditable && !airPrompt) {
    const tone = delivery.inspection_status === "passed" ? "ok" : "warn";
    const label =
      delivery.inspection_status === "passed"
        ? "Passed"
        : delivery.inspection_status === "failed"
          ? "Returned to Supplier"
          : "Partial";

    return (
      <section className={styles.section}>
        <Card className={styles.successCard}>
          <CheckCircle2 className={styles.successIcon} />
          <h1 className={styles.successTitle}>Already inspected</h1>
          <p className={styles.successSub}>
            Delivery <strong>{deliveryRef}</strong> has already been inspected.
          </p>
          <p className={styles.successSub}>
            Result:{" "}
            <span className={styles.verdictBadge} data-tone={tone}>
              {label}
            </span>
          </p>
          <div className={styles.successActions}>
            <Button
              variant="outline"
              className="h-8 rounded-[4px] px-3.5 text-xs font-semibold"
              onClick={() => router.push(inspectionHref(delivery.id, "/receipt", portal))}
            >
              View Details
            </Button>
            <Button
              variant="outline"
              className="h-8 rounded-[4px] px-3.5 text-xs font-semibold"
              onClick={() => router.push(listHref)}
            >
              Back to inspections
            </Button>
          </div>
        </Card>
      </section>
    );
  }

  // ── Main form ──────────────────────────────────────────────────────────────

  return (
    <section className={styles.section}>
      <div className={styles.headerRow}>
        <div>
          <Link href={listHref} className={styles.backLink}>
            Back
          </Link>
          <h1 className={styles.title}>
            Delivery Inspection — {deliveryRef}
          </h1>
          <p className={styles.subtitle}>
            {isEditable
              ? 'Update the inspection results for this delivery. Collect the remaining balance to pass.'
              : 'Cross-verify items and supplier documents, then record a verdict.'}
          </p>
        </div>
      </div>

      {showBalance ? (
        <div className="mb-3 flex items-start gap-3 rounded-[8px] border border-yellow-500/50 bg-yellow-500/10 px-3.5 py-3">
          <PackageCheck className="mt-0.5 h-4 w-4 shrink-0 text-navy-700" />
          <div className="min-w-0">
            <p className="text-[0.8125rem] font-semibold text-navy-900">
              Partial delivery — {receivedQty} of {totalQty} units received,{" "}
              {remainingQty} still to be delivered
            </p>
            <p className="mt-0.5 text-xs leading-snug text-navy-500">
              {hasAir
                ? "Only received quantities are in stocks. Log the next batch on a new inspection to collect the balance — Passed unlocks once every unit is received."
                : "These received units move to stocks once the delivery is fully received and the inspection passes. Log the next batch on a new inspection to collect the balance."}
            </p>
          </div>
        </div>
      ) : null}

      {/* Progress bar */}
      <div className={styles.progressWrap} aria-label="Inspection progress">
        <div className={styles.progressBar}>
          <div
            className={styles.progressFill}
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <span className={styles.progressLabel}>{progressPct}% complete</span>
      </div>

      {/* Hidden fields are injected into the form via a wrapper so the
          server action receives them without cluttering JSX */}
      <form onSubmit={handleSubmit} className={styles.form} noValidate>
        {/* Hidden action inputs */}
        <input type="hidden" name="deliveryId" value={delivery.id} />
        <input type="hidden" name="result" value={verdict} />
        <input type="hidden" name="inspectorName" value={inspectorName} />
        <input type="hidden" name="inspectionDate" value={inspectionDate} />
        <input type="hidden" name="remarks" value={overallRemarks} />
        <input
          type="hidden"
          name="itemChecks"
          value={JSON.stringify(
            delivery.items.map((item) => {
              const c = checkFor(item);
              return {
                itemId: c.id,
                status: c.status,
                actualQty:
                  cumulativeChecks.find((t) => t.id === c.id)?.actualQty ?? 0,
                remarks: c.remarks,
              };
            })
          )}
        />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <input type="hidden" name="photoUrlsJson" value={JSON.stringify(photos)} />

        {/* ── Section 1: Delivery record + item cross-verification ── */}
        <DeliveryReceipt delivery={receiptDelivery} maxItems={4} />

        <Card
          id="item-verification"
          className={cn(styles.card, styles.verificationCard)}
        >
          <div className={styles.verifyHead}>
            <SectionHeading
              icon={<PackageCheck className="h-5 w-5" />}
              title="Item Cross-Verification"
              subtitle="Verify each delivered item against the PO quantities."
            />
            <span
              className={styles.verifyProgress}
              data-complete={allItemsChecked || undefined}
            >
              <strong>{itemsDone}/{delivery.items.length}</strong>
              verified
            </span>
          </div>

          <div className={styles.itemTableWrap}>
              <table className={styles.itemTable}>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Item Description</th>
                    <th>Unit</th>
                    <th>Qty (PO)</th>
                    <th>Received</th>
                    <th>Remaining</th>
                    <th>Unit Cost</th>
                    <th>{isEditable ? "Qty Received (this round)" : "Actual Qty Received"}</th>
                    <th>Status</th>
                    <th>Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  {delivery.items.map((item, idx) => {
                    // Drafts saved before an item was added (or restored from
                    // localStorage) can miss a row — fall back to a blank check
                    // so the table always has something to render.
                    const check = checkFor(item);
                    // Receiving history: what already arrived vs what is left.
                    const received = item.stocked_qty ?? 0;
                    const remaining = Math.max(0, item.quantity - received);
                    return (
                      <tr key={item.id} data-status={check.status || undefined}>
                        <td className={styles.tdIndex}>{idx + 1}</td>
                        <td className={styles.tdDesc}>{item.item_name}</td>
                        <td>{item.unit ?? "—"}</td>
                        <td className={styles.tdNum}>{item.quantity}</td>
                        <td className={styles.tdNum}>{received}</td>
                        <td className={styles.tdNum}>
                          <span
                            className={
                              remaining > 0 ? styles.remainingDue : undefined
                            }
                          >
                            {remaining}
                          </span>
                        </td>
                        <td className={styles.tdNum}>
                          {item.unit_cost != null ? peso(item.unit_cost) : "—"}
                        </td>
                        <td className={styles.tdNum}>
                          <Input
                            type="number"
                            min={0}
                            max={remaining}
                            value={check.actualQty}
                            onChange={(e) =>
                              updateItem(item.id, "actualQty", e.target.value)
                            }
                            className={styles.qtyInput}
                            aria-label={`Actual quantity for ${item.item_name}`}
                          />
                        </td>
                        <td>
                          <Select
                            value={check.status || undefined}
                            onValueChange={(value) =>
                              updateItem(
                                item.id,
                                "status",
                                value as ItemCheckStatus
                              )
                            }
                          >
                            <SelectTrigger
                              className={styles.statusSelect}
                              aria-label={`Status for ${item.item_name}`}
                            >
                              <SelectValue placeholder="Select status" />
                            </SelectTrigger>
                            <SelectContent>
                              {ITEM_STATUS_OPTIONS.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </td>
                        <td>
                          <Input
                            type="text"
                            value={check.remarks}
                            onChange={(e) =>
                              updateItem(item.id, "remarks", e.target.value)
                            }
                            placeholder="Optional note…"
                            className={styles.remarksInput}
                            aria-label={`Remarks for ${item.item_name}`}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Item summary chips */}
            <div className={styles.itemSummary}>
              {ITEM_STATUS_OPTIONS.map((opt) => {
                const count = itemChecks.filter(
                  (c) => c.status === opt.value
                ).length;
                if (count === 0) return null;
                return (
                  <span
                    key={opt.value}
                    className={styles.summaryChip}
                    data-tone={opt.tone}
                  >
                    {opt.value === "ok"
                      ? "✓ OK"
                      : opt.value === "short"
                      ? "⚠ Short"
                      : opt.value === "damaged"
                      ? "✗ Damaged"
                      : "✗ Missing"}
                    : {count}
                  </span>
                );
              })}
            </div>

            <p className={styles.dialogHint}>
              {allItemsOk
                ? "All items are OK — Passed becomes available once the remaining quantities are fully received."
                : hasMissingOrDamaged
                ? "A missing or damaged item allows Return to Supplier only."
                : "Mark each item to see which verdicts become available."}
            </p>
        </Card>

        {/* ── Section 2: Documentary Photos + Inspector & Verdict ──────
            One section, two equal-height cards. */}
        <div className={styles.reviewGrid}>

        {/* ── Section 4: Documentary Photos (optional) ───────────── */}
        <Card className={styles.card}>
          <SectionHeading
            icon={<ImagePlus className="h-5 w-5" />}
            title="Documentary Photos"
            subtitle={`Optional — up to ${MAX_PHOTOS} photos of the delivered items (damage, labels, serials). They are filed with this inspection and visible to Super Admin oversight.`}
          />
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            aria-label="Choose documentary photos"
            onChange={(e) => void onPickPhotos(e.target.files)}
          />
          <div className={styles.photoBody}>
            <div className={styles.photoGrid}>
              {photos.map((url) => (
                <figure key={url} style={{ position: "relative", margin: 0 }}>
                  <img
                    src={url}
                    alt="Documentary photo for this inspection"
                    width={96}
                    height={96}
                    loading="lazy"
                    decoding="async"
                    style={{ width: 96, height: 96, objectFit: "cover", borderRadius: "0.375rem", border: "1px solid var(--color-navy-200)" }}
                  />
                  <button
                    type="button"
                    onClick={() => void onRemovePhoto(url)}
                    aria-label="Remove photo"
                    title="Remove photo"
                    style={{
                      position: "absolute",
                      top: -8,
                      right: -8,
                      width: 22,
                      height: 22,
                      borderRadius: 9999,
                      border: "1px solid var(--color-navy-200)",
                      background: "#fff",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "#991b1b",
                    }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </figure>
              ))}
              {photos.length < MAX_PHOTOS && (
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  disabled={uploading}
                  className={styles.addPhotoTile}
                >
                  {uploading ? (
                    <Loader2 className="h-7 w-7 animate-spin" />
                  ) : (
                    <ImagePlus className="h-7 w-7" />
                  )}
                  {uploading ? "Uploading…" : "Add photo"}
                </button>
              )}
            </div>
            {photoError ? (
              <p role="alert" className={styles.photoError}>
                {photoError}
              </p>
            ) : (
              <p className={cn(styles.hint, styles.photoHint)}>
                JPG or PNG, 8 MB or smaller each. Photos upload immediately and are attached when you record the inspection.
              </p>
            )}
          </div>
        </Card>

        {/* ── Section 5: Inspector Info & Verdict ───────────────────── */}
        <Card className={styles.card} data-locked={!itemsVerified || undefined}>
          <SectionHeading
            icon={<ClipboardList className="h-5 w-5" />}
            title="Inspector Information & Verdict"
            subtitle="Provide your details and issue the final inspection verdict."
          />
          {!itemsVerified ? (
            <div className={styles.lockNotice} role="status">
              <span className={styles.lockIcon}>
                <LockKeyhole className="h-5 w-5" />
              </span>
              <div className={styles.lockText}>
                <p className={styles.lockTitle}>Item cross-verification required</p>
                <p className={styles.lockSub}>
                  Record the status of all {delivery.items.length} delivered item
                  {delivery.items.length !== 1 ? "s" : ""} before filling in the
                  inspector details and issuing a verdict.
                </p>
              </div>
              <Button
                type="button"
                className="h-6 shrink-0 rounded-[4px] border border-yellow-600 bg-yellow-500 px-2.5 text-[0.6875rem] font-semibold text-navy-900 hover:bg-yellow-600 hover:text-navy-900"
                onClick={() =>
                  document
                    .getElementById("item-verification")
                    ?.scrollIntoView({ behavior: "smooth", block: "start" })
                }
              >
                Verify items
              </Button>
            </div>
          ) : null}
          <div
            className={cn(styles.verdictGrid, !itemsVerified && styles.lockedBody)}
          >
            <div className={styles.field}>
              <Label htmlFor="inspector-name">
                Inspector Name <span className={styles.required}>*</span>
              </Label>
              <Input
                id="inspector-name"
                type="text"
                value={inspectorName}
                onChange={(e) => setInspectorName(e.target.value)}
                placeholder="Full name of the inspector"
                disabled={!itemsVerified}
                className={
                  !inspectorName && itemsVerified ? styles.inputError : undefined
                }
                aria-invalid={
                  itemsVerified ? !inspectorName || undefined : undefined
                }
              />
            </div>

            <div className={styles.field}>
              <Label htmlFor="inspection-date">
                Inspection Date <span className={styles.required}>*</span>
              </Label>
              <DatePicker
                id="inspection-date"
                value={inspectionDate ? new Date(inspectionDate) : undefined}
                onChange={(date) =>
                  setInspectionDate(date ? date.toISOString().slice(0, 10) : "")
                }
                placeholder="Pick a date"
                hasError={!inspectionDate && itemsVerified}
                disabled={!itemsVerified}
              />
            </div>

            <div className={styles.fieldFull}>
              <Label htmlFor="overall-remarks">Overall Remarks</Label>
              <textarea
                id="overall-remarks"
                value={overallRemarks}
                onChange={(e) => setOverallRemarks(e.target.value)}
                placeholder="Any additional observations from the inspection…"
                className={styles.textarea}
                rows={3}
                disabled={!itemsVerified}
              />
            </div>

            <div className={styles.fieldFull}>
              <Label>
                Inspection Verdict <span className={styles.required}>*</span>
              </Label>
              <div
                className={cn(
                  styles.verdictOptions,
                  itemsVerified && !verdict && styles.verdictError
                )}
                role="group"
                aria-label="Inspection verdict"
              >
                {(
                  [
                    {
                      value: "passed",
                      label: "Passed / Complete",
                      desc: "Every item is OK and the full PO quantity has been received.",
                      tone: "ok",
                      disabled: !canComplete,
                      disabledReason:
                        "Passed requires every item status to be OK and the remaining quantity to be fully received.",
                    },
                    {
                      value: "failed",
                      label: "Return to Supplier",
                      desc: "An item is missing or damaged — the delivery is sent back to the supplier.",
                      tone: "bad",
                      disabled: !canReturn,
                      disabledReason:
                        "Return to Supplier is only allowed when an item status is Missing or Damaged.",
                    },
                  ] as {
                    value: Verdict;
                    label: string;
                    desc: string;
                    tone: string;
                    disabled: boolean;
                    disabledReason?: string;
                  }[]
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={styles.verdictOption}
                    data-active={verdict === opt.value}
                    data-tone={opt.tone}
                    onClick={() => setVerdict(opt.value)}
                    aria-pressed={verdict === opt.value}
                    disabled={!itemsVerified || opt.disabled}
                    title={
                      !itemsVerified
                        ? "Complete item cross-verification first."
                        : opt.disabled
                        ? opt.disabledReason
                        : undefined
                    }
                  >
                    <span className={styles.verdictOptionLabel}>{opt.label}</span>
                    <span className={styles.verdictOptionDesc}>{opt.desc}</span>
                  </button>
                ))}
              </div>
              {!itemsVerified ? (
                <p className={styles.hint}>
                  <LockKeyhole className="inline h-4 w-4 mr-1" />
                  The verdict unlocks once every item has a cross-verification
                  status.
                </p>
              ) : !canComplete || !canReturn ? (
                <p className={styles.hint}>
                  <AlertCircle className="inline h-4 w-4 mr-1" />
                  {!canComplete && !canReturn
                    ? "Passed needs every item OK with full quantities; Return to Supplier needs a missing or damaged item."
                    : !canComplete
                    ? "Passed unlocks when every item is OK and the entered quantity covers the Remaining for every item (entries can't exceed Remaining)."
                    : "Return to Supplier unlocks when at least one item is marked Missing or Damaged."}
                </p>
              ) : null}
            </div>
          </div>
        </Card>
        </div>

        {/* ── Submit row ────────────────────────────────────────────── */}
        {/* Incomplete-form guidance fires as top-center sonner toasts via
            handleSubmit. A valid submit navigates instantly; the write runs
            in the background and only a toast reports a failure. */}
        <div className={styles.submitRow}>
          <div className={styles.submitActions}>
            <Button
              type="submit"
              className="h-6 gap-1 rounded-[4px] border border-yellow-600 bg-yellow-500 px-2.5 text-[0.6875rem] font-semibold text-navy-900 hover:bg-yellow-600 hover:text-navy-900"
              disabled={verdict === "" || saving}
              title={
                verdict === ""
                  ? "Select an inspection verdict first."
                  : undefined
              }
            >
              {saving
                ? "Saving…"
                : isEditable
                  ? 'Update Inspection'
                  : 'Record Inspection'}
            </Button>
          </div>
        </div>
      </form>

      {airPrompt ? (
        <IarDialog
          deliveryId={delivery.id}
          deliveryRef={deliveryRef}
          hasSavedInspection
          mine
          open
          defaults={{
            entity: "PROVINCE OF DAVAO ORIENTAL",
            ...(inspectionDate
              ? {
                  iarDate: new Date(`${inspectionDate}T00:00:00`),
                  invoiceDate: new Date(`${inspectionDate}T00:00:00`),
                }
              : {}),
          }}
          onOpenChange={(next) => {
            if (next) return;
            setAirPrompt(false);
            router.push(listHref);
          }}
        />
      ) : null}
    </section>
  );
}
