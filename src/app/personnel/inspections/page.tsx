'use client'

import { useMemo, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Card } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { getInspectionsPage, type UnifiedInspectionRow } from './actions'
import {
  getEmptyPendingAir,
  getEmptyPendingInspectionResults,
  getPendingAir,
  getPendingInspectionResults,
  subscribePendingAir,
  subscribePendingInspectionResults,
} from './optimistic-inspections'
import { IarDialog } from '@/components/personnel/IarDialog'
import { InspectionHistoryDialog } from './components/inspection-history-dialog'
import { ViewIarDialog } from './components/view-iar-dialog'
import { FIXED_PAGE_SIZE } from '@/components/personnel/TablePager'
import { PageHeader } from '@/components/personnel/PageHeader'
import { EmptySearchState } from '@/components/personnel/EmptySearchState'
import { pageWindow } from '@/components/ui/pagination'
import { useCachedAction } from '@/hooks/use-cached-action'
import { buildQueryKey } from '@/lib/query-keys'
import { inspectionHref } from '@/lib/inspection-ref'
import { portalFromPathname } from '@/lib/portal-path'
import { cn } from '@/lib/utils'
import styles from '../dashboard/page.module.css'
import air from './air-section.module.css'

function resultTone(result: string | null) {
  if (result === 'passed') return 'ok'
  if (result === 'failed') return 'bad'
  if (result === 'partial') return 'warn'
  return 'warn'
}

function fmt(iso: string | null) {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-PH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'Asia/Manila',
  })
}

function resultLabel(d: UnifiedInspectionRow) {
  // Same verdict vocabulary as the Deliveries page's Inspection column.
  const verdict = d.inspection_status
  if (!verdict || verdict === 'pending') return 'Pending'
  if (verdict === 'failed') return 'Returned to supplier'
  return verdict.charAt(0).toUpperCase() + verdict.slice(1)
}

/** Delivery source shown in the Type column. */
function deliveryKindLabel(kind: string | null) {
  if (kind === 'stock') return 'Stocks'
  if (kind === 'asset') return 'Assets'
  return null
}

/**
 * Type cell: a dot + label identifying whether the delivery fed supplies
 * (Stocks) or property (Assets). The dot colour matches the ledger pages.
 */
function DeliveryKindCell({ kind }: { kind: string | null }) {
  const label = deliveryKindLabel(kind)
  if (!label) return <span className="text-navy-400">—</span>
  return (
    <span className={air.kindChip} data-kind={kind ?? undefined}>
      {label}
    </span>
  )
}

function isRevisableStatus(value: string | null | undefined) {
  const v = (value ?? '').toLowerCase()
  return v === 'partial' || v === 'failed'
}

/**
 * A delivered inspection is editable when EITHER the latest inspection
 * result OR the delivery-level status is Partial/Failed. The two can drift
 * on legacy rows — either one means there is still an outstanding balance
 * to collect, and the form (`inspection-form.tsx`) accepts the same set,
 * so the list and the form can never disagree about Edit.
 */
function canEditInspection(d: UnifiedInspectionRow) {
  if (d.inspection_status === 'pending') return false
  return isRevisableStatus(d.result) || isRevisableStatus(d.inspection_status)
}

function hasAir(d: UnifiedInspectionRow) {
  return !!(d.iar_no || d.iar_image_url)
}

/**
 * Outstanding balance carried by a legacy partial arrival. New inspections
 * are Passed or Returned only; this stays so old short deliveries still show
 * why they cannot pass until the balance arrives.
 */
function BalanceDueChip({ d }: { d: UnifiedInspectionRow }) {
  if (d.inspection_status !== 'partial') return null
  if (!hasAir(d) || d.remaining_qty <= 0) return null
  const received = Math.max(0, d.total_qty - d.remaining_qty)
  return (
    <span
      className="inline-flex items-center rounded-full border border-yellow-500/50 bg-yellow-500/10 px-2 py-0.5 text-[0.6875rem] font-semibold text-navy-700"
      title={`${received} of ${d.total_qty} received — ${d.remaining_qty} still to be delivered. Only received quantities move to stocks.`}
    >
      {received}/{d.total_qty} received · {d.remaining_qty} due
    </span>
  )
}

