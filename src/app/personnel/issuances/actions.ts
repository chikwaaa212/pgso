'use server'

import { revalidatePath } from 'next/cache'

import { createClient } from '@/lib/supabase/server'
import { writeAuditLog } from '@/lib/audit'
import { getPersonnelScope } from '@/lib/personnel-scope'
import prisma from '@/lib/prisma'
import { getRequestLines, parseQtyLine } from '@/app/personnel/requests/actions'
import {
  resolveIssuanceDocType,
  requiresRisCompanion,
  type IssuanceDocType,
} from '@/lib/issuance-rules'
import {
  currentDocumentYear,
  nextDocumentNumber,
} from '@/lib/document-number'
import { parseTransferDestination } from '@/lib/transfer-target'
import { assetOptionDisabledReason } from '@/lib/asset-option'
import { classifyCondition } from '@/lib/reporting'
import { claimUnits } from '@/lib/asset-units'
import { resolveManualEmployee } from '@/lib/manual-employee'

// ─── Raw data layer ──────────────────────────────────────────────────────────
// NOTE: uses $queryRaw/$executeRaw instead of prisma.issuanceRecord so this
// module type-checks and runs even when the generated Prisma client predates
// migration 13 (Windows dev-server locks query_engine, blocking regenerate).
// Run `npx prisma generate` after restarting the dev server to restore the
// typed client; the SQL below keeps working either way.

interface IssuanceDbRow {
  id: string
  doc_type: string
  doc_no: string | null
  doc_date: Date | string | null
  asset_id: string | null
  inventory_id: string | null
  employee_id: string
  request_id: string | null
  quantity: number
  unit_cost: unknown
  total_amount: unknown
  issuance_data: Record<string, string> | null
  image_url: string | null
  created_at: Date | string | null
  created_by: string | null
}

function isoDate(v: Date | string | null): string | null {
  if (!v) return null
  const d = v instanceof Date ? v : new Date(v)
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString().slice(0, 10)
}

function isoDateTime(v: Date | string | null): string | null {
  if (!v) return null
  const d = v instanceof Date ? v : new Date(v)
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString()
}

export interface IssuanceListOpts {
  page?: number
  pageSize?: number
  q?: string
  docType?: string
  /**
   * Documents → RIS tab: include PAR/ICS records that carry a companion RIS
   * (stored in issuance_data.risNo) next to genuine RIS issuances.
   */
  includeCompanionRis?: boolean
}

