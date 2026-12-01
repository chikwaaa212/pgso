"use client";

import { useCallback, useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardList,
  Plus,
  Search,
  X,
  XCircle,
} from "lucide-react";
import { requestTypeLabel } from "@/app/personnel/requests/request-types";
import { parseTransferDestination } from "@/lib/transfer-target";
import type { RequestRow } from "@/app/personnel/requests/actions";
import { getMyRequests, getMyRequestOptions } from "../actions";
import { NewRequestDialog } from "./request-form";
import { RequestQrButton } from "@/components/personnel/RequestQrButton";
import { RequestIssuanceButton } from "@/app/personnel/requests/request-issuance-button";
import { useCachedAction } from "@/hooks/use-cached-action";
import { buildQueryKey } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import RequestsLoading from "./loading";
import shell from "../page-shell.module.css";

type Tone = "ok" | "warn" | "bad" | "info" | "neutral";

/** Same yellow 24px action button used on the Super Admin / personnel Issues page. */
const ACTION_BTN = cn(
  "inline-flex h-6 items-center justify-center gap-1.5 rounded-[4px] border border-yellow-500 bg-yellow-500 px-3 text-xs font-semibold",
  "text-navy-900 opacity-[0.85] transition-colors hover:bg-yellow-400 hover:text-navy-900 hover:opacity-100 disabled:opacity-40"
);

const STATUS_CHIPS = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "completed", label: "Completed" },
  { key: "rejected", label: "Rejected" },
] as const;

function tone(status: string | null): Tone {
  if (status === "approved" || status === "completed") return "ok";
  if (status === "rejected") return "bad";
  if (status === "pending") return "warn";
  return "neutral";
}

function statusLabel(status: string | null) {
  if (!status) return "-";
  return status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " ");
}

function fmtDate(value: string | null) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

/**
 * A transfer issues its PAR/ICS to the *recipient*, not to the employee who
 * filed the transfer. The filer therefore gets a completion note instead of a
 * document button they are not allowed to open.
 */
function transferCompletionNote(request: RequestRow) {
  if (request.request_type !== "transfer") return null;
  if (request.status !== "approved" && request.status !== "completed") return null;
  const target = parseTransferDestination(request.description).name;
  return target ? `Transferred to ${target}` : "Transfer complete";
}

/**
 * Item column — the leading catalog / QR code only. Labels read
 * "AST-… — item name", so the name is dropped here and the requestor sees
 * the same identifier the personnel queue keys on. Multi-item requests keep
 * their "N items — …" summary.
 */
function itemCode(request: RequestRow) {
  const label = request.asset_label?.trim();
  if (!label) return "-";
  return label.split(" — ")[0] || "-";
}

