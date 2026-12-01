/**
 * Per-asset "situation" shown to the employee in the Assigned page Status
 * column: a single human-facing state that folds the registry status together
 * with work in flight (open repair ticket, pending transfer/disposal request).
 *
 * The registry `status` alone is ambiguous: an asset can still read
 * "available" while the employee holds it, and it does not move to
 * "maintenance" until someone edits it by hand. Requests and repair tickets
 * are the source of truth for what is actually happening to the item.
 * Pure module (no server-only, no DB) so it can be unit tested directly.
 */

import {
  classifyAvailability,
  normalizeAssetStatus,
} from './reporting'

export type AssetSituationTone = 'ok' | 'info' | 'warn' | 'bad' | 'neutral'

export interface AssetSituation {
  /** Stable key for tests / data attributes. */
  key:
    | 'disposed'
    | 'lost'
    | 'for-disposal'
    | 'under-repair'
    | 'for-repair'
    | 'for-return'
    | 'for-transfer'
    | 'transferred'
    | 'returned'
    | 'not-held'
    | 'consumable'
    | 'in-my-hand'
  label: string
  tone: AssetSituationTone
}

export interface AssetSituationFlags {
  /** A repair ticket for this asset is still pending / in progress. */
  openRepair?: boolean
  /** The employee has a pending repair request not yet turned into a ticket. */
  pendingRepair?: boolean
  /** The employee has a pending transfer request for this asset. */
  pendingTransfer?: boolean
  /** The employee has a pending return request for this asset. */
  pendingReturn?: boolean
  /** The employee has a pending disposal request for this asset. */
  pendingDisposal?: boolean
  /** The item reached the employee through a recorded transfer. */
  transferredToMe?: boolean
  /** A completed return request gave this item back to PGSO. */
  returned?: boolean
  /** The item is no longer in the employee's custody (history row). */
  notHeld?: boolean
}

/**
 * Resolve the display situation. Order matters: a terminal registry state
 * (disposed / lost) wins over any stale open request, and a pending disposal
 * outranks a pending transfer/repair because the item is leaving the registry.
 */
export function assetSituation(
  asset: {
    kind: 'asset' | 'stock'
    status?: string | null
  },
  flags: AssetSituationFlags = {}
): AssetSituation {
  if (asset.kind === 'stock') {
    return { key: 'consumable', label: 'Consumable', tone: 'info' }
  }

  const key = normalizeAssetStatus(asset.status)
  if (key !== 'unspecified') {
    if (key.includes('disposed') || key.includes('retired') || key.includes('condemned')) {
      return { key: 'disposed', label: 'Disposed', tone: 'neutral' }
    }
    if (key.includes('lost')) {
      return { key: 'lost', label: 'Lost', tone: 'bad' }
    }
  }

  if (flags.pendingDisposal) {
    return { key: 'for-disposal', label: 'For disposal', tone: 'warn' }
  }
  if (flags.openRepair) {
    return { key: 'under-repair', label: 'Under repair', tone: 'warn' }
  }
  if (flags.pendingRepair) {
    return { key: 'for-repair', label: 'For repair', tone: 'warn' }
  }
  if (flags.pendingReturn) {
    return { key: 'for-return', label: 'For return', tone: 'info' }
  }
  if (flags.pendingTransfer) {
    return { key: 'for-transfer', label: 'For transfer', tone: 'info' }
  }

  // Registry "maintenance" with no open ticket still reads as under repair.
  if (classifyAvailability(asset.status) === 'unavailable' && key !== 'unspecified') {
    if (key.includes('maintenance') || key.includes('repair')) {
      return { key: 'under-repair', label: 'Under repair', tone: 'warn' }
    }
  }

  if (flags.notHeld) {
    return flags.returned
      ? { key: 'returned', label: 'Returned', tone: 'neutral' }
      : { key: 'not-held', label: 'Not in your custody', tone: 'neutral' }
  }

  if (flags.transferredToMe) {
    return { key: 'transferred', label: 'Transferred to me', tone: 'info' }
  }
  // The row only exists because the asset is assigned to (held by) the
  // employee, so a blank/"available" registry status still means it is in
  // their custody — show that plainly instead of "ready to issue".
  return { key: 'in-my-hand', label: 'In my hand', tone: 'ok' }
}
