'use server'

import { cache } from 'react'
import { notFound } from 'next/navigation'
import { revalidatePath as nextRevalidatePath } from 'next/cache'

// Every Next.js revalidation also busts the Upstash personnel cache so
// Redis never serves stale lists after a write (fire-and-forget).
// Narrow: inspection writes touch inspections/deliveries/dashboard/documents.
function revalidatePath(path: string) {
  nextRevalidatePath(path)
  void import('@/lib/personnel-cache')
    .then((m) => m.bustPersonnelScopes(['inspections', 'deliveries', 'dashboard', 'documents', 'inventory']))
    .catch(() => {})
}
import { Prisma } from '@prisma/client'
import { writeAuditLog } from '@/lib/audit'
import { stockInspectionItems } from '@/lib/stock'
import { remainingOf } from '@/lib/inspection-rules'
import { getPersonnelScope } from '@/lib/personnel-scope'
import prisma from '@/lib/prisma'
import { inspectionHref } from '@/lib/inspection-ref'
import { resolveInspectionDeliveryId } from '@/lib/inspection-ref-server'

// ─── Types returned to the client ────────────────────────────────────────────

export interface DeliveryItemData {
  id: string
  item_name: string
  item_description: string | null
  item_code: string | null
  unit: string | null
  quantity: number
  unit_cost: number | null
  stocked_qty: number
}

export interface DeliveryForInspection {
  id: string
  po_reference: string | null
  supplier: string | null
  date_delivered: string | null   // ISO date string
  expected_arrival_date: string | null
  created_at: string | null
  logged_by_name: string | null
  delivery_status: string | null
  inspection_status: string | null
  recipient_name: string | null
  recipient_role: string | null
  delivery_kind: string | null
  asset_type: string | null
  stock_type: string | null
  account_code: string | null
  account_title: string | null
  received_by: string             // UUID
  items: DeliveryItemData[]
  inspection_data?: {
    inspector_name: string | null
    inspector_id: string | null
    inspection_date: string
    result: string
    remarks: string | null
    supplier_checks: Record<string, string> | null
    item_checks: Array<{
      itemId: string
      status: string
      actualQty: number
      remarks: string
    }> | null
    iar_no: string | null
    iar_date: string | null
    iar_invoice_no: string | null
    iar_invoice_date: string | null
    iar_data: Record<string, string> | null
    iar_generated_at: string | null
    iar_image_url: string | null
    stocked_at: string | null
  }
}

export interface InspectionRow {
  id: string
  delivery_id: string
  delivery_ref: string            // first 8 chars of delivery_id, uppercased
  supplier: string | null
  inspector_name: string | null
  result: string
  inspection_date: string         // ISO date string
  created_at: string | null
}

export interface PendingDeliveryRow {
  id: string
  delivery_ref: string
  supplier: string | null
  po_reference: string | null
  date_delivered: string | null
  delivery_status: string | null
  item_count: number
}

// ─── Fetch a single delivery + its items for the inspection form ──────────────

export async function getDeliveryForInspection(
  deliveryParam: string
): Promise<DeliveryForInspection> {
  // Route params use the INS-XXXXXXXX reference; legacy full UUIDs still work.
  const deliveryId = await resolveInspectionDeliveryId(deliveryParam)
  if (!deliveryId) notFound()
  try {
    // Per-delivery Redis cache (30s, per-user) — back-navigation and the
    // receipt / receipts / IAR pages share one fetch instead of
    // re-querying. Busted automatically by bustPersonnelCache() on writes.
    const { withScopedCache } = await import('@/lib/personnel-cache')
    return await withScopedCache(
      'personnel:inspection-detail',
      30,
      async () => {
    const scope = await getPersonnelScope()
    // Fail closed: signed-out callers see nothing (previously fell through
    // to the unfiltered row, costs included).
    if (scope.isEmpty || !scope.userId) notFound()
    const delivery = await prisma.delivery.findUnique({
      where: { id: deliveryId },
      include: {
        items: { orderBy: { created_at: 'asc' } },
        inspections: {
          orderBy: { created_at: 'desc' },
          take: 1,
          select: {
            inspector_name: true,
            inspector_id: true,
            inspection_date: true,
            result: true,
            remarks: true,
            supplier_checks: true,
            item_checks: true,
            iar_no: true,
            iar_date: true,
            iar_invoice_no: true,
            iar_invoice_date: true,
            iar_data: true,
            iar_generated_at: true,
            iar_image_url: true,
            stocked_at: true,
          },
        },
      },
    })

    if (!delivery) notFound()

    // Own-data only for personnel; super_admin sees all.
    if (!scope.isSuperAdmin && scope.userId) {
      const inspectedByMe = delivery.inspections.some(
        (i) => i.inspector_id === scope.userId
      )
      if (delivery.received_by !== scope.userId && !inspectedByMe) notFound()
    }

    const latestInspection = delivery.inspections[0] ?? null

    // Display name for the delivery record's "Encoded By" field.
    let loggedByName: string | null = null
    try {
      if (delivery.received_by) {
        const profile = await prisma.profile.findUnique({
          where: { id: delivery.received_by },
          select: { full_name: true },
        })
        loggedByName = profile?.full_name ?? null
      }
    } catch {
      loggedByName = null
    }

    return {
      id:               delivery.id,
      po_reference:     delivery.po_reference,
      supplier:         delivery.supplier,
      date_delivered:   delivery.date_delivered?.toISOString().slice(0, 10) ?? null,
      expected_arrival_date: delivery.expected_arrival_date?.toISOString().slice(0, 10) ?? null,
      created_at:       delivery.created_at?.toISOString() ?? null,
      logged_by_name:   loggedByName,
      delivery_status:  delivery.delivery_status,
      inspection_status: delivery.inspection_status,
      recipient_name:   delivery.recipient_name,
      recipient_role:   delivery.recipient_role,
      delivery_kind:    delivery.delivery_kind,
      asset_type:       delivery.asset_type,
      stock_type:       delivery.stock_type,
      account_code:     delivery.account_code,
      account_title:     delivery.account_title,
      received_by:      delivery.received_by,
      items: delivery.items.map((item) => ({
        id:        item.id,
        item_name: item.item_name,
        item_description: item.item_description,
        item_code: item.item_code,
        unit:      item.unit,
        quantity:  item.quantity,
        unit_cost: item.unit_cost ? Number(item.unit_cost) : null,
        stocked_qty: item.stocked_qty,
      })),
      inspection_data: latestInspection
        ? {
            inspector_name: latestInspection.inspector_name,
            inspector_id: latestInspection.inspector_id,
            inspection_date: latestInspection.inspection_date.toISOString().slice(0, 10),
            result: latestInspection.result,
            remarks: latestInspection.remarks,
            supplier_checks: latestInspection.supplier_checks as Record<string, string> | null,
            item_checks: latestInspection.item_checks as Array<{
              itemId: string
              status: string
              actualQty: number
              remarks: string
            }> | null,
            iar_no: latestInspection.iar_no,
            iar_date: latestInspection.iar_date?.toISOString().slice(0, 10) ?? null,
            iar_invoice_no: latestInspection.iar_invoice_no,
            iar_invoice_date: latestInspection.iar_invoice_date?.toISOString().slice(0, 10) ?? null,
            iar_data: latestInspection.iar_data as Record<string, string> | null,
            iar_generated_at: latestInspection.iar_generated_at?.toISOString() ?? null,
            iar_image_url: latestInspection.iar_image_url,
            stocked_at: latestInspection.stocked_at?.toISOString() ?? null,
          }
        : undefined,
    }
      },
      { id: deliveryId }
    )
  } catch (e) {
    console.error('[getDeliveryForInspection]', e)
    notFound()
  }
}

