import 'server-only'

import prisma from '@/lib/prisma'
import { isDisposedAssetStatus } from '@/lib/asset-condition'

/**
 * Registry assets the employee currently holds, with a returnable quantity.
 *
 * Custody lives in exactly two places:
 * - `assets.assigned_to = employee` (registry assignment), and
 * - an `asset_units` piece assigned to the employee (per-piece tracking).
 *
 * This matches the employee Assigned page, so the return picker and the page
 * that says "In my hand" can never disagree. An issuance document is history,
 * not custody: a returned / reassigned / disposed item keeps its PAR/ICS line
 * forever, so docs are deliberately NOT treated as custody here.
 *
 * Disposed / lost items are never returnable.
 */
export async function getHeldAssetQuantities(
  employeeId: string
): Promise<Map<string, number>> {
  const empty = new Map<string, number>()
  if (!employeeId) return empty

  const [assigned, unitGroups] = await Promise.all([
    prisma.asset
      .findMany({
        where: { assigned_to: employeeId },
        select: { id: true },
      })
      .catch(() => [] as { id: string }[]),
    prisma.assetUnit
      .groupBy({
        by: ['asset_id'],
        where: {
          assigned_to: employeeId,
          status: 'assigned',
          asset_id: { not: null },
        },
        _count: { _all: true },
      })
      .catch(
        () => [] as { asset_id: string | null; _count: { _all: number } }[]
      ),
  ])

  const unitCount = new Map<string, number>()
  for (const row of unitGroups) {
    if (row.asset_id) unitCount.set(row.asset_id, row._count._all)
  }

  const candidates = [...new Set([...assigned.map((a) => a.id), ...unitCount.keys()])]
  if (candidates.length === 0) return empty

  const rows = await prisma.asset
    .findMany({
      where: { id: { in: candidates } },
      select: { id: true, status: true },
    })
    .catch(() => [])

  const held = new Map<string, number>()
  for (const a of rows) {
    if (isDisposedAssetStatus(a.status)) continue
    if (String(a.status ?? '').toLowerCase().includes('lost')) continue
    // A lot with recorded pieces is returnable piece-by-piece; a legacy lot
    // without piece records is still one returnable item.
    held.set(a.id, Math.max(1, unitCount.get(a.id) ?? 0))
  }
  return held
}
