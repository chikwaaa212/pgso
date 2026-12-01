'use server'

import { revalidatePath as nextRevalidatePath } from 'next/cache'

// Every Next.js revalidation also busts the Upstash personnel cache so
// Redis never serves stale lists after a write (fire-and-forget).
// Narrow: repair writes touch repairs/dashboard/documents only.
function revalidatePath(path: string) {
  nextRevalidatePath(path)
  void import('@/lib/personnel-cache')
    .then((m) => m.bustPersonnelScopes(['repairs', 'dashboard', 'documents']))
    .catch(() => {})
}
import { createClient } from '@/lib/supabase/server'
import prisma from '@/lib/prisma'
import { writeAuditLog } from '@/lib/audit'
import { getPersonnelScope, requirePersonnelScope } from '@/lib/personnel-scope'
import { normalizeCustomBag } from '@/lib/custom-bag'
import { isDisposedAssetStatus } from '@/lib/asset-condition'
import { assetStateForRepair } from '@/lib/repair-asset-state'
import { REPAIR_STATUSES, type RepairStatus } from './repair-types'

export interface RepairRow {
  id: string
  asset_id: string
  asset_label: string | null
  account_code: string | null
  account_title: string | null
  asset_type: string | null
  reported_by: string
  reporter_name: string
  repair_date: string
  description: string
  status: string | null
  cost: number | null
  technician: string | null
  created_at: string | null
  created_by?: string | null
}

export interface RepairAssetOption {
  id: string
  label: string
  account_code: string | null
  account_title: string | null
  asset_type: string | null
  location: string | null
  status: string | null
  /** How the registry tracks the item — drives the picker grouping. */
  kind?: 'asset' | 'stock'
  /** Units on hand for stock lots (null for registered assets). */
  quantity?: number | null
}

export interface RepairEmployeeOption {
  id: string
  full_name: string
}

function assetLabel(a: {
  qr_code: string | null
  account_code: string | null
  article: string | null
  description: string | null
}): string {
  const bits = [a.qr_code ?? a.account_code, a.article, a.description].filter(
    Boolean
  ) as string[]
  return bits.length > 0 ? bits.join(' — ').slice(0, 80) : 'Asset'
}

/**
 * Account titles for stock items. Inventory has no title/name columns: a
 * passed inspection stores the delivery's catalog title in `custom_fields`,
 * and older rows only resolve through Master Data by account code (exact
 * code first, then the base of a generated `<base>-NNNN` sequence).
 */
async function accountTitleForCodes(
  codes: (string | null | undefined)[]
): Promise<Map<string, { title: string | null; assetType: string | null }>> {
  const out = new Map<string, { title: string | null; assetType: string | null }>()
  const clean = [...new Set(codes.map((c) => String(c ?? '').trim()).filter(Boolean))]
  if (clean.length === 0) return out
  const bases = new Set(clean)
  for (const code of clean) {
    const seq = /^(.+)-(\d{1,6})$/.exec(code)
    if (seq) bases.add(seq[1])
  }
  const rows = await prisma.accountCatalog
    .findMany({
      where: {
        status: 'active',
        OR: [...bases].map((base) => ({
          account_code: { equals: base, mode: 'insensitive' as const },
        })),
      },
      select: { account_code: true, account_title: true, account_name: true, asset_type: true },
    })
    .catch(() => [])
  const byCode = new Map(
    rows.map((r) => [
      r.account_code.trim().toLowerCase(),
      { title: r.account_title ?? r.account_name ?? null, assetType: r.asset_type ?? null },
    ])
  )
  for (const code of clean) {
    const seq = /^(.+)-(\d{1,6})$/.exec(code)
    const hit =
      byCode.get(code.toLowerCase()) ??
      (seq ? byCode.get(seq[1].toLowerCase()) : undefined)
    if (hit) out.set(code, hit)
  }
  return out
}

