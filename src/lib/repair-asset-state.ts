/**
 * Registry status/condition an asset should hold for a repair ticket's state.
 *
 * The repair flow keeps two records in step:
 * - open ticket (pending / in progress) → the item is out of service
 * - completed → the item returns to service (still held → "in use")
 *
 * Pure module (no server-only, no DB) so it can be unit tested directly and
 * reused by the repairs actions.
 */

import { isDisposedAssetStatus } from './asset-condition'

export interface AssetStateForRepair {
  status: string
  condition: string
}

/**
 * Target asset state for a ticket status, or null when the registry record
 * must be left alone (terminal disposal, or a ticket status that has no
 * registry meaning).
 */
export function assetStateForRepair(input: {
  /** New ticket status. */
  status: string
  /** Current registry status of the linked asset. */
  assetStatus?: string | null
  /** Holder on the registry record (restored to "in use" after repair). */
  assignedTo?: string | null
  /** Other tickets for the same item that are still open. */
  otherOpenTickets?: number
}): AssetStateForRepair | null {
  // Disposal is terminal — a repair never resurrects a disposed record.
  if (isDisposedAssetStatus(input.assetStatus)) return null

  if (input.status === 'pending' || input.status === 'in_progress') {
    return { status: 'maintenance', condition: 'unserviceable' }
  }

  if (input.status !== 'completed') return null
  // Another ticket for the same item is still open — it stays out of service.
  if ((input.otherOpenTickets ?? 0) > 0) return null
  return {
    status: input.assignedTo ? 'in use' : 'available',
    condition: 'serviceable',
  }
}