/** One fetch loads the newest rows; search + pagination then run in memory. */
const FETCH_LIMIT = 100

/** Row actions mirror the Deliveries table buttons (24px, amber tint). */
const ROW_ACTION_CLASS = cn(
  "inline-flex h-6 items-center justify-center rounded-[4px] px-3",
  "border border-yellow-500/40 bg-yellow-500/20 text-xs font-semibold",
  "text-navy-900 transition-colors hover:bg-yellow-500/30"
)
const ROW_PRIMARY_CLASS = cn(
  "inline-flex h-6 items-center justify-center rounded-[4px] px-3",
  "border border-yellow-500 bg-yellow-500 text-xs font-semibold",
  "text-navy-900 transition-colors hover:bg-yellow-400"
)

const FILTERS = [
  { value: 'all', label: 'All verdicts' },
  { value: 'pending', label: 'Pending' },
  { value: 'passed', label: 'Passed' },
  { value: 'failed', label: 'Returned to supplier' },
] as const

export default function PersonnelInspectionsPage() {
  const pathname = usePathname()
  const portal = portalFromPathname(pathname)
  const readOnly = portal === 'super-admin'
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  // Fixed 10 rows/page (no selector) — the DB returns only this window.
  const inspPageSize = FIXED_PAGE_SIZE
  const [inspPage, setInspPage] = useState(1)
  // Row clicks open overlays instead of dedicated pages.
  const [historyTarget, setHistoryTarget] = useState<{
    deliveryId: string
    deliveryRef: string
  } | null>(null)

  // One fetch loads the newest rows; search + pagination then run entirely in
  // memory so typing filters instantly (matching Deliveries — no debounce,
  // no "Updating…", no stale page stack).
  const {
    data: inspData,
    loading: inspLoading,
  } = useCachedAction(
    buildQueryKey({
      module: 'personnel',
      resource: 'inspections',
      page: 1,
      pageSize: FETCH_LIMIT,
      filters: { scope: 'inspections-log' },
    }),
    () => getInspectionsPage({ page: 1, pageSize: FETCH_LIMIT }),
    { staleTime: 30_000 }
  )
  // Cold start only: keep stale rows visible on filter/page changes
  // instead of flashing the skeleton again.
  const inspCold = inspLoading && !inspData

  // Results submitted from the inspection form but not yet acknowledged by
  // the server. They overlay the matching row instantly; the cache bust on
  // success keeps them on screen until the revalidated list lands.
  const pendingResults = useSyncExternalStore(
    subscribePendingInspectionResults,
    getPendingInspectionResults,
    getEmptyPendingInspectionResults
  )

  // AIR generations submitted from the IAR dialog but not yet acknowledged by
  // the server — the row flips to "AIR issued" immediately.
  const pendingAir = useSyncExternalStore(
    subscribePendingAir,
    getPendingAir,
    getEmptyPendingAir
  )

  // Local filter + search over the loaded window — instant, no server round
  // trip while typing and no stale page shown mid-request.
  const filtered = useMemo(() => {
    const rows = (inspData?.rows ?? []).map((row): UnifiedInspectionRow => {
      const pending = pendingResults[row.delivery_id]
      const air = pendingAir[row.delivery_id]
      const next = pending
        ? {
            ...row,
            result: pending.result,
            inspection_status: pending.result,
            inspector_name: pending.inspectorName || row.inspector_name,
            inspection_date: pending.inspectionDate || row.inspection_date,
          }
        : row
      return air ? { ...next, iar_no: air.iarNo } : next
    })
    const q = query.trim().toLowerCase()
    return rows.filter((d) => {
      if (filter !== 'all' && d.inspection_status !== filter) return false
      if (!q) return true
      return [
        d.delivery_ref,
        d.supplier,
        d.po_reference,
        deliveryKindLabel(d.delivery_kind),
        d.inspector_name,
        resultLabel(d),
      ].some((v) => (v ?? '').toLowerCase().includes(q))
    })
  }, [inspData, pendingResults, pendingAir, filter, query])

  const inspTotal = filtered.length
  const hasInspFilters = query.trim() !== '' || filter !== 'all'
  const clearInspFilters = () => {
    setQuery('')
    setFilter('all')
    setInspPage(1)
  }

  const inspPageCount = Math.max(1, Math.ceil(inspTotal / inspPageSize))
  const inspSafePage = Math.min(Math.max(1, inspPage), inspPageCount)
  const inspStart = (inspSafePage - 1) * inspPageSize
  const inspVisible = filtered.slice(inspStart, inspStart + inspPageSize)
  const inspPages = pageWindow(inspSafePage, inspPageCount)
  const inspFrom = inspTotal === 0 ? 0 : inspStart + 1
  const inspTo = Math.min(inspSafePage * inspPageSize, inspTotal)

  return (
    <section className={styles.section}>
      <PageHeader title="Inspections" />

      <Card className={styles.panel}>
          <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
            <Select
              value={filter}
              onValueChange={(v) => {
                setFilter(v)
                setInspPage(1)
              }}
            >
              <SelectTrigger className="h-8 w-48">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                {FILTERS.map((f) => (
                  <SelectItem key={f.value} value={f.value}>
                    {f.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setInspPage(1)
              }}
              placeholder="Search supplier, PO, inspector, or ref…"
              aria-label="Search inspections"
              className="h-8 w-80 max-w-full rounded-md border border-navy-300 bg-white px-3 text-sm text-navy-900 placeholder:text-navy-400 focus-visible:outline-2 focus-visible:outline-offset-2"
            />
          </div>
          {inspCold ? (
            <div className={styles.tableWrap} aria-hidden="true">
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>PO ref</th>
                    <th>Type</th>
                    <th>{readOnly ? "Logged by" : "Supplier"}</th>
                    <th>Arrival date</th>
                    <th>Date inspected</th>
                    <th>Result</th>
                    <th style={{ textAlign: "right" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: inspPageSize }).map((_, r) => (
                    <tr key={r} style={{ opacity: 1 - r * 0.05 }}>
                      <td>
                        <div className="h-3.5 w-20 animate-pulse rounded bg-navy-100" />
                      </td>
                      <td>
                        <div className="h-3 w-14 animate-pulse rounded bg-navy-100" />
                      </td>
                      <td>
                        <div className="h-3.5 w-24 animate-pulse rounded bg-navy-100" />
                      </td>
                      <td>
                        <div className="h-3.5 w-20 animate-pulse rounded bg-navy-100" />
                      </td>
                      <td>
                        <div className="h-3.5 w-20 animate-pulse rounded bg-navy-100" />
                      </td>
                      <td>
                        <div className="h-[22px] w-16 animate-pulse rounded-full bg-navy-100" />
                      </td>
                      <td>
                        <div className="flex items-center justify-end gap-1.5">
                          <span className="inline-flex h-6 items-center justify-center rounded-[4px] border border-yellow-500/40 bg-yellow-500/20 px-3 text-xs font-semibold text-navy-900">
                            Edit
                          </span>
                          <span className="inline-flex h-6 items-center justify-center rounded-[4px] border border-yellow-500 bg-yellow-500 px-3 text-xs font-semibold text-navy-900">
                            Inspect
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : inspVisible.length === 0 ? (
            <EmptySearchState
              title={
                hasInspFilters
                  ? 'No items match these filters'
                  : 'No inspections yet'
              }
              description={
                hasInspFilters
                  ? 'Try a different search term or verdict.'
                  : 'A delivery appears here as soon as it is logged.'
              }
              onClear={hasInspFilters ? clearInspFilters : undefined}
            />
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>PO ref</th>
                    <th>Type</th>
                    <th>{readOnly ? "Logged by" : "Supplier"}</th>
                    <th>Arrival date</th>
                    <th>Date inspected</th>
                    <th>Result</th>
                    <th style={{ textAlign: "right" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {inspVisible.map((d) => {
                    const isPending = d.inspection_status === 'pending'
                    const isEditable = canEditInspection(d)
                    const isPassed = d.inspection_status === 'passed'
                    // Admins can act on deliveries they logged; other rows stay read-only.
                    const canManage = !readOnly || d.mine === true
                    return (
                      <tr
                        key={d.delivery_id}
                        className={!isPending ? 'cursor-pointer' : undefined}
                        onClick={() => {
                          if (isPending) return
                          setHistoryTarget({
                            deliveryId: d.delivery_id,
                            deliveryRef: d.delivery_ref,
                          })
                        }}
                      >
                        <td>{d.po_reference ?? '—'}</td>
                        <td>
                          <DeliveryKindCell kind={d.delivery_kind} />
                        </td>
                        <td>
                          {readOnly
                            ? (d.logged_by ?? d.inspector_name ?? "—")
                            : (d.supplier ?? "—")}
                        </td>
                        <td>{fmt(d.expected_arrival_date)}</td>
                        <td>{fmt(d.inspection_date)}</td>
                        <td>
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={styles.status}
                              data-tone={
                                isPending ? 'warn' : resultTone(d.inspection_status)
                              }
                            >
                              {resultLabel(d)}
                            </span>
                            <BalanceDueChip d={d} />
                          </span>
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1.5">
                            {canManage && isEditable ? (
                              <Link
                                href={inspectionHref(d.delivery_id, '', portal)}
                                className={ROW_ACTION_CLASS}
                                aria-label={`Edit inspection for ${d.delivery_ref} (currently ${resultLabel(d)})`}
                              >
                                Edit
                              </Link>
                            ) : null}
                            {canManage && isPending ? (
                              <Link
                                href={inspectionHref(d.delivery_id, '', portal)}
                                className={ROW_PRIMARY_CLASS}
                                aria-label={`Inspect delivery ${d.delivery_ref}`}
                              >
                                Inspect
                              </Link>
                            ) : null}
                            {!readOnly && isPassed && pendingAir[d.delivery_id] ? (
                              <span
                                className={ROW_ACTION_CLASS}
                                aria-live="polite"
                              >
                                Generating…
                              </span>
                            ) : null}
                            {canManage && isPassed && !hasAir(d) && !pendingAir[d.delivery_id] ? (
                              <IarDialog
                                deliveryId={d.delivery_id}
                                deliveryRef={d.delivery_ref}
                                hasSavedInspection
                                mine={d.mine === true}
                                label="Generate AIR / IAR"
                                triggerClassName={ROW_PRIMARY_CLASS}
                              />
                            ) : null}
                            {isPassed && hasAir(d) && !pendingAir[d.delivery_id] ? (
                              <ViewIarDialog
                                deliveryId={d.delivery_id}
                                deliveryRef={d.delivery_ref}
                                triggerClassName={ROW_ACTION_CLASS}
                              />
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {inspCold ? (
            <div className={styles.pager} aria-hidden="true">
              <span className={styles.pagerInfo}>
                <span className="block h-3 w-36 animate-pulse rounded bg-navy-100" />
              </span>
              <div className={styles.pagerControls}>
                <span className={styles.pageBtn}>‹</span>
                <span className={styles.pageBtn} data-active="true">
                  1
                </span>
                <span className={styles.pageBtn}>›</span>
              </div>
            </div>
          ) : inspTotal > 0 ? (
            <div
              className={cn(styles.pager, "pt-3")}
              style={{ marginTop: "auto" }}
            >
              <span className={styles.pagerInfo}>
                Showing {inspFrom}–{inspTo} of {inspTotal}
              </span>
              <div className={styles.pagerControls}>
                <button
                  type="button"
                  className={styles.pageBtn}
                  disabled={inspSafePage === 1}
                  onClick={() => setInspPage(inspSafePage - 1)}
                  aria-label="Previous page"
                >
                  ‹
                </button>
                {inspPages.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={styles.pageBtn}
                    data-active={p === inspSafePage}
                    onClick={() => setInspPage(p)}
                    aria-label={`Page ${p}`}
                    aria-current={p === inspSafePage ? "page" : undefined}
                  >
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  className={styles.pageBtn}
                  disabled={inspSafePage === inspPageCount}
                  onClick={() => setInspPage(inspSafePage + 1)}
                  aria-label="Next page"
                >
                  ›
                </button>
              </div>
            </div>
          ) : null}
      </Card>

      {historyTarget ? (
        <InspectionHistoryDialog
          hideTrigger
          deliveryId={historyTarget.deliveryId}
          deliveryRef={historyTarget.deliveryRef}
          open
          onOpenChange={(next) => {
            if (!next) setHistoryTarget(null)
          }}
        />
      ) : null}
    </section>
  )
}