async function listIssuanceRows(opts: IssuanceListOpts = {}): Promise<{ rows: IssuanceDbRow[]; total: number }> {
  try {
    // Own-data only for personnel; super_admin sees all.
    const scope = await getPersonnelScope()
    if (scope.isEmpty || !scope.userId) return { rows: [], total: 0 }
    const page = Math.floor(Number(opts.page)) >= 1 ? Math.min(Math.floor(Number(opts.page)), 1000) : 1
    const pageSize = Number.isFinite(Number(opts.pageSize))
      ? Math.min(Math.max(Math.floor(Number(opts.pageSize)), 1), 1000)
      : 500
    const offset = (page - 1) * pageSize
    const q = (opts.q ?? '').trim().slice(0, 120)
    const docType = (opts.docType ?? 'all').trim().toUpperCase()
    const like = q ? `%${q}%` : null
    const typeFilter = docType !== 'ALL' ? docType : null
    const me = scope.userId
    // Composed filter: owner + doc-type + text search across doc no/type,
    // receiving employee, and the JSONB payload text (covers multi-line item
    // labels that live only inside issuance_data).
    const { Prisma } = await import('@prisma/client')
    const issuanceConds: InstanceType<typeof Prisma.Sql>[] = []
    if (!scope.isSuperAdmin) issuanceConds.push(Prisma.sql`ir.created_by = ${me}::uuid`)
    if (typeFilter) {
      if (opts.includeCompanionRis && typeFilter === 'RIS') {
        issuanceConds.push(Prisma.sql`(
          ir.doc_type = 'RIS'
          OR (
            ir.doc_type IN ('PAR', 'ICS')
            AND COALESCE(ir.issuance_data->>'risNo', '') <> ''
          )
        )`)
      } else {
        issuanceConds.push(Prisma.sql`ir.doc_type = ${typeFilter}`)
      }
    }
    if (like) {
      issuanceConds.push(Prisma.sql`(
        ir.doc_no ILIKE ${like} OR ir.doc_type ILIKE ${like}
        OR ir.issuance_data->>'risNo' ILIKE ${like}
        OR p.full_name ILIKE ${like}
        OR ir.issuance_data::text ILIKE ${like}
        OR a.article ILIKE ${like} OR a.account_code ILIKE ${like}
        OR s.item_name ILIKE ${like} OR s.account_code ILIKE ${like}
      )`)
    }
    const issuanceWhere =
      issuanceConds.length > 0 ? Prisma.sql`WHERE ${Prisma.join(issuanceConds, ' AND ')}` : Prisma.empty
    const issuanceFrom = Prisma.sql`
      FROM issuance_records ir
      LEFT JOIN profiles p ON p.id = ir.employee_id
      LEFT JOIN assets a ON a.id = ir.asset_id
      LEFT JOIN inventory s ON s.id = ir.inventory_id`
    async function countRows(): Promise<number> {
      try {
        const r = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*)::bigint AS count ${issuanceFrom} ${issuanceWhere}`
        return Number(r[0]?.count ?? 0)
      } catch {
        return 0
      }
    }
    async function fetchRows(): Promise<IssuanceDbRow[]> {
      return prisma.$queryRaw<IssuanceDbRow[]>`
        SELECT ir.id::text AS id, ir.doc_type, ir.doc_no, ir.doc_date,
               ir.asset_id::text AS asset_id, ir.inventory_id::text AS inventory_id,
               ir.employee_id::text AS employee_id, ir.request_id::text AS request_id,
               ir.quantity, ir.unit_cost, ir.total_amount, ir.issuance_data, ir.image_url, ir.created_at,
               ir.created_by::text AS created_by
        ${issuanceFrom} ${issuanceWhere}
        ORDER BY ir.created_at DESC LIMIT ${pageSize} OFFSET ${offset}`
    }
    const [rows, total] = await Promise.all([fetchRows(), countRows()])
    return { rows, total }
  } catch (e) {
    console.error('[listIssuanceRows]', e)
    return { rows: [], total: 0 }
  }
}

async function getIssuanceRow(id: string): Promise<IssuanceDbRow | null> {
  try {
    const scope = await getPersonnelScope()
    if (scope.isEmpty || !scope.userId) return null
    if (scope.isSuperAdmin) {
      const rows = await prisma.$queryRaw<IssuanceDbRow[]>`
        SELECT id::text AS id, doc_type, doc_no, doc_date,
               asset_id::text AS asset_id, inventory_id::text AS inventory_id,
               employee_id::text AS employee_id, request_id::text AS request_id,
               quantity, unit_cost, total_amount, issuance_data, image_url, created_at,
               created_by::text AS created_by
        FROM issuance_records WHERE id = ${id}::uuid`
      return rows[0] ?? null
    }
    const rows = await prisma.$queryRaw<IssuanceDbRow[]>`
      SELECT id::text AS id, doc_type, doc_no, doc_date,
             asset_id::text AS asset_id, inventory_id::text AS inventory_id,
             employee_id::text AS employee_id, request_id::text AS request_id,
             quantity, unit_cost, total_amount, issuance_data, image_url, created_at,
             created_by::text AS created_by
      FROM issuance_records WHERE id = ${id}::uuid AND created_by = ${scope.userId}::uuid`
    return rows[0] ?? null
  } catch (e) {
    console.error('[getIssuanceRow]', e)
    return null
  }
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface IssuanceRecordRow {
  id: string
  doc_type: string // 'PAR' | 'ICS'
  doc_no: string | null
  doc_date: string | null
  asset_id: string | null
  inventory_id: string | null
  employee_id: string
  employee_name: string
  request_id: string | null
  quantity: number
  unit_cost: number | null
  total_amount: number | null
  item_label: string
  issuance_data: Record<string, string> | null
  image_url: string | null
  created_at: string | null
  created_by: string | null
  /** RIS tab only: this row is the companion RIS of a PAR/ICS record. */
  view_doc?: 'ris'
}

export interface IssuanceDetail extends IssuanceRecordRow {
  asset_snapshot: {
    qr_code: string | null
    property_number: string | null
    account_code: string | null
    article: string | null
    description: string | null
    unit: string | null
    unit_cost: number | null
    total_cost: number | null
    date_acquired: string | null
  } | null
  inventory_snapshot: {
    item_name: string | null
    account_code: string | null
    unit: string | null
    unit_cost: number | null
  } | null
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function labelFor(asset: {
  qr_code?: string | null
  account_code?: string | null
  article?: string | null
  description?: string | null
  item_name?: string | null
} | null): string {
  if (!asset) return '—'
  const bits = [
    (asset as { qr_code?: string | null }).qr_code ??
      (asset as { account_code?: string | null }).account_code,
    (asset as { article?: string | null }).article ??
      (asset as { item_name?: string | null }).item_name,
    (asset as { description?: string | null }).description,
  ].filter(Boolean) as string[]
  return bits.length > 0 ? bits.join(' — ').slice(0, 80) : 'Item'
}

/**
 * Consolidated (multi-line) docs store every line in issuance_data.lines
 * with null FK columns — label them "N items — first line" so lists stay
 * meaningful. Single-line docs fall back to the asset/stock label.
 */
function consolidatedLabel(
  data: Record<string, unknown> | null,
  fallback: string
): string {
  try {
    const lines = (data as { lines?: unknown } | null)?.lines
    if (Array.isArray(lines) && lines.length > 0) {
      const first = lines[0] as { description?: unknown; label?: unknown }
      const firstText =
        (typeof first?.description === 'string' && first.description.trim()) ||
        (typeof first?.label === 'string' && first.label.trim()) ||
        ''
      if (lines.length > 1)
        return firstText
          ? `${lines.length} items — ${firstText}`.slice(0, 80)
          : `${lines.length} items`
      return firstText ? firstText.slice(0, 80) : fallback
    }
  } catch {
    /* fall through to fallback */
  }
  return fallback
}

/**
 * Why an asset can no longer take a NEW assignment (null = assignable).
 * Delegates to the shared rule (`lib/asset-option`) so the issuance picker,
 * request dialog and employee picker can never drift apart. Already-assigned,
 * non-available, or quantity-depleted assets are shown disabled instead of
 * silently vanishing from the pick lists — a lot that still has units on hand
 * may be issued again.
 */
function assetDisabledReason(a: {
  status?: string | null
  quantity?: number | null
  assigned_to?: string | null
  condition?: string | null
}): string | null {
  return assetOptionDisabledReason({ source: 'asset', ...a })
}

function stockDisabledReason(quantity: number, condition?: string | null): string | null {
  return assetOptionDisabledReason({ source: 'stock', quantity, condition })
}

/** Human-readable refusal when an asset fails the assignability check. */
function assetRefusal(
  label: string,
  a: { status?: string | null; quantity?: number | null; assigned_to?: string | null; condition?: string | null }
): string {
  const reason = assetDisabledReason(a)
  if (reason === 'Already assigned')
    return `${label} is already assigned and cannot be assigned again.`
  if (reason === 'Out of stock') return `${label} is out of stock.`
  if (reason === 'Unserviceable')
    return `${label} is unserviceable and cannot be assigned until it is marked serviceable again.`
  if (reason) return `${label} is currently ${reason.toLowerCase()} and cannot be assigned.`
  return `${label} cannot be assigned.`
}

const REFUSAL_PREFIX = 'ASSIGN_REFUSAL::'

/** Throws an assignability refusal that survives the transaction catch. */
function throwRefusal(msg: string): never {
  throw new Error(`${REFUSAL_PREFIX}${msg}`)
}

/** Extracts a refusal message from a caught transaction error, if any. */
function refusalMessage(e: unknown): string | null {
  if (
    e instanceof Error &&
    typeof e.message === 'string' &&
    e.message.startsWith(REFUSAL_PREFIX)
  ) {
    return e.message.slice(REFUSAL_PREFIX.length)
  }
  return null
}

// ─── List ────────────────────────────────────────────────────────────────────

async function fetchEmployeeNames(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  try {
    const profiles = await prisma.profile.findMany({
      where: { id: { in: ids } },
      select: { id: true, full_name: true },
    })
    return new Map(profiles.map((p) => [p.id, p.full_name ?? 'Unknown employee']))
  } catch {
    return new Map()
  }
}

export async function getIssuancesPage(
  opts: IssuanceListOpts = {}
): Promise<{ rows: IssuanceRecordRow[]; total: number }> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  const page = Math.floor(Number(opts.page)) >= 1 ? Math.min(Math.floor(Number(opts.page)), 1000) : 1
  const pageSize = Number.isFinite(Number(opts.pageSize))
    ? Math.min(Math.max(Math.floor(Number(opts.pageSize)), 1), 1000)
    : 10
  const q = (opts.q ?? '').trim().slice(0, 120)
  const docType = (opts.docType ?? 'all').trim()
  const includeCompanionRis = opts.includeCompanionRis === true
  return withScopedCache('personnel:issuances', 30, async () => {
  try {
    const { rows, total } = await listIssuanceRows({ page, pageSize, q, docType, includeCompanionRis })
    if (rows.length === 0) return { rows: [], total }
    const names = await fetchEmployeeNames([...new Set(rows.map((r) => r.employee_id))])

    const [assets, stocks] = await Promise.all([
      prisma.asset
        .findMany({
          where: { id: { in: rows.map((r) => r.asset_id).filter(Boolean) as string[] } },
          select: { id: true, qr_code: true, account_code: true, article: true, description: true },
        })
        .catch(() => []),
      prisma.inventoryItem
        .findMany({
          where: { id: { in: rows.map((r) => r.inventory_id).filter(Boolean) as string[] } },
          select: { id: true, item_name: true, account_code: true },
        })
        .catch(() => []),
    ])
    const assetMap = new Map(assets.map((a) => [a.id, a]))
    const stockMap = new Map(stocks.map((s) => [s.id, s]))

    const mapped = rows.map((r) => {
      const item = r.asset_id
        ? (assetMap.get(r.asset_id) ?? null)
        : r.inventory_id
          ? (stockMap.get(r.inventory_id) ?? null)
          : null
      const data = (r.issuance_data ?? {}) as Record<string, string | undefined>
      const companionRisNo =
        includeCompanionRis && r.doc_type !== 'RIS'
          ? (data.risNo ?? '').trim()
          : ''
      const isCompanionRis = companionRisNo !== ''
      return {
        id: r.id,
        doc_type: isCompanionRis ? 'RIS' : r.doc_type,
        doc_no: isCompanionRis ? companionRisNo : r.doc_no,
        doc_date: isCompanionRis
          ? isoDate(data.risDate ?? null) ?? isoDate(r.doc_date)
          : isoDate(r.doc_date),
        asset_id: r.asset_id,
        inventory_id: r.inventory_id,
        employee_id: r.employee_id,
        employee_name: names.get(r.employee_id) ?? 'Unknown employee',
        request_id: r.request_id,
        quantity: r.quantity,
        unit_cost: num(r.unit_cost),
        total_amount: num(r.total_amount),
        item_label: consolidatedLabel(
          r.issuance_data as Record<string, unknown> | null,
          labelFor(item)
        ),
        issuance_data: (r.issuance_data as Record<string, string> | null) ?? null,
        image_url: r.image_url,
        created_at: isoDateTime(r.created_at),
        created_by: r.created_by ?? null,
        ...(isCompanionRis ? { view_doc: 'ris' as const } : {}),
      }
    })
    return { rows: mapped, total }
  } catch (e) {
    console.error('[getIssuances]', e)
    return { rows: [], total: 0 }
  }
  }, { page, pageSize, q, docType, includeCompanionRis })
}

/** Every PAR/ICS issuance, newest first. Missing table → [] (run migration 13). */
export async function getIssuances(): Promise<IssuanceRecordRow[]> {
  const { rows } = await getIssuancesPage({ page: 1, pageSize: 500 })
  return rows
}

export interface RelatedIssuanceRow {
  id: string
  doc_type: string
  doc_no: string | null
  doc_date: string | null
  employee_name: string
  created_at: string | null
}

/**
 * The few documents this one should link to: same receiver or same item.
 * Bounded LIMIT instead of loading the whole issuance history and filtering
 * it in the page.
 */
export async function getRelatedIssuances(
  id: string,
  limit = 8
): Promise<RelatedIssuanceRow[]> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return []
  }
  const { withScopedCache } = await import('@/lib/personnel-cache')
  return withScopedCache(
    'personnel:issuance-related',
    30,
    async () => {
      try {
        const scope = await getPersonnelScope()
        if (scope.isEmpty || !scope.userId) return []
        const { Prisma } = await import('@prisma/client')
        const take = Math.min(
          Math.max(Math.floor(Number(limit)) || 8, 1),
          20
        )
        const owner = scope.isSuperAdmin
          ? Prisma.empty
          : Prisma.sql`AND ir.created_by = ${scope.userId}::uuid`
        const rows = await prisma.$queryRaw<RelatedIssuanceRow[]>`
          SELECT ir.id::text AS id, ir.doc_type, ir.doc_no, ir.doc_date,
                 p.full_name AS employee_name, ir.created_at
          FROM issuance_records ir
          LEFT JOIN profiles p ON p.id = ir.employee_id
          WHERE ir.id <> ${id}::uuid
            AND (
              ir.employee_id = (SELECT employee_id FROM issuance_records WHERE id = ${id}::uuid)
              OR ir.asset_id = (SELECT asset_id FROM issuance_records WHERE id = ${id}::uuid)
              OR ir.inventory_id = (SELECT inventory_id FROM issuance_records WHERE id = ${id}::uuid)
            )
            ${owner}
          ORDER BY ir.created_at DESC
          LIMIT ${take}`
        return rows.map((r) => ({
          id: r.id,
          doc_type: r.doc_type,
          doc_no: r.doc_no,
          doc_date: r.doc_date ? isoDate(r.doc_date) : null,
          employee_name: r.employee_name ?? 'Unknown employee',
          created_at: isoDateTime(r.created_at),
        }))
      } catch (e) {
        console.error('[getRelatedIssuances]', e)
        return []
      }
    },
    { id, limit }
  )
}

/** Single issuance with live asset/stock snapshots for the sheet.
 * Per-record scoped Redis cache (30s) — overlay revisits are cache hits.
 * Busted automatically by bustPersonnelCache() on writes. */
export async function getIssuance(id: string): Promise<IssuanceDetail | null> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  return withScopedCache(
    'personnel:issuance-detail',
    30,
    () => fetchIssuance(id),
    { id }
  )
}

/**
 * The companion RIS of a PAR/ICS record, shaped like an issuance detail so the
 * Documents RIS tab can reuse the same preview/overlay. Returns null when the
 * record has no RIS (genuine RIS rows should use getIssuance instead).
 */
export async function getIssuanceRis(
  id: string
): Promise<IssuanceDetail | null> {
  const r = await getIssuance(id)
  if (!r) return null
  const data = (r.issuance_data ?? {}) as Record<string, string>
  const risNo = (data.risNo ?? '').trim()
  if (!risNo) return null
  return {
    ...r,
    doc_type: 'RIS',
    doc_no: risNo,
    doc_date: (data.risDate ?? '').trim() || r.doc_date,
    view_doc: 'ris',
  }
}

async function fetchIssuance(id: string): Promise<IssuanceDetail | null> {
  try {
    const r = await getIssuanceRow(id)
    if (!r) return null
    const names = await fetchEmployeeNames([r.employee_id])
    const [asset, stock] = await Promise.all([
      r.asset_id
        ? prisma.asset
            .findUnique({
              where: { id: r.asset_id },
              select: {
                qr_code: true,
                property_number: true,
                account_code: true,
                article: true,
                description: true,
                unit: true,
                unit_cost: true,
                total_cost: true,
                date_acquired: true,
              },
            })
            .catch(() => null)
        : Promise.resolve(null),
      r.inventory_id
        ? prisma.inventoryItem
            .findUnique({
              where: { id: r.inventory_id },
              select: { item_name: true, account_code: true, unit: true, unit_cost: true },
            })
            .catch(() => null)
        : Promise.resolve(null),
    ])
    const item = r.asset_id && asset
      ? { qr_code: asset.qr_code, account_code: asset.account_code, article: asset.article, description: asset.description }
      : r.inventory_id && stock
        ? { account_code: stock.account_code, item_name: stock.item_name }
        : null
    return {
      id: r.id,
      doc_type: r.doc_type,
      doc_no: r.doc_no,
      doc_date: isoDate(r.doc_date),
      asset_id: r.asset_id,
      inventory_id: r.inventory_id,
      employee_id: r.employee_id,
      employee_name: names.get(r.employee_id) ?? 'Unknown employee',
      request_id: r.request_id,
      quantity: r.quantity,
      unit_cost: num(r.unit_cost),
      total_amount: num(r.total_amount),
      item_label: consolidatedLabel(
        r.issuance_data as Record<string, unknown> | null,
        labelFor(item)
      ),
      issuance_data: (r.issuance_data as Record<string, string> | null) ?? null,
      image_url: r.image_url,
      created_at: isoDateTime(r.created_at),
      created_by: r.created_by ?? null,
      asset_snapshot: asset
        ? {
            qr_code: asset.qr_code,
            property_number: asset.property_number,
            account_code: asset.account_code,
            article: asset.article,
            description: asset.description,
            unit: asset.unit,
            unit_cost: num(asset.unit_cost),
            total_cost: num(asset.total_cost),
            date_acquired: asset.date_acquired?.toISOString().slice(0, 10) ?? null,
          }
        : null,
      inventory_snapshot: stock
        ? {
            item_name: stock.item_name,
            account_code: stock.account_code,
            unit: stock.unit,
            unit_cost: num(stock.unit_cost),
          }
        : null,
    }
  } catch (e) {
    console.error('[getIssuance]', e)
    return null
  }
}

// ─── Form options (personnel-initiated direct assignment) ────────────────────

export interface IssuanceEmployeeOption {
  id: string
  full_name: string
  position: string | null
  office: string | null
}

export interface IssuanceAssetOption {
  id: string
  kind: 'asset' | 'stock'
  label: string
  quantity: number | null
  unit: string | null
  unit_cost: number | null
  total_cost: number | null
  account_code: string | null
  /** Holder of an individually tracked asset (null for stock / unassigned).
   *  Transfers are allowed to move an item its requester already holds. */
  assigned_to: string | null
  /** Null when the item can be newly assigned; otherwise the display
   *  reason ("Already assigned" / "Out of stock" / status) — the UI
   *  renders these options disabled instead of hiding them. */
  disabledReason: string | null
}

/** Employees + assignable items with costs for the ₱50k PAR/ICS decision. */
export async function getIssuanceFormOptions(): Promise<{
  employees: IssuanceEmployeeOption[]
  items: IssuanceAssetOption[]
}> {
  const { withCache, cacheKey } = await import('@/lib/personnel-cache')
  // The stock picker must mirror the stock ledger the caller is looking at:
  // - personnel see only passed-inspection stock lots (same as /personnel/stocks)
  // - super admins see the full inventory ledger (same as /super-admin/stocks)
  let passedStockOnly = true
  try {
    const scope = await getPersonnelScope()
    passedStockOnly = !scope.isSuperAdmin
  } catch {
    /* fail closed to the personnel stock view */
  }
  return withCache(cacheKey('personnel:issuance-form-options', { passedStockOnly }), 60, async () => {
  try {
    // Profiles via raw SQL: position/office (migration 14) may postdate the
    // generated client — same pattern as issuance_records / request_items.
    const profRows = await prisma.$queryRaw<
      { id: string; full_name: string | null; position: string | null; office: string | null }[]
    >`
      SELECT id::text AS id, full_name, position, office FROM profiles
      WHERE status = 'active' AND role = 'employee' ORDER BY full_name ASC`
      .catch(() => [] as { id: string; full_name: string | null; position: string | null; office: string | null }[])
    const [assets, stocks, assetLots] = await Promise.all([
      prisma.asset.findMany({
        orderBy: { created_at: 'desc' },
        select: {
          id: true,
          qr_code: true,
          account_code: true,
          article: true,
          description: true,
          quantity: true,
          unit: true,
          unit_cost: true,
          total_cost: true,
          status: true,
          assigned_to: true,
          condition: true,
        },
      }),
      passedStockOnly
        ? prisma.$queryRaw<
            Array<{
              id: string
              item_name: string
              account_code: string | null
              quantity: number
              unit: string | null
              unit_cost: unknown
              total_cost: unknown
            }>
          >`
            SELECT i.id::text AS id, i.item_name, i.account_code, i.quantity,
                   i.unit, i.unit_cost, i.total_cost
            FROM inventory i
            WHERE i.deleted_at IS NULL
              AND i.delivery_kind = 'stock'
              AND EXISTS (
                SELECT 1
                FROM delivery_items di
                JOIN inspections ins ON ins.delivery_id = di.delivery_id
                WHERE ins.result = 'passed'
                  AND lower(di.item_name) = lower(i.item_name)
                  AND di.unit IS NOT DISTINCT FROM i.unit
              )
            ORDER BY i.item_name ASC`
        : prisma.inventoryItem.findMany({
            orderBy: { item_name: 'asc' },
            select: {
              id: true,
              item_name: true,
              account_code: true,
              quantity: true,
              unit: true,
              unit_cost: true,
              total_cost: true,
            },
          }),
      // Asset-kind lots a passed inspection stocked into inventory are part of
      // the Assets registry (/personnel/assets and /super-admin/assets merge
      // them with the `assets` table), so the asset picker must offer them too.
      prisma.$queryRaw<
        Array<{
          id: string
          item_name: string
          account_code: string | null
          quantity: number
          unit: string | null
          unit_cost: unknown
          total_cost: unknown
          asset_condition: string | null
        }>
      >`
        SELECT i.id::text AS id, i.item_name, i.account_code, i.quantity,
               i.unit, i.unit_cost, i.total_cost,
               (SELECT a2.condition FROM assets a2 WHERE a2.id = i.id LIMIT 1) AS asset_condition
        FROM inventory i
        WHERE i.deleted_at IS NULL
          AND i.delivery_kind = 'asset'
          AND EXISTS (
            SELECT 1
            FROM delivery_items di
            JOIN inspections ins ON ins.delivery_id = di.delivery_id
            WHERE ins.result = 'passed'
              AND lower(di.item_name) = lower(i.item_name)
              AND di.unit IS NOT DISTINCT FROM i.unit
          )
        ORDER BY i.item_name ASC`,
    ])
    // Inspected lots keep their condition on the linked asset record (same id).
    const stockIds = stocks.map((s) => s.id)
    const linkedStockConditions = stockIds.length
      ? await prisma.asset
          .findMany({
            where: { id: { in: stockIds } },
            select: { id: true, condition: true },
          })
          .catch(() => [] as { id: string; condition: string | null }[])
      : []
    const stockConditionById = new Map(linkedStockConditions.map((a) => [a.id, a.condition]))
    // An inspected lot can share its id with a registry asset row. Emit one
    // option per id or the select gets duplicate keys/values.
    const assetIdSet = new Set(assets.map((a) => a.id))
    // Super admins also see asset-kind lots on the full stock ledger, so the
    // same id can appear once as an Asset and once as a Stock. The client
    // keeps options unique per (kind, id) and resolves the picker by kind.
    const linkedAssetLots = assetLots.filter((l) => !assetIdSet.has(l.id))
    return {
      employees: profRows.map((p) => ({
        id: p.id,
        full_name: p.full_name ?? 'Unnamed',
        position: p.position,
        office: p.office,
      })),
      items: [
        ...assets.map((a) => ({
          id: a.id,
          kind: 'asset' as const,
          label: labelFor(a),
          quantity: a.quantity,
          unit: a.unit,
          unit_cost: num(a.unit_cost),
          total_cost: num(a.total_cost),
          account_code: a.account_code,
          assigned_to: a.assigned_to,
          disabledReason: assetDisabledReason(a),
        })),
        ...linkedAssetLots.map((l) => ({
          id: l.id,
          kind: 'asset' as const,
          label: labelFor({ account_code: l.account_code, item_name: l.item_name }),
          quantity: Number(l.quantity),
          unit: l.unit,
          unit_cost: num(l.unit_cost),
          total_cost: num(l.total_cost),
          account_code: l.account_code,
          assigned_to: null,
          disabledReason: assetDisabledReason({
            quantity: Number(l.quantity),
            status: 'available',
            assigned_to: null,
            condition: l.asset_condition,
          }),
        })),
        ...stocks.filter((s) => !assetIdSet.has(s.id)).map((s) => ({
          id: s.id,
          kind: 'stock' as const,
          label: labelFor({ account_code: s.account_code, item_name: s.item_name }),
          quantity: s.quantity,
          unit: s.unit,
          unit_cost: num(s.unit_cost),
          total_cost: num(s.total_cost),
          account_code: s.account_code,
          assigned_to: null,
          disabledReason: stockDisabledReason(s.quantity, stockConditionById.get(s.id) ?? null),
        })),
      ],
    }
  } catch (e) {
    console.error('[getIssuanceFormOptions]', e)
    return { employees: [], items: [] }
  }
  })
}

// ─── Shared evaluation input ─────────────────────────────────────────────────

export interface EvaluateLineInput {
  assetId?: string
  inventoryId?: string
  /** Declared pool from the request/evaluation — stock lines become a RIS. */
  kind?: 'asset' | 'stock'
  quantity?: number
  /**
   * Personnel-entered unit cost, used ONLY when the item has no cost on
   * record — otherwise the on-record cost always wins.
   */
  unitCostOverride?: number | null
  /** Per-line description override (multi-line modal rows). */
  lineDescription?: string
}

export interface EvaluateIssuanceInput {
  employeeId: string
  /**
   * Hand-typed recipient name used when the employee has no account yet.
   * Resolved to (or creates) a directory profile so the issuance has a stable
   * employee id. Ignored when `employeeId` is set.
   */
  employeeName?: string
  /** Exactly one of these when isForIssuance is true (single-item paths). */
  assetId?: string
  inventoryId?: string
  quantity?: number
  /**
   * Multi-line approval (request path): one issuance record per line.
   * When present it takes precedence over the single-item fields above.
   */
  lines?: EvaluateLineInput[]
  /** Step 2 — issuance check. False → stays in stock, no doc, no assignment. */
  isForIssuance: boolean
  /**
   * Explicit document chosen by the operator (RIS, PAR or ICS). When omitted
   * the suggestion decides: stock-only → RIS, otherwise the ₱50k value rule.
   */
  docType?: IssuanceDocType
  entity: string
  /** A7 of the PAR sheet — the LGU line. Defaults to the province. */
  lgu?: string
  fundCluster?: string
  /** RIS header fields (stock issuances). */
  division?: string
  fppCode?: string
  office?: string
  /**
   * Companion RIS captured on every PAR/ICS issuance (second dialog step).
   * A RIS issuance uses the fields above instead.
   */
  risNo?: string
  risDate?: string
  risDivision?: string
  risFppCode?: string
  risOffice?: string
  risPurpose?: string
  docNo?: string
  docDate?: string // ISO yyyy-mm-dd
  description?: string
  propertyNo?: string
  inventoryItemNo?: string
  estUsefulLife?: string
  dateAcquired?: string
  /** PAR supplier block — these values print on the official sheet. */
  supplier?: string
  invoiceNo?: string
  invoiceDate?: string
  poNo?: string
  poDate?: string
  prNo?: string
  prDate?: string
  dvNo?: string
  cafoaNo?: string
  trackingNo?: string
  accountCode?: string
  /** "FOR THE USE OF …" note on the PAR. */
  purpose?: string
  governor?: string
  /** Custodian side (PAR "Issued by" / ICS "Received from"). */
  fromName?: string
  fromPosition?: string
  fromDate?: string
  /** End-user side (PAR "Received by" / ICS "Received by"). */
  toName?: string
  toPosition?: string
  toDate?: string
}

export interface IssuanceState {
  success?: boolean
  error?: string
  docType?: IssuanceDocType
  recordId?: string
  /** Multi-line approvals: every created record + doc (in line order). */
  recordIds?: string[]
  docTypes?: IssuanceDocType[]
  docNos?: string[]
  /** True when the item was kept in stock (not for issuance). */
  notIssued?: boolean
}

function clean(v: string | undefined): string {
  return v?.trim() ?? ''
}

/**
 * Resolve the document number for a new issuance.
 *
 * `requested` (the value prefilled in the dialog) is kept when it is still
 * unused; otherwise the next `PAR/ICS/RIS-<year>-NNN` is assigned. Raw SQL
 * keeps this working even when the generated Prisma client predates the
 * `issuance_records` migration (see the note at the top of this module).
 */
async function resolveIssuanceDocNo(
  docType: IssuanceDocType,
  year: number,
  requested?: string
): Promise<string> {
  const prefix = `${docType}-${year}-`
  // Companion RIS numbers live in issuance_data.risNo rather than doc_no, so
  // include them or an asset-issued RIS could reuse a stock RIS number.
  const rows = await prisma.$queryRaw<
    Array<{ doc_no: string | null; ris_no: string | null }>
  >`
    SELECT doc_no, issuance_data->>'risNo' AS ris_no
    FROM issuance_records
    WHERE doc_no LIKE ${`${prefix}%`}
       OR (issuance_data->>'risNo') LIKE ${`${prefix}%`}`
  const want = clean(requested)
  if (
    want &&
    !rows.some(
      (row) =>
        clean(row.doc_no ?? undefined).toUpperCase() === want.toUpperCase() ||
        clean(row.ris_no ?? undefined).toUpperCase() === want.toUpperCase()
    )
  ) {
    return want
  }
  return nextDocumentNumber(
    rows.flatMap((row) => [row.doc_no, row.ris_no]),
    docType,
    year
  )
}

/**
 * Resolve the companion RIS saved with every PAR/ICS issuance. Returns
 * `fields: undefined` for RIS issuances (the ledger form is already the RIS)
 * and a validation error when the mandatory Division/FPP Code are missing.
 */
async function resolveCompanionRisFields(
  input: EvaluateIssuanceInput,
  docType: IssuanceDocType,
  docDate: string
): Promise<{ fields?: Record<string, string>; error?: string }> {
  if (!requiresRisCompanion(docType)) return { fields: undefined }
  const risDivision = clean(input.risDivision) || clean(input.division)
  const risFppCode = clean(input.risFppCode) || clean(input.fppCode)
  if (!risDivision) return { error: 'Division is required on the RIS.' }
  if (!risFppCode) return { error: 'FPP Code is required on the RIS.' }
  const risDate = clean(input.risDate) || docDate
  if (!risDate || Number.isNaN(Date.parse(risDate)))
    return { error: 'A valid RIS date is required.' }
  let risNo: string
  try {
    risNo = await resolveIssuanceDocNo(
      'RIS',
      new Date(risDate).getUTCFullYear(),
      clean(input.risNo)
    )
  } catch (e) {
    console.error('[resolveCompanionRisFields:docNo]', e)
    return { error: 'Could not generate the RIS No. Please try again.' }
  }
  return {
    fields: {
      risNo,
      risDate,
      risDivision,
      risFppCode,
      risOffice: clean(input.risOffice) || clean(input.office),
      risPurpose: clean(input.risPurpose) || clean(input.purpose),
    },
  }
}

/**
 * System-suggested document number for the issuance dialog. The server still
 * assigns one on save when the field is left blank, so this is only a preview.
 */
export async function getSuggestedIssuanceDocNo(
  docType: IssuanceDocType
): Promise<string> {
  const safe: IssuanceDocType =
    docType === 'PAR' || docType === 'ICS' ? docType : 'RIS'
  try {
    return await resolveIssuanceDocNo(safe, currentDocumentYear())
  } catch (e) {
    console.error('[getSuggestedIssuanceDocNo]', e)
    return ''
  }
}


async function requireUserId(): Promise<string | null> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    return user?.id ?? null
  } catch {
    return null
  }
}

/**
 * Shared evaluation core (steps 2–4). Validates the issuance check +
 * ₱50k rule, persists the PAR/ICS record, and executes the assignment
 * (asset → assigned_to/end_user, stock → decrement) in one transaction.
 * Pass requestId for the employee-initiated path, null for direct.
 */
async function evaluateAndAssign(
  input: EvaluateIssuanceInput,
  requestId: string | null,
  createdBy: string | null
): Promise<IssuanceState> {
  let employeeId = clean(input.employeeId)
  const assetId = clean(input.assetId) || null
  const inventoryId = clean(input.inventoryId) || null
  const quantity = Math.max(1, Math.floor(Number(input.quantity) || 1))
  const entity = clean(input.entity)
  const docNoInput = clean(input.docNo)
  const docDate = clean(input.docDate)

  // No account yet? Resolve the typed name to (or create) a directory profile.
  if (!employeeId) {
    const manual = await resolveManualEmployee(input.employeeName ?? '', createdBy)
    if (!manual)
      return { error: 'Select the employee receiving the item, or type their name.' }
    employeeId = manual.id
  }

  let employeeName: string | null = null
  try {
    const employee = await prisma.profile.findUnique({
      where: { id: employeeId },
      select: { id: true, role: true, status: true, full_name: true },
    })
    if (!employee) return { error: 'Selected employee no longer exists.' }
    if (employee.role !== 'employee' || employee.status !== 'active')
      return { error: 'Only active employees can receive items.' }
    employeeName = employee.full_name ?? null
  } catch (e) {
    console.error('[evaluateAndAssign:employee]', e)
    return { error: 'Failed to verify the employee. Please try again.' }
  }

  // Step 2 — issuance check. Not for issuance → stays in stock, end.
  if (!input.isForIssuance) {
    return { success: true, notIssued: true }
  }

  if (!assetId && !inventoryId)
    return { error: 'Select the asset or stock item to issue.' }
  if (assetId && inventoryId)
    return { error: 'Select either an asset or a stock item, not both.' }

  // Snapshot costs for the step-3 value decision.
  let unitCost: number | null = null
  let total: number | null = null
  let description = clean(input.description)
  let unit = ''
  let propertyNo = clean(input.propertyNo)
  let inventoryItemNo = clean(input.inventoryItemNo)
  let dateAcquired = clean(input.dateAcquired)

  try {
    if (assetId) {
      const asset = await prisma.asset.findUnique({
        where: { id: assetId },
        select: {
          id: true,
          qr_code: true,
          property_number: true,
          account_code: true,
          article: true,
          description: true,
          unit: true,
          unit_cost: true,
          total_cost: true,
          date_acquired: true,
          status: true,
          quantity: true,
          assigned_to: true,
          condition: true,
        },
      })
      if (!asset) return { error: 'Selected asset no longer exists.' }
      const refusal = assetDisabledReason(asset)
      if (refusal)
        return {
          error: assetRefusal(
            asset.article ?? asset.description ?? 'Selected asset',
            asset
          ),
        }
      unitCost = num(asset.unit_cost)
      total =
        num(asset.total_cost) ??
        (unitCost !== null ? unitCost * 1 : 0)
      if (!description) description = asset.description ?? asset.article ?? ''
      unit = asset.unit ?? ''
      if (!propertyNo)
        propertyNo = asset.qr_code ?? asset.property_number ?? asset.account_code ?? ''
      if (!dateAcquired)
        dateAcquired = asset.date_acquired?.toISOString().slice(0, 10) ?? ''
      if (!inventoryItemNo) inventoryItemNo = asset.account_code ?? ''
    } else if (inventoryId) {
      const stock = await prisma.inventoryItem.findUnique({
        where: { id: inventoryId },
        select: {
          id: true,
          item_name: true,
          account_code: true,
          quantity: true,
          unit: true,
          unit_cost: true,
          total_cost: true,
        },
      })
      if (!stock) return { error: 'Selected stock item no longer exists.' }
      // Inspected lots share their condition with the linked asset record.
      const linked = await prisma.asset
        .findUnique({ where: { id: inventoryId }, select: { condition: true } })
        .catch(() => null)
      if (classifyCondition(linked?.condition) === 'unserviceable')
        return {
          error: `${stock.item_name} is unserviceable and cannot be assigned until it is marked serviceable again.`,
        }
      if (!Number.isInteger(quantity) || quantity < 1)
        return { error: 'Enter a quantity of at least 1.' }
      if (stock.quantity <= 0)
        return { error: `${stock.item_name} is out of stock.` }
      if (quantity > stock.quantity)
        return { error: `Only ${stock.quantity} on hand for this stock item.` }
      unitCost = num(stock.unit_cost)
      total = (unitCost ?? 0) * quantity
      if (!description) description = stock.item_name ?? ''
      unit = stock.unit ?? ''
      if (!inventoryItemNo) inventoryItemNo = stock.account_code ?? ''
    }
  } catch (e) {
    console.error('[evaluateAndAssign:snapshot]', e)
    return { error: 'Failed to read the selected item. Please try again.' }
  }

  // Step 3 — document type. The suggestion follows the ₱50k rule (PAR/ICS);
  // every issuance also captures a companion RIS. A legacy typed RIS is still
  // honoured for records prepared before the companion flow.
  const suggestedDocType = resolveIssuanceDocType(
    [assetId ? 'asset' : inventoryId ? 'stock' : null],
    total
  )
  const requestedDocType =
    input.docType === 'PAR' ||
    input.docType === 'ICS' ||
    input.docType === 'RIS'
      ? input.docType
      : null
  const docType = requestedDocType ?? suggestedDocType

  if (!entity) return { error: 'Entity name is required.' }
  if (docType === 'RIS') {
    if (!clean(input.division))
      return { error: 'Division is required on a RIS.' }
    if (!clean(input.fppCode))
      return { error: 'FPP Code is required on a RIS.' }
  }
  if (!docDate || Number.isNaN(Date.parse(docDate)))
    return { error: 'A valid document date is required.' }
  // Document numbers are system-assigned (PAR/ICS/RIS-YYYY-NNN) so an operator
  // never has to invent one; a typed value is still honoured when unused.
  let docNo: string
  try {
    docNo = await resolveIssuanceDocNo(
      docType,
      new Date(docDate).getUTCFullYear(),
      docNoInput
    )
  } catch (e) {
    console.error('[evaluateAndAssign:docNo]', e)
    return { error: `Could not generate the ${docType} No. Please try again.` }
  }

  // Every PAR/ICS also carries a filled RIS (second dialog step). It rides on
  // the same record so reports never count the same assignment twice.
  const companionRis = await resolveCompanionRisFields(input, docType, docDate)
  if (companionRis.error) return { error: companionRis.error }

  const fromName = clean(input.fromName)
  const toName = clean(input.toName) || employeeName || ''
  if (!fromName) return { error: 'Custodian name is required.' }
  if (!toName) return { error: 'End-user name is required.' }

  const issuanceData = {
    entity,
    lgu: clean(input.lgu) || 'PROVINCE OF DAVAO ORIENTAL',
    fundCluster: clean(input.fundCluster),
    // RIS header (stock issuances) — kept for every doc so switching types
    // never loses the typed values.
    division: clean(input.division),
    fppCode: clean(input.fppCode),
    office: clean(input.office),
    description,
    unit,
    propertyNo,
    inventoryItemNo,
    estUsefulLife: clean(input.estUsefulLife),
    dateAcquired,
    supplier: clean(input.supplier),
    invoiceNo: clean(input.invoiceNo),
    invoiceDate: clean(input.invoiceDate),
    poNo: clean(input.poNo),
    poDate: clean(input.poDate),
    prNo: clean(input.prNo),
    prDate: clean(input.prDate),
    dvNo: clean(input.dvNo),
    cafoaNo: clean(input.cafoaNo),
    trackingNo: clean(input.trackingNo),
    accountCode: clean(input.accountCode),
    purpose: clean(input.purpose),
    governor: clean(input.governor),
    fromName,
    fromPosition: clean(input.fromPosition),
    fromDate: clean(input.fromDate) || docDate,
    toName,
    toPosition: clean(input.toPosition),
    toDate: clean(input.toDate) || docDate,
    ...(companionRis.fields ?? {}),
  }

  try {
    // Remote (Supabase) latency is ~1s per round-trip and this body runs the
    // insert plus several asset/stock claims; Prisma's default 5s interactive
    // transaction budget expires mid-flight ("Transaction already closed")
    // and surfaces as a failed assignment. Give it real headroom.
    const recordId = await prisma.$transaction(async (tx) => {
      const { randomUUID } = await import('crypto')
      const newId = randomUUID()
      // Raw insert: works with or without a regenerated Prisma client.
      await tx.$executeRaw`
        INSERT INTO issuance_records
          (id, doc_type, doc_no, doc_date, asset_id, inventory_id, employee_id,
           request_id, quantity, unit_cost, total_amount, issuance_data, created_by)
        VALUES (${newId}::uuid, ${docType}, ${docNo || null},
          ${docDate}::date,
          ${assetId}::uuid,
          ${inventoryId}::uuid,
          ${employeeId}::uuid,
          ${requestId}::uuid,
          ${inventoryId ? quantity : 1},
          ${unitCost}, ${total},
          ${JSON.stringify(issuanceData)}::jsonb,
          ${createdBy}::uuid)`

      // Step 4 — assign the item to the employee (end user). Assets lose
      // one unit (or flip to "in use" when unique/depleted) so an assigned
      // asset can never be assigned again; stocks decrement likewise.
      if (assetId) {
        const cur = await tx.asset.findUnique({
          where: { id: assetId },
          select: { quantity: true, status: true, assigned_to: true, condition: true },
        })
        if (!cur) throwRefusal('Selected asset no longer exists.')
        if (assetDisabledReason(cur))
          throwRefusal(assetRefusal('Selected asset', cur))
        const q = cur?.quantity
        if (q == null) {
          await tx.asset.update({
            where: { id: assetId },
            data: {
              assigned_to: employeeId,
              ...(employeeName ? { end_user: employeeName } : {}),
              status: 'in use',
            },
          })
        } else {
          // Atomic claim: two clerks assigning the same last unit cannot both
          // win — the loser gets a refusal instead of a negative lot.
          const claimed = await tx.asset.updateMany({
            where: { id: assetId, quantity: { gt: 0 } },
            data: {
              assigned_to: employeeId,
              ...(employeeName ? { end_user: employeeName } : {}),
              quantity: { decrement: 1 },
            },
          })
          if (claimed.count === 0)
            throwRefusal('Selected asset has no units left to assign.')
          if (q - 1 <= 0) {
            await tx.asset.update({
              where: { id: assetId },
              data: { status: 'in use' },
            })
          }
        }
        // Stamp the assigned physical piece with its unique item code/QR tag.
        await claimUnits(tx, { assetId }, {
          count: 1,
          employeeId,
          issuanceId: newId,
          condition: cur?.condition ?? null,
        })
      } else if (inventoryId) {
        const stock = await tx.inventoryItem.findUnique({
          where: { id: inventoryId },
          select: { quantity: true },
        })
        if (!stock) throw new Error('Stock item disappeared.')
        const qty = Math.min(quantity, stock.quantity)
        const claimed = await tx.inventoryItem.updateMany({
          where: { id: inventoryId, quantity: { gte: qty } },
          data: { quantity: { decrement: qty } },
        })
        if (claimed.count === 0)
          throw new Error('Stock quantity changed — reload and try again.')
        await claimUnits(tx, { inventoryId }, {
          count: qty,
          employeeId,
          issuanceId: newId,
        })
      }
      return newId
    }, { maxWait: 15_000, timeout: 30_000 })
    // Await the single Redis bust BEFORE revalidating/reporting success:
    // the client's immediate refetch must not re-cache pre-write rows as
    // fresh. revalidatePath() below is pure Next.js (no hidden extra busts).
    const { bustPersonnelScopes, bustCachePrefixes } = await import('@/lib/personnel-cache')
    await bustPersonnelScopes(['issuances', 'documents', 'dashboard', 'assets', 'inventory', 'requests', 'issues'])
    // Employee-visible issuance data (docs, assets, detail sheets) changes
    // here too — bust the employee namespace (module-scoped, never the
    // whole cache). Human-frequency writes; correctness first.
    await bustCachePrefixes(['employee:'])
    revalidatePath('/personnel/documents')
    revalidatePath(`/personnel/issuances/${recordId}`)
    revalidatePath('/personnel/assets')
    revalidatePath('/personnel/requests')
    if (createdBy) {
      await writeAuditLog({
        userId: createdBy,
        action: 'issuance:create',
        module: 'issuances',
        details: {
          purpose: description || `Issue ${docType} to ${employeeName ?? employeeId}`,
          summary: `${docType}${docNo ? ` ${docNo}` : ''} → ${employeeName ?? employeeId}${requestId ? ` · request ${requestId.slice(0, 8).toUpperCase()}` : ''}`,
          reference_id: recordId,
          doc_type: docType,
          request_id: requestId,
        },
      })
    }
    return { success: true, docType, recordId }
  } catch (e) {
    console.error('[evaluateAndAssign:tx]', e)
    const refusal = refusalMessage(e)
    if (refusal) return { error: refusal }
    const msg =
      e instanceof Error && /relation "issuance_records" does not exist/i.test(e.message)
        ? 'Issuance table is missing. Apply migration 13_issuance_records, then try again.'
        : 'Failed to save the issuance. Please try again.'
    return { error: msg }
  }
}

// ─── Personnel-initiated direct assignment (no request) ──────────────────────

/**
 * Direct path: skips request/approval, goes straight into shared evaluation.
 * A single item uses the legacy per-record path; two or more lines use the
 * consolidated core so they share ONE PAR/ICS with a row per item — the same
 * behaviour as an approved multi-line request (and the inspection AIR sheet).
 */
export async function createDirectIssuance(
  input: EvaluateIssuanceInput
): Promise<IssuanceState> {
  const createdBy = await requireUserId()
  if (!createdBy) return { error: 'You must be signed in to issue items.' }
  if (input.isForIssuance && input.lines && input.lines.length > 1) {
    return evaluateConsolidated(input, createdBy)
  }
  return evaluateAndAssign(input, null, createdBy)
}

// ─── Employee posting (position/office auto-fill) ────────────────────────────

/**
 * Persists the end-user position/office onto the employee profile so the
 * next issuance evaluation auto-fills it. Called from the modal's
 * "save to profile" option.
 */
export async function updateEmployeePosting(
  employeeId: string,
  position: string,
  office: string
): Promise<{ success?: boolean; error?: string }> {
  const me = await requireUserId()
  if (!me) return { error: 'You must be signed in.' }
  if (!employeeId) return { error: 'Employee is required.' }
  if (!isUuid(employeeId)) return { error: 'Employee is required.' }
  try {
    // Personnel-only: employees must not rewrite profiles (including admins').
    const [caller, target] = await Promise.all([
      prisma.profile.findUnique({
        where: { id: me },
        select: { role: true, status: true },
      }),
      prisma.profile.findUnique({
        where: { id: employeeId },
        select: { role: true },
      }),
    ])
    if (
      !caller ||
      caller.status !== 'active' ||
      (caller.role !== 'pgso_personnel' && caller.role !== 'super_admin')
    )
      return { error: 'Forbidden: personnel only.' }
    if (!target) return { error: 'Employee not found.' }
    if (target.role === 'super_admin')
      return { error: 'Super Admin accounts cannot be changed here.' }
    await prisma.$executeRaw`
      UPDATE profiles
      SET position = ${position.trim() || null}, office = ${office.trim() || null}
      WHERE id = ${employeeId}::uuid`
    return { success: true }
  } catch (e) {
    console.error('[updateEmployeePosting]', e)
    return { error: 'Failed to save the employee posting. Please try again.' }
  }
}

// ─── Employee-initiated path (request → approval → shared evaluation) ────────

/** One request line resolved against live asset/stock data. The ₱50k
 *  PAR/ICS decision is made once on the GRAND TOTAL (single document per
 *  approval), not per line. */
interface ResolvedApprovalLine {
  label: string
  assetId: string | null
  inventoryId: string | null
  quantity: number
  unit: string
  description: string
  propertyNo: string
  inventoryItemNo: string
  dateAcquired: string
  estUsefulLife: string
  unitCost: number
  total: number
}

/** Context for the shared consolidated core: the approval path supplies the
 *  request it resolves, the direct path supplies nothing. */
interface ConsolidatedContext {
  requestId?: string | null
  request?: {
    id: string
    description: string
    asset_id?: string | null
    /** `transfer` routes the assignment through the transfer semantics. */
    request_type?: string
    employee_id?: string
  } | null
  note?: string
}

/**
 * Shared consolidated issuance core. Resolves every requested line against
 * live asset/stock data, creates exactly ONE PAR/ICS listing all lines (the
 * grand total decides the doc type unless the operator pins one), and assigns
 * every line inside the same transaction. Used by the request-approval path
 * and the personnel direct-issue path, so a direct issuance can cover several
 * items exactly like an approved request. The PAR/ICS template appends a row
 * per line automatically, just like the inspection AIR sheet.
 */
async function evaluateConsolidated(
  input: EvaluateIssuanceInput,
  createdBy: string,
  ctx: ConsolidatedContext = {}
): Promise<IssuanceState> {
  const requestId = ctx.requestId ?? null
  const request = ctx.request ?? null
  const note = ctx.note ?? ''
  // Transfers move an item the requester already holds to another person;
  // they still produce a PAR/ICS, but must not be treated as a fresh
  // assignment (nothing is decremented and the holder changes hands).
  const isTransfer = request?.request_type === 'transfer'
  const transferDestination = isTransfer
    ? parseTransferDestination(request?.description ?? '')
    : null
  let employeeId = clean(input.employeeId)
  if (!employeeId) {
    const manual = await resolveManualEmployee(input.employeeName ?? '', createdBy)
    if (!manual)
      return { error: 'Select the employee receiving the item, or type their name.' }
    employeeId = manual.id
  }

  let employeeName: string | null = null
  try {
    const employee = await prisma.profile.findUnique({
      where: { id: employeeId },
      select: { id: true, role: true, status: true, full_name: true },
    })
    if (!employee) return { error: 'Selected employee no longer exists.' }
    if (employee.role !== 'employee' || employee.status !== 'active')
      return { error: 'Only active employees can receive items.' }
    employeeName = employee.full_name ?? null
  } catch (e) {
    console.error('[evaluateConsolidated:employee]', e)
    return { error: 'Failed to verify the employee. Please try again.' }
  }

  const entity = clean(input.entity)
  const docNoBase = clean(input.docNo)
  const docDate = clean(input.docDate)

  // Not for issuance → stays in stock, no document, no assignment.
  if (!input.isForIssuance) {
    if (request) {
      try {
        await prisma.request.update({
          where: { id: request.id },
          data: {
            // Approving closes the request out immediately — no second
            // "Complete" click. Items that stay in stock are still closed.
            status: 'completed',
            date_resolved: new Date(),
            description: `${request.description}\nNote (completed): ${note}\nIssuance: Not for issuance — remains in stock. No document, no assignment.`,
          },
        })
      } catch (e) {
        console.error('[evaluateConsolidated:notIssued]', e)
        return { error: 'Failed to update the request. Please try again.' }
      }
      revalidatePath('/personnel/requests')
    }
    return { success: true, notIssued: true }
  }

  // ── Effective lines: dialog lines win; else stored request lines; else
  //    the legacy single asset_id (+ parsed "Qty: N").
  interface CandidateLine {
    assetId?: string
    inventoryId?: string
    kind?: 'asset' | 'stock'
    quantity?: number
    unitCostOverride?: number | null
    label?: string
    lineDescription?: string
  }
  let candidates: CandidateLine[]
  if (input.lines && input.lines.length > 0) {
    candidates = input.lines
  } else if (clean(input.assetId) || clean(input.inventoryId)) {
    candidates = [
      {
        assetId: clean(input.assetId) || undefined,
        inventoryId: clean(input.inventoryId) || undefined,
        quantity: input.quantity,
      },
    ]
  } else if (request) {
    const stored = await getRequestLines(request.id)
    if (stored.length > 0) {
      candidates = stored.map((l) => ({
        assetId: l.asset_id ?? undefined,
        kind: l.kind ?? undefined,
        quantity: l.quantity,
        label: l.description,
        lineDescription: l.description,
        // Snapshot priced at request time — used only when the item has
        // no cost on record (same precedence as a dialog override).
        unitCostOverride: l.unit_cost,
      }))
    } else if (request.asset_id) {
      candidates = [
        { assetId: request.asset_id, quantity: await parseQtyLine(request.description) },
      ]
    } else {
      return { error: 'This request has no items — select the asset or stock item to issue.' }
    }
  } else {
    return { error: 'Select at least one asset or stock item to issue.' }
  }

  // ── Batch snapshots (authoritative costs — the ₱50k rule cannot be skipped).
  const allIds = [
    ...new Set(
      candidates
        .flatMap((l) => [l.assetId, l.inventoryId])
        .filter(Boolean) as string[]
    ),
  ]
  let assetRows: {
    id: string; qr_code: string | null; property_number: string | null
    account_code: string | null; article: string | null; description: string | null
    unit: string | null; unit_cost: unknown; total_cost: unknown
    date_acquired: Date | null; status: string | null; condition: string | null
    quantity: number | null; assigned_to: string | null
  }[] = []
  let stockRows: {
    id: string; item_name: string; account_code: string | null; quantity: number
    unit: string | null; unit_cost: unknown; total_cost: unknown
    condition?: string | null; status?: string | null
  }[] = []
  try {
    ;[assetRows, stockRows] = await Promise.all([
      allIds.length > 0
        ? prisma.asset.findMany({
            where: { id: { in: allIds } },
            select: {
              id: true, qr_code: true, property_number: true, account_code: true,
              article: true, description: true, unit: true, unit_cost: true,
              total_cost: true, date_acquired: true, status: true,
              quantity: true, assigned_to: true, condition: true,
            },
          })
        : Promise.resolve([]),
      allIds.length > 0
        ? prisma.inventoryItem.findMany({
            where: { id: { in: allIds } },
            select: {
              id: true, item_name: true, account_code: true, quantity: true,
              unit: true, unit_cost: true, total_cost: true,
            },
          })
        : Promise.resolve([]),
    ])
  } catch (e) {
    console.error('[approveRequestWithIssuance:snapshot]', e)
    return { error: 'Failed to read the selected items. Please try again.' }
  }
  const assetMap = new Map(assetRows.map((a) => [a.id, a]))
  // Inspected lots read condition/status from the linked asset record (same id).
  const stockMap = new Map(
    stockRows.map((s) => {
      const linked = assetMap.get(s.id)
      return [
        s.id,
        {
          ...s,
          condition: linked?.condition ?? null,
          status: linked?.status ?? 'available',
        },
      ]
    })
  )

  const resolved: ResolvedApprovalLine[] = []
  for (let i = 0; i < candidates.length; i++) {
    const tag = candidates.length > 1 ? `Line ${i + 1}` : 'Item'
    const c = candidates[i]
    const overrideRaw = Number(c.unitCostOverride)
    const override =
      c.unitCostOverride !== null &&
      c.unitCostOverride !== undefined &&
      (c.unitCostOverride as unknown) !== '' &&
      Number.isFinite(overrideRaw) &&
      overrideRaw >= 0
        ? overrideRaw
        : null

    const asset =
      c.kind === 'stock'
        ? null
        : c.assetId
          ? (assetMap.get(c.assetId) ?? null)
          : null
    // A bare asset_id may point at either table — assets win, like createRequest
    // — unless the line explicitly declares itself stock.
    const stockId = c.kind === 'asset' ? c.inventoryId : (c.inventoryId ?? c.assetId)
    const stock = stockId ? (stockMap.get(stockId) ?? null) : null

    if (c.kind === 'stock' && !stock)
      return { error: `${tag}: selected stock item no longer exists.` }
    if (c.kind === 'asset' && !asset)
      return { error: `${tag}: selected asset no longer exists.` }
    if (!c.kind && !asset && !stock)
      return { error: `${tag}: selected item no longer exists.` }
    if (c.inventoryId && !stock)
      return { error: `${tag}: selected stock item no longer exists.` }

    if (asset && c.kind !== 'stock') {
      const assetName = asset.article ?? asset.description ?? 'Asset'
      if (isTransfer) {
        // Transfers only move items the requester actually holds. The asset
        // is intentionally not "available", so the usual issuance refusal
        // does not apply — but a foreign holder or a broken item still does.
        if (
          asset.assigned_to &&
          request?.employee_id &&
          asset.assigned_to !== request.employee_id
        )
          return {
            error: `${tag} (${assetName}): only items currently held by the requester can be transferred.`,
          }
        if (classifyCondition(asset.condition) === 'unserviceable')
          return {
            error: `${tag} (${assetName}): unserviceable items cannot be transferred until repaired.`,
          }
      } else if (assetDisabledReason(asset)) {
        return { error: `${tag}: ${assetRefusal(assetName, asset)}` }
      }
      const onRecordUnit = num(asset.unit_cost)
      const onRecordTotal = num(asset.total_cost)
      const effUnit = onRecordUnit ?? override
      const total = onRecordTotal ?? (effUnit !== null ? effUnit * 1 : null)
      if (effUnit === null || total === null)
        return {
          error: `${tag} (${asset.article ?? asset.description ?? 'asset'}): no unit cost on record — enter a cost override.`,
        }
      resolved.push({
        label: asset.article ?? asset.description ?? 'Asset',
        assetId: asset.id,
        inventoryId: null,
        quantity: 1,
        unit: asset.unit ?? '',
        description:
          clean(c.lineDescription) ||
          (candidates.length === 1 ? clean(input.description) : '') ||
          asset.description || asset.article || '',
        propertyNo:
          clean(input.propertyNo) ||
          asset.qr_code || asset.property_number || asset.account_code || '',
        inventoryItemNo: clean(input.inventoryItemNo) || asset.account_code || '',
        dateAcquired:
          clean(input.dateAcquired) || asset.date_acquired?.toISOString().slice(0, 10) || '',
        estUsefulLife: clean(input.estUsefulLife),
        unitCost: effUnit,
        total,
      })
    } else if (stock) {
      const qty = Math.max(1, Math.floor(Number(c.quantity) || 1))
      if (!Number.isInteger(qty) || qty < 1)
        return { error: `${tag}: enter a quantity of at least 1.` }
      if (classifyCondition(stock.condition) === 'unserviceable')
        return {
          error: `${tag} (${stock.item_name}) is unserviceable and cannot be assigned until it is marked serviceable again.`,
        }
      if (stock.quantity <= 0)
        return { error: `${tag} (${stock.item_name}) is out of stock.` }
      if (qty > stock.quantity)
        return { error: `${tag} (${stock.item_name}): only ${stock.quantity} on hand.` }
      const effUnit = num(stock.unit_cost) ?? override
      if (effUnit === null)
        return {
          error: `${tag} (${stock.item_name}): no unit cost on record — enter a cost override.`,
        }
      const total = effUnit * qty
      resolved.push({
        label: stock.item_name,
        assetId: null,
        inventoryId: stock.id,
        quantity: qty,
        unit: stock.unit ?? '',
        description:
          clean(c.lineDescription) ||
          (candidates.length === 1 ? clean(input.description) : '') ||
          stock.item_name || '',
        propertyNo: clean(input.propertyNo),
        inventoryItemNo: clean(input.inventoryItemNo) || stock.account_code || '',
        dateAcquired: clean(input.dateAcquired),
        estUsefulLife: clean(input.estUsefulLife),
        unitCost: effUnit,
        total,
      })
    }
  }
  if (resolved.length === 0) return { error: 'No items to issue.' }

  // ── SINGLE document per approval by the grand total (PAR/ICS), plus the
  //    companion RIS. A legacy typed RIS is still honoured. ──
  const grandTotal = resolved.reduce((s, l) => s + l.total, 0)
  const suggestedDocType = resolveIssuanceDocType(
    resolved.map((l) => (l.assetId ? 'asset' : l.inventoryId ? 'stock' : null)),
    grandTotal
  )
  const requestedDocType =
    input.docType === 'PAR' ||
    input.docType === 'ICS' ||
    input.docType === 'RIS'
      ? input.docType
      : null
  const docType = requestedDocType ?? suggestedDocType

  if (!entity) return { error: 'Entity name is required.' }
  if (docType === 'RIS') {
    if (!clean(input.division))
      return { error: 'Division is required on a RIS.' }
    if (!clean(input.fppCode))
      return { error: 'FPP Code is required on a RIS.' }
  }
  if (!docDate || Number.isNaN(Date.parse(docDate)))
    return { error: 'A valid document date is required.' }
  // Document numbers are system-assigned (PAR/ICS/RIS-YYYY-NNN) so an operator
  // never has to invent one; a typed value is still honoured when unused.
  let docNo: string
  try {
    docNo = await resolveIssuanceDocNo(
      docType,
      new Date(docDate).getUTCFullYear(),
      docNoBase
    )
  } catch (e) {
    console.error('[evaluateConsolidated:docNo]', e)
    return { error: `Could not generate the ${docType} No. Please try again.` }
  }

  // Every PAR/ICS also carries a filled RIS (second dialog step).
  const companionRis = await resolveCompanionRisFields(input, docType, docDate)
  if (companionRis.error) return { error: companionRis.error }

  const fromName = clean(input.fromName)
  const toName = clean(input.toName) || employeeName || ''
  if (!fromName) return { error: 'Custodian name is required.' }
  if (!toName) return { error: 'End-user name is required.' }

  const header = {
    entity,
    lgu: clean(input.lgu) || 'PROVINCE OF DAVAO ORIENTAL',
    fundCluster: clean(input.fundCluster),
    // RIS header (stock issuances).
    division: clean(input.division),
    fppCode: clean(input.fppCode),
    office: clean(input.office),
    supplier: clean(input.supplier),
    invoiceNo: clean(input.invoiceNo),
    invoiceDate: clean(input.invoiceDate),
    poNo: clean(input.poNo),
    poDate: clean(input.poDate),
    prNo: clean(input.prNo),
    prDate: clean(input.prDate),
    dvNo: clean(input.dvNo),
    cafoaNo: clean(input.cafoaNo),
    trackingNo: clean(input.trackingNo),
    accountCode: clean(input.accountCode),
    purpose: clean(input.purpose),
    governor: clean(input.governor),
    fromName,
    fromPosition: clean(input.fromPosition),
    fromDate: clean(input.fromDate) || docDate,
    toName,
    toPosition: clean(input.toPosition),
    toDate: clean(input.toDate) || docDate,
    ...(companionRis.fields ?? {}),
  }

  const isMulti = resolved.length > 1
  const totalQty = resolved.reduce((s, l) => s + l.quantity, 0)
  // First line keeps the FK columns for backward-compatible single-item
  // relations; consolidated (multi-line) docs store every line in
  // issuance_data.lines and leave the FK columns null.
  const singleAssetId = !isMulti ? (resolved[0].assetId ?? null) : null
  const singleInventoryId = !isMulti ? (resolved[0].inventoryId ?? null) : null
  const singleUnitCost = !isMulti ? resolved[0].unitCost : null
  const issuanceData = {
    ...header,
    description: isMulti
      ? resolved.map((l) => l.description).join('; ')
      : resolved[0].description,
    unit: isMulti ? '' : resolved[0].unit,
    propertyNo: isMulti ? clean(input.propertyNo) : resolved[0].propertyNo,
    inventoryItemNo: isMulti
      ? clean(input.inventoryItemNo)
      : resolved[0].inventoryItemNo,
    estUsefulLife: isMulti ? clean(input.estUsefulLife) : resolved[0].estUsefulLife,
    dateAcquired: isMulti ? clean(input.dateAcquired) : resolved[0].dateAcquired,
    lineLabel: isMulti ? `${resolved.length} items` : resolved[0].label,
    grandTotal,
    lineCount: resolved.length,
    lines: resolved.map((l) => ({
      label: l.label,
      description: l.description,
      unit: l.unit,
      quantity: l.quantity,
      unitCost: l.unitCost,
      total: l.total,
      propertyNo: l.propertyNo,
      inventoryItemNo: l.inventoryItemNo,
      dateAcquired: l.dateAcquired,
      estUsefulLife: l.estUsefulLife,
      assetId: l.assetId,
      inventoryId: l.inventoryId,
    })),
  }

  try {
    // Suffix first: the request status flip below joins the same transaction
    // so issuance + assignments + request can never commit partially (a crash
    // between them used to leave stock issued with the request still pending,
    // and a retry double-issued).
    const suffix =
      `${docNo} (${docType}) prepared and signed. ${resolved.length} item${resolved.length === 1 ? '' : 's'} assigned. Grand total ${grandTotal.toFixed(2)}.`
    const newId = await prisma.$transaction(async (tx) => {
      const { randomUUID } = await import('crypto')
      const id = randomUUID()
      await tx.$executeRaw`
        INSERT INTO issuance_records
          (id, doc_type, doc_no, doc_date, asset_id, inventory_id, employee_id,
           request_id, quantity, unit_cost, total_amount, issuance_data, created_by)
        VALUES (${id}::uuid, ${docType}, ${docNo || null},
          ${docDate}::date,
          ${singleAssetId}::uuid,
          ${singleInventoryId}::uuid,
          ${employeeId}::uuid,
          ${requestId}::uuid,
          ${isMulti ? totalQty : singleInventoryId ? resolved[0].quantity : 1},
          ${singleUnitCost}, ${grandTotal},
          ${JSON.stringify(issuanceData)}::jsonb,
          ${createdBy}::uuid)`
      // Step 4 — assign EVERY line even though there is only one document.
      // Assets lose one unit (or flip to "in use" when unique/depleted);
      // stocks decrement. Re-checked here so a race can't double-assign.
      for (const line of resolved) {
        if (line.assetId) {
          const cur = await tx.asset.findUnique({
            where: { id: line.assetId },
            select: { quantity: true, status: true, assigned_to: true, condition: true },
          })
          if (!cur) throwRefusal('Selected asset no longer exists.')
          if (isTransfer) {
            // Transfer: move custody without touching quantities or piece
            // tags. The same physical unit simply changes holder + location.
            if (
              cur.assigned_to &&
              request?.employee_id &&
              cur.assigned_to !== request.employee_id
            )
              throwRefusal(
                `${line.label || 'Selected asset'} is no longer held by the requester.`
              )
            await tx.asset.update({
              where: { id: line.assetId },
              data: {
                ...(employeeId ? { assigned_to: employeeId } : {}),
                ...(toName ? { end_user: toName } : {}),
                ...(transferDestination?.location
                  ? { location: transferDestination.location }
                  : {}),
              },
            })
            continue
          }
          if (assetDisabledReason(cur))
            throwRefusal(assetRefusal(line.label || 'Selected asset', cur))
          const q = cur?.quantity
          if (q == null) {
            await tx.asset.update({
              where: { id: line.assetId },
              data: {
                assigned_to: employeeId,
                ...(employeeName ? { end_user: employeeName } : {}),
                status: 'in use',
              },
            })
          } else {
            // Atomic claim — see evaluateAndAssign: the last unit can only be
            // claimed once, even when two approvals race.
            const claimed = await tx.asset.updateMany({
              where: { id: line.assetId, quantity: { gt: 0 } },
              data: {
                assigned_to: employeeId,
                ...(employeeName ? { end_user: employeeName } : {}),
                quantity: { decrement: 1 },
              },
            })
            if (claimed.count === 0)
              throwRefusal(
                `${line.label || 'Selected asset'} has no units left to assign.`
              )
            if (q - 1 <= 0) {
              await tx.asset.update({
                where: { id: line.assetId },
                data: { status: 'in use' },
              })
            }
          }
          await claimUnits(tx, { assetId: line.assetId }, {
            count: 1,
            employeeId,
            issuanceId: id,
            condition: cur?.condition ?? null,
          })
        } else if (line.inventoryId) {
          const stock = await tx.inventoryItem.findUnique({
            where: { id: line.inventoryId },
            select: { quantity: true },
          })
          if (!stock) throw new Error('Stock item disappeared.')
          const qty = Math.min(line.quantity, stock.quantity)
          const claimed = await tx.inventoryItem.updateMany({
            where: { id: line.inventoryId, quantity: { gte: qty } },
            data: { quantity: { decrement: qty } },
          })
          if (claimed.count === 0)
            throw new Error('Stock quantity changed — reload and try again.')
          await claimUnits(tx, { inventoryId: line.inventoryId }, {
            count: qty,
            employeeId,
            issuanceId: id,
          })
        }
      }
      if (request) {
        await tx.request.update({
          where: { id: request.id },
          data: {
            // Preparation + assignment finishes the request in one step, so
            // the queue never asks for a separate "Complete" click.
            status: 'completed',
            date_resolved: new Date(),
            description: `${request.description}\nNote (completed): ${note}\nIssuance: ${suffix}`,
          },
        })
      }
      return id
    }, { maxWait: 15_000, timeout: 30_000 })

    // One awaited bust BEFORE revalidating: the client's immediate refetch
    // must not re-cache pre-write rows as fresh. Pure Next revalidations
    // below — no per-path bust fan-out (that stormed Upstash with ~6 busts
    // per write and stalled actions for seconds).
    const { bustPersonnelScopes, bustCachePrefixes } = await import('@/lib/personnel-cache')
    await bustPersonnelScopes(['issuances', 'documents', 'dashboard', 'assets', 'inventory', 'requests', 'issues'])
    // Employee-visible issuance data (docs, assets, detail sheets) changes
    // here too — bust the employee namespace (module-scoped, never the
    // whole cache). Human-frequency writes; correctness first.
    await bustCachePrefixes(['employee:'])
    revalidatePath('/personnel/documents')
    revalidatePath(`/personnel/issuances/${newId}`)
    revalidatePath('/personnel/assets')
    revalidatePath('/personnel/requests')
    return {
      success: true,
      docType,
      recordId: newId,
      recordIds: [newId],
      docTypes: [docType],
      docNos: [docNo],
    }
  } catch (e) {
    console.error('[evaluateConsolidated:tx]', e)
    const refusal = refusalMessage(e)
    if (refusal) return { error: refusal }
    const msg =
      e instanceof Error && /relation "issuance_records" does not exist/i.test(e.message)
        ? 'Issuance table is missing. Apply migration 13_issuance_records, then try again.'
        : 'Failed to save the issuance. Please try again.'
    return { error: msg }
  }
}

/**
 * Approves a pending new_assignment request THROUGH the shared evaluation.
 * ALWAYS creates exactly ONE PAR/ICS document per approval: line totals are
 * summed to a grand total and a single docType (grand total > ₱50,000 → PAR,
 * else ICS) is issued under the single entered doc number. All lines are
 * still assigned (assets → assigned_to/end_user, stock → decrement) inside
 * the same transaction, and every line is listed on the one document.
 * Denials still go through setRequestStatus(..., 'rejected') and end there.
 * When isForIssuance is false the request is approved with a "remains in
 * stock" note and nothing is assigned.
 */
export async function approveRequestWithIssuance(
  requestId: string,
  input: EvaluateIssuanceInput,
  remarks: string
): Promise<IssuanceState> {
  const note = remarks?.trim() ?? ''
  if (!note) return { error: 'Enter remarks for this action.' }
  if (!requestId) return { error: 'Request ID is required.' }

  const createdBy = await requireUserId()
  if (!createdBy) return { error: 'You must be signed in to approve requests.' }

  let request: {
    id: string
    employee_id: string
    recipient_id: string | null
    request_type: string
    asset_id: string | null
    description: string
    status: string | null
  } | null = null
  try {
    request = await prisma.request.findUnique({ where: { id: requestId } })
  } catch (e) {
    console.error('[approveRequestWithIssuance:fetch]', e)
    return { error: 'Failed to read the request. Please try again.' }
  }
  if (!request) return { error: 'Request not found.' }
  if ((request.status ?? 'pending') !== 'pending')
    return { error: `Only pending requests can be approved (now ${request.status}).` }
  if (
    request.request_type !== 'new_assignment' &&
    request.request_type !== 'transfer'
  )
    return {
      error: 'Only new-assignment and transfer requests use issuance evaluation.',
    }

  // Only the personnel this request was sent to (or a super admin) may
  // approve it — legacy recipient-less rows stay actionable by any personnel.
  try {
    const scope = await getPersonnelScope()
    if (scope.isEmpty || !scope.userId)
      return { error: 'You must be signed in to approve requests.' }
    if (
      !scope.isSuperAdmin &&
      request.recipient_id &&
      request.recipient_id !== scope.userId
    )
      return { error: 'Only the personnel this request was sent to can approve it.' }
  } catch {
    return { error: 'Failed to verify your account. Please try again.' }
  }

  // The request's items and quantities are fixed at filing time. Keep only
  // the operator-supplied cost overrides/descriptions; never let the payload
  // swap an item or edit a quantity during approval.
  let lines = input.lines
  if (lines && lines.length > 0) {
    try {
      const stored = await getRequestLines(request.id)
      if (stored.length > 0) {
        if (lines.length !== stored.length)
          return {
            error:
              'The request items changed while this dialog was open — reopen the request and try again.',
          }
        lines = lines.map((l, i) => ({
          ...l,
          assetId: stored[i].asset_id ?? undefined,
          kind: stored[i].kind ?? l.kind,
          quantity: stored[i].quantity,
        }))
      }
    } catch {
      return { error: 'Failed to read the request items. Please try again.' }
    }
  }

  // A new-assignment request is received by its requester. Never let the
  // dialog (or a crafted payload) hand it to a different employee. A transfer
  // is different: the item leaves the requester, so the evaluated receiver is
  // the destination employee chosen in the dialog (falling back to the
  // requester for legacy rows when the target has no account).
  const transferDestination =
    request.request_type === 'transfer'
      ? parseTransferDestination(request.description)
      : null
  const receivingEmployeeId =
    request.request_type === 'transfer'
      ? clean(input.employeeId) || request.employee_id
      : request.employee_id

  return evaluateConsolidated(
    {
      ...input,
      employeeId: receivingEmployeeId,
      ...(transferDestination
        ? { toName: transferDestination.name || input.toName }
        : {}),
      lines,
    },
    createdBy,
    { requestId: request.id, request, note }
  )
}

// ─── Signed-scan attach (mirrors IAR attach/remove) ─────────────────────────

export interface IssuanceScanState {
  success?: boolean
  error?: string
}

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
}

export async function attachIssuanceScan(
  issuanceId: string,
  imageUrl: string
): Promise<IssuanceScanState> {
  const url = imageUrl?.trim() ?? ''
  if (!issuanceId || !isUuid(issuanceId)) return { error: 'Issuance ID is required.' }
  if (!url || !/^https?:\/\//i.test(url))
    return { error: 'A valid image URL is required.' }
  const user = await requireUserId()
  if (!user) return { error: 'You must be signed in to attach a scan.' }
  try {
    const existing = await getIssuanceRow(issuanceId)
    if (!existing) return { error: 'Issuance record not found.' }
    await prisma.$executeRaw`
      UPDATE issuance_records SET image_url = ${url} WHERE id = ${issuanceId}::uuid`
    const { bustPersonnelScopes, bustCachePrefixes } = await import('@/lib/personnel-cache')
    await bustPersonnelScopes(['issuances', 'documents', 'dashboard', 'assets', 'inventory', 'requests', 'issues'])
    // Employee-visible issuance data (docs, assets, detail sheets) changes
    // here too — bust the employee namespace (module-scoped, never the
    // whole cache). Human-frequency writes; correctness first.
    await bustCachePrefixes(['employee:'])
    revalidatePath('/personnel/documents')
    revalidatePath(`/personnel/issuances/${issuanceId}`)
    return { success: true }
  } catch (e) {
    console.error('[attachIssuanceScan]', e)
    return { error: 'Failed to attach the scan. Please try again.' }
  }
}

export async function removeIssuanceScan(
  issuanceId: string
): Promise<IssuanceScanState> {
  if (!issuanceId || !isUuid(issuanceId)) return { error: 'Issuance ID is required.' }
  const user = await requireUserId()
  if (!user) return { error: 'You must be signed in to remove a scan.' }
  try {
    await prisma.$executeRaw`
      UPDATE issuance_records SET image_url = NULL WHERE id = ${issuanceId}::uuid`
    const { bustPersonnelScopes, bustCachePrefixes } = await import('@/lib/personnel-cache')
    await bustPersonnelScopes(['issuances', 'documents', 'dashboard', 'assets', 'inventory', 'requests', 'issues'])
    // Employee-visible issuance data (docs, assets, detail sheets) changes
    // here too — bust the employee namespace (module-scoped, never the
    // whole cache). Human-frequency writes; correctness first.
    await bustCachePrefixes(['employee:'])
    revalidatePath('/personnel/documents')
    revalidatePath(`/personnel/issuances/${issuanceId}`)
    return { success: true }
  } catch (e) {
    console.error('[removeIssuanceScan]', e)
    return { error: 'Failed to remove the scan. Please try again.' }
  }
}
