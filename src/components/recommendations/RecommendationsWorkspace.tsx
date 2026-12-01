'use client'

import { useCallback, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  ArrowUpRight,
  Boxes,
  ChartColumn,
  CircleCheck,
  ClipboardList,
  Clock3,
  Info,
  PackagePlus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react'
import { useCachedAction } from '@/hooks/use-cached-action'
import { buildQueryKey } from '@/lib/query-keys'
import { label } from '@/lib/labels'
import { fetchPrescriptiveRecommendations } from '@/lib/prescriptive-actions'
import type {
  Priority,
  Recommendation,
  RecommendationGroupKey,
} from '@/lib/prescriptive/types'
import styles from './recommendations.module.css'

type Portal = 'personnel' | 'super-admin'
type GroupFilter = 'all' | RecommendationGroupKey

interface FlatRow {
  row: Recommendation
  group: RecommendationGroupKey
}

/** Plain-language headline for each rule, so no machine codes reach the UI. */
const RULE_LABEL: Record<string, string> = {
  REPLENISH_OUT_OF_STOCK: 'Out of stock',
  REPLENISH_CRITICAL: 'Almost out',
  REPLENISH_BELOW_THRESHOLD: 'Below reorder point',
  DISPOSE_UNSERVICEABLE: 'Unserviceable',
  REPAIR_OR_REPLACE: 'Repair or replace',
  REPLACE_REPAIR_HEAVY: 'Repaired often',
  DISPOSED_DOCUMENTATION: 'Missing disposal papers',
  IDLE_AVAILABLE: 'Unused for 180+ days',
  IDLE_MATCHED_DEMAND: 'Matches a request',
  DUPLICATE_CUSTODY: 'Assigned twice',
  CONSUMPTION_HISTORY: 'Past usage',
}

const GROUP_META: Record<
  RecommendationGroupKey,
  { label: string; blurb: string }
> = {
  replenishment: {
    label: 'Restock soon',
    blurb: 'Items running low or already out of stock.',
  },
  replacement: {
    label: 'Repair or replace',
    blurb: 'Assets that are broken, costly to repair, or missing paperwork.',
  },
  dispose: {
    label: 'Disposal review',
    blurb: 'Unserviceable or disposed assets ready for condemnation.',
  },
  idle: {
    label: 'Unused assets',
    blurb: 'Items sitting idle that another office may need.',
  },
  consumption: {
    label: 'Buying plan hints',
    blurb:
      'Suggested annual purchase quantities built from 3 years of issuance history, on-hand stock and a confidence rating.',
  },
}

const GROUP_ORDER: RecommendationGroupKey[] = [
  'replenishment',
  'dispose',
  'replacement',
  'idle',
  'consumption',
]

/** Each action keeps one label for its destination, so the buttons stay consistent. */
const LINK_LABEL: Record<RecommendationGroupKey, string> = {
  replenishment: 'Open stocks',
  replacement: 'Open asset',
  dispose: 'Open asset',
  idle: 'Open asset',
  consumption: 'Open buying plan',
}

/** A few rules lead somewhere else than their group's usual destination. */
const RULE_LINK_LABEL: Record<string, string> = {
  IDLE_MATCHED_DEMAND: 'Open request',
}

function linkLabel(
  group: RecommendationGroupKey,
  rule: string,
  kind?: 'stock' | 'asset'
): string {
  // Asset-kind inventory lots are listed in the asset registry, not the
  // stock ledger, so their button must say where it actually goes.
  if (group === 'replenishment' && kind === 'asset') return 'Open asset'
  return RULE_LINK_LABEL[rule] ?? LINK_LABEL[group]
}

const PRIORITY_ORDER: Record<Priority, number> = { high: 0, medium: 1, low: 2 }

function GroupIcon({
  group,
  size = 16,
}: {
  group: RecommendationGroupKey | 'all'
  size?: number
}) {
  if (group === 'all') return <Sparkles size={size} aria-hidden="true" />
  if (group === 'replenishment') return <PackagePlus size={size} aria-hidden="true" />
  if (group === 'dispose') return <Trash2 size={size} aria-hidden="true" />
  if (group === 'replacement') return <Wrench size={size} aria-hidden="true" />
  if (group === 'idle') return <Boxes size={size} aria-hidden="true" />
  return <ChartColumn size={size} aria-hidden="true" />
}

function formatGenerated(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'just now'
  return d.toLocaleString('en-PH', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  })
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

function sortRows(rows: FlatRow[]): FlatRow[] {
  return [...rows].sort(
    (a, b) =>
      PRIORITY_ORDER[a.row.priority] - PRIORITY_ORDER[b.row.priority] ||
      a.row.title.localeCompare(b.row.title)
  )
}

/** One recommendation — a full-width row so the reasoning can breathe. */
function RecommendationCard({
  row,
  group,
}: {
  row: Recommendation
  group: RecommendationGroupKey
}) {
  // Buying-plan hints carry the most numbers, so their evidence starts open.
  const [showEvidence, setShowEvidence] = useState(group === 'consumption')

  return (
    <article className={styles.recCard} data-priority={row.priority}>
      <div className={styles.recBody}>
        <header className={styles.recHead}>
          <div className={styles.recMeta}>
            <span className={styles.groupTag}>
              <GroupIcon group={group} size={13} />
              {GROUP_META[group].label}
            </span>
            <span className={styles.ruleTag}>
              {RULE_LABEL[row.rule] ?? label(row.rule)}
            </span>
          </div>
          <h3 className={styles.recTitle}>{row.title}</h3>
          <p className={styles.recSubject}>{row.subject}</p>
          {row.identifier ? (
            <p className={styles.recIdentifier}>
              <span>{row.kind === 'stock' ? 'Stock Code' : 'Asset Code'}</span>
              {row.identifier}
            </p>
          ) : null}
        </header>

        <div className={styles.detail}>
          <section className={styles.detailSection}>
            <h4 className={styles.detailLabel}>
              <Info size={13} aria-hidden="true" /> Why
            </h4>
            <p className={styles.detailText}>{row.reason}</p>
          </section>

          {row.evidence.length > 0 ? (
            <div className={styles.numbers}>
              <button
                type="button"
                className={styles.numbersSummary}
                aria-expanded={showEvidence}
                onClick={() => setShowEvidence((open) => !open)}
              >
                <ClipboardList size={13} aria-hidden="true" />
                {showEvidence ? 'Hide the details' : 'See the details'}
                <span className={styles.numbersToggle} aria-hidden="true">
                  {showEvidence ? '−' : '+'}
                </span>
              </button>
              {showEvidence ? (
                <dl className={styles.evidence}>
                  {row.evidence.map((item, index) => (
                    <div
                      key={`${item.label}-${index}`}
                      className={styles.evidenceItem}
                    >
                      <dt>{item.label}</dt>
                      <dd>{item.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          ) : null}

          {row.href ? (
            <div className={styles.detailFooter}>
              <Link href={row.href} className={styles.actionPrimary}>
                {linkLabel(group, row.rule, row.kind)}
                <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            </div>
          ) : null}
        </div>
      </div>
    </article>
  )
}

export function RecommendationsWorkspace({ portal }: { portal: Portal }) {
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all')
  const [query, setQuery] = useState('')

  const load = useCallback(
    () => fetchPrescriptiveRecommendations(portal),
    [portal]
  )
  const { data, loading, isValidating, error, refresh } = useCachedAction(
    buildQueryKey({ module: portal, resource: 'recommendations' }),
    load,
    { staleTime: 60_000 }
  )

  const allRows = useMemo<FlatRow[]>(() => {
    const rows =
      data?.groups.flatMap((group) =>
        group.rows.map((row) => ({ row, group: group.key }))
      ) ?? []
    return sortRows(rows)
  }, [data])

  const filteredRows = useMemo<FlatRow[]>(() => {
    const needle = query.trim().toLowerCase()
    return allRows.filter(({ row }) => {
      if (groupFilter !== 'all' && row.group !== groupFilter) return false
      if (!needle) return true
      return (
        row.title.toLowerCase().includes(needle) ||
        row.subject.toLowerCase().includes(needle)
      )
    })
  }, [allRows, groupFilter, query])

  const hasFilters = groupFilter !== 'all' || query.trim().length > 0

  const clearFilters = () => {
    setGroupFilter('all')
    setQuery('')
  }

  if (loading && !data) {
    return (
      <section className={styles.page} aria-busy="true">
        <div className={styles.content}>
          <div className={styles.skeletonHeader} />
          <div className={styles.skeletonStats}>
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className={styles.skeletonStat} />
            ))}
          </div>
          <div className={styles.skeletonCards}>
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className={styles.skeletonCard} />
            ))}
          </div>
        </div>
      </section>
    )
  }

  if (!data) {
    return (
      <section className={styles.page}>
        <div className={styles.content}>
          <header className={styles.header}>
            <div>
              <h1 className={styles.title}>Recommendations</h1>
              <p className={styles.subtitle}>
                Simple suggestions to keep your records healthy.
              </p>
            </div>
          </header>
          <div className={styles.stateCard}>
            <TriangleAlert size={22} aria-hidden="true" />
            <div>
              <p className={styles.stateTitle}>We couldn&apos;t load your suggestions</p>
              <p className={styles.stateText}>
                {error || 'Please check your connection and try again.'}
              </p>
            </div>
            <button type="button" className={styles.actionPrimary} onClick={refresh}>
              <RefreshCw size={13} aria-hidden="true" />
              Try again
            </button>
          </div>
        </div>
      </section>
    )
  }

  const { counts } = data

  return (
    <section className={styles.page}>
      <div className={styles.content}>
        <header className={styles.header}>
          <div className={styles.headerText}>
            <h1 className={styles.title}>Recommendations</h1>
            <p className={styles.subtitle}>
              Simple suggestions to keep your property and supply records healthy.
            </p>
          </div>
          <div className={styles.headerActions}>
            <span className={styles.updated}>
              <Clock3 size={13} aria-hidden="true" />
              Updated {formatGenerated(data.generatedAt)}
              {isValidating ? <span className={styles.updating}>Checking…</span> : null}
            </span>
            <button
              type="button"
              className={styles.refreshButton}
              onClick={refresh}
              disabled={isValidating}
            >
              <RefreshCw size={13} aria-hidden="true" />
              Refresh
            </button>
          </div>
        </header>

        <div className={styles.introCard}>
          <span className={styles.introIcon} aria-hidden="true">
            <Sparkles size={17} />
          </span>
          <div className={styles.introBody}>
            <p className={styles.introTitle}>
              {counts.total === 0
                ? 'Everything looks good today.'
                : counts.high > 0
                  ? `${counts.high} ${plural(counts.high, 'item needs', 'items need')} attention soon.`
                  : `${counts.total} ${plural(counts.total, 'suggestion', 'suggestions')} to review.`}
            </p>
            <p className={styles.introText}>
              {counts.total === 0
                ? 'This page watches stock levels, asset condition and past usage. When something needs a look, it shows up here.'
                : 'Pick a category or use the search box to focus on one item. Each card tells you what to do next — nothing is changed automatically.'}
            </p>
            <p className={styles.advisoryNote}>
              <ShieldCheck size={13} aria-hidden="true" />
              {portal === 'super-admin'
                ? 'Advisory only — this view covers every asset, stock item, repair, issuance and request across the province.'
                : 'Advisory only — suggestions come from records you handle, plus unserviceable equipment and low-stock items.'}
            </p>
          </div>
        </div>

        {counts.total === 0 ? (
          <div className={styles.stateCard}>
            <CircleCheck size={22} aria-hidden="true" />
            <div>
              <p className={styles.stateTitle}>Nothing needs your attention right now</p>
              <p className={styles.stateText}>
                No record is above its threshold. New suggestions will appear here as
                they come in.
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className={styles.summary}>
              <div className={styles.summaryCard} data-tone="bad">
                <span className={styles.summaryIcon} aria-hidden="true">
                  <TriangleAlert size={16} />
                </span>
                <div>
                  <p className={styles.summaryLabel}>Needs attention</p>
                  <p className={styles.summaryValue}>{counts.high}</p>
                  <p className={styles.summaryMeta}>High priority</p>
                </div>
              </div>
              <div className={styles.summaryCard} data-tone="warn">
                <span className={styles.summaryIcon} aria-hidden="true">
                  <ClipboardList size={16} />
                </span>
                <div>
                  <p className={styles.summaryLabel}>All suggestions</p>
                  <p className={styles.summaryValue}>{counts.total}</p>
                  <p className={styles.summaryMeta}>Across every category</p>
                </div>
              </div>
              <div className={styles.summaryCard} data-tone="info">
                <span className={styles.summaryIcon} aria-hidden="true">
                  <Boxes size={16} />
                </span>
                <div>
                  <p className={styles.summaryLabel}>Categories in use</p>
                  <p className={styles.summaryValue}>
                    {GROUP_ORDER.filter((key) => counts[key] > 0).length}
                  </p>
                  <p className={styles.summaryMeta}>With suggestions to review</p>
                </div>
              </div>
            </div>

            <div className={styles.filters}>
              <div className={styles.filterBlock}>
                <h2 className={styles.filterHeading}>Category</h2>
                <div className={styles.groupTabs} role="group" aria-label="Filter by category">
                  <button
                    type="button"
                    className={styles.groupTab}
                    data-active={groupFilter === 'all'}
                    aria-pressed={groupFilter === 'all'}
                    onClick={() => setGroupFilter('all')}
                  >
                    <GroupIcon group="all" size={14} />
                    <span>All suggestions</span>
                    <span className={styles.chipCount}>{counts.total}</span>
                  </button>
                  {GROUP_ORDER.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={styles.groupTab}
                      data-active={groupFilter === key}
                      aria-pressed={groupFilter === key}
                      onClick={() => setGroupFilter(key)}
                    >
                      <GroupIcon group={key} size={14} />
                      <span>{GROUP_META[key].label}</span>
                      <span className={styles.chipCount}>{counts[key]}</span>
                    </button>
                  ))}
                </div>
                <p className={styles.groupHint}>
                  {groupFilter === 'all'
                    ? 'Everything in one list — pick a category to narrow it down.'
                    : GROUP_META[groupFilter].blurb}
                </p>
              </div>

              <div className={styles.filterRow}>
                <label className={styles.search}>
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search by item name…"
                    aria-label="Search suggestions"
                  />
                  {query ? (
                    <button
                      type="button"
                      className={styles.searchClear}
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  ) : null}
                </label>
              </div>
            </div>

            <div className={styles.resultsHead}>
              <h2 className={styles.resultsTitle}>
                {groupFilter === 'all' ? 'All suggestions' : GROUP_META[groupFilter].label}
              </h2>
              <span className={styles.resultsCount}>
                {filteredRows.length}{' '}
                {plural(filteredRows.length, 'suggestion', 'suggestions')}
                {hasFilters ? ' match your filters' : ''}
              </span>
            </div>

            {filteredRows.length === 0 ? (
              <div className={styles.stateCard}>
                <Search size={22} aria-hidden="true" />
                <div>
                  <p className={styles.stateTitle}>No suggestions match your filters</p>
                  <p className={styles.stateText}>
                    Try a different category or search word.
                  </p>
                </div>
                <button type="button" className={styles.actionPrimary} onClick={clearFilters}>
                  Clear filters
                </button>
              </div>
            ) : (
              <div className={styles.results}>
                {filteredRows.map(({ row, group }) => (
                  <RecommendationCard key={row.id} row={row} group={group} />
                ))}
              </div>
            )}

            {filteredRows.length < counts.total ? (
              <p className={styles.moreNote}>
                Showing {filteredRows.length} of {counts.total}{' '}
                {plural(counts.total, 'suggestion', 'suggestions')}. Some categories only
                list their highest-priority items.
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  )
}
