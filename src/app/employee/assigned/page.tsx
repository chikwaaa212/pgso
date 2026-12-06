"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ClipboardList,
  Package,
  Search,
  X,
} from "lucide-react";
import { getMyAssets, getMyAssetRequests } from "../actions";
import { assetSituation } from "@/lib/asset-situation";
import { requestTypeLabel } from "@/app/personnel/requests/request-types";
import { RequestQrButton } from "@/components/personnel/RequestQrButton";
import { RequestIssuanceButton } from "@/app/personnel/requests/request-issuance-button";
import { useCachedAction } from "@/hooks/use-cached-action";
import { buildQueryKey } from "@/lib/query-keys";
import { UnitQrButton } from "./unit-qr-button";
import AssignedLoading from "./loading";
import shell from "../page-shell.module.css";
import styles from "./page.module.css";

type Tab = "assigned" | "transferred";

function label(value: string | null) {
  if (!value) return "-";
  return value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");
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

/** "Direct assignment - ICS ICS-2026-001"; doc ref omitted when absent. */
function receivedLabel(a: {
  source: string;
  doc_type: string | null;
  doc_no: string | null;
}) {
  const docRef = [a.doc_type, a.doc_no].filter(Boolean).join(" ");
  if (a.source === "direct") return docRef ? `Direct assignment - ${docRef}` : "Direct assignment";
  if (a.source === "request") return docRef ? `Via request - ${docRef}` : "Via request";
  return "On record";
}

function requestTone(status: string | null) {
  if (status === "rejected") return "bad";
  if (status === "pending") return "warn";
  if (status === "approved" || status === "completed") return "ok";
  return "info";
}

export default function EmployeeAssignedPage() {
  // Cached snapshot (assigned items + requests): back-navigation paints
  // instantly from memory / sessionStorage and only revalidates silently
  // when stale (30s, matching the personnel lists).
  const { data: snapshot, loading } = useCachedAction(
    buildQueryKey({ module: "employee", resource: "assets" }),
    () =>
      Promise.all([getMyAssets({ includeQr: false }), getMyAssetRequests()]).then(
        ([assets, requests]) => ({ assets, requests })
      ),
    { staleTime: 30_000 }
  );
  const assets = useMemo(() => snapshot?.assets ?? [], [snapshot]);
  const requests = useMemo(() => snapshot?.requests ?? [], [snapshot]);

  // Transfers addressed to this employee's name — the same scoped reader the
  // page always used; the panel is now a tab over the single list instead of
  // a separate section.
  const transferred = useMemo(
    () => requests.filter((r) => r.direction === "incoming"),
    [requests]
  );

  const [tab, setTab] = useState<Tab>("assigned");
  const [query, setQuery] = useState("");

  const visibleAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return assets;
    return assets.filter((a) =>
      [a.article, a.description, a.property_number, a.account_code, a.doc_no, a.qr_code, a.location, a.situation?.label]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q))
    );
  }, [assets, query]);

  const visibleTransfers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return transferred;
    return transferred.filter((r) =>
      [r.asset_label, r.description, r.employee_name, r.request_type, r.status, r.account_code]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q))
    );
  }, [transferred, query]);

  if (loading) {
    return <AssignedLoading />;
  }

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: "assigned", label: "Assigned to me", count: assets.length },
    { key: "transferred", label: "Transferred to me", count: transferred.length },
  ];
  const activeCount =
    tab === "assigned" ? visibleAssets.length : visibleTransfers.length;

  return (
    <section className={shell.page}>
      <header className={shell.pageHead}>
        <div className={shell.headText}>
          <h1 className={shell.title}>Assigned</h1>
        </div>
      </header>

      <section className={shell.panel}>
        <header className={shell.panelHead}>
          <div className={shell.panelHeadText}>
            <h2 className={shell.panelTitle}>
              <Package size={15} aria-hidden="true" />
              Assigned &amp; transferred to me
            </h2>
            <p className={shell.panelSub}>
              Property issued under your name, plus transfers others addressed
              to you.
            </p>
          </div>
          <div className={shell.panelActions}>
            <span className={shell.countBadge}>{activeCount}</span>
          </div>
        </header>

        <div className={shell.toolbar}>
          <label className={shell.search}>
            <Search className={shell.searchIcon} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search item, property no., account code..."
              className={shell.searchInput}
              aria-label="Search my assigned items"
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
          <div className={shell.filters} role="group" aria-label="Filter by list">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                className={shell.filterChip}
                data-active={tab === t.key}
                onClick={() => setTab(t.key)}
                aria-pressed={tab === t.key}
              >
                {t.label}
                <span className={shell.filterCount}>{t.count}</span>
              </button>
            ))}
          </div>
        </div>

        {tab === "assigned" ? (
          visibleAssets.length === 0 ? (
            <div className={shell.empty}>
              <span className={shell.emptyIcon}>
                <Package size={18} aria-hidden="true" />
              </span>
              <p className={shell.emptyTitle}>
                {assets.length === 0 ? "No assets yet" : "No matching assets"}
              </p>
              <p className={shell.emptyText}>
                {assets.length === 0
                  ? "Issued property and consumables appear here once PGSO personnel record them under your name."
                  : "Try a different search term or switch the filter back to all items."}
              </p>
              {assets.length === 0 ? (
                <Link href="/employee/requests" className={shell.emptyAction}>
                  <ClipboardList size={13} aria-hidden="true" />
                  File a request
                </Link>
              ) : (
                <button
                  type="button"
                  className={shell.emptyAction}
                  onClick={() => setQuery("")}
                >
                  Reset search
                </button>
              )}
            </div>
          ) : (
            <div className={shell.tableWrap}>
              <table className={shell.table}>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Type</th>
                    <th>Account code</th>
                    <th>Qty</th>
                    <th>Status</th>
                    <th>Received</th>
                    <th>Tag</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleAssets.map((a) => {
                    // `situation` is computed server-side (registry status +
                    // open repairs + pending requests). Fall back to the local
                    // resolver so a payload cached before that field existed
                    // still reads "Assigned"/"Consumable" instead of a bare "-".
                    const situation =
                      a.situation ??
                      assetSituation(
                        { kind: a.kind, status: a.status },
                        { transferredToMe: a.transferredToMe ?? false }
                      );
                    return (
                    <tr key={a.id}>
                      <td className={shell.colWide}>
                        <span className={styles.itemMain}>
                          {a.article ?? "Untitled asset"}
                        </span>
                      </td>
                      <td>{a.kind === "stock" ? "Stock" : "Asset"}</td>
                      <td className={shell.monoCell}>{a.account_code ?? "-"}</td>
                      <td className={styles.qtyCell}>
                        {a.quantity != null
                          ? a.unit
                            ? `${a.quantity} ${a.unit}`
                            : String(a.quantity)
                          : "1"}
                      </td>
                      <td>
                        <span
                          className={shell.pill}
                          data-tone={situation.tone}
                          title={
                            [
                              a.status ? `Registry status: ${label(a.status)}` : null,
                              a.condition ? `Condition: ${label(a.condition)}` : null,
                              a.transferredToMe
                                ? "Received through a transfer"
                                : null,
                            ]
                              .filter(Boolean)
                              .join(" · ") || undefined
                          }
                        >
                          {situation.label}
                        </span>
                      </td>
                      <td>
                        <div className={styles.receivedCell}>
                          {a.issuance_id && a.doc_type ? (
                            <RequestIssuanceButton
                              issuance={{
                                id: a.issuance_id,
                                doc_type: a.doc_type,
                                doc_no: a.doc_no,
                                ris_no: a.ris_no ?? null,
                              }}
                              pdfHref={`/api/employee/issuances/${a.issuance_id}/pdf`}
                            />
                          ) : (
                            <span>{receivedLabel(a)}</span>
                          )}
                        </div>
                      </td>
                      <td>
                        {a.units && a.units.length > 0 ? (
                          <div className={styles.tagCell}>
                            {a.units.map((unit) => (
                              <UnitQrButton
                                key={unit.id}
                                unit={unit}
                                parent={{
                                  article: a.article,
                                  description: a.description,
                                  account_code: a.account_code,
                                  property_number: a.property_number,
                                  location: a.location,
                                  unit: a.unit,
                                }}
                              />
                            ))}
                          </div>
                        ) : (
                          "-"
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : visibleTransfers.length === 0 ? (
          <div className={shell.empty}>
            <span className={shell.emptyIcon}>
              <ClipboardList size={18} aria-hidden="true" />
            </span>
            <p className={shell.emptyTitle}>
              {transferred.length === 0
                ? "No transfers to you yet"
                : "No matching transfers"}
            </p>
            <p className={shell.emptyText}>
              {transferred.length === 0
                ? "Transfers others address to your name appear here."
                : "Try a different search term."}
            </p>
            {transferred.length > 0 && (
              <button
                type="button"
                className={shell.emptyAction}
                onClick={() => setQuery("")}
              >
                Reset search
              </button>
            )}
          </div>
        ) : (
          <div className={shell.tableWrap}>
            <table className={shell.table}>
              <thead>
                <tr>
                  <th>Type</th>
                  <th>From</th>
                  <th>Item</th>
                  <th>Status</th>
                  <th>Filed</th>
                  <th>Resolved</th>
                  <th>Documents</th>
                  <th>QR</th>
                </tr>
              </thead>
              <tbody>
                {visibleTransfers.map((r) => (
                  <tr key={r.id}>
                    <td>{requestTypeLabel(r.request_type)}</td>
                    <td>{r.employee_name}</td>
                    <td className={shell.colWide}>{r.asset_label ?? "-"}</td>
                    <td>
                      <span className={shell.pill} data-tone={requestTone(r.status)}>
                        {label(r.status)}
                      </span>
                    </td>
                    <td className={shell.mutedCell}>{fmtDate(r.date_requested)}</td>
                    <td className={shell.mutedCell}>{fmtDate(r.date_resolved)}</td>
                    <td>
                      {r.issuance ? (
                        <RequestIssuanceButton
                          issuance={r.issuance}
                          pdfHref={`/api/employee/issuances/${r.issuance.id}/pdf`}
                        />
                      ) : (
                        "-"
                      )}
                    </td>
                    <td>
                      <RequestQrButton requestId={r.id} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