// ─── Fetch a unified list for the inspections index page ─────────────────────────

export interface UnifiedInspectionRow {
  delivery_id: string
  delivery_ref: string
  /** Delivery source: 'stock' (supplies) or 'asset' (property). Null = legacy. */
  delivery_kind: string | null
  supplier: string | null
  po_reference: string | null
  date_delivered: string | null
  /** Target arrival date entered when the delivery was logged. */
  expected_arrival_date: string | null
  item_count: number
  /** Sum of PO quantities across the delivery's items. */
  total_qty: number
  /**
   * Units still to be delivered: sum of `max(0, PO qty - stocked_qty)`.
   * Derived from the same watermark the stocking uses, so it can never drift
   * from the inventory quantities. Zero once the delivery is fully received.
   */
  remaining_qty: number
  delivery_status: string | null
  inspector_id: string | null
  inspector_name: string | null
  inspection_date: string | null
  result: string | null
  inspection_status: string // 'pending' | 'passed' | 'failed' | 'partial'
  created_at: string | null
  iar_no: string | null
  iar_image_url: string | null
  stocked_at: string | null
  /** Resolved system-user name of who logged the inspection (super-admin browse fills this). */
  logged_by: string | null
  /**
   * Super-admin rows only: true when this admin logged the delivery. Admins
   * may log and inspect their own deliveries; other rows stay read-only.
   * Undefined for personnel rows (always manageable).
   */
  mine?: boolean
}

export interface InspectionsPageOpts {
  page?: number
  pageSize?: number
  q?: string
  status?: string
  /** AIR presence: issued = any inspection carries iar_no/image; awaiting = inspected but none does. */
  air?: 'all' | 'issued' | 'awaiting'
}

/** Lightweight tab counts (no row payload) for the AIR stats cards. */
export async function getInspectionsCounts(): Promise<{ total: number; issued: number; awaiting: number }> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  return withScopedCache('personnel:inspections-counts', 60, async () => {
    const zeros = { total: 0, issued: 0, awaiting: 0 }
    try {
      const scope = await getPersonnelScope()
      if (scope.isEmpty || !scope.userId) return zeros
      const me = scope.userId
      const base: Prisma.DeliveryWhereInput = scope.isSuperAdmin
        ? {}
        : { OR: [{ received_by: me }, { inspections: { some: { inspector_id: me } } }] }
      const airIssued: Prisma.DeliveryWhereInput = {
        inspections: { some: { OR: [{ iar_no: { not: null } }, { iar_image_url: { not: null } }] } },
      }
      const [total, issued] = await Promise.all([
        prisma.delivery.count({ where: base }),
        prisma.delivery.count({ where: { ...base, ...airIssued } }),
      ])
      return { total, issued, awaiting: Math.max(0, total - issued) }
    } catch (e) {
      console.error('[getInspectionsCounts]', e)
      return zeros
    }
  })
}

export async function getInspectionsList(): Promise<UnifiedInspectionRow[]> {
  const { rows } = await getInspectionsPage({ page: 1, pageSize: 500 })
  return rows
}

