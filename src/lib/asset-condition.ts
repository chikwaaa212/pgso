/**
 * Registry status/condition invariants shared by the asset list, the detail
 * view and every write path.
 *
 * Disposal is terminal: a disposed asset can never be serviceable again, so
 * its condition reads (and is stored as) "unserviceable" even when a legacy
 * row still carries "serviceable". Pure module (no server-only, no DB) so
 * both client pages and server actions can import it directly.
 */

import { classifyCondition } from './reporting'

/** True for the terminal registry states that mean the item is gone. */
export function isDisposedAssetStatus(
  status: string | null | undefined
): boolean {
  const key = String(status ?? '').trim().toLowerCase()
  return (
    key === 'disposed' ||
    key === 'retired' ||
    key.includes('disposed') ||
    key.includes('retired') ||
    key.includes('condemned')
  )
}

/**
 * Condition to show/store for an asset. Disposed records always resolve to
 * "unserviceable" no matter what the stored condition says.
 */
export function resolveAssetCondition(
  condition: string | null | undefined,
  status: string | null | undefined
): string | null {
  if (isDisposedAssetStatus(status)) return 'unserviceable'
  return condition ?? null
}

/** True when an asset/unit must be treated as out of service. */
export function isAssetUnserviceable(
  condition: string | null | undefined,
  status?: string | null
): boolean {
  return (
    isDisposedAssetStatus(status) ||
    classifyCondition(condition) === 'unserviceable'
  )
}
