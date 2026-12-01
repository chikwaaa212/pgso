"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  PackageSearch,
  Printer,
  QrCode,
  ScanLine,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Pagination } from "@/components/ui/pagination";
import { EmptySearchState } from "@/components/personnel/EmptySearchState";
import { IssuanceOverlay } from "@/components/personnel/IssuanceOverlay";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { PAGE_SIZE } from "@/lib/constants";
import { issuanceDocLabel } from "@/lib/issuance-rules";
import { cn } from "@/lib/utils";
import type { PublicIssueLine } from "./actions";
import styles from "../dashboard/page.module.css";
import stockStyles from "../stocks/page.module.css";
import assetStyles from "../assets/page.module.css";
import docs from "./page.module.css";
import qr from "./qr-record.module.css";

/**
 * Start rendering the PDF as soon as the operator shows intent (hover or
 * keyboard focus), so the overlay usually opens with the document ready
 * instead of a blank frame.
 */
const warmedPdfs = new Set<string>();

function warmIssuancePdf(issuanceId: string) {
  const url = `/api/personnel/issuances/${issuanceId}/pdf`;
  if (warmedPdfs.has(url)) return;
  warmedPdfs.add(url);
  void fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error("warm failed");
      return res.arrayBuffer();
    })
    .catch(() => {
      warmedPdfs.delete(url);
    });
}

/** Wait for the pointer to settle on a row before spending a conversion. */
const warmTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleWarm(issuanceId: string) {
  if (warmTimers.has(issuanceId)) return;
  warmTimers.set(
    issuanceId,
    setTimeout(() => {
      warmTimers.delete(issuanceId);
      warmIssuancePdf(issuanceId);
    }, 350)
  );
}

function cancelWarm(issuanceId: string) {
  const timer = warmTimers.get(issuanceId);
  if (timer) {
    clearTimeout(timer);
    warmTimers.delete(issuanceId);
  }
}