export async function getInspectionsPage(
  opts: InspectionsPageOpts = {}
): Promise<{ rows: UnifiedInspectionRow[]; total: number }> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  const page = Math.floor(Number(opts.page)) >= 1 ? Math.min(Math.floor(Number(opts.page)), 1000) : 1
  const pageSize = Number.isFinite(Number(opts.pageSize))
    ? Math.min(Math.max(Math.floor(Number(opts.pageSize)), 1), 100)
    : 10
  const q = (opts.q ?? '').trim().slice(0, 120)
  const status = (opts.status ?? 'all').trim()
  const air = opts.air ?? 'all'
  return withScopedCache('personnel:inspections-list', 30, async () => {
  try {
    const scope = await getPersonnelScope()
    if (scope.isEmpty || !scope.userId) return { rows: [], total: 0 }
    // Own-data only for personnel; super_admin sees all.
    const baseWhere: Prisma.DeliveryWhereInput = scope.isSuperAdmin
      ? {}
      : {
          OR: [
            { received_by: scope.userId },
            { inspections: { some: { inspector_id: scope.userId } } },
          ],
        };
    const where: Prisma.DeliveryWhereInput = { ...baseWhere };
    // Text search spans the delivery + its latest-inspection context
    // (inspector/result use any-inspection approximation, matching the card
    // badge in ~all real cases; delivery-ref prefix search stays client-side
    // on the 20-row window since UUID prefixes have no index).
    // AIR presence via the inspections relation (any inspection row, not
    // just the latest — matches the card badge in ~all real cases).
    const andClauses: Prisma.DeliveryWhereInput[] = [baseWhere]
    if (status === 'inspected') {
      // Documents tab shows only inspected deliveries (has a history receipt).
      andClauses.push({ inspection_status: { not: 'pending' } })
    } else if (status !== 'all') {
      andClauses.push({ inspection_status: status })
    }
    if (air === 'issued') {
      andClauses.push({
        inspections: {
          some: { OR: [{ iar_no: { not: null } }, { iar_image_url: { not: null } }] },
        },
      })
    } else if (air === 'awaiting') {
      andClauses.push({ inspection_status: { not: 'pending' } })
      andClauses.push({
        NOT: { inspections: { some: { OR: [{ iar_no: { not: null } }, { iar_image_url: { not: null } }] } } },
      })
    }
    if (q) {
      andClauses.push({
        OR: [
          { supplier: { contains: q, mode: 'insensitive' } },
          { po_reference: { contains: q, mode: 'insensitive' } },
          { delivery_kind: { contains: q, mode: 'insensitive' } },
          { inspection_status: { contains: q, mode: 'insensitive' } },
          { inspections: { some: { inspector_name: { contains: q, mode: 'insensitive' } } } },
          { inspections: { some: { iar_no: { contains: q, mode: 'insensitive' } } } },
          // Any-inspection approximation for result (superset of the old
          // latest-only match — search stays discovery-friendly).
          { inspections: { some: { result: { contains: q, mode: 'insensitive' } } } },
        ],
      })
    }
    const finalWhere: Prisma.DeliveryWhereInput =
      andClauses.length === 1 ? { ...baseWhere, ...where } : { AND: andClauses }
    const [total, deliveries] = await Promise.all([
      prisma.delivery.count({ where: finalWhere }),
      prisma.delivery.findMany({
        where: finalWhere,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          _count: { select: { items: true } },
          // Quantities per item — the remaining balance is derived from the
          // same stocked_qty watermark the stocking code advances.
          items: { select: { id: true, quantity: true, stocked_qty: true } },
          inspections: {
            orderBy: { created_at: 'desc' },
            take: 1,
            select: {
              inspector_id: true,
              inspector_name: true,
              result: true,
              inspection_date: true,
              created_at: true,
              iar_no: true,
              iar_image_url: true,
              stocked_at: true,
            },
          },
        },
      }),
    ])

    // Super-admin lists attribute each inspection to the account that
    // recorded it — resolve the inspector profiles in one batch.
    let loggedById = new Map<string, string>()
    if (scope.isSuperAdmin) {
      const ids = [
        ...new Set(
          deliveries
            .map((d) => d.inspections[0]?.inspector_id)
            .filter((v): v is string => Boolean(v))
        ),
      ]
      if (ids.length > 0) {
        const profiles = await prisma.profile.findMany({
          where: { id: { in: ids } },
          select: { id: true, full_name: true },
        })
        loggedById = new Map(
          profiles.map((p) => [p.id, p.full_name ?? 'Unknown'])
        )
      }
    }

    return {
      total,
      rows: deliveries.map((d) => ({
        delivery_id:       d.id,
        delivery_ref:      d.id.slice(0, 8).toUpperCase(),
        delivery_kind:     d.delivery_kind,
        supplier:          d.supplier,
        po_reference:      d.po_reference,
        date_delivered:    d.date_delivered?.toISOString().slice(0, 10) ?? null,
        expected_arrival_date: d.expected_arrival_date?.toISOString().slice(0, 10) ?? null,
        item_count:        d._count.items,
        total_qty:         d.items.reduce((sum, item) => sum + item.quantity, 0),
        remaining_qty:     d.items.reduce((sum, item) => sum + remainingOf(item), 0),
        delivery_status:   d.delivery_status,
        inspector_id:      d.inspections[0]?.inspector_id ?? null,
        inspector_name:    d.inspections[0]?.inspector_name ?? null,
        inspection_date:   d.inspections[0]?.inspection_date?.toISOString().slice(0, 10) ?? null,
        result:            d.inspections[0]?.result ?? null,
        inspection_status: d.inspection_status ?? 'pending',
        created_at:        d.inspections[0]?.created_at?.toISOString() ?? null,
        iar_no:            d.inspections[0]?.iar_no ?? null,
        iar_image_url:     d.inspections[0]?.iar_image_url ?? null,
        stocked_at:        d.inspections[0]?.stocked_at?.toISOString() ?? null,
        logged_by:         d.inspections[0]?.inspector_id
          ? (loggedById.get(d.inspections[0].inspector_id) ?? null)
          : null,
        // Super admins may manage only deliveries they logged themselves.
        mine:              scope.isSuperAdmin ? d.received_by === scope.userId : true,
      })),
    }
  } catch (e) {
    console.error('[getInspectionsList]', e)
    return { rows: [], total: 0 }
  }
  }, { page, pageSize, q, status, air })
}

// ─── Fetch full inspection history for a delivery ─────────────────────────

export interface InspectionHistoryRecord {
  id: string
  inspector_id: string | null
  inspector_name: string | null
  inspection_date: string // ISO date string
  result: string
  remarks: string | null
  supplier_checks: Record<string, string> | null
  item_checks: Array<{
    itemId: string
    status: string
    actualQty: number
    remarks: string
  }> | null
  created_at: string | null
}

export async function getInspectionHistory(
  deliveryParam: string
): Promise<InspectionHistoryRecord[]> {
  const deliveryId = await resolveInspectionDeliveryId(deliveryParam)
  if (!deliveryId) return []
  try {
    // Same per-delivery cache as the detail — receipts history revisits
    // are cache hits.
    const { withScopedCache } = await import('@/lib/personnel-cache')
    return await withScopedCache(
      'personnel:inspection-history',
      30,
      async () => {
    // Own-data only for personnel; super_admin sees all.
    const scope = await getPersonnelScope()
    if (scope.isEmpty) return []
    if (!scope.isSuperAdmin && scope.userId) {
      const owner = await prisma.delivery.findUnique({
        where: { id: deliveryId },
        select: {
          received_by: true,
          inspections: { select: { inspector_id: true }, take: 10 },
        },
      })
      if (!owner) return []
      const mine =
        owner.received_by === scope.userId ||
        owner.inspections.some((i) => i.inspector_id === scope.userId)
      if (!mine) return []
    }
    const inspections = await prisma.inspection.findMany({
      where: { delivery_id: deliveryId },
      orderBy: { created_at: 'desc' },
      select: {
        id: true,
        inspector_id: true,
        inspector_name: true,
        inspection_date: true,
        result: true,
        remarks: true,
        supplier_checks: true,
        item_checks: true,
        created_at: true,
      },
    })

    return inspections.map((inspection) => ({
      id: inspection.id,
      inspector_id: inspection.inspector_id,
      inspector_name: inspection.inspector_name,
      inspection_date: inspection.inspection_date.toISOString().slice(0, 10),
      result: inspection.result,
      remarks: inspection.remarks,
      supplier_checks: inspection.supplier_checks as Record<string, string> | null,
      item_checks: inspection.item_checks as Array<{
        itemId: string
        status: string
        actualQty: number
        remarks: string
      }> | null,
      created_at: inspection.created_at?.toISOString() ?? null,
    }))
      },
      { id: deliveryId }
    )
  } catch (e) {
    console.error('[getInspectionHistory]', e)
    return []
  }
}

// ─── Dashboard helpers ────────────────────────────────────────────────────────

export interface DashboardStats {
  totalDeliveries: number
  pendingInspections: number
  completedInspections: number
  totalItems: number
  pendingRequests: number
  pendingRepairs: number
  totalDocuments: number
}

