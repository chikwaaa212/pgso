/**
 * Replacement / disposal recommendations.
 *
 * Rules are deterministic and evidence-carrying. Age is shown as context only;
 * we never invent a category useful life. Disposal is always a review
 * suggestion — this module cannot change an asset status.
 */

import { ageInDays, classifyCondition } from '@/lib/reporting'
import { PRESCRIPTIVE_CONFIG, type PrescriptiveConfig } from './config'
import type { Recommendation } from './types'

export interface PrescriptiveAsset {
  id: string
  propertyNumber: string | null
  /**
   * The asset's own human-facing code (registry "Property No." / QR tag).
   * `property_number` is legacy and mirrors the account code, so the QR code
   * is the real per-asset identifier when present.
   */
  qrCode?: string | null
  description: string | null
  category: string | null
  accountCode: string | null
  accountTitle: string | null
  condition: string | null
  status: string | null
  dateAcquired: string | null
  createdAt: string | null
  recordedCostCents: number | null
  quantity: number | null
  assignedTo: string | null
  assignedToName: string | null
  location: string | null
}

export interface RepairLike {
  assetId: string
  repairDate: string | null
  status: string | null
  costCents: number | null
}

export interface AssetRepairHistory {
  assetId: string
  countInWindow: number
  spendInWindowCents: number
  openCount: number
  lastRepairDate: string | null
}

export const OPEN_REPAIR_STATUSES = new Set(['pending', 'in_progress'])

/** Aggregate repair rows for the replacement rules. Pure. */
export function summarizeRepairs(
  repairs: RepairLike[],
  now: Date = new Date(),
  config: PrescriptiveConfig = PRESCRIPTIVE_CONFIG
): Map<string, AssetRepairHistory> {
  const cutoff = now.getTime() - config.repairWindowDays * 86_400_000
  const out = new Map<string, AssetRepairHistory>()
  for (const repair of repairs) {
    const entry = out.get(repair.assetId) ?? {
      assetId: repair.assetId,
      countInWindow: 0,
      spendInWindowCents: 0,
      openCount: 0,
      lastRepairDate: null,
    }
    const when = repair.repairDate ? Date.parse(repair.repairDate) : NaN
    const inWindow = Number.isFinite(when) && when >= cutoff
    if (inWindow) {
      entry.countInWindow += 1
      if (Number.isFinite(repair.costCents ?? NaN)) {
        entry.spendInWindowCents += Math.max(0, repair.costCents ?? 0)
      }
    }
    if (OPEN_REPAIR_STATUSES.has((repair.status ?? '').toLowerCase())) {
      entry.openCount += 1
    }
    if (
      repair.repairDate &&
      (!entry.lastRepairDate || repair.repairDate > entry.lastRepairDate)
    ) {
      entry.lastRepairDate = repair.repairDate
    }
    out.set(repair.assetId, entry)
  }
  return out
}

function peso(cents: number | null): string {
  if (cents === null || !Number.isFinite(cents)) return 'not recorded'
  const abs = Math.abs(Math.round(cents))
  const sign = cents < 0 ? '-' : ''
  return `${sign}₱${Math.floor(abs / 100).toLocaleString('en-PH')}.${String(abs % 100).padStart(2, '0')}`
}

/**
 * The asset code shown to the reader. The QR/property number is the real
 * per-asset identifier; `property_number` is legacy and holds the account
 * code, so it is only a fallback.
 */
export function assetCode(asset: PrescriptiveAsset): string | null {
  return (
    asset.qrCode?.trim() ||
    asset.propertyNumber?.trim() ||
    asset.accountCode?.trim() ||
    null
  )
}

function assetLabel(asset: PrescriptiveAsset): string {
  return (
    assetCode(asset) ||
    asset.description?.trim() ||
    asset.accountTitle?.trim() ||
    `Asset ${asset.id.slice(0, 8)}`
  )
}

/**
 * Deep link to the asset registry: the row is pre-highlighted and scrolled to,
 * so the reader does not have to search for the property number again.
 * Recommendation rows come from the `assets` table, which the registry lists
 * on its "From added" tab.
 */
function assetsHref(base: string, asset: PrescriptiveAsset): string {
  // `highlight` alone is authoritative: the registry locates the row by id and
  // scrolls to it, so the link cannot be defeated by a search term that does
  // not appear in the visible columns (e.g. a property number stored apart
  // from the identifier/account code).
  return `${base}/assets?${new URLSearchParams({ tab: 'added', highlight: asset.id })}`
}

function ageEvidence(asset: PrescriptiveAsset, now: Date): string {
  const source = asset.dateAcquired ?? asset.createdAt
  if (!source) return 'Acquisition date not recorded'
  const days = ageInDays(source, now)
  return `${days.toLocaleString('en-PH')} days since ${asset.dateAcquired ? 'acquisition' : 'registration'} (context only)`
}

/**
 * Build replacement/disposal recommendations.
 *
 * Precedence per asset:
 * - disposed without disposal paperwork → documentation check (low)
 * - unserviceable with an open repair → compare repair vs replacement (high)
 * - unserviceable without an open repair → disposal review (high)
 * - otherwise repair-heavy → replacement review (medium)
 */