/** Slim asset labels for the current window only (never full-table scans). */
async function getRepairLabelMap(
  assetIds: string[]
): Promise<
  Map<string, { label: string; account_code: string | null; account_title: string | null; category: string | null }>
> {
  const ids = [...new Set(assetIds.filter(Boolean))]
  if (ids.length === 0) return new Map()
  const [assetRows, stockRows] = await Promise.all([
    prisma.asset
      .findMany({
        where: { id: { in: ids } },
        select: { id: true, qr_code: true, account_code: true, article: true, description: true, account_title: true, account_name: true, category: true },
      })
      .catch(() => [] as { id: string; qr_code: string | null; account_code: string | null; article: string | null; description: string | null; account_title: string | null; account_name: string | null; category: string | null }[]),
    prisma.inventoryItem
      .findMany({ where: { id: { in: ids } }, select: { id: true, item_name: true, account_code: true, category: true } })
      .catch(() => [] as { id: string; item_name: string; account_code: string | null; category: string | null }[]),
  ])
  const map = new Map<string, { label: string; account_code: string | null; account_title: string | null; category: string | null }>()
  for (const a of assetRows) {
    map.set(a.id, {
      label: assetLabel(a),
      account_code: a.account_code,
      account_title: a.account_title ?? a.account_name,
      category: a.category,
    })
  }
  for (const s of stockRows) {
    if (!map.has(s.id)) {
      map.set(s.id, {
        label: assetLabel({ qr_code: null, account_code: s.account_code, article: s.item_name, description: null }),
        account_code: s.account_code,
        account_title: null,
        category: s.category,
      })
    }
  }
  return map
}

export interface RepairsPageOpts {
  page?: number
  pageSize?: number
  q?: string
  status?: string
}

export async function getRepairs(): Promise<RepairRow[]> {
  const { rows } = await getRepairsPage({ page: 1, pageSize: 500 })
  return rows
}