// Per-request memoized: layout + page render in one request and both need
// these badges, so share a single execution instead of doubling the queries.
export const getDashboardStats = cache(async function getDashboardStats(
  scopeOverride?: import('@/lib/personnel-scope').PersonnelScope
): Promise<DashboardStats> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  // Scope is part of the cache key via withScopedCache — an explicit scope
  // avoids a second getUser+profile lookup when the caller already has one.
  const scopeHint = scopeOverride
    ? { u: scopeOverride.userId ?? 'anon', a: scopeOverride.isSuperAdmin ? 1 : 0 }
    : {}
  return withScopedCache('personnel:dashboard-stats', 60, async () => {
  const zeros: DashboardStats = {
    totalDeliveries: 0,
    pendingInspections: 0,
    completedInspections: 0,
    totalItems: 0,
    pendingRequests: 0,
    pendingRepairs: 0,
    totalDocuments: 0,
  }
  try {
    // Own-data only for personnel sidebar badges; super_admin sees all.
    const scope = scopeOverride ?? (await getPersonnelScope())
    if (scope.isEmpty || !scope.userId) return zeros
    const all = scope.isSuperAdmin
    const me = scope.userId

    // One round-trip instead of ~13 parallel/sequential counts. The DB lives
    // in ap-southeast-1 (~350ms RTT from the app), so every extra query is
    // hundreds of milliseconds on a cold dashboard. Scalar subqueries keep
    // the exact same filters as the previous Prisma counts — including the
    // strict own-data rules and the per-viewer unread-document totals.
    //
    // total_documents mirrors the Documents page: each portal's visible tabs
    // count only records the signed-in viewer has NOT opened. Views live in
    // document_views keyed by (doc_type, doc_id, viewer_id), so one account's
    // reads never clear another account's badge.
    // - personnel: IAR (own delivery or own inspection) + own PAR/ICS/RIS.
    // - super_admin: all delivery, inspection, stock, asset, repair, IAR,
    //   PAR, and ICS documents (the admin Documents tabs).
    interface StatsRow {
      total_deliveries: bigint
      pending_inspections: bigint
      completed_inspections: bigint
      total_items: bigint
      pending_requests: bigint
      pending_repairs: bigint
      total_documents: bigint
    }
    const rows = all
      ? await prisma.$queryRaw<StatsRow[]>`
          SELECT
            (SELECT COUNT(*) FROM deliveries)::bigint AS total_deliveries,
            (SELECT COUNT(*) FROM deliveries WHERE inspection_status = 'pending')::bigint AS pending_inspections,
            (SELECT COUNT(*) FROM inspections)::bigint AS completed_inspections,
            (SELECT COUNT(*) FROM delivery_items)::bigint AS total_items,
            (SELECT COUNT(*) FROM requests WHERE status = 'pending')::bigint AS pending_requests,
            (SELECT COUNT(*) FROM repairs WHERE status = 'pending')::bigint AS pending_repairs,
            (
              (SELECT COUNT(*) FROM deliveries d
                WHERE NOT EXISTS (
                  SELECT 1 FROM document_views dv
                  WHERE dv.viewer_id = ${me}::uuid
                    AND dv.doc_type = 'delivery'
                    AND dv.doc_id = d.id
                ))
              + (SELECT COUNT(*) FROM deliveries d
                WHERE d.inspection_status <> 'pending'
                  AND NOT EXISTS (
                    SELECT 1 FROM document_views dv
                    WHERE dv.viewer_id = ${me}::uuid
                      AND dv.doc_type = 'inspection'
                      AND dv.doc_id = d.id
                  ))
              + (SELECT COUNT(*) FROM inventory s
                WHERE NOT EXISTS (
                  SELECT 1 FROM document_views dv
                  WHERE dv.viewer_id = ${me}::uuid
                    AND dv.doc_type = 'stock'
                    AND dv.doc_id = s.id
                ))
              + (SELECT COUNT(*) FROM assets a
                WHERE NOT EXISTS (
                  SELECT 1 FROM document_views dv
                  WHERE dv.viewer_id = ${me}::uuid
                    AND dv.doc_type = 'asset'
                    AND dv.doc_id = a.id
                ))
              + (SELECT COUNT(*) FROM repairs r
                WHERE r.status = 'completed'
                  AND NOT EXISTS (
                    SELECT 1 FROM document_views dv
                    WHERE dv.viewer_id = ${me}::uuid
                      AND dv.doc_type = 'repair'
                      AND dv.doc_id = r.id
                  ))
              + (SELECT COUNT(*) FROM iar_records iar
                WHERE NOT EXISTS (
                  SELECT 1 FROM document_views dv
                  WHERE dv.viewer_id = ${me}::uuid
                    AND dv.doc_type = 'iar'
                    AND dv.doc_id = iar.id
                ))
              + (SELECT COUNT(*) FROM issuance_records ir
                WHERE ir.doc_type IN ('PAR', 'ICS')
                  AND NOT EXISTS (
                    SELECT 1 FROM document_views dv
                    WHERE dv.viewer_id = ${me}::uuid
                      AND dv.doc_type = LOWER(ir.doc_type)
                      AND dv.doc_id = ir.id
                  ))
            )::bigint AS total_documents`
      : await prisma.$queryRaw<StatsRow[]>`
          SELECT
            (SELECT COUNT(*) FROM deliveries WHERE received_by = ${me}::uuid)::bigint AS total_deliveries,
            (SELECT COUNT(*) FROM deliveries WHERE received_by = ${me}::uuid AND inspection_status = 'pending')::bigint AS pending_inspections,
            (SELECT COUNT(*) FROM inspections WHERE inspector_id = ${me}::uuid)::bigint AS completed_inspections,
            (SELECT COUNT(*) FROM delivery_items di JOIN deliveries d ON d.id = di.delivery_id WHERE d.received_by = ${me}::uuid)::bigint AS total_items,
            (SELECT COUNT(*) FROM requests WHERE status = 'pending' AND recipient_id = ${me}::uuid)::bigint AS pending_requests,
            (SELECT COUNT(*) FROM repairs WHERE status = 'pending' AND created_by = ${me}::uuid)::bigint AS pending_repairs,
            (
              (SELECT COUNT(*) FROM iar_records iar
                JOIN deliveries d ON d.id = iar.delivery_id
                WHERE (
                  d.received_by = ${me}::uuid
                  OR EXISTS (
                    SELECT 1 FROM inspections i
                    WHERE i.delivery_id = d.id AND i.inspector_id = ${me}::uuid
                  )
                )
                AND NOT EXISTS (
                  SELECT 1 FROM document_views dv
                  WHERE dv.viewer_id = ${me}::uuid
                    AND dv.doc_type = 'iar'
                    AND dv.doc_id = iar.id
                ))
              + (SELECT COUNT(*) FROM issuance_records ir
                WHERE ir.created_by = ${me}::uuid
                  AND ir.doc_type IN ('PAR', 'ICS', 'RIS')
                  AND NOT EXISTS (
                    SELECT 1 FROM document_views dv
                    WHERE dv.viewer_id = ${me}::uuid
                      AND dv.doc_type = LOWER(ir.doc_type)
                      AND dv.doc_id = ir.id
                  ))
            )::bigint AS total_documents`

    const r = rows[0]
    if (!r) return zeros
    const n = (v: bigint | null | undefined) => Number(v ?? 0)
    return {
      totalDeliveries: n(r.total_deliveries),
      pendingInspections: n(r.pending_inspections),
      completedInspections: n(r.completed_inspections),
      totalItems: n(r.total_items),
      pendingRequests: n(r.pending_requests),
      pendingRepairs: n(r.pending_repairs),
      totalDocuments: Math.max(0, n(r.total_documents)),
    }
  } catch (e) {
    console.error('[getDashboardStats]', e)
    return zeros
  }
  }, scopeHint)
})

