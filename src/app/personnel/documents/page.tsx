"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Eye,
  Info,
  PackageSearch,
  Search,
  TriangleAlert,
} from "lucide-react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { PAGE_SIZE, CACHE_TTL } from "@/lib/constants";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/personnel/PageHeader";
import { Input } from "@/components/ui/input";
import {
  getDocumentsCounts,
  getDocumentsTabPage,
  getViewedDocKeys,
  markDocumentViewed,
  type DocumentsTab,
  type IarReportRow,
} from "./actions";
import {
  getDeliveryForInspection,
  getIarRecords,
  type DeliveryForInspection,
  type IarRecordRow,
} from "../inspections/actions";
import {
  getIssuance,
  getIssuanceRis,
  type IssuanceRecordRow,
  type IssuanceDetail,
} from "../issuances/actions";
import { IarReportSheet } from "./iar-report";
import { IssuancePreview } from "@/components/personnel/IssuancePreview";
import { ReceiptOverlay } from "./receipt-overlay";
import receipt from "../inspections/components/receipt.module.css";
import { TablePager } from "@/components/personnel/TablePager";
import { ReceiptLoading } from "@/components/personnel/ReceiptLoading";
import { EmptySearchState } from "@/components/personnel/EmptySearchState";
import { useCachedAction } from "@/hooks/use-cached-action";
import { buildQueryKey, resourcePrefix } from "@/lib/query-keys";
import { CLIENT_CACHE_KEYS, bustClientCache } from "@/lib/client-cache";
import { portalFromPathname } from "@/lib/portal-path";
import { useReceipt } from "@/hooks/use-receipt";
import { notifyDocumentViewed } from "@/hooks/use-unread-documents";
import { issuanceDocLabel, issuanceDocSlug } from "@/lib/issuance-rules";
import DocumentsLoading from "./loading";
import { DocumentsTableSkeleton } from "@/components/personnel/DocumentsTableSkeleton";
import stockStyles from "../stocks/page.module.css";
import docs from "./page.module.css";

/** Only generated accountability documents live here — no delivery, stock,
 *  asset, or repair receipts and no blank templates. */
const TABS = [
  { value: "iar", label: "IAR" },
  { value: "par", label: "PAR" },
  { value: "ics", label: "ICS" },
  { value: "ris", label: "RIS" },
] as const;

type Tab = (typeof TABS)[number]["value"];

const EMPTY_COPY: Record<Tab, string> = {
  iar: "IAR reports appear here once an inspection report is generated or attached.",
  par: "PAR records appear here once items valued over ₱50,000 are issued.",
  ics: "ICS records appear here once items valued at ₱50,000 or less are issued.",
  ris: "RIS records appear here once stock items are issued.",
};

const TAB_HELP: Record<Tab, string> = {
  iar: "The Inspection and Acceptance Report generated from an inspected delivery.",
  par: "Property Acknowledgment Receipt — asset issuances above ₱50,000.",
  ics: "Inventory Custodian Slip — asset issuances at or below ₱50,000.",
  ris: "Requisition and Issue Slip — stock-only issuances.",
};

const SEARCH_PLACEHOLDER: Record<Tab, string> = {
  iar: "Search IAR no., delivery ref, supplier, inspector…",
  par: "Search PAR no., employee, item…",
  ics: "Search ICS no., employee, item…",
  ris: "Search RIS no., employee, item…",
};

/**
 * Whole tab window is loaded once; search and paging stay local so typing
 * filters results on the same keystroke — no fetch, no debounce, never a
 * stale page from a superseded request.
 */
const FETCH_LIMIT = 100;

function isTab(v: string | null): v is Tab {
  return TABS.some((t) => t.value === v);
}

function fmt(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

function label(value: string | null | undefined) {
  if (!value) return "—";
  return value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");
}

function inspectionTone(result: string | null) {
  const outcome = (result ?? "").toLowerCase();
  if (outcome === "passed") return "ok";
  if (outcome === "failed") return "bad";
  if (outcome === "partial") return "warn";
  if (!outcome) return "neutral";
  return "info";
}

function fmtCost(value: number | null | undefined) {
  if (value === null || value === undefined) return "—";
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
  }).format(value);
}