export function buildReplacementRecommendations(
  assets: PrescriptiveAsset[],
  repairsByAsset: Map<string, AssetRepairHistory>,
  disposalDocumentAssetIds: Set<string> = new Set(),
  portalBase = '/personnel',
  now: Date = new Date(),
  config: PrescriptiveConfig = PRESCRIPTIVE_CONFIG
): Recommendation[] {
  const out: Recommendation[] = []
  for (const asset of assets) {
    const history = repairsByAsset.get(asset.id)
    const condition = classifyCondition(asset.condition)
    // Accept the legacy 'retired' value too, so an old row that has not been
    // migrated yet still reads as disposed.
    const status = (asset.status ?? '').toLowerCase()
    const disposed = status === 'disposed' || status === 'retired'
    const label = assetLabel(asset)
    const evidence = [
      { label: 'Property no.', value: asset.propertyNumber ?? 'not recorded' },
      {
        label: 'Condition',
        value: asset.condition?.trim() || 'not recorded',
      },
      { label: 'Status', value: asset.status ?? 'not recorded' },
      { label: 'Age', value: ageEvidence(asset, now) },
      {
        label: 'Repairs in last 12 months',
        value: String(history?.countInWindow ?? 0),
      },
      {
        label: 'Repair spend (12 months)',
        value: peso(history?.spendInWindowCents ?? 0),
      },
      {
        label: 'Recorded cost',
        value: peso(asset.recordedCostCents),
      },
    ]
    if (history?.lastRepairDate) {
      evidence.push({
        label: 'Last repair',
        value: history.lastRepairDate,
      })
    }

    if (disposed) {
      if (!disposalDocumentAssetIds.has(asset.id)) {
        out.push({
          id: `replacement:disposed-docs:${asset.id}`,
          group: 'dispose',
          rule: 'DISPOSED_DOCUMENTATION',
          title: `Attach disposal document — ${label}`,
          subject: asset.description ?? asset.accountTitle ?? label,
          identifier: assetCode(asset),
          priority: 'low',
          reason:
            'Marked disposed, but no disposal or condemnation document is linked to it.',
          action: 'Attach or verify the disposal document on the asset record.',
          href: assetsHref(portalBase, asset),
          evidence,
        })
      }
      continue
    }

    if (condition === 'unserviceable' && (history?.openCount ?? 0) > 0) {
      out.push({
        id: `replacement:repair-or-replace:${asset.id}`,
        group: 'replacement',
        rule: 'REPAIR_OR_REPLACE',
        title: `Get a repair quote — ${label}`,
        subject: asset.description ?? asset.accountTitle ?? label,
        identifier: assetCode(asset),
        priority: 'high',
        reason:
          `Unserviceable with ${history?.openCount ?? 0} open repair ticket(s). ` +
          `Repair spend: ${peso(history?.spendInWindowCents ?? 0)}; recorded cost: ${peso(asset.recordedCostCents)}.`,
        action:
          'Compare the repair quote with a replacement unit, then decide.',
        href: assetsHref(portalBase, asset),
        evidence,
      })
      continue
    }

    if (condition === 'unserviceable') {
      out.push({
        id: `replacement:dispose:${asset.id}`,
        group: 'dispose',
        rule: 'DISPOSE_UNSERVICEABLE',
        title: `Review for disposal — ${label}`,
        subject: asset.description ?? asset.accountTitle ?? label,
        identifier: assetCode(asset),
        priority: 'high',
        reason:
          `Condition recorded as "${asset.condition ?? 'unserviceable'}" with no open repair ticket. ` +
          `Recorded cost: ${peso(asset.recordedCostCents)}.`,
        action: 'Start the disposal or condemnation process.',
        href: assetsHref(portalBase, asset),
        evidence,
      })
      continue
    }

    const repairHeavy =
      (history?.countInWindow ?? 0) >= config.repairCountThreshold
    const costHeavy =
      (history?.spendInWindowCents ?? 0) > 0 &&
      (asset.recordedCostCents ?? 0) > 0 &&
      (history?.spendInWindowCents ?? 0) >=
        (asset.recordedCostCents ?? 0) * config.repairCostRatio
    if (repairHeavy || costHeavy) {
      const why = repairHeavy
        ? `${history?.countInWindow} repairs in the last 12 months reached the ${config.repairCountThreshold}-repair threshold`
        : `repair spend (${peso(history?.spendInWindowCents ?? 0)}) reached at least ${Math.round(config.repairCostRatio * 100)}% of the recorded cost (${peso(asset.recordedCostCents)})`
      out.push({
        id: `replacement:repair-heavy:${asset.id}`,
        group: 'replacement',
        rule: 'REPLACE_REPAIR_HEAVY',
        title: `Replace soon — ${label}`,
        subject: asset.description ?? asset.accountTitle ?? label,
        identifier: assetCode(asset),
        priority: 'medium',
        reason: `Repair-heavy: ${why}. A replacement is likely cheaper than another repair.`,
        action:
          'Compare the next repair quote with a replacement unit.',
        href: assetsHref(portalBase, asset),
        evidence,
      })
    }
  }
  return out
}