export interface MonthlyPoint {
  /** Axis label — e.g. "Jan" for a month bucket, "Nov 5" for a day bucket. */
  month: string
  deliveries: number
  inspections: number
}

export interface MonthlyRange {
  /** Selected month (`YYYY-MM`). When set, the chart buckets by day. */
  month?: string
}

/** First day (local) of the month in `value` (`YYYY-MM`), or null. */
function parseRangeMonth(value: string | undefined): Date | null {
  if (!value) return null
  const m = /^(\d{4})-(\d{2})$/.exec(value)
  if (!m) return null
  const month = Number(m[2]) - 1
  if (month < 0 || month > 11) return null
  return new Date(Number(m[1]), month, 1)
}

export async function getMonthlyOverview(
  scopeOverride?: import('@/lib/personnel-scope').PersonnelScope,
  range?: MonthlyRange
): Promise<MonthlyPoint[]> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  const scopeHint = scopeOverride
    ? { u: scopeOverride.userId ?? 'anon', a: scopeOverride.isSuperAdmin ? 1 : 0 }
    : {}
  return withScopedCache(
    'personnel:monthly-overview',
    60,
    async () => {
      // Own-data only for personnel; super_admin sees all.
      const scope = scopeOverride ?? (await getPersonnelScope())
      const selected = parseRangeMonth(range?.month)

      // ── Single month → one bucket per day ────────────────────────────
      if (selected) {
        const now = new Date()
        const sameMonth =
          selected.getFullYear() === now.getFullYear() &&
          selected.getMonth() === now.getMonth()
        const daysInMonth = new Date(
          selected.getFullYear(),
          selected.getMonth() + 1,
          0
        ).getDate()
        // Current month: only up to today. Past month: every day.
        const lastDay = sameMonth ? now.getDate() : daysInMonth
        const windowStart = selected
        const windowEnd = new Date(
          selected.getFullYear(),
          selected.getMonth() + 1,
          1
        )

        interface DayCount {
          day: Date
          count: bigint
        }
        let deliveryBuckets: DayCount[] = []
        let inspectionBuckets: DayCount[] = []
        try {
          if (scope.isSuperAdmin) {
            ;[deliveryBuckets, inspectionBuckets] = await Promise.all([
              prisma.$queryRaw<DayCount[]>`
                SELECT date_trunc('day', created_at) AS day, COUNT(*)::bigint AS count
                FROM deliveries WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} GROUP BY 1`,
              prisma.$queryRaw<DayCount[]>`
                SELECT date_trunc('day', created_at) AS day, COUNT(*)::bigint AS count
                FROM inspections WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} GROUP BY 1`,
            ])
          } else if (scope.userId) {
            const me = scope.userId
            ;[deliveryBuckets, inspectionBuckets] = await Promise.all([
              prisma.$queryRaw<DayCount[]>`
                SELECT date_trunc('day', created_at) AS day, COUNT(*)::bigint AS count
                FROM deliveries WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} AND received_by = ${me}::uuid GROUP BY 1`,
              prisma.$queryRaw<DayCount[]>`
                SELECT date_trunc('day', created_at) AS day, COUNT(*)::bigint AS count
                FROM inspections WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} AND inspector_id = ${me}::uuid GROUP BY 1`,
            ])
          }
        } catch (e) {
          console.error('[getMonthlyOverview]', e)
        }

        const keyOfDay = (d: Date) =>
          `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`
        const deliveryMap = new Map(
          deliveryBuckets.map((r) => [keyOfDay(new Date(r.day)), Number(r.count)])
        )
        const inspectionMap = new Map(
          inspectionBuckets.map((r) => [keyOfDay(new Date(r.day)), Number(r.count)])
        )

        const points: MonthlyPoint[] = []
        for (let day = 1; day <= lastDay; day++) {
          const d = new Date(selected.getFullYear(), selected.getMonth(), day)
          const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
          // date_trunc buckets are UTC; local day keys coincide except for
          // rows stamped in the first/last hours of a day — negligible for
          // a trend.
          points.push({
            month: d.toLocaleString('en-PH', {
              month: 'short',
              day: 'numeric',
            }),
            deliveries: deliveryMap.get(key) ?? 0,
            inspections: inspectionMap.get(key) ?? 0,
          })
        }

        return points
      }

      // ── Default → last 6 months ─────────────────────────────────────
      const now = new Date()
      const rangeEnd = new Date(now.getFullYear(), now.getMonth(), 1)
      const rangeStart = new Date(
        rangeEnd.getFullYear(),
        rangeEnd.getMonth() - 5,
        1
      )
      const windowStart = rangeStart
      const windowEnd = new Date(
        rangeEnd.getFullYear(),
        rangeEnd.getMonth() + 1,
        1
      )

      // One grouped query per table (was 12 per-month counts): keeps the
      // dashboard from flooding the pooler with concurrent connections.
      interface MonthCount {
        month: Date
        count: bigint
      }
      let deliveryBuckets: MonthCount[] = []
      let inspectionBuckets: MonthCount[] = []
      try {
        if (scope.isSuperAdmin) {
          ;[deliveryBuckets, inspectionBuckets] = await Promise.all([
            prisma.$queryRaw<MonthCount[]>`
              SELECT date_trunc('month', created_at) AS month, COUNT(*)::bigint AS count
              FROM deliveries WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} GROUP BY 1`,
            prisma.$queryRaw<MonthCount[]>`
              SELECT date_trunc('month', created_at) AS month, COUNT(*)::bigint AS count
              FROM inspections WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} GROUP BY 1`,
          ])
        } else if (scope.userId) {
          const me = scope.userId
          ;[deliveryBuckets, inspectionBuckets] = await Promise.all([
            prisma.$queryRaw<MonthCount[]>`
              SELECT date_trunc('month', created_at) AS month, COUNT(*)::bigint AS count
              FROM deliveries WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} AND received_by = ${me}::uuid GROUP BY 1`,
            prisma.$queryRaw<MonthCount[]>`
              SELECT date_trunc('month', created_at) AS month, COUNT(*)::bigint AS count
              FROM inspections WHERE created_at >= ${windowStart} AND created_at < ${windowEnd} AND inspector_id = ${me}::uuid GROUP BY 1`,
          ])
        }
      } catch (e) {
        console.error('[getMonthlyOverview]', e)
      }
      const keyOf = (d: Date) => `${d.getUTCFullYear()}-${d.getUTCMonth()}`
      const deliveryMap = new Map(
        deliveryBuckets.map((r) => [keyOf(new Date(r.month)), Number(r.count)])
      )
      const inspectionMap = new Map(
        inspectionBuckets.map((r) => [keyOf(new Date(r.month)), Number(r.count)])
      )

      const months: MonthlyPoint[] = []
      for (let i = 0; i < 6; i++) {
        const d = new Date(
          rangeStart.getFullYear(),
          rangeStart.getMonth() + i,
          1
        )
        const key = `${d.getFullYear()}-${d.getMonth()}`
        // date_trunc buckets are UTC; local month keys coincide except for
        // rows stamped in the first/last hours of a month — negligible for
        // a trend.
        months.push({
          month: d.toLocaleString('en-PH', { month: 'short' }),
          deliveries: deliveryMap.get(key) ?? 0,
          inspections: inspectionMap.get(key) ?? 0,
        })
      }

      return months
    },
    {
      ...scopeHint,
      month: range?.month ?? '',
    }
  )
}