export async function getRepairsPage(
  opts: RepairsPageOpts = {}
): Promise<{ rows: RepairRow[]; total: number }> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  const page = Math.floor(Number(opts.page)) >= 1 ? Math.min(Math.floor(Number(opts.page)), 1000) : 1
  // Up to 1000 so the Personnel list can load one window and search/filter
  // instantly in memory (same pattern as assets/stocks). Admin callers still
  // pass PAGE_SIZE for a normal server window.
  const pageSize = Number.isFinite(Number(opts.pageSize))
    ? Math.min(Math.max(Math.floor(Number(opts.pageSize)), 1), 1000)
    : 10
  const q = (opts.q ?? '').trim().slice(0, 120)
  const status = (opts.status ?? 'all').trim()
  // v2 = strict owner filter (created_by = me). Bumps the cache key so the
  // pre-fix payload (which included legacy NULL rows for everyone) is
  // never served after deploy.
  return withScopedCache('personnel:repairs', 30, async () => {
  try {
    // Strict own-data for personnel: only tickets this login created
    // (manual logs) or auto-tickets routed to them as the request
    // recipient (see setRequestStatus). No legacy-NULL fallback — a NULL
    // owner must never leak another user's ticket. Super_admin sees all.
    const scope = await getPersonnelScope()
    if (scope.isEmpty || !scope.userId) return { rows: [], total: 0 }
    const me = scope.userId
    const offset = (page - 1) * pageSize
    const like = q ? `%${q}%` : null
    interface RepairDbRow {
      id: string
      asset_id: string
      reported_by: string
      repair_date: Date | string
      description: string
      status: string | null
      cost: unknown
      technician: string | null
      created_at: Date | string | null
      created_by: string | null
    }
    const statusFilter = status !== 'all' ? status : null
    // Composed filter: owner + status + text search across the ticket,
    // reporter name, and linked asset/stock labels (single query shape for
    // page + count, instead of 8 branch queries).
    const { Prisma } = await import('@prisma/client')
    const repairConds: InstanceType<typeof Prisma.Sql>[] = []
    if (!scope.isSuperAdmin) repairConds.push(Prisma.sql`r.created_by = ${me}::uuid`)
    if (statusFilter) repairConds.push(Prisma.sql`r.status = ${statusFilter}`)
    if (like) {
      repairConds.push(Prisma.sql`(
        r.description ILIKE ${like} OR r.technician ILIKE ${like} OR r.status ILIKE ${like}
        OR p.full_name ILIKE ${like}
        OR a.article ILIKE ${like} OR a.account_code ILIKE ${like} OR a.account_title ILIKE ${like}
        OR s.item_name ILIKE ${like} OR s.account_code ILIKE ${like}
      )`)
    }
    const repairWhere =
      repairConds.length > 0 ? Prisma.sql`WHERE ${Prisma.join(repairConds, ' AND ')}` : Prisma.empty
    const repairJoins = Prisma.sql`
      FROM repairs r
      LEFT JOIN profiles p ON p.id = r.reported_by
      LEFT JOIN assets a ON a.id = r.asset_id
      LEFT JOIN inventory s ON s.id = r.asset_id AND a.id IS NULL`
    async function queryPage(): Promise<RepairDbRow[]> {
      return prisma.$queryRaw<RepairDbRow[]>`
        SELECT r.id::text AS id, r.asset_id::text AS asset_id,
               r.reported_by::text AS reported_by, r.repair_date, r.description,
               r.status, r.cost, r.technician, r.created_at,
               r.created_by::text AS created_by
        ${repairJoins} ${repairWhere}
        ORDER BY r.created_at DESC LIMIT ${pageSize} OFFSET ${offset}`
    }
    async function queryCount(): Promise<number> {
      try {
        const r = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count ${repairJoins} ${repairWhere}`
        return Number(r[0]?.count ?? 0)
      } catch {
        return 0
      }
    }
    let repairRows: RepairDbRow[]
    let total = 0
    try {
      ;[repairRows, total] = await Promise.all([queryPage(), queryCount()])
    } catch {
      // Column missing (migration not applied yet) → fail closed for
      // personnel: returning everything would leak other users' tickets.
      if (!scope.isSuperAdmin) return { rows: [], total: 0 }
      const fallback = await prisma.repair.findMany({
        orderBy: { created_at: 'desc' },
        take: pageSize,
        skip: offset,
        select: { id: true, asset_id: true, reported_by: true, repair_date: true, description: true, status: true, cost: true, technician: true, created_at: true },
      })
      repairRows = fallback.map((r) => ({ ...r, created_by: null }))
      total = await prisma.repair.count().catch(() => fallback.length)
    }
    if (repairRows.length === 0) return { rows: [], total }
    const reporterIds = [...new Set(repairRows.map((r) => r.reported_by).filter(Boolean))]
    const [profiles, labelMap] = await Promise.all([
      reporterIds.length > 0
        ? prisma.profile.findMany({ where: { id: { in: reporterIds } }, select: { id: true, full_name: true } })
        : Promise.resolve([] as { id: string; full_name: string | null }[]),
      getRepairLabelMap(repairRows.map((r) => r.asset_id)),
    ])

    const names = new Map(profiles.map((p) => [p.id, p.full_name ?? '—']))

    const rows = repairRows.map((r) => {
      const a = labelMap.get(r.asset_id)
      const repairDate =
        r.repair_date instanceof Date
          ? r.repair_date.toISOString().slice(0, 10)
          : new Date(r.repair_date).toISOString().slice(0, 10)
      const createdAt = !r.created_at
        ? null
        : r.created_at instanceof Date
          ? r.created_at.toISOString()
          : new Date(r.created_at).toISOString()
      return {
        id: r.id,
        asset_id: r.asset_id,
        asset_label: a?.label ?? null,
        account_code: a?.account_code ?? null,
        account_title: a?.account_title ?? null,
        asset_type: a?.category ?? null,
        reported_by: r.reported_by,
        reporter_name: names.get(r.reported_by) ?? 'Unknown employee',
        repair_date: repairDate,
        description: r.description,
        status: r.status,
        cost: r.cost != null ? Number(r.cost) : null,
        technician: r.technician,
        created_at: createdAt,
        created_by: r.created_by,
      }
    })
    return { rows, total }
  } catch (e) {
    console.error('[getRepairs]', e)
    return { rows: [], total: 0 }
  }
  }, { v: 2, page, pageSize, q, status })
}

export async function getRepair(id: string): Promise<RepairRow | null> {
  try {
    if (!id?.trim()) return null
    const scope = await getPersonnelScope()
    if (scope.isEmpty || !scope.userId) return null
    interface RepairDbRow {
      id: string
      asset_id: string
      reported_by: string
      repair_date: Date | string
      description: string
      status: string | null
      cost: unknown
      technician: string | null
      created_at: Date | string | null
      created_by: string | null
    }
    let found: RepairDbRow | null = null
    try {
      const rows = scope.isSuperAdmin
        ? await prisma.$queryRaw<RepairDbRow[]>`
          SELECT id::text AS id, asset_id::text AS asset_id,
                 reported_by::text AS reported_by, repair_date, description,
                 status, cost, technician, created_at,
                 created_by::text AS created_by
          FROM repairs WHERE id = ${id}::uuid LIMIT 1`
        : await prisma.$queryRaw<RepairDbRow[]>`
          SELECT id::text AS id, asset_id::text AS asset_id,
                 reported_by::text AS reported_by, repair_date, description,
                 status, cost, technician, created_at,
                 created_by::text AS created_by
          FROM repairs WHERE id = ${id}::uuid AND created_by = ${scope.userId}::uuid LIMIT 1`
      found = rows[0] ?? null
    } catch {
      return null
    }
    if (!found) return null
    const [profiles, labelMap] = await Promise.all([
      prisma.profile.findMany({ where: { id: { in: [found.reported_by] } }, select: { id: true, full_name: true } }).catch(() => []),
      getRepairLabelMap([found.asset_id]),
    ])
    const a = labelMap.get(found.asset_id)
    const name = profiles[0]?.full_name ?? 'Unknown employee'
    const repairDate =
      found.repair_date instanceof Date
        ? found.repair_date.toISOString().slice(0, 10)
        : new Date(found.repair_date).toISOString().slice(0, 10)
    const createdAt = !found.created_at
      ? null
      : found.created_at instanceof Date
        ? found.created_at.toISOString()
        : new Date(found.created_at).toISOString()
    return {
      id: found.id,
      asset_id: found.asset_id,
      asset_label: a?.label ?? null,
      account_code: a?.account_code ?? null,
      account_title: a?.account_title ?? null,
      asset_type: a?.category ?? null,
      reported_by: found.reported_by,
      reporter_name: name,
      repair_date: repairDate,
      description: found.description,
      status: found.status,
      cost: found.cost != null ? Number(found.cost) : null,
      technician: found.technician,
      created_at: createdAt,
      created_by: found.created_by,
    }
  } catch (e) {
    console.error('[getRepair]', e)
    return null
  }
}

export async function getRepairFormOptions(
  opts: { q?: string } = {}
): Promise<{
  assets: RepairAssetOption[]
  employees: RepairEmployeeOption[]
}> {
  const q = String(opts.q ?? '').trim().slice(0, 60)
  const { withCache, cacheKey } = await import('@/lib/personnel-cache')
  const { PAGE_SIZE } = await import('@/lib/constants')
  return withCache(cacheKey('personnel:repair-form-options:v3', { q }), 60, async () => {
    try {
      // Empty query returns the full picker window; typing narrows the DB
      // search. Repairs can target either a registered asset or a stock item
      // from the inventory, so both pick-lists must be searched.
      const pickLimit = q === '' ? PAGE_SIZE * 50 : PAGE_SIZE
      const assetWhere =
        q !== ''
          ? {
              OR: [
                { article: { contains: q, mode: 'insensitive' as const } },
                { description: { contains: q, mode: 'insensitive' as const } },
                { account_code: { contains: q, mode: 'insensitive' as const } },
                { account_title: { contains: q, mode: 'insensitive' as const } },
                { qr_code: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}
      const stockWhere =
        q !== ''
          ? {
              OR: [
                { item_name: { contains: q, mode: 'insensitive' as const } },
                { account_code: { contains: q, mode: 'insensitive' as const } },
                { category: { contains: q, mode: 'insensitive' as const } },
                { location: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}
      const [profiles, assetRows, stockRows] = await Promise.all([
        prisma.profile.findMany({
          where: { status: 'active', role: 'employee' },
          orderBy: { full_name: 'asc' },
          select: { id: true, full_name: true },
        }),
        // Slim pick-list: labels only, no QR / custom-bag fan-out.
        prisma.asset
          .findMany({
            where: assetWhere,
            orderBy: { created_at: 'desc' },
            take: pickLimit,
            select: {
              id: true,
              qr_code: true,
              account_code: true,
              article: true,
              description: true,
              account_title: true,
              account_name: true,
              category: true,
              location: true,
              status: true,
            },
          })
          .catch(() => []),
        // Stock items live in `inventory`, not `assets` — this is why the
        // pick-list previously looked empty when the registry was stocked
        // from passed inspections.
        prisma.inventoryItem
          .findMany({
            where: stockWhere,
            orderBy: { item_name: 'asc' },
            take: pickLimit,
            select: {
              id: true,
              item_name: true,
              account_code: true,
              category: true,
              location: true,
              quantity: true,
              custom_fields: true,
            },
          })
          .catch(() => []),
      ])

      // Only lots with units on hand can be sent for repair — depleted
      // stock rows (0 on hand) are hidden from the pick list. A row whose id
      // is also a registry asset is listed once, as the asset.
      const assetIds = new Set(assetRows.map((a) => a.id))
      const inStockRows = stockRows.filter(
        (s) => s.quantity > 0 && !assetIds.has(s.id)
      )

      // Stock rows carry no title/name columns — resolve them from the
      // inspection's custom-field bag, then Master Data by account code.
      const stockTitles = await accountTitleForCodes(
        inStockRows.map((s) => s.account_code)
      )

      return {
        employees: profiles.map((p) => ({
          id: p.id,
          full_name: p.full_name ?? 'Unnamed',
        })),
        assets: [
          ...assetRows.map((a) => ({
            id: a.id,
            label: assetLabel(a),
            account_code: a.account_code,
            account_title: a.account_title ?? a.account_name,
            asset_type: a.category,
            location: a.location,
            status: a.status,
            kind: 'asset' as const,
            quantity: null,
          })),
          ...inStockRows.map((s) => {
            const bag = normalizeCustomBag(s.custom_fields)
            const catalog = s.account_code
              ? stockTitles.get(String(s.account_code).trim())
              : undefined
            const bagTitle =
              bag.account_title?.trim() || bag.account_name?.trim() || null
            return {
              id: s.id,
              label: assetLabel({
                qr_code: null,
                account_code: s.account_code,
                article: s.item_name,
                description: null,
              }),
              account_code: s.account_code,
              account_title: bagTitle ?? catalog?.title ?? null,
              asset_type: s.category ?? catalog?.assetType ?? null,
              location: s.location,
              status: s.quantity > 0 ? 'available' : 'out of stock',
              kind: 'stock' as const,
              quantity: s.quantity,
            }
          }),
        ],
      }
    } catch (e) {
      console.error('[getRepairFormOptions]', e)
      return { assets: [], employees: [] }
    }
  })
}

/**
 * Keep the registry status in step with a ticket's lifecycle. Repair logging
 * already marks the item out of service (maintenance + unserviceable); this
 * closes the loop when the ticket is completed or reopened:
 * - pending / in_progress → Maintenance + Unserviceable
 * - completed → back in service (Available, or In use when still held)
 * Disposed records stay terminal. Best-effort — a stale registry status must
 * never block the ticket write itself.
 */
async function syncAssetForRepairStatus(repairId: string, status: string) {
  try {
    const ticket = await prisma.repair.findUnique({
      where: { id: repairId },
      select: { asset_id: true },
    })
    // Not a registered asset (stock lot) — nothing to do.
    if (!ticket?.asset_id) return
    const asset = await prisma.asset.findUnique({
      where: { id: ticket.asset_id },
      select: { id: true, status: true, assigned_to: true },
    })
    if (!asset) return
    const open =
      status === 'completed'
        ? await prisma.repair.count({
            where: {
              asset_id: asset.id,
              id: { not: repairId },
              status: { in: ['pending', 'in_progress'] },
            },
          })
        : 0
    const next = assetStateForRepair({
      status,
      assetStatus: asset.status,
      assignedTo: asset.assigned_to,
      otherOpenTickets: open,
    })
    if (!next) return
    await prisma.asset
      .update({ where: { id: asset.id }, data: next })
      .catch(() => null)
  } catch (e) {
    console.error('[syncAssetForRepairStatus]', e)
  }
}

export interface RepairState {
  success?: boolean
  error?: string
}

export interface CreateRepairInput {
  assetId: string
  employeeId: string
  repairDate: string
  description: string
  technician?: string
  cost?: string
}

export async function createRepair(
  input: CreateRepairInput
): Promise<RepairState> {
  const assetId = input.assetId?.trim() ?? ''
  const employeeId = input.employeeId?.trim() ?? ''
  const description = input.description?.trim() ?? ''
  const technician = input.technician?.trim() || null
  const costRaw = input.cost?.trim() ?? ''

  if (!assetId) return { error: 'Select the asset to repair.' }
  if (!employeeId) return { error: 'Select who reported the issue.' }
  if (!description) return { error: 'Describe the issue.' }

  const repairDate = input.repairDate ? new Date(input.repairDate) : new Date()
  if (Number.isNaN(repairDate.getTime()))
    return { error: 'Enter a valid repair date.' }

  let cost: number | null = null
  if (costRaw !== '') {
    const n = Number(costRaw)
    if (!Number.isFinite(n) || n < 0)
      return { error: 'Cost must be zero or more.' }
    cost = n
  }

  try {
    // Explicit role gate: the dialog is now mounted in the super-admin portal
    // too, so "signed in" is not enough — only personnel/super admins may log
    // repairs, and employees must never reach this write.
    const scope = await requirePersonnelScope()
    const actorId = scope.userId
    if (!actorId) return { error: 'You must be signed in to log a repair.' }

    // `repairs.asset_id` may point at a registered asset OR a stock item
    // from the inventory (inspected/stocked deliveries live in `inventory`,
    // not `assets`). Accept either so the picker's stock entries can be
    // logged. Non-UUID input throws inside Prisma — treat as "not found".
    const [asset, stockItem, employee] = await Promise.all([
      prisma.asset
        .findUnique({ where: { id: assetId }, select: { id: true, status: true } })
        .catch(() => null),
      prisma.inventoryItem
        .findUnique({ where: { id: assetId }, select: { id: true } })
        .catch(() => null),
      prisma.profile.findUnique({
        where: { id: employeeId },
        select: { id: true, role: true, status: true },
      }),
    ])
    if (!asset && !stockItem)
      return { error: 'That item is no longer available. Pick another one.' }
    if (!employee)
      return { error: 'That employee is no longer available. Pick another one.' }

    // Logging a repair takes the item out of service while the ticket is open.
    // Disposed records stay terminal — a repair never resurrects them.
    if (asset && !isDisposedAssetStatus(asset.status)) {
      await prisma.asset
        .update({
          where: { id: assetId },
          data: { status: 'maintenance', condition: 'unserviceable' },
        })
        .catch(() => null)
    }

    // Raw insert carries created_by even when the generated client predates migration 16.
    try {
      const { randomUUID } = await import('crypto')
      await prisma.$executeRaw`
        INSERT INTO repairs (id, asset_id, reported_by, repair_date, description, technician, cost, status, created_by)
        VALUES (${randomUUID()}::uuid, ${assetId}::uuid, ${employeeId}::uuid, ${repairDate}::date, ${description}, ${technician}, ${cost}, 'pending', ${actorId}::uuid)`
    } catch {
      // Column missing (migration not applied yet) → legacy insert without owner.
      await prisma.repair.create({
        data: {
          asset_id: assetId,
          reported_by: employeeId,
          repair_date: repairDate,
          description,
          technician,
          cost,
          status: 'pending',
        },
      })
    }
  } catch (e) {
    console.error('[createRepair]', e)
    return { error: 'Failed to log the repair. Please try again.' }
  }

  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (user) {
      await writeAuditLog({
        userId: user.id,
        action: 'repair:create',
        module: 'repairs',
        details: {
          purpose: description,
          summary: `Repair ticket for asset ${assetId.slice(0, 8).toUpperCase()}${technician ? ` · ${technician}` : ''}`,
          reference_id: assetId,
        },
      })
    }
  } catch {
    // best-effort only
  }

  // Await the Redis bust BEFORE reporting success: otherwise the client's
  // immediate refetch wins the race, serves pre-write rows, and re-caches
  // them as fresh (same pattern as requests / deliveries writes).
  const { bustPersonnelScopes } = await import('@/lib/personnel-cache')
  await bustPersonnelScopes(['repairs', 'dashboard', 'documents', 'assets', 'inventory'])
  revalidatePath('/personnel/repairs')
  revalidatePath('/personnel/assets')
  revalidatePath('/personnel/dashboard')
  return { success: true }
}

export interface UpdateRepairInput {
  repairDate: string
  description: string
  technician?: string
  cost?: string
  status: string
}

export async function updateRepair(
  id: string,
  input: UpdateRepairInput
): Promise<RepairState> {
  if (!id) return { error: 'Missing repair id.' }
  if (!REPAIR_STATUSES.includes(input.status as RepairStatus))
    return { error: 'Select a valid status.' }

  const description = input.description?.trim() ?? ''
  if (!description) return { error: 'Describe the issue.' }

  const repairDate = input.repairDate ? new Date(input.repairDate) : null
  if (!repairDate || Number.isNaN(repairDate.getTime()))
    return { error: 'Enter a valid repair date.' }

  const technician = input.technician?.trim() || null
  const costRaw = input.cost?.trim() ?? ''
  let cost: number | null = null
  if (costRaw !== '') {
    const n = Number(costRaw)
    if (!Number.isFinite(n) || n < 0)
      return { error: 'Cost must be zero or more.' }
    cost = n
  }

  // Starting or handling a repair requires full info — no bare status flips.
  if ((input.status === 'in_progress' || input.status === 'completed') && !technician)
    return { error: 'Assign a technician before starting the repair.' }
  if (input.status === 'completed' && cost === null)
    return { error: 'Enter the repair cost before completing the repair.' }

  try {
    const scope = await getPersonnelScope()
    // Strict own-data for personnel: a ticket with no owner or another
    // owner's id is invisible AND uneditable. Super_admin bypasses.
    if (!scope.isSuperAdmin) {
      try {
        const owner = await prisma.$queryRaw<Array<{ created_by: string | null }>>`
          SELECT created_by::text AS created_by FROM repairs WHERE id = ${id}::uuid`
        const createdBy = owner[0]?.created_by ?? null
        if (!scope.userId) return { error: 'You must be signed in.' }
        if (owner.length === 0 || createdBy !== scope.userId)
          return { error: 'You can only update your own repair tickets.' }
      } catch {
        const existing = await prisma.repair.findUnique({
          where: { id },
          select: { id: true },
        })
        if (!existing) return { error: 'Repair ticket not found.' }
        // Column missing → fail closed: cannot prove ownership.
        if (!scope.isSuperAdmin) return { error: 'You can only update your own repair tickets.' }
      }
    }

    await prisma.repair.update({
      where: { id },
      data: {
        repair_date: repairDate,
        description,
        technician,
        cost,
        status: input.status,
      },
    })
    // Completing returns the item to service; reopening takes it out again.
    await syncAssetForRepairStatus(id, input.status)
  } catch (e) {
    console.error('[updateRepair]', e)
    return { error: 'Failed to update the repair. Please try again.' }
  }

  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (user) {
      await writeAuditLog({
        userId: user.id,
        action: `repair:${input.status}`,
        module: 'repairs',
        details: {
          purpose: description,
          summary: `Repair ${id.slice(0, 8).toUpperCase()} → ${input.status}${technician ? ` · ${technician}` : ''}`,
          reference_id: id,
          status: input.status,
        },
      })
    }
  } catch {
    // best-effort only
  }

  // Await the Redis bust BEFORE reporting success (see createRepair).
  const { bustPersonnelCache: bustUpdateCache } = await import('@/lib/personnel-cache')
  await bustUpdateCache()
  revalidatePath('/personnel/repairs')
  revalidatePath('/personnel/dashboard')
  return { success: true }
}

export async function setRepairStatus(
  id: string,
  status: string
): Promise<RepairState> {
  if (!id) return { error: 'Missing repair id.' }
  if (!REPAIR_STATUSES.includes(status as RepairStatus))
    return { error: 'Select a valid status.' }

  try {
    // Strict own-data for personnel: invisible tickets are also uneditable.
    const scope = await getPersonnelScope()
    if (!scope.isSuperAdmin) {
      if (!scope.userId) return { error: 'You must be signed in.' }
      try {
        const owner = await prisma.$queryRaw<Array<{ created_by: string | null }>>`
          SELECT created_by::text AS created_by FROM repairs WHERE id = ${id}::uuid`
        if (owner.length === 0) return { error: 'Repair ticket not found.' }
        const createdBy = owner[0]?.created_by ?? null
        if (createdBy !== scope.userId)
          return { error: 'You can only update your own repair tickets.' }
      } catch {
        // Column missing → fail closed, cannot prove ownership.
        return { error: 'You can only update your own repair tickets.' }
      }
    }
    // Guard the quick-action buttons so a repair can't be started/completed
    // without its required info — the Edit form collects it instead.
    if (status === 'in_progress' || status === 'completed') {
      const existing = await prisma.repair.findUnique({
        where: { id },
        select: { technician: true, cost: true },
      })
      if (!existing) return { error: 'Repair ticket not found.' }
      if (!existing.technician?.trim())
        return {
          error:
            'Assign a technician first — open Edit, fill in the needed information, then start the repair.',
        }
      if (status === 'completed' && existing.cost === null)
        return {
          error:
            'Enter the repair cost first — open Edit, fill in the needed information, then complete the repair.',
        }
    }
    await prisma.repair.update({ where: { id }, data: { status } })
    // Completing returns the item to service; reopening takes it out again.
    await syncAssetForRepairStatus(id, status)
  } catch (e) {
    console.error('[setRepairStatus]', e)
    return { error: 'Failed to update the repair status.' }
  }

  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (user) {
      await writeAuditLog({
        userId: user.id,
        action: `repair:${status}`,
        module: 'repairs',
        details: {
          purpose: `Change repair status to ${status}`,
          summary: `Repair ${id.slice(0, 8).toUpperCase()} → ${status}`,
          reference_id: id,
          status,
        },
      })
    }
  } catch {
    // best-effort only
  }

  // Await the Redis bust BEFORE reporting success (see createRepair).
  const { bustPersonnelCache: bustStatusCache } = await import('@/lib/personnel-cache')
  await bustStatusCache()
  revalidatePath('/personnel/repairs')
  revalidatePath('/personnel/dashboard')
  return { success: true }
}