export default function EmployeeRequestsPage() {
  // Cached snapshot (my requests + form options): back-navigation paints
  // instantly from memory / sessionStorage and only revalidates silently
  // when stale (30s, matching the personnel lists) - same SWR pattern as
  // the personnel dashboard / deliveries pages. A DB outage never crashes
  // the page: stale data stays visible and only cold starts surface the
  // error with a Retry.
  const { data: snapshot, loading, error, refresh, mutate } = useCachedAction(
    buildQueryKey({ module: 'employee', resource: 'requests' }),
    () =>
      Promise.all([getMyRequests(), getMyRequestOptions()]).then(
        ([requests, options]) => ({ requests, options })
      ),
    { staleTime: 30_000 }
  );

  // Optimistic filing: the new request paints instantly (temp row on top);
  // success reconciles via silent refresh, failure rolls the temp row back.
  // Same pattern as personnel asset create - never throws, never fetches.
  const handleOptimisticFile = useCallback((temp: RequestRow) => {
    mutate((prev) => (prev ? { ...prev, requests: [temp, ...prev.requests] } : prev));
  }, [mutate]);
  const handleOptimisticRollback = useCallback((tempId: string) => {
    mutate((prev) =>
      prev ? { ...prev, requests: prev.requests.filter((r) => r.id !== tempId) } : prev
    );
  }, [mutate]);

  const requests = useMemo(() => snapshot?.requests ?? [], [snapshot]);
  const options = useMemo(
    () => snapshot?.options ?? { assets: [], personnel: [], employees: [] },
    [snapshot]
  );

  const counts = useMemo(() => {
    const base = { pending: 0, approved: 0, completed: 0, rejected: 0 };
    for (const request of requests) {
      if (request.status && request.status in base) {
        base[request.status as keyof typeof base] += 1;
      }
    }
    return base;
  }, [requests]);

  const [status, setStatus] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);

  const visibleRequests = useMemo(() => {
    const q = query.trim().toLowerCase();
    return requests.filter((request) => {
      if (status !== "all" && (request.status ?? "pending") !== status) return false;
      if (!q) return true;
      return [
        requestTypeLabel(request.request_type),
        request.recipient_name,
        request.asset_label,
        request.description,
        request.account_code,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q));
    });
  }, [requests, status, query]);

  if (loading) {
    return <RequestsLoading />;
  }

  if (!snapshot) {
    return (
      <section className={shell.page}>
        <header className={shell.pageHead}>
          <div className={shell.headText}>
            <h1 className={shell.title}>My Requests</h1>
            <p className={shell.subtitle}>
              {error || "Could not load your requests."}
            </p>
          </div>
        </header>
        <section className={shell.panel}>
          <div className={shell.empty}>
            <span className={shell.emptyIcon}>
              <XCircle size={18} aria-hidden="true" />
            </span>
            <p className={shell.emptyTitle}>Requests could not be reached</p>
            <p className={shell.emptyText}>
              The database may be temporarily unavailable. Your previously loaded
              requests reappear automatically - or try again now.
            </p>
            <button type="button" onClick={refresh} className={shell.emptyAction}>
              Retry
            </button>
          </div>
        </section>
      </section>
    );
  }

  return (
    <section className={shell.page}>
      <header className={shell.pageHead}>
        <div className={shell.headText}>
          <h1 className={shell.title}>My Requests</h1>
        </div>
        <div className={shell.headActions}>
          <button
            type="button"
            onClick={() => setDialogOpen(true)}
            className={ACTION_BTN}
          >
            <Plus size={14} aria-hidden="true" />
            New request
          </button>
        </div>
      </header>

      {/* ---------------- History ---------------- */}
      <section className={shell.panel}>
        <header className={shell.panelHead}>
          <div className={shell.panelHeadText}>
            <h2 className={shell.panelTitle}>
              <ClipboardList size={15} aria-hidden="true" />
              Request history
            </h2>
            <p className={shell.panelSub}>
              Newest first, with live status and a QR record for every request.
            </p>
          </div>
          <div className={shell.panelActions}>
            <span className={shell.countBadge}>{visibleRequests.length}</span>
          </div>
        </header>

        <div className={shell.toolbar}>
          <label className={shell.search}>
            <Search className={shell.searchIcon} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search type, item, recipient..."
              className={shell.searchInput}
              aria-label="Search my requests"
            />
            {query && (
              <button
                type="button"
                className={shell.searchClear}
                onClick={() => setQuery("")}
                aria-label="Clear search"
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </label>
          <div className={shell.filters} role="group" aria-label="Filter by status">
            {STATUS_CHIPS.map((chip) => {
              const count =
                chip.key === "all"
                  ? requests.length
                  : counts[chip.key as keyof typeof counts] ?? 0;
              return (
                <button
                  key={chip.key}
                  type="button"
                  className={shell.filterChip}
                  data-active={status === chip.key}
                  onClick={() => setStatus(chip.key)}
                  aria-pressed={status === chip.key}
                >
                  {chip.label}
                  <span className={shell.filterCount}>{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        {visibleRequests.length === 0 ? (
          <div className={shell.empty}>
            <span className={shell.emptyIcon}>
              <ClipboardList size={18} aria-hidden="true" />
            </span>
            <p className={shell.emptyTitle}>
              {requests.length === 0 ? "No requests yet" : "No matching requests"}
            </p>
            <p className={shell.emptyText}>
              {requests.length === 0
                ? "Use the New request button - transfers, repairs and new assignments all show up here."
                : "Try a different search term or switch the status filter back to all."}
            </p>
            {requests.length > 0 && (
              <button
                type="button"
                className={shell.emptyAction}
                onClick={() => {
                  setQuery("");
                  setStatus("all");
                }}
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div className={shell.tableWrap}>
            <table className={shell.table}>
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Sent to</th>
                  <th>Item</th>
                  <th>Status</th>
                  <th>Filed</th>
                  <th>Resolved</th>
                  <th>Documents</th>
                  <th>QR</th>
                </tr>
              </thead>
              <tbody>
                {visibleRequests.map((r) => {
                  const completionNote = transferCompletionNote(r);
                  return (
                    <tr key={r.id}>
                      <td>{requestTypeLabel(r.request_type)}</td>
                      <td>{r.recipient_name ?? "-"}</td>
                      <td className={shell.colWide}>{itemCode(r)}</td>
                      <td>
                        <span className={shell.pill} data-tone={tone(r.status)}>
                          {statusLabel(r.status)}
                        </span>
                      </td>
                      <td className={shell.mutedCell}>{fmtDate(r.date_requested)}</td>
                      <td className={shell.mutedCell}>{fmtDate(r.date_resolved)}</td>
                      <td className={shell.mutedCell}>
                        {r.issuance &&
                        !(
                          r.request_type === "transfer" &&
                          r.issuance.employee_id !== r.employee_id
                        ) ? (
                          <RequestIssuanceButton
                            issuance={r.issuance}
                            pdfHref={`/api/employee/issuances/${r.issuance.id}/pdf`}
                          />
                        ) : completionNote ? (
                          <span
                            className={shell.pill}
                            data-tone="ok"
                            title={`${completionNote} — the accountability document is held by the transfer recipient.`}
                          >
                            <CheckCircle2 size={11} aria-hidden="true" />
                            {completionNote}
                          </span>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td>
                        <RequestQrButton requestId={r.id} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <NewRequestDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        assets={options.assets}
        personnel={options.personnel}
        employees={options.employees ?? []}
        onFiled={refresh}
        onOptimisticFile={handleOptimisticFile}
        onOptimisticRollback={handleOptimisticRollback}
      />
    </section>
  );
}