export interface RecentDeliveryRow {
  id: string
  supplier: string | null
  po_reference: string | null
  delivery_status: string | null
  inspection_status: string | null
  date_delivered: string | null
  /** Recorded arrival date — used as the display fallback for older rows
   *  logged before date_delivered was defaulted. */
  expected_arrival_date: string | null
}

export async function getRecentDeliveries(
  limit = 5,
  scopeOverride?: import('@/lib/personnel-scope').PersonnelScope
): Promise<RecentDeliveryRow[]> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  const scopeHint = scopeOverride
    ? { u: scopeOverride.userId ?? 'anon', a: scopeOverride.isSuperAdmin ? 1 : 0 }
    : {}
  return withScopedCache('personnel:recent-deliveries', 60, async () => {
  try {
    const scope = scopeOverride ?? (await getPersonnelScope())
    if (scope.isEmpty) return []
    // Clamp client-controlled take: huge/negative values scanned or flipped rows.
    const take = Number.isFinite(limit)
      ? Math.min(Math.max(Math.floor(limit), 1), 100)
      : 5
    const rows = await prisma.delivery.findMany({
      where: scope.isSuperAdmin ? {} : { received_by: scope.userId! },
      orderBy: { created_at: 'desc' },
      take,
      select: {
        id: true,
        supplier: true,
        po_reference: true,
        delivery_status: true,
        inspection_status: true,
        date_delivered: true,
        expected_arrival_date: true,
      },
    })

    return rows.map((d) => ({
      id:               d.id,
      supplier:         d.supplier,
      po_reference:     d.po_reference,
      delivery_status:  d.delivery_status,
      inspection_status: d.inspection_status,
      date_delivered:   d.date_delivered?.toISOString().slice(0, 10) ?? null,
      expected_arrival_date: d.expected_arrival_date?.toISOString().slice(0, 10) ?? null,
    }))
  } catch (e) {
    console.error('[getRecentDeliveries]', e)
    return []
  }
  }, { ...scopeHint, limit })
}

// ─── Generated AIR / IAR ───────────────────────────────────────────────────

export interface SaveAirState {
  success?: boolean
  error?: string
  recordId?: string
  /** System-assigned numbers when the caller left them blank. */
  iarNo?: string
  invoiceNo?: string
  /** Set when the AIR saved but stocking failed — recover via Stocks sync. */
  stockWarning?: string
}

export interface SaveAirInput {
  entity: string
  department: string
  rcCode: string
  fundCluster: string
  iarNo: string
  iarDate: string      // ISO yyyy-mm-dd
  invoiceNo: string
  invoiceDate: string  // ISO yyyy-mm-dd
}

/** Next `IAR-<year>-NNN` number for the given year. */
async function nextIarNo(year: number): Promise<string> {
  const prefix = `IAR-${year}-`
  const rows = await prisma.iarRecord.findMany({
    where: { iar_no: { startsWith: prefix } },
    select: { iar_no: true },
  })
  let max = 0
  for (const row of rows) {
    const n = Number(row.iar_no?.slice(prefix.length))
    if (Number.isFinite(n)) max = Math.max(max, n)
  }
  return `${prefix}${String(max + 1).padStart(3, '0')}`
}

/** Next `INV-<year>-NNN` number for the given year. */
async function nextInvoiceNo(year: number): Promise<string> {
  const prefix = `INV-${year}-`
  const rows = await prisma.iarRecord.findMany({
    where: { iar_invoice_no: { startsWith: prefix } },
    select: { iar_invoice_no: true },
  })
  let max = 0
  for (const row of rows) {
    const n = Number(row.iar_invoice_no?.slice(prefix.length))
    if (Number.isFinite(n)) max = Math.max(max, n)
  }
  return `${prefix}${String(max + 1).padStart(3, '0')}`
}