/** Local, case-insensitive match over any number of display fields. */
function filterBy<T>(
  rows: T[],
  query: string,
  pick: (row: T) => Array<string | number | null | undefined>
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) =>
    pick(row).some(
      (value) => value != null && String(value).toLowerCase().includes(needle)
    )
  );
}

/** Whole-row opener: one click (or Enter / Space) opens the document. */
function rowOpenProps(onOpen: () => void) {
  return {
    className: docs.clickableRow,
    tabIndex: 0,
    title: "Open this document",
    onClick: onOpen,
    onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen();
      }
    },
  } as const;
}

export default function PersonnelDocumentsPage() {
  return (
    <Suspense fallback={<DocumentsLoading />}>
      <PersonnelDocumentsContent />
    </Suspense>
  );
}

function PersonnelDocumentsContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  // Shared with /super-admin/documents (re-exported): keep links in-portal.
  const portal = portalFromPathname(pathname);
  const issuanceHref = `/${portal}/issuances`;
  const initialTab = isTab(searchParams.get("tab"))
    ? (searchParams.get("tab") as Tab)
    : "iar";
  const initialPage = Math.max(1, Number(searchParams.get("page")) || 1);
  const initialQ = searchParams.get("q") ?? "";

  const [tab, setTab] = useState<Tab>(initialTab);
  const [query, setQuery] = useState(initialQ);
  // Only the URL write is debounced — the table reads `query` directly so
  // typing filters results on the same keystroke, with no fetch involved.
  const debouncedQuery = useDebouncedValue(query, 300);
  const pageSize = PAGE_SIZE;
  const [page, setPage] = useState(initialPage);
  // "Unviewed" narrows every tab to documents that have not been opened yet.
  const [viewedFilter, setViewedFilter] = useState<"all" | "unviewed">("all");

  const setUrl = useCallback(
    (next: Record<string, string | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      for (const [k, v] of Object.entries(next)) {
        if (v === null || v === "") params.delete(k);
        else params.set(k, v);
      }
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [searchParams, router, pathname]
  );

  // URL persistence: page/search/tab survive reload + back-navigation.
  useEffect(() => {
    setUrl({
      tab: tab === "iar" ? null : tab,
      page: page === 1 ? null : String(page),
      q: debouncedQuery || null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, page, debouncedQuery]);

  // One read per tab — the DB window is loaded once (no q). Search and
  // paging then run in memory so results are instant.
  const {
    data: tabPayload,
    loading,
    error,
  } = useCachedAction(
    buildQueryKey({
      module: "personnel",
      resource: "documents",
      page: 1,
      pageSize: FETCH_LIMIT,
      filters: { tab },
    }),
    () =>
      getDocumentsTabPage(tab as DocumentsTab, {
        page: 1,
        pageSize: FETCH_LIMIT,
      }).then((res) => ({ ...res, _tab: tab })),
    { staleTime: CACHE_TTL.listsMs }
  );
  // The hook keeps the previous key's payload while the new key loads. Only
  // trust rows stamped for the CURRENT tab.
  const tabData =
    tabPayload && tabPayload._tab === tab ? tabPayload : undefined;
  // Cheap per-tab totals for the tab count pills (no row payloads).
  const { data: countsData } = useCachedAction(
    buildQueryKey({ module: "personnel", resource: "documents-counts" }),
    getDocumentsCounts,
    { staleTime: 60_000 }
  );

  const windowRows = useMemo(() => tabData?.rows ?? [], [tabData]);

  const iars = useMemo(
    () =>
      tab === "iar"
        ? filterBy(windowRows as IarReportRow[], query, (r) => [
            r.iar_no,
            r.kind,
            r.delivery_ref,
            r.supplier,
            r.po_reference,
            r.inspector_name,
            r.inspection_result,
            r.inspection_date,
          ])
        : [],
    [tab, windowRows, query]
  );
  const issuances = useMemo(
    () =>
      tab !== "iar"
        ? filterBy(windowRows as IssuanceRecordRow[], query, (r) => [
            r.doc_no,
            r.employee_name,
            r.item_label,
            r.doc_date,
          ])
        : [],
    [tab, windowRows, query]
  );

  const { data: viewedKeysData } = useCachedAction(
    buildQueryKey({ module: "personnel", resource: "documents-viewed" }),
    getViewedDocKeys,
    { staleTime: 30_000 }
  );
  const [viewedKeys, setViewedKeys] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (viewedKeysData) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional post-hydration sync of cached state
      setViewedKeys(new Set(viewedKeysData));
    }
  }, [viewedKeysData]);

  const iarR = useReceipt<{
    delivery: DeliveryForInspection;
    records: IarRecordRow[];
  }>();
  const issuanceR = useReceipt<IssuanceDetail | null>();
  const {
    selectedId: selectedIarId,
    doc: iarDoc,
    docLoading: iarDocLoading,
  } = iarR;
  const {
    selectedId: selectedIssuanceId,
    doc: issuanceDoc,
    docLoading: issuanceDocLoading,
  } = issuanceR;

  const docKey = (type: string, id: string) => `${type}:${id}`;
  const isViewed = (type: string, id: string) => viewedKeys.has(docKey(type, id));

  function markViewed(type: string, id: string) {
    const key = docKey(type, id);
    if (viewedKeys.has(key)) return;
    setViewedKeys((prev) => new Set(prev).add(key));
    // Drop the badge immediately in the sidebar / mobile sheet.
    notifyDocumentViewed();
    // Viewing changes the dashboard "Open Documents" count — drop its
    // snapshot so its next visit refetches instead of serving stale counts.
    bustClientCache([
      CLIENT_CACHE_KEYS.dashboard,
      resourcePrefix("personnel", "dashboard"),
    ]);
    void markDocumentViewed(type, id).catch(() => {});
  }

  function resetPage() {
    setPage(1);
  }

  const counts: Record<Tab, number> = {
    iar: countsData?.iar ?? 0,
    par: countsData?.par ?? 0,
    ics: countsData?.ics ?? 0,
    ris: countsData?.ris ?? 0,
  };
  const rowId = (row: unknown): string => (row as { id: string }).id;

  // "Unviewed" narrows the already-searched in-memory rows — no fetch, no
  // stale page: the same visible list is refiltered on the next render.
  const byViewed = <T,>(rows: T[]): T[] =>
    viewedFilter === "all"
      ? rows
      : rows.filter((row) => !isViewed(tab, rowId(row)));

  const iarRows = byViewed(iars);
  const issuanceRows = byViewed(issuances);

  // The filtered window drives the visible page. No server paging here —
  // one request per tab, everything else is instant and local.
  const activeTotal = tab === "iar" ? iarRows.length : issuanceRows.length;
  const pageCount = Math.max(1, Math.ceil(activeTotal / pageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const start = (safePage - 1) * pageSize;
  const end = start + pageSize;

  const iarVisible = iarRows.slice(start, end);
  const issuanceVisible = issuanceRows.slice(start, end);

  const hasQuery = query.trim() !== "";
  const hasFilters = hasQuery || viewedFilter !== "all";
  const tabLabel = TABS.find((t) => t.value === tab)?.label ?? "Document";

  const unviewedInWindow = tabData
    ? windowRows.filter((row) => !isViewed(tab, rowId(row))).length
    : 0;

  function clearFilters() {
    setQuery("");
    setViewedFilter("all");
    setPage(1);
  }

  function switchTab(t: Tab) {
    setTab(t);
    setQuery("");
    setViewedFilter("all");
    resetPage();
    iarR.close();
    issuanceR.close();
  }

  function openIarReport(row: IarReportRow) {
    markViewed("iar", row.id);
    iarR.open(row.id, `iar:${row.id}`, () =>
      Promise.all([
        getDeliveryForInspection(row.delivery_id),
        getIarRecords(row.delivery_id),
      ]).then(([delivery, records]) => ({ delivery, records }))
    );
  }

  function openIssuance(row: IssuanceRecordRow) {
    markViewed(tab, row.id);
    const read =
      row.view_doc === "ris"
        ? () => getIssuanceRis(row.id)
        : () => getIssuance(row.id);
    issuanceR.open(row.id, `issuance:${row.id}`, read);
  }

  const selectedIarRecord =
    iarDoc?.records.find((r) => r.id === selectedIarId) ??
    iarDoc?.records[0] ??
    null;

  // Cold start only: background refetches keep the loaded rows on screen
  // instead of flashing the skeleton (search is always instant and local).
  const coldLoading = loading && windowRows.length === 0;

  return (
    <section className={docs.section}>
      <PageHeader title="Documents" />

      <div className={docs.tipStrip}>
        <span className={docs.tipIcon}>
          <Info size={15} aria-hidden="true" />
        </span>
        <p className={docs.tipText}>
          <strong>Generated automatically.</strong> IAR reports come from
          inspected deliveries; PAR, ICS, and RIS come from issued items.
          Nothing here needs to be uploaded by hand, and blank templates are not
          listed.
        </p>
      </div>

      <div className={docs.tabsRow}>
        <div className={docs.tabs} role="tablist" aria-label="Document types">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              className={docs.tab}
              data-active={tab === t.value}
              onClick={() => switchTab(t.value)}
            >
              <span className={docs.tabLabel}>{t.label}</span>
              <span
                className={docs.tabCount}
                data-active={tab === t.value ? "true" : undefined}
                aria-hidden="true"
              >
                {counts[t.value]}
              </span>
            </button>
          ))}
        </div>
        <p className={docs.tabHelp}>
          <strong>{tabLabel}</strong> — {TAB_HELP[tab]}
        </p>
      </div>

      <Card className={stockStyles.panel}>
        <div className={stockStyles.toolbar}>
          <p
            className={stockStyles.toolbarInfo}
            aria-live="polite"
            aria-busy={coldLoading || undefined}
          >
            {coldLoading ? (
              <span
                role="status"
                aria-label="Loading documents"
                className="block h-3.5 w-44 animate-pulse rounded bg-navy-100"
              />
            ) : hasFilters ? (
              <>
                Showing <strong>{activeTotal}</strong> of {windowRows.length}{" "}
                {tabLabel} document
                {windowRows.length !== 1 ? "s" : ""}
                {viewedFilter === "unviewed" ? " · unviewed only" : ""}
              </>
            ) : (
              <>
                <strong>{activeTotal}</strong> {tabLabel} document
                {activeTotal !== 1 ? "s" : ""}
              </>
            )}
            {!coldLoading && tabData && counts[tab] > windowRows.length
              ? ` · first ${windowRows.length} loaded`
              : ""}
          </p>

          <div className={stockStyles.filters}>
            <div className={docs.searchWrap}>
              <Search size={14} aria-hidden="true" className={docs.searchIcon} />
              <Input
                type="search"
                value={query}
                onChange={(e) => {
                  // Local filter only — the tab window is already loaded, so
                  // results update on the same keystroke with no fetch.
                  setQuery(e.target.value);
                  resetPage();
                }}
                placeholder={SEARCH_PLACEHOLDER[tab]}
                className={docs.search}
                aria-label={`Search ${tabLabel} documents`}
              />
            </div>
            <div
              className={docs.viewToggle}
              role="group"
              aria-label="Filter documents by viewed state"
            >
              <button
                type="button"
                className={docs.viewToggleButton}
                data-active={viewedFilter === "all"}
                aria-pressed={viewedFilter === "all"}
                onClick={() => {
                  setViewedFilter("all");
                  resetPage();
                }}
              >
                All
              </button>
              <button
                type="button"
                className={docs.viewToggleButton}
                data-active={viewedFilter === "unviewed"}
                aria-pressed={viewedFilter === "unviewed"}
                onClick={() => {
                  setViewedFilter("unviewed");
                  resetPage();
                }}
              >
                Unviewed
                {unviewedInWindow > 0 ? (
                  <span className={docs.viewToggleCount}>
                    {unviewedInWindow}
                  </span>
                ) : null}
              </button>
            </div>
            {hasFilters ? (
              <button
                type="button"
                className={docs.clearButton}
                onClick={clearFilters}
              >
                Clear filters
              </button>
            ) : null}
          </div>
        </div>

        {error && !coldLoading ? (
          <div className={stockStyles.empty} role="alert">
            <span className={stockStyles.emptyIcon}>
              <TriangleAlert size={20} aria-hidden="true" />
            </span>
            <p className={stockStyles.emptyTitle}>Could not load documents</p>
            <p className={stockStyles.emptyText}>
              The documents service did not respond. Refresh the page to try
              again.
            </p>
          </div>
        ) : coldLoading ? (
          <DocumentsTableSkeleton
            tab={tab}
            label={`Loading ${tabLabel} documents`}
          />
        ) : activeTotal === 0 ? (
          hasFilters ? (
            <EmptySearchState
              title={
                viewedFilter === "unviewed" && !hasQuery
                  ? "Everything here has been viewed"
                  : undefined
              }
              description={
                viewedFilter === "unviewed" && !hasQuery
                  ? `All ${tabLabel} documents in this window have already been opened.`
                  : `Try a different search term for ${tabLabel} documents.`
              }
              onClear={clearFilters}
            />
          ) : (
            <div className={stockStyles.empty}>
              <span className={stockStyles.emptyIcon}>
                <PackageSearch size={20} aria-hidden="true" />
              </span>
              <p className={stockStyles.emptyTitle}>
                No {tabLabel} documents yet
              </p>
              <p className={stockStyles.emptyText}>{EMPTY_COPY[tab]}</p>
            </div>
          )
        ) : (
          <>
            {tab === "iar" ? (
              <div className={docs.tableWrap}>
                <table className={docs.table}>
                  <thead>
                    <tr>
                      <th>IAR no.</th>
                      <th>Type</th>
                      <th>Delivery ref</th>
                      <th>Supplier</th>
                      <th>Inspector</th>
                      <th>Result</th>
                      <th>Date inspected</th>
                      <th>Generated</th>
                      <th className={docs.actionHead}>Report</th>
                    </tr>
                  </thead>
                  <tbody>
                    {iarVisible.map((r, i) => (
                      <tr
                        key={`${r.id}-${i}`}
                        {...rowOpenProps(() => openIarReport(r))}
                      >
                        <td>
                          <span className={docs.mono}>
                            {r.iar_no ?? "Attached scan"}
                          </span>
                        </td>
                        <td>
                          <span
                            className={stockStyles.badge}
                            data-tone={r.kind === "attached" ? "info" : "ok"}
                          >
                            {r.kind === "attached" ? "Attached" : "Generated"}
                          </span>
                        </td>
                        <td>{r.delivery_ref}</td>
                        <td>{r.supplier ?? "—"}</td>
                        <td>{r.inspector_name ?? "—"}</td>
                        <td>
                          <span
                            className={stockStyles.badge}
                            data-tone={inspectionTone(r.inspection_result)}
                          >
                            {label(r.inspection_result)}
                          </span>
                        </td>
                        <td>{fmt(r.inspection_date)}</td>
                        <td>{fmt(r.created_at)}</td>
                        <td
                          className={docs.actionCell}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className={docs.rowAction}
                            onClick={() => openIarReport(r)}
                          >
                            <Eye size={14} aria-hidden="true" />
                            {isViewed("iar", r.id) ? "Reopen" : "Open IAR"}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={docs.tableWrap}>
                <table className={docs.table}>
                  <thead>
                    <tr>
                      <th>Document no.</th>
                      <th>Employee</th>
                      <th>Item</th>
                      <th>Qty</th>
                      <th>Total</th>
                      <th>Date</th>
                      <th>Generated</th>
                      <th className={docs.actionHead}>Report</th>
                    </tr>
                  </thead>
                  <tbody>
                    {issuanceVisible.map((r, i) => (
                      <tr
                        key={`${r.id}-${i}`}
                        {...rowOpenProps(() => openIssuance(r))}
                      >
                        <td>
                          <span className={docs.mono}>
                            {r.doc_no ?? "Signed scan"}
                          </span>
                        </td>
                        <td>{r.employee_name}</td>
                        <td>{r.item_label}</td>
                        <td className={docs.num}>{r.quantity}</td>
                        <td className={docs.num}>{fmtCost(r.total_amount)}</td>
                        <td>{fmt(r.doc_date)}</td>
                        <td>{fmt(r.created_at)}</td>
                        <td
                          className={docs.actionCell}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className={docs.rowAction}
                            onClick={() => openIssuance(r)}
                          >
                            <Eye size={14} aria-hidden="true" />
                            {isViewed(tab, r.id)
                              ? "Reopen"
                              : `Open ${r.doc_type}`}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className={stockStyles.footer}>
              {activeTotal > pageSize ? (
                <TablePager
                  id={`docs-${tab}`}
                  total={activeTotal}
                  page={safePage}
                  onPageChange={setPage}
                />
              ) : (
                <span className={stockStyles.footerInfo}>
                  Showing all {activeTotal} {tabLabel} document
                  {activeTotal !== 1 ? "s" : ""}
                </span>
              )}
            </div>
          </>
        )}

        <ReceiptOverlay
          open={selectedIarId !== null}
          title="Inspection and Acceptance Report"
          onClose={iarR.close}
          printable={!iarDocLoading && !!iarDoc && !!selectedIarRecord}
        >
          {iarDocLoading ? (
            <ReceiptLoading label="Loading IAR report…" />
          ) : !iarDoc ? (
            <div className={stockStyles.empty}>
              <p className={stockStyles.emptyText}>
                This record is no longer available.
              </p>
            </div>
          ) : !selectedIarRecord ? (
            <div className={stockStyles.empty}>
              <p className={stockStyles.emptyText}>
                This IAR record is no longer available.
              </p>
            </div>
          ) : (
            <div className={receipt.receiptStack} style={{ maxWidth: "none" }}>
              <IarReportSheet
                delivery={iarDoc.delivery}
                record={selectedIarRecord}
              />
            </div>
          )}
        </ReceiptOverlay>

        <ReceiptOverlay
          open={selectedIssuanceId !== null}
          title={
            issuanceDoc
              ? issuanceDocLabel(issuanceDoc.doc_type)
              : "Accountability document"
          }
          onClose={issuanceR.close}
          printable={!issuanceDocLoading && !!issuanceDoc}
          printHref={
            issuanceDoc
              ? `/api/personnel/issuances/${issuanceDoc.id}/pdf${
                  issuanceDoc.view_doc === "ris" ? "?doc=ris" : ""
                }`
              : undefined
          }
        >
          {issuanceDocLoading ? (
            <ReceiptLoading label="Loading document…" />
          ) : !issuanceDoc ? (
            <div className={stockStyles.empty}>
              <p className={stockStyles.emptyText}>
                This record is no longer available.
              </p>
            </div>
          ) : (
            <div className={receipt.receiptStack} style={{ maxWidth: "none" }}>
              <IssuancePreview
                id={issuanceDoc.id}
                docType={issuanceDoc.doc_type}
                docNo={issuanceDoc.doc_no}
                pdfHref={`/api/personnel/issuances/${issuanceDoc.id}/pdf${
                  issuanceDoc.view_doc === "ris" ? "?doc=ris" : ""
                }`}
              />
              <p className={docs.note}>
                <Link
                  href={`${issuanceHref}/${issuanceDoc.id}`}
                  className={docs.rowActionMuted}
                >
                  Open full report
                </Link>{" "}
                ·{" "}
                <a
                  href={`/api/personnel/issuances/${issuanceDoc.id}/${issuanceDocSlug(
                    issuanceDoc.doc_type
                  )}`}
                  className={docs.rowActionMuted}
                >
                  Download Excel
                </a>
              </p>
            </div>
          )}
        </ReceiptOverlay>
      </Card>
    </section>
  );
}