function fmtDate(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

function label(value: string | null) {
  if (!value) return "—";
  return value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");
}

function text(v: string | null) {
  return v?.trim() ? v.trim() : "—";
}

/** One issuance document, with every line it was issued with. */
interface IssueGroup {
  issuance_id: string;
  doc_type: string;
  doc_no: string | null;
  doc_date: string | null;
  employee_name: string;
  logged_by: string | null;
  lines: PublicIssueLine[];
  quantity: number;
  account_codes: string[];
  articles: string[];
  account_titles: string[];
  asset_types: string[];
}

function distinct(values: (string | null | undefined)[]): string[] {
  const set = new Set<string>();
  for (const value of values) {
    const v = value?.trim();
    if (v) set.add(v);
  }
  return [...set];
}

/** "Paper +2 more" — keeps a grouped row inside its column. */
function summarize(values: string[]): string {
  if (values.length === 0) return "—";
  if (values.length === 1) return values[0];
  return `${values[0]} +${values.length - 1} more`;
}

function groupIssues(rows: PublicIssueLine[]): IssueGroup[] {
  const map = new Map<string, IssueGroup>();
  for (const r of rows) {
    let group = map.get(r.issuance_id);
    if (!group) {
      group = {
        issuance_id: r.issuance_id,
        doc_type: r.doc_type,
        doc_no: r.doc_no,
        doc_date: r.doc_date,
        employee_name: r.employee_name,
        logged_by: r.logged_by,
        lines: [],
        quantity: 0,
        account_codes: [],
        articles: [],
        account_titles: [],
        asset_types: [],
      };
      map.set(r.issuance_id, group);
    }
    group.lines.push(r);
    group.quantity += Number(r.quantity) || 0;
  }
  for (const group of map.values()) {
    group.account_codes = distinct(group.lines.map((l) => l.account_code));
    group.articles = distinct(group.lines.map((l) => l.article));
    group.account_titles = distinct(group.lines.map((l) => l.account_title));
    group.asset_types = distinct(group.lines.map((l) => l.asset_type));
  }
  // Newest-first row order: the first line of each document sets group order.
  return [...map.values()];
}

/** QR + facts for one issued line — shared by single and multi-item records. */
function IssueLineBody({ line }: { line: PublicIssueLine }) {
  return (
    <div className={qr.body}>
      <div className={qr.qrPanel}>
        <div className={qr.qrFrame}>
          {line.qr_data_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={line.qr_data_url}
              alt={`QR record for ${line.article ?? "issued item"} received by ${line.employee_name}`}
              width={120}
              height={120}
              loading="lazy"
              decoding="async"
            />
          ) : (
            <span className={styles.panelSub}>No QR</span>
          )}
        </div>
        <p className={qr.scanHint}>
          <ScanLine size={14} aria-hidden="true" /> Scan to verify
        </p>
        <p className={qr.refCode} title={line.qr_payload}>
          Ref {line.issuance_id.slice(0, 8).toUpperCase()} · line{" "}
          {line.line_index + 1}
        </p>
      </div>

      <dl className={qr.details}>
        {(
          [
            { key: "Quantity", value: String(line.quantity) },
            { key: "Account code", value: text(line.account_code) },
            { key: "Article", value: text(line.article) },
            { key: "Account title", value: label(line.account_title) },
            { key: "Asset type", value: label(line.asset_type) },
            { key: "Issue date", value: fmtDate(line.doc_date) },
          ] as const
        ).map(({ key, value }) => (
          <div key={key} className={qr.detailRow}>
            <dt className={qr.detailKey}>{key}</dt>
            <dd
              className={cn(
                qr.detailValue,
                value === "—" && qr.detailValueMuted
              )}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function IssuesTable({
  rows,
  showLoggedBy = false,
  serverTypeOptions,
  onFiltersChange,
  paginate = false,
  totalDocuments,
}: {
  rows: PublicIssueLine[];
  /** Shows the "Logged By" (issuing user) column — used by Super Admin oversight. */
  showLoggedBy?: boolean;
  /** Full-registry type options (server) — used when rows are a page window. */
  serverTypeOptions?: string[];
  /** Reports debounced filter state up for server-paged fetching. */
  onFiltersChange?: (filters: { q: string; docType: string; assetType: string }) => void;
  /**
   * Local mode: the whole window is in `rows` and search/filter/paging run in
   * memory, so typing filters on the same keystroke with no fetch.
   */
  paginate?: boolean;
  /** Server total of issued documents (local mode) — flags a truncated window. */
  totalDocuments?: number;
}) {
  const [query, setQuery] = useState("");
  const [docFilter, setDocFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [activeGroup, setActiveGroup] = useState<IssueGroup | null>(null);
  const [lineIndex, setLineIndex] = useState(0);
  const [docPreview, setDocPreview] = useState<PublicIssueLine | null>(null);
  const [copied, setCopied] = useState(false);
  const [page, setPage] = useState(1);
  // Debounced search — only reported upstream for server-driven windows.
  const debouncedQuery = useDebouncedValue(query, 250);
  const serverDriven = onFiltersChange !== undefined;
  useEffect(() => {
    if (serverDriven) onFiltersChange({ q: debouncedQuery, docType: docFilter, assetType: typeFilter });
  }, [debouncedQuery, docFilter, typeFilter, serverDriven, onFiltersChange]);

  // The official PAR/ICS form is rendered from the client's workbook template
  // to PDF, so the preview below is the real document design — not a
  // re-created HTML sheet.
  const openDocument = (row: PublicIssueLine) => {
    setDocPreview(row);
  };

  const typeOptions = useMemo(() => {
    if (serverTypeOptions) {
      return serverTypeOptions.map((raw) => [raw.toLowerCase(), raw] as [string, string]);
    }
    const map = new Map<string, string>();
    for (const r of rows) {
      const raw = (r.asset_type ?? "").trim();
      if (!raw) continue;
      const key = raw.toLowerCase();
      if (!map.has(key)) map.set(key, raw);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows, serverTypeOptions]);

  const filtered = useMemo(() => {
    const groups = groupIssues(rows);
    // Server-driven: the DB already applied q/doc/type — render the window.
    if (serverDriven) return groups;
    // Local window: filter on the live query so results never lag a keystroke.
    const q = query.trim().toLowerCase();
    return groups.filter((g) => {
      if (docFilter !== "all" && g.doc_type !== docFilter) return false;
      if (
        typeFilter !== "all" &&
        !g.lines.some(
          (l) => (l.asset_type ?? "").trim().toLowerCase() === typeFilter
        )
      ) {
        return false;
      }
      if (q) {
        const hay = [
          g.doc_no,
          g.doc_type,
          g.employee_name,
          g.logged_by,
          fmtDate(g.doc_date),
          ...g.account_codes,
          ...g.articles,
          ...g.account_titles,
          ...g.asset_types,
          ...g.lines.map((l) => l.quantity),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, query, docFilter, typeFilter, serverDriven]);

  // Local paging is reset directly in the filter handlers below (no effect),
  // and the rendered page is clamped so a shrinking list can never go blank.
  const hasFilters = query.trim() !== "" || docFilter !== "all" || typeFilter !== "all";

  const openRecord = (group: IssueGroup) => {
    setCopied(false);
    setLineIndex(0);
    setActiveGroup(group);
  };

  const copyPayload = async () => {
    if (!activeGroup) return;
    const payload = activeGroup.lines.map((l) => l.qr_payload).join("\n\n");
    try {
      await navigator.clipboard.writeText(payload);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = payload;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* clipboard unavailable — leave state unchanged */
        document.body.removeChild(ta);
        return;
      }
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const stats = useMemo(() => {
    let par = 0;
    let ics = 0;
    let ris = 0;
    let lines = 0;
    for (const g of filtered) {
      if (g.doc_type === "PAR") par += 1;
      else if (g.doc_type === "ICS") ics += 1;
      else if (g.doc_type === "RIS") ris += 1;
      lines += g.lines.length;
    }
    return { documents: filtered.length, lines, par, ics, ris };
  }, [filtered]);

  const clearFilters = () => {
    setQuery("");
    setDocFilter("all");
    setTypeFilter("all");
    setPage(1);
  };

  // Only the local (windowed) mode pages in memory; server mode's rows already
  // are one page.
  const localPageSize = PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(filtered.length / localPageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const visible = paginate
    ? filtered.slice((safePage - 1) * localPageSize, safePage * localPageSize)
    : filtered;

  // Multi-item issuances page one QR record at a time: the wide list of stacked
  // cards clipped its content and made individual QRs hard to scan/read.
  const activeLines = activeGroup?.lines ?? [];
  const activeCount = activeLines.length;
  const safeLineIndex = Math.min(Math.max(0, lineIndex), Math.max(0, activeCount - 1));
  const activeLine = activeLines[safeLineIndex] ?? null;
  const hasLinePager = activeCount > 1;
  const goToLine = (next: number) =>
    setLineIndex(Math.min(Math.max(0, next), Math.max(0, activeCount - 1)));

  return (
    <div>
      <div className={stockStyles.toolbar}>
        <div className={docs.chips} aria-live="polite">
          <span className={docs.chip}>
            <strong>{stats.documents}</strong> issuance
            {stats.documents === 1 ? "" : "s"}
          </span>
          <span className={docs.chip}>
            <strong>{stats.lines}</strong> line{stats.lines === 1 ? "" : "s"}
          </span>
          {stats.par > 0 ? (
            <span className={docs.chip} data-tone="ok">
              PAR <strong>{stats.par}</strong>
            </span>
          ) : null}
          {stats.ics > 0 ? (
            <span className={docs.chip} data-tone="info">
              ICS <strong>{stats.ics}</strong>
            </span>
          ) : null}
          {stats.ris > 0 ? (
            <span className={docs.chip} data-tone="info">
              RIS <strong>{stats.ris}</strong>
            </span>
          ) : null}
        </div>

        <div className={stockStyles.filters}>
          <div className={docs.searchWrap}>
            <Search size={15} aria-hidden="true" className={docs.searchIcon} />
            <Input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search employee, account code, article…"
              className={cn(stockStyles.search, docs.search)}
              aria-label="Search issued items"
            />
          </div>
          <Select
            value={docFilter}
            onValueChange={(v) => {
              setDocFilter(v);
              setPage(1);
            }}
          >
            <SelectTrigger
              id="issues-filter-doc"
              className={stockStyles.accountSelect}
              aria-label="Filter by document type"
            >
              <SelectValue placeholder="All docs" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All docs</SelectItem>
              <SelectItem value="PAR">PAR</SelectItem>
              <SelectItem value="ICS">ICS</SelectItem>
              <SelectItem value="RIS">RIS</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={typeFilter}
            onValueChange={(v) => {
              setTypeFilter(v);
              setPage(1);
            }}
          >
            <SelectTrigger
              id="issues-filter-type"
              className={stockStyles.accountSelect}
              aria-label="Filter by asset type"
            >
              <SelectValue placeholder="All types" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              {typeOptions.map(([key, display]) => (
                <SelectItem key={key} value={key}>
                  {label(display)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {hasFilters && (
            <button
              type="button"
              className={assetStyles.rowActionMuted}
              onClick={clearFilters}
            >
              Clear all
            </button>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className={stockStyles.empty}>
          <span className={stockStyles.emptyIcon}>
            <PackageSearch size={20} aria-hidden="true" />
          </span>
          <p className={stockStyles.emptyTitle}>No issued items yet</p>
          <p className={stockStyles.emptyText}>
            Issue an item from Assets or approve a new-assignment request — each
            issuance appears here with a QR record for every line.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <EmptySearchState
          title="No issued items match these filters"
          description="Try a different employee, account code, article, or document type."
          onClear={clearFilters}
        />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>No.</th>
                <th>Employee (received by)</th>
                {showLoggedBy ? <th>Logged By</th> : null}
                <th>Account Code</th>
                <th className={docs.num}>Qty</th>
                <th>Date</th>
                <th style={{ textAlign: "right" }}>QR record</th>
                <th style={{ textAlign: "right" }}>Document</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((g) => {
                const key = g.issuance_id;
                const isMulti = g.lines.length > 1;
                const accountCodes = summarize(g.account_codes);
                return (
                  <tr
                    key={key}
                    className={docs.bodyRow}
                    onPointerEnter={() => scheduleWarm(g.issuance_id)}
                    onPointerLeave={() => cancelWarm(g.issuance_id)}
                  >
                    <td>{g.doc_no ?? "—"}</td>
                    <td>{g.employee_name}</td>
                    {showLoggedBy ? <td>{g.logged_by ?? "—"}</td> : null}
                    <td title={g.account_codes.join(", ")}>{accountCodes}</td>
                    <td className={docs.num}>{g.quantity}</td>
                    <td>{fmtDate(g.doc_date)}</td>
                    <td className={docs.actionCell}>
                      <button
                        type="button"
                        onClick={() => openRecord(g)}
                        className={assetStyles.rowAction}
                        title={
                          isMulti
                            ? `View the ${g.lines.length} QR records for this issuance`
                            : `View the QR record for ${g.lines[0]?.article ?? "this issued line"}`
                        }
                      >
                        <QrCode size={14} aria-hidden="true" />
                        View QR
                      </button>
                    </td>
                    <td className={docs.actionCell}>
                      <button
                        type="button"
                        onClick={() => {
                          const first = g.lines[0];
                          if (first) openDocument(first);
                        }}
                        onPointerEnter={() => warmIssuancePdf(g.issuance_id)}
                        onFocus={() => warmIssuancePdf(g.issuance_id)}
                        className={assetStyles.rowActionMuted}
                        title={`Preview the official ${g.doc_type} form`}
                      >
                        <Eye size={14} aria-hidden="true" />
                        See {g.doc_type}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {paginate && filtered.length > 0 ? (
        <div className={stockStyles.footer}>
          {filtered.length > localPageSize ? (
            <Pagination
              total={filtered.length}
              page={safePage}
              onPageChange={setPage}
              id="issues-lines"
            />
          ) : (
            <span className={stockStyles.footerInfo}>
              Showing all {filtered.length} issuance{filtered.length === 1 ? "" : "s"}
            </span>
          )}
          {paginate && totalDocuments !== undefined && totalDocuments > stats.documents ? (
            <span className={stockStyles.footerInfo}>
              Newest {stats.documents} of {totalDocuments} documents loaded
            </span>
          ) : null}
        </div>
      ) : null}

      <Dialog open={activeGroup !== null} onOpenChange={(v) => !v && setActiveGroup(null)}>
        <DialogContent className={`${qr.dialogWide} sm:max-w-2xl`} showCloseButton={false}>
          {/* Accessible name — the visual header below carries the design. */}
          <DialogTitle className="sr-only">
            {activeGroup
              ? `${issuanceDocLabel(activeGroup.doc_type)} — ${
                  activeGroup.doc_no ?? "no document number"
                } issued to ${activeGroup.employee_name}`
              : "Issue QR record"}
          </DialogTitle>
          {activeGroup ? (
            <article
              className={`${qr.record} ${qr.printArea}`}
              aria-label="Issue QR record"
              onKeyDown={(e) => {
                if (!hasLinePager) return;
                if (e.key === "ArrowRight") {
                  e.preventDefault();
                  goToLine(safeLineIndex + 1);
                } else if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  goToLine(safeLineIndex - 1);
                }
              }}
            >
              {/* ── Header ───────────────────────────────────────────── */}
              <header className={qr.header}>
                <div className={qr.headerBar}>
                  <span className={qr.docTag} data-kind={activeGroup.doc_type}>
                    {activeGroup.doc_type}
                  </span>
                  <span className={qr.docNo}>
                    {activeGroup.doc_no
                      ? `No. ${activeGroup.doc_no}`
                      : "No document number"}
                  </span>
                  <button
                    type="button"
                    className={qr.closeBtn}
                    onClick={() => setActiveGroup(null)}
                    aria-label="Close"
                    title="Close"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
                <h2 className={qr.headerTitle}>
                  {issuanceDocLabel(activeGroup.doc_type)}
                </h2>
                <p className={qr.headerSub}>
                  Issued to <strong>{activeGroup.employee_name}</strong> on{" "}
                  {fmtDate(activeGroup.doc_date)}
                  {hasLinePager
                    ? ` · item ${safeLineIndex + 1} of ${activeCount}`
                    : activeLine
                      ? ` · line ${activeLine.line_index + 1} of ${activeLine.line_count}`
                      : ""}
                </p>
              </header>

              {/* ── Body: one QR per issued line, paged ──────────────── */}
              {activeLine ? (
                hasLinePager ? (
                  <div className={qr.lineStage}>
                    <div className={`${qr.lineNav} ${qr.noPrint}`}>
                      <button
                        type="button"
                        className={qr.lineNavBtn}
                        onClick={() => goToLine(safeLineIndex - 1)}
                        disabled={safeLineIndex === 0}
                        aria-label="Previous item"
                        title="Previous item"
                      >
                        <ChevronLeft size={14} aria-hidden="true" />
                        Prev
                      </button>
                      <span className={qr.lineNavCount} aria-live="polite">
                        Item <strong>{safeLineIndex + 1}</strong> of {activeCount}
                      </span>
                      <button
                        type="button"
                        className={qr.lineNavBtn}
                        onClick={() => goToLine(safeLineIndex + 1)}
                        disabled={safeLineIndex >= activeCount - 1}
                        aria-label="Next item"
                        title="Next item"
                      >
                        Next
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                      {activeLine.qr_data_url ? (
                        <a
                          href={activeLine.qr_data_url}
                          download={`issue-${activeLine.doc_type}-${activeLine.doc_no ?? activeLine.issuance_id.slice(0, 8)}-line${activeLine.line_index + 1}.svg`}
                          className={qr.lineCardDownload}
                        >
                          <Download size={13} aria-hidden="true" /> Download QR
                        </a>
                      ) : null}
                    </div>
                    <IssueLineBody line={activeLine} />
                  </div>
                ) : (
                  <IssueLineBody line={activeLine} />
                )
              ) : null}

              {/* ── Footer ───────────────────────────────────────────── */}
              <footer className={qr.footer}>
                <p className={qr.note}>
                  <ShieldCheck size={15} aria-hidden="true" />
                  <span>
                    <strong>Verified record.</strong>{" "}
                    {activeGroup.lines.length > 1
                      ? "Each item has its own QR record. They contain the employee, item, and quantity only — no cost or supplier data."
                      : "The QR contains the employee, item, and quantity only — no cost or supplier data."}
                  </span>
                </p>
                <div className={`${qr.actions} ${qr.noPrint}`}>
                  <button
                    type="button"
                    onClick={() => {
                      const first = activeGroup.lines[0];
                      if (!first) return;
                      setDocPreview(first);
                      setActiveGroup(null);
                    }}
                    onPointerEnter={() => warmIssuancePdf(activeGroup.issuance_id)}
                    onFocus={() => warmIssuancePdf(activeGroup.issuance_id)}
                    className={qr.btnPrimary}
                    title={`Preview the official ${activeGroup.doc_type} form`}
                  >
                    <Eye size={14} aria-hidden="true" /> See {activeGroup.doc_type}
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className={qr.btnOutline}
                  >
                    <Printer size={14} aria-hidden="true" /> Print
                  </button>
                  <button type="button" onClick={copyPayload} className={qr.btnOutline}>
                    {copied ? (
                      <Check size={14} aria-hidden="true" />
                    ) : (
                      <Copy size={14} aria-hidden="true" />
                    )}
                    {copied ? "Copied" : "Copy data"}
                  </button>
                  {activeGroup.lines.length === 1 && activeGroup.lines[0]?.qr_data_url ? (
                    <a
                      href={activeGroup.lines[0].qr_data_url}
                      download={`issue-${activeGroup.doc_type}-${activeGroup.doc_no ?? activeGroup.issuance_id.slice(0, 8)}-line${activeGroup.lines[0].line_index + 1}.svg`}
                      className={qr.btnOutline}
                    >
                      <Download size={14} aria-hidden="true" /> Download QR
                    </a>
                  ) : null}
                </div>
              </footer>
            </article>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Official PAR/ICS preview — the real workbook template rendered to PDF. */}
      <IssuanceOverlay
        open={docPreview !== null}
        doc={
          docPreview
            ? {
                id: docPreview.issuance_id,
                doc_type: docPreview.doc_type,
                doc_no: docPreview.doc_no,
                doc_date: docPreview.doc_date,
                employee_name: docPreview.employee_name,
              }
            : null
        }
        onClose={() => setDocPreview(null)}
      />
    </div>
  );
}