/** Persists a generated AIR/IAR against the latest inspection of a delivery. */
export async function saveAir(
  deliveryId: string,
  input: SaveAirInput
): Promise<SaveAirState> {
  const entity = input.entity?.trim() ?? ''
  const department = input.department?.trim() ?? ''

  if (!deliveryId) return { error: 'Delivery ID is required.' }
  if (!entity) return { error: 'Entity name is required.' }
  if (!department) return { error: 'Requisitioning officer/department is required.' }
  if (!input.iarDate || Number.isNaN(Date.parse(input.iarDate))) {
    return { error: 'A valid IAR date is required.' }
  }
  if (!input.invoiceDate || Number.isNaN(Date.parse(input.invoiceDate))) {
    return { error: 'A valid invoice date is required.' }
  }

  // IAR and invoice numbers are system-assigned; callers may still supply one.
  const iarNo =
    input.iarNo?.trim() ||
    (await nextIarNo(new Date(input.iarDate).getUTCFullYear()))
  const invoiceNo =
    input.invoiceNo?.trim() ||
    (await nextInvoiceNo(new Date(input.invoiceDate).getUTCFullYear()))

  const inspectionScope = await getPersonnelScope()
  const user = inspectionScope.userId ? ({ id: inspectionScope.userId } as { id: string }) : null

  if (!user) {
    return { error: 'You must be signed in to generate an AIR.' }
  }

  // Super admins have read-only oversight of inspections.
  if (inspectionScope.isSuperAdmin) {
    return { error: 'Super admins have read-only access to inspections.' }
  }

  try {
    const delivery = await prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: {
        id: true,
        received_by: true,
        inspections: {
          orderBy: { created_at: 'desc' },
          take: 5,
          select: { id: true, inspector_id: true },
        },
      },
    })
    if (!delivery) return { error: 'Delivery not found.' }
    // Own-data only.
    const mine =
      delivery.received_by === user.id ||
      delivery.inspections.some((i) => i.inspector_id === user.id)
    if (!mine) return { error: 'You can only manage your own deliveries.' }

    const inspection = await prisma.inspection.findFirst({
      where: { delivery_id: deliveryId },
      orderBy: { created_at: 'desc' },
      select: { id: true },
    })
    if (!inspection) {
      return { error: 'Record the inspection first before generating the AIR.' }
    }

    // Every generation is kept as its own timestamped record.
    const record = await prisma.iarRecord.create({
      data: {
        inspection_id:    inspection.id,
        delivery_id:      deliveryId,
        kind:             'generated',
        iar_no:           iarNo,
        iar_date:         new Date(input.iarDate),
        iar_invoice_no:   invoiceNo,
        iar_invoice_date: new Date(input.invoiceDate),
        iar_data: {
          entity:       entity,
          department:   department,
          rcCode:       input.rcCode?.trim() ?? '',
          fundCluster:  input.fundCluster?.trim() ?? '',
        },
      },
      select: { id: true },
    })
    await syncInspectionAir(inspection.id)
    // Re-stock the remainder (no-op when the passed inspection already stocked).
    let stockWarning: string | undefined
    try {
      const res = await stockInspectionItems(inspection.id)
      if (res.stocked) revalidatePath('/personnel/stocks')
    } catch (e) {
      console.error('[saveAir:stock]', e)
      stockWarning =
        'AIR saved, but moving items to stocks failed. Use “Sync from inspections” on the Stocks page.'
    }

    revalidatePath('/personnel/inspections')
    revalidatePath(inspectionHref(deliveryId))
    revalidatePath(inspectionHref(deliveryId, '/iar'))
    revalidatePath(inspectionHref(deliveryId, '/receipt'))
    await writeAuditLog({
      userId: user.id,
      action: 'iar:generate',
      module: 'inspections',
      details: {
        purpose: `Generate AIR ${iarNo} for ${entity} — ${department}`,
        summary: `Delivery ${deliveryId.slice(0, 8).toUpperCase()} · Invoice ${invoiceNo}`,
        reference_id: record.id,
        iar_no: iarNo,
      },
    })
    return { success: true, recordId: record.id, stockWarning, iarNo, invoiceNo }
  } catch (e) {
    console.error('[saveAir]', e)
    return { error: 'Failed to save the AIR. Please try again.' }
  }
}

export interface AttachAirState {
  success?: boolean
  error?: string
  /** Set when the attach saved but stocking failed — recover via Stocks sync. */
  stockWarning?: string
}

async function latestInspectionId(deliveryId: string) {
  const inspection = await prisma.inspection.findFirst({
    where: { delivery_id: deliveryId },
    orderBy: { created_at: 'desc' },
    select: { id: true },
  })
  return inspection?.id ?? null
}

/** Attaches a scanned/signed IAR image URL to the latest inspection. */
export async function attachIarImage(
  deliveryId: string,
  imageUrl: string
): Promise<AttachAirState> {
  const url = imageUrl?.trim() ?? ''
  if (!deliveryId) return { error: 'Delivery ID is required.' }
  if (!url || !/^https?:\/\//i.test(url)) {
    return { error: 'A valid image URL is required.' }
  }

  const attachScope = await getPersonnelScope()
  const user = attachScope.userId ? ({ id: attachScope.userId } as { id: string }) : null
  if (!user) return { error: 'You must be signed in to attach an IAR.' }

  // Super admins have read-only oversight of inspections.
  if (attachScope.isSuperAdmin) {
    return { error: 'Super admins have read-only access to inspections.' }
  }

  try {
    // Own-data only.
    const ownerAttach = await prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: {
        received_by: true,
        inspections: {
          orderBy: { created_at: 'desc' },
          take: 5,
          select: { id: true, inspector_id: true },
        },
      },
    })
    if (!ownerAttach) return { error: 'Delivery not found.' }
    const mineAttach =
      ownerAttach.received_by === user.id ||
      ownerAttach.inspections.some((i) => i.inspector_id === user.id)
    if (!mineAttach) return { error: 'You can only manage your own deliveries.' }
    const inspectionId = await latestInspectionId(deliveryId)
    if (!inspectionId) {
      return { error: 'Record the inspection first before attaching an IAR.' }
    }
    // Every attach is kept as its own timestamped record.
    await prisma.iarRecord.create({
      data: {
        inspection_id: inspectionId,
        delivery_id:   deliveryId,
        kind:          'attached',
        iar_image_url: url,
      },
    })
    await syncInspectionAir(inspectionId)
    // Re-stock the remainder (no-op when the passed inspection already stocked).
    let attachWarning: string | undefined
    try {
      const res = await stockInspectionItems(inspectionId)
      if (res.stocked) revalidatePath('/personnel/stocks')
    } catch (e) {
      console.error('[attachIarImage:stock]', e)
      attachWarning =
        'Scan attached, but moving items to stocks failed. Use “Sync from inspections” on the Stocks page.'
    }
    revalidatePath('/personnel/inspections')
    revalidatePath(inspectionHref(deliveryId, '/iar'))
    revalidatePath(inspectionHref(deliveryId, '/receipt'))
    return { success: true, stockWarning: attachWarning }
  } catch (e) {
    console.error('[attachIarImage]', e)
    return { error: 'Failed to attach the IAR image. Please try again.' }
  }
}

/** Removes an attached IAR record (or clears a legacy attached image). */
export async function removeIarImage(
  deliveryId: string,
  recordId?: string
): Promise<AttachAirState> {
  if (!deliveryId) return { error: 'Delivery ID is required.' }

  const removeScope = await getPersonnelScope()
  const user = removeScope.userId ? ({ id: removeScope.userId } as { id: string }) : null
  if (!user) return { error: 'You must be signed in to remove an IAR.' }

  // Super admins have read-only oversight of inspections.
  if (removeScope.isSuperAdmin) {
    return { error: 'Super admins have read-only access to inspections.' }
  }

  try {
    // Own-data only.
    const ownerRemove = await prisma.delivery.findUnique({
      where: { id: deliveryId },
      select: {
        received_by: true,
        inspections: {
          orderBy: { created_at: 'desc' },
          take: 5,
          select: { id: true, inspector_id: true },
        },
      },
    })
    if (!ownerRemove) return { error: 'Delivery not found.' }
    const mineRemove =
      ownerRemove.received_by === user.id ||
      ownerRemove.inspections.some((i) => i.inspector_id === user.id)
    if (!mineRemove) return { error: 'You can only manage your own deliveries.' }
    const inspectionId = await latestInspectionId(deliveryId)
    if (!inspectionId) return { error: 'No inspection record found.' }
    if (recordId) {
      const rec = await prisma.iarRecord.findFirst({
        where: { id: recordId, delivery_id: deliveryId },
        select: { id: true, kind: true },
      })
      if (!rec) return { error: 'AIR record not found.' }
      if (rec.kind !== 'attached') {
        return { error: 'Only attached scans can be removed.' }
      }
      await prisma.iarRecord.delete({ where: { id: rec.id } })
    } else {
      // Legacy path: image stored directly on the inspection.
      await prisma.inspection.update({
        where: { id: inspectionId },
        data: { iar_image_url: null },
      })
    }
    await syncInspectionAir(inspectionId)
    revalidatePath('/personnel/inspections')
    revalidatePath(inspectionHref(deliveryId, '/iar'))
    revalidatePath(inspectionHref(deliveryId, '/receipt'))
    return { success: true }
  } catch (e) {
    console.error('[removeIarImage]', e)
    return { error: 'Failed to remove the IAR image. Please try again.' }
  }
}

/**
 * Keeps the inspection's latest-AIR columns in sync with its history:
 * form fields come from the newest generated record, the scan from the
 * newest attached record, and the timestamp from the newest record overall.
 */
async function syncInspectionAir(inspectionId: string) {
  const [gen, att, anyLatest] = await Promise.all([
    prisma.iarRecord.findFirst({
      where: { inspection_id: inspectionId, kind: 'generated' },
      orderBy: { created_at: 'desc' },
    }),
    prisma.iarRecord.findFirst({
      where: { inspection_id: inspectionId, kind: 'attached' },
      orderBy: { created_at: 'desc' },
    }),
    prisma.iarRecord.findFirst({
      where: { inspection_id: inspectionId },
      orderBy: { created_at: 'desc' },
      select: { created_at: true },
    }),
  ])

  await prisma.inspection.update({
    where: { id: inspectionId },
    data: {
      iar_no:           gen?.iar_no ?? null,
      iar_date:         gen?.iar_date ?? null,
      iar_invoice_no:   gen?.iar_invoice_no ?? null,
      iar_invoice_date: gen?.iar_invoice_date ?? null,
      iar_data:         gen?.iar_data ?? Prisma.JsonNull,
      iar_generated_at: anyLatest?.created_at ?? null,
      iar_image_url:    att?.iar_image_url ?? null,
    },
  })
}

// ─── AIR history ──────────────────────────────────────────────────────────

export interface IarRecordRow {
  id: string
  kind: string // 'generated' | 'attached'
  iar_no: string | null
  iar_date: string | null
  iar_invoice_no: string | null
  iar_invoice_date: string | null
  iar_data: Record<string, string> | null
  iar_image_url: string | null
  created_at: string | null
  inspection_id: string
  inspection_result: string | null
  inspection_date: string | null
  inspector_name: string | null
}

/** Every generated / attached AIR for a delivery, newest first. */
export async function getIarRecords(deliveryParam: string): Promise<IarRecordRow[]> {
  const deliveryId = await resolveInspectionDeliveryId(deliveryParam)
  if (!deliveryId) return []

  try {
    // Same per-delivery cache — IAR page revisits are cache hits.
    const { withScopedCache } = await import('@/lib/personnel-cache')
    return await withScopedCache(
      'personnel:iar-records',
      30,
      async () => {
    // Own-data only for personnel; super_admin sees all.
    const scope = await getPersonnelScope()
    if (scope.isEmpty) return []
    if (!scope.isSuperAdmin && scope.userId) {
      const owner = await prisma.delivery.findUnique({
        where: { id: deliveryId },
        select: {
          received_by: true,
          inspections: { select: { inspector_id: true }, take: 10 },
        },
      })
      if (!owner) return []
      const mine =
        owner.received_by === scope.userId ||
        owner.inspections.some((i) => i.inspector_id === scope.userId)
      if (!mine) return []
    }
    const rows = await prisma.iarRecord.findMany({
      where: { delivery_id: deliveryId },
      orderBy: { created_at: 'desc' },
      include: {
        inspection: {
          select: {
            result: true,
            inspection_date: true,
            inspector_name: true,
          },
        },
      },
    })

    return rows.map((r) => ({
      id:               r.id,
      kind:             r.kind,
      iar_no:           r.iar_no,
      iar_date:         r.iar_date?.toISOString().slice(0, 10) ?? null,
      iar_invoice_no:   r.iar_invoice_no,
      iar_invoice_date: r.iar_invoice_date?.toISOString().slice(0, 10) ?? null,
      iar_data:         r.iar_data as Record<string, string> | null,
      iar_image_url:    r.iar_image_url,
      created_at:       r.created_at?.toISOString() ?? null,
      inspection_id:    r.inspection_id,
      inspection_result: r.inspection.result,
      inspection_date:  r.inspection.inspection_date.toISOString().slice(0, 10),
      inspector_name:   r.inspection.inspector_name,
    }))
      },
      { id: deliveryId }
    )
  } catch (e) {
    console.error('[getIarRecords]', e)
    return []
  }
}

// ─── IAR sheet snapshot (single round-trip for the cached client IAR page) ─

export interface IarSnapshot {
  delivery: DeliveryForInspection | null
  records: IarRecordRow[]
}

/**
 * Delivery + IAR history for one IAR sheet. Each inner reader keeps its own
 * Redis entry, and the assembled snapshot gets a scoped 30s entry on top —
 * back-navigation is served from the browser cache instantly and only
 * revalidates silently when stale. Never throws: missing / foreign
 * deliveries resolve to null so the client page can notFound().
 */
export async function getIarSnapshot(deliveryParam: string): Promise<IarSnapshot> {
  const deliveryId = await resolveInspectionDeliveryId(deliveryParam)
  if (!deliveryId) return { delivery: null, records: [] }
  const { withScopedCache } = await import('@/lib/personnel-cache')
  return withScopedCache('personnel:iar-snapshot', 30, async () => {
    try {
      const [delivery, records] = await Promise.all([
        getDeliveryForInspection(deliveryId).catch(() => null),
        getIarRecords(deliveryId).catch(() => [] as IarRecordRow[]),
      ])
      return { delivery, records }
    } catch (e) {
      console.error('[getIarSnapshot]', e)
      return { delivery: null, records: [] }
    }
  }, { id: deliveryId })
}
