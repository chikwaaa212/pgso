'use server'

import { revalidatePath as nextRevalidatePath } from 'next/cache'

// Every Next.js revalidation also busts the Upstash personnel cache so
// Redis never serves stale lists after a write (fire-and-forget).
// Narrow: request writes touch requests/dashboard/documents/issues only.
function revalidatePath(path: string) {
  nextRevalidatePath(path)
  void import('@/lib/personnel-cache')
    .then((m) => m.bustPersonnelScopes(['requests', 'dashboard', 'documents', 'issues', 'repairs', 'assets', 'inventory']))
    .catch(() => {})
}
import { createClient } from '@/lib/supabase/server'
import prisma from '@/lib/prisma'
import { writeAuditLog } from '@/lib/audit'
import { generateQrDataUrl } from '@/lib/qrcode'
import { isTransferTo } from '@/lib/transfer-target'
import { isDisposedAssetStatus } from '@/lib/asset-condition'
import { getHeldAssetQuantities } from '@/lib/held-assets'
import { resolveManualEmployee } from '@/lib/manual-employee'
import {
  REQUEST_STATUSES,
  REQUEST_TYPES,
  type RequestStatus,
  type RequestType,
} from './request-types'

// ─── List ────────────────────────────────────────────────────────────────────

export interface RequestLine {
  id: string
  asset_id: string | null
  /** Asset registry row vs stock/inventory lot — a request is never mixed. */
  kind?: 'asset' | 'stock' | null
  description: string
  quantity: number
  unit_cost: number | null
}

export interface RequestRow {
  id: string
  request_type: string
  description: string
  status: string | null
  date_requested: string | null
  date_resolved: string | null
  employee_id: string
  employee_name: string
  recipient_id: string | null
  recipient_name: string | null
  asset_id: string | null
  asset_label: string | null
  /** Account code of the requested item(s), distinct + joined. */
  account_code: string | null
  /** Structured line items (new) — legacy rows synthesize one from asset_id. */
  lines: RequestLine[]
  item_count: number
  /** Issuance document generated when this request was approved & issued
   *  (PAR / ICS / RIS). Null until the request has been prepared and assigned. */
  issuance?: {
    id: string
    doc_type: string
    doc_no: string | null
    /** Holder the document was issued to. Transfers issue the PAR/ICS to the
     *  recipient, not to the employee who filed the transfer. */
    employee_id: string | null
    /** Companion RIS recorded with a PAR/ICS (second document step). */
    ris_no?: string | null
  } | null
}

function assetLabel(a: {
  qr_code: string | null
  account_code: string | null
  article: string | null
  description: string | null
}): string {
  const bits = [
    a.qr_code ?? a.account_code,
    a.article,
    a.description,
  ].filter(Boolean) as string[]
  return bits.length > 0 ? bits.join(' — ').slice(0, 80) : 'Asset'
}

/** Label-only asset map (id → display label + account code) without the cost of
 * getAllUnifiedAssets(), which generates a QR data URL per row. */
async function getAssetLabelMap(): Promise<
  Map<string, { label: string; account_code: string | null; kind: 'asset' | 'stock' }>
> {
  const [assetRows, stockRows] = await Promise.all([
    prisma.asset.findMany({
      select: {
        id: true,
        qr_code: true,
        account_code: true,
        article: true,
        description: true,
      },
    }),
    prisma.inventoryItem.findMany({
      select: { id: true, item_name: true, account_code: true },
    }),
  ])
  const labels = new Map<
    string,
    { label: string; account_code: string | null; kind: 'asset' | 'stock' }
  >()
  for (const a of assetRows)
    labels.set(a.id, {
      label: assetLabel(a),
      account_code: a.account_code,
      kind: 'asset',
    })
  // createRequest treats an id present in both tables as an asset, so let the
  // asset row win here too instead of letting the stock lot overwrite it.
  for (const s of stockRows) {
    if (labels.has(s.id)) continue
    labels.set(s.id, {
      label: assetLabel({
        qr_code: null,
        account_code: s.account_code,
        article: s.item_name,
        description: null,
      }),
      account_code: s.account_code,
      kind: 'stock',
    })
  }
  return labels
}

/** Every employee request, newest first, with employee + asset labels.
 * Pass `{ forRecipient: true }` and personnel only see requests sent to them
 * (strict `recipient_id` match — legacy recipient-less rows are excluded).
 * Pass `{ employeeId }` (must equal caller) for the employee-own path used by
 * the employee portal — personnel callers must not use it.
 * Fails closed: without an authenticated user it returns nothing instead of
 * the whole queue. */
export interface RequestsPageOpts {
  forRecipient?: boolean
  employeeId?: string
  page?: number
  pageSize?: number
  q?: string
  status?: string
  type?: string
}

function clampPage(n: unknown, fallback: number): number {
  const v = Math.floor(Number(n))
  return Number.isFinite(v) && v >= 1 ? Math.min(v, 1000) : fallback
}

function clampPageSize(n: unknown, fallback: number): number {
  const v = Math.floor(Number(n))
  return Number.isFinite(v) ? Math.min(Math.max(v, 1), 100) : fallback
}

export async function getRequests(filter?: {
  forRecipient?: boolean
  employeeId?: string
}): Promise<RequestRow[]> {
  const { rows } = await getRequestsPage({
    forRecipient: filter?.forRecipient,
    employeeId: filter?.employeeId,
    page: 1,
    pageSize: 500,
  })
  return rows
}

export async function getRequestsPage(
  opts: RequestsPageOpts = {}
): Promise<{ rows: RequestRow[]; total: number }> {
  const { withScopedCache } = await import('@/lib/personnel-cache')
  const page = clampPage(opts.page, 1)
  const pageSize = clampPageSize(opts.pageSize, 10)
  const q = (opts.q ?? '').trim().slice(0, 120)
  const status = (opts.status ?? 'all').trim()
  const type = (opts.type ?? 'all').trim()
  const employeeIdOpt = typeof opts.employeeId === 'string' ? opts.employeeId : null
  return withScopedCache('personnel:requests', 30, async () => {
  try {
    const { getPersonnelScope } = await import('@/lib/personnel-scope')
    const scope = await getPersonnelScope()
    // Employee-own path: employee portal may list only its own rows.
    // Must equal caller; otherwise fail closed (no global queue for employees).
    if (scope.role === 'employee') {
      if (!scope.userId || employeeIdOpt !== scope.userId) return { rows: [], total: 0 }
    } else if (scope.isEmpty || !scope.userId) {
      return { rows: [], total: 0 }
    }
    let recipientId: string | null = null
    if (opts.forRecipient) {
      recipientId = scope.userId
      // Fail closed — an unauthenticated caller must not fall through to
      // the unfiltered queue and leak other personnel's requests.
      if (recipientId === null) return { rows: [], total: 0 }
    }
    const where: Record<string, unknown> = {}
    if (recipientId !== null) (where as Record<string, string>).recipient_id = recipientId
    // Employee-own filter (exact match, no leak).
    if (scope.role === 'employee' && employeeIdOpt) {
      ;(where as Record<string, string>).employee_id = employeeIdOpt
    }
    if (status !== 'all') (where as Record<string, string>).status = status
    if (type !== 'all') (where as Record<string, string>).request_type = type
    if (q) {
      ;(where as Record<string, unknown>).OR = [
        { description: { contains: q, mode: 'insensitive' } },
        { request_type: { contains: q, mode: 'insensitive' } },
        { status: { contains: q, mode: 'insensitive' } },
      ]
    }
    // Label-only lookup: getRequests only needs asset labels, so fetch two
    // slim selects instead of getAllUnifiedAssets() — the full build
    // generates a QR data URL per asset/stock row, which dominated this
    // query's cost while rendering zero QR codes on this page.
    const [total, requests] = await Promise.all([
      prisma.request.count({ where: where as never }),
      prisma.request.findMany({
        where: where as never,
        orderBy: { date_requested: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          request_type: true,
          description: true,
          status: true,
          date_requested: true,
          date_resolved: true,
          employee_id: true,
          recipient_id: true,
          asset_id: true,
        },
      }),
    ])
    if (requests.length === 0) return { rows: [], total }
    const employeeIds = [...new Set(requests.flatMap((r) => [r.employee_id, r.recipient_id].filter(Boolean) as string[]))]
    const [profiles, labels] = await Promise.all([
      employeeIds.length > 0
        ? prisma.profile.findMany({
            where: { id: { in: employeeIds } },
            select: { id: true, full_name: true },
          })
        : Promise.resolve([] as { id: string; full_name: string | null }[]),
      getAssetLabelMap(),
    ])

    const names = new Map(profiles.map((p) => [p.id, p.full_name ?? '—']))
    const [lineMap, issuanceMap] = await Promise.all([
      listRequestLines(requests.map((r) => r.id)),
      listRequestIssuances(requests.map((r) => r.id)),
    ])

    const rows = await Promise.all(requests.map(async (r) => {
      const stored = lineMap.get(r.id) ?? []
      // Legacy rows (filed before line items existed) synthesize one line
      // from asset_id + the "Qty: N" description line.
      const lines: RequestLine[] =
        stored.length > 0
          ? stored.map((l) => ({
              ...l,
              kind: l.asset_id ? (labels.get(l.asset_id)?.kind ?? null) : null,
            }))
          : r.asset_id
            ? [
                {
                  id: '',
                  asset_id: r.asset_id,
                  kind: labels.get(r.asset_id)?.kind ?? null,
                  description: '',
                  quantity: await parseQtyLine(r.description),
                  unit_cost: null,
                },
              ]
            : []
      const label =
        lines.length > 1
          ? `${lines.length} items — ${lineLabel(lines[0], labels)}`
          : lines.length === 1
            ? lineLabel(lines[0], labels)
            : r.asset_id
              ? (labels.get(r.asset_id)?.label ?? '—')
              : null
      return {
        id: r.id,
        request_type: r.request_type,
        description: r.description,
        status: r.status,
        date_requested: r.date_requested?.toISOString() ?? null,
        date_resolved: r.date_resolved?.toISOString() ?? null,
        employee_id: r.employee_id,
        employee_name: names.get(r.employee_id) ?? 'Unknown employee',
        recipient_id: r.recipient_id,
        recipient_name: r.recipient_id ? (names.get(r.recipient_id) ?? 'Unknown') : null,
        asset_id: r.asset_id,
        asset_label: label,
        account_code: lineAccountCodes(lines, labels, r.asset_id),
        lines,
        item_count: lines.length,
        issuance: issuanceMap.get(r.id) ?? null,
      }
    }))
    return { rows, total }
  } catch (e) {
    console.error('[getRequests]', e)
    return { rows: [], total: 0 }
  }
  }, {
    forRecipient: opts.forRecipient ?? false,
    employeeId: employeeIdOpt ?? null,
    page,
    pageSize,
    q,
    status,
    type,
  })
}

export interface RequestsSnapshot {
  rows: RequestRow[]
}

/**
 * Single round-trip for the personnel requests page (own queue),
 * cached client-side under CLIENT_CACHE_KEYS.requests like the
 * dashboard / deliveries / inspections / stocks / assets / documents /
 * issues pages.
 */
export async function getRequestsSnapshot(): Promise<RequestsSnapshot> {
  const rows = await getRequests({ forRecipient: true })
  return { rows }
}

/** Display label for one request line. */
function lineLabel(
  line: RequestLine,
  labels: Map<string, { label: string; account_code: string | null }>
): string {
  if (line.asset_id) {
    const saved = labels.get(line.asset_id)?.label
    if (saved) return line.quantity > 1 ? `${saved} ×${line.quantity}` : saved
  }
  const text = line.description.trim().slice(0, 80) || 'Item'
  return line.quantity > 1 ? `${text} ×${line.quantity}` : text
}

/** Distinct account codes for a request's lines + legacy asset ref. */
function lineAccountCodes(
  lines: RequestLine[],
  labels: Map<string, { label: string; account_code: string | null }>,
  legacyAssetId: string | null
): string | null {
  const codes = new Set<string>()
  for (const l of lines) {
    if (l.asset_id) {
      const code = labels.get(l.asset_id)?.account_code?.trim()
      if (code) codes.add(code)
    }
  }
  if (legacyAssetId) {
    const code = labels.get(legacyAssetId)?.account_code?.trim()
    if (code) codes.add(code)
  }
  if (codes.size === 0) return null
  return [...codes].join(', ')
}

interface RequestItemDbRow {
  id: string
  request_id: string
  asset_id: string | null
  description: string
  quantity: number
  unit_cost: unknown
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Resolve a set of item ids to their pool. Mirrors createRequest: an id that
 * exists in both tables is treated as an asset.
 */
async function resolveItemKinds(
  ids: string[]
): Promise<Map<string, 'asset' | 'stock'>> {
  const kinds = new Map<string, 'asset' | 'stock'>()
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return kinds
  try {
    const [assets, stocks] = await Promise.all([
      prisma.asset.findMany({
        where: { id: { in: unique } },
        select: { id: true },
      }),
      prisma.inventoryItem.findMany({
        where: { id: { in: unique } },
        select: { id: true },
      }),
    ])
    for (const s of stocks) kinds.set(s.id, 'stock')
    for (const a of assets) kinds.set(a.id, 'asset')
  } catch (e) {
    console.error('[resolveItemKinds]', e)
  }
  return kinds
}

/**
 * Line items for the given requests. Raw SQL (not prisma.requestItem) so
 * this works even when the generated client predates migration 14 —
 * same pattern as issuance_records.
 */
async function listRequestLines(
  requestIds: string[]
): Promise<Map<string, RequestLine[]>> {
  const map = new Map<string, RequestLine[]>()
  if (requestIds.length === 0) return map
  try {
    const rows = await prisma.$queryRaw<RequestItemDbRow[]>`
      SELECT id::text AS id, request_id::text AS request_id,
             asset_id::text AS asset_id, description, quantity, unit_cost
      FROM request_items WHERE request_id = ANY(${requestIds}::uuid[]) ORDER BY created_at ASC`
    // Resolve each line's pool so approval opens on the right document (a
    // stock request must never fall back to the PAR/ICS overlay).
    const kinds = await resolveItemKinds(
      rows.map((r) => r.asset_id).filter((id): id is string => !!id)
    )
    for (const row of rows) {
      const list = map.get(row.request_id) ?? []
      list.push({
        id: row.id,
        asset_id: row.asset_id,
        kind: row.asset_id ? (kinds.get(row.asset_id) ?? null) : null,
        description: row.description ?? '',
        quantity: row.quantity ?? 1,
        unit_cost: num(row.unit_cost),
      })
      map.set(row.request_id, list)
    }
  } catch (e) {
    console.error('[listRequestLines]', e)
  }
  return map
}

/** Line items for one request (shared with the issuance approval flow). */
export async function getRequestLines(requestId: string): Promise<RequestLine[]> {
  const map = await listRequestLines([requestId])
  return map.get(requestId) ?? []
}

interface RequestIssuanceDbRow {
  request_id: string
  id: string
  doc_type: string
  doc_no: string | null
  employee_id: string | null
  ris_no: string | null
}

/** Latest issuance document (PAR / ICS / RIS) generated per request. */
async function listRequestIssuances(
  requestIds: string[]
): Promise<
  Map<
    string,
    {
      id: string
      doc_type: string
      doc_no: string | null
      employee_id: string | null
      ris_no: string | null
    }
  >
> {
  const map = new Map<
    string,
    {
      id: string
      doc_type: string
      doc_no: string | null
      employee_id: string | null
      ris_no: string | null
    }
  >()
  if (requestIds.length === 0) return map
  try {
    const rows = await prisma.$queryRaw<RequestIssuanceDbRow[]>`
      SELECT request_id::text AS request_id, id::text AS id, doc_type, doc_no,
             employee_id::text AS employee_id,
             issuance_data->>'risNo' AS ris_no
      FROM issuance_records
      WHERE request_id = ANY(${requestIds}::uuid[])
      ORDER BY created_at DESC`
    for (const row of rows) {
      // Newest first — keep only the first document per request.
      if (map.has(row.request_id)) continue
      map.set(row.request_id, {
        id: row.id,
        doc_type: row.doc_type,
        doc_no: row.doc_no,
        employee_id: row.employee_id,
        ris_no: row.ris_no?.trim() || null,
      })
    }
  } catch (e) {
    console.error('[listRequestIssuances]', e)
  }
  return map
}

// ─── Form options ────────────────────────────────────────────────────────────

export interface EmployeeOption {
  id: string
  full_name: string
  role: string
}

export interface AssetOption {
  id: string
  /** How the item is tracked: an `assets` row or an inventory lot. Drives
   *  quantity rules (a lot needs a quantity, an asset row does not). */
  kind: 'asset' | 'stock'
  /** Which picker tab lists the item — mirrors the Assets page origins:
   *  'asset' is the asset register plus asset-kind lots stocked by a passed
   *  inspection; 'stock' is consumable stock lots. */
  tab: 'asset' | 'stock'
  label: string
  location: string | null
  status: string | null
  quantity: number | null
  account_code: string | null
  account_title: string | null
  asset_type: string | null
  unit_cost: number | null
  /** Null when the item can be newly assigned; otherwise the display
   *  reason ("Already assigned" / "Out of stock" / status). */
  disabledReason: string | null
}

/** Shared with the employee picker (same disable rules both roles see). */
import { assetOptionDisabledReason } from '@/lib/asset-option';
export { assetOptionDisabledReason };

export async function getRequestFormOptions(
  opts: { q?: string } = {}
): Promise<{
  employees: EmployeeOption[]
  assets: AssetOption[]
}> {
  const q = String(opts.q ?? '').trim().slice(0, 60)
  const { withCache, cacheKey } = await import('@/lib/personnel-cache')
  const { PAGE_SIZE } = await import('@/lib/constants')
  return withCache(cacheKey('personnel:request-form-options:v2', { q }), 60, async () => {
  try {
    // Slim pick-list (labels only, no QR / custom-bag fan-out of
    // getAllUnifiedAssets() — the dialog renders zero QR codes).
    // Dropdown-only picker: the empty-query window returns the full available
    // list. Text search (QR scan prefill) keeps the smaller PAGE_SIZE window.
    const pickLimit = q === '' ? 500 : PAGE_SIZE
    const assetWhere =
      q !== ''
        ? {
            OR: [
              { article: { contains: q, mode: 'insensitive' as const } },
              { description: { contains: q, mode: 'insensitive' as const } },
              { account_code: { contains: q, mode: 'insensitive' as const } },
              { qr_code: { contains: q, mode: 'insensitive' as const } },
            ],
          }
        : {
            // Assets with no quantity are individually tracked units; quantity
            // 0 or below is out of stock and never offered.
            OR: [{ quantity: null }, { quantity: { gt: 0 } }],
          }
    const stockWhere =
      q !== ''
        ? {
            OR: [
              { item_name: { contains: q, mode: 'insensitive' as const } },
              { account_code: { contains: q, mode: 'insensitive' as const } },
            ],
          }
        : { quantity: { gt: 0 } }
    const [profiles, assetRows, stockRows] = await Promise.all([
      // Only employees can file requests — personnel cannot request.
      prisma.profile.findMany({
        where: { status: 'active', role: 'employee' },
        orderBy: { full_name: 'asc' },
        select: { id: true, full_name: true, role: true },
      }),
      prisma.asset
        .findMany({
          where: assetWhere,
          orderBy: { created_at: 'desc' },
          take: pickLimit,
          select: {
            id: true, qr_code: true, account_code: true, article: true,
            description: true, account_title: true, account_name: true,
            category: true, location: true, status: true, quantity: true,
            unit_cost: true, assigned_to: true, condition: true,
          },
        })
        .catch(() => []),
      prisma.inventoryItem
        .findMany({
          where: stockWhere,
          orderBy: { item_name: 'asc' },
          take: pickLimit,
          select: {
            id: true, item_name: true, account_code: true, category: true,
            quantity: true, location: true, unit_cost: true, custom_fields: true,
            delivery_kind: true,
          },
        })
        .catch(() => []),
    ])
    // Inventory rows only store the account code; resolve the human-readable
    // title + type from Master Data (and, for legacy rows, the stocking
    // delivery) so the pick-list banner is never blank where stock data exists.
    const titleByCode = new Map<string, { title: string; type: string | null }>()
    try {
      const { getActiveCatalogEntries } = await import('@/lib/master-data')
      for (const entry of await getActiveCatalogEntries()) {
        titleByCode.set(entry.code.trim().toLowerCase(), {
          title: entry.title,
          type: entry.type || null,
        })
      }
    } catch {
      /* catalog unavailable — fall back to stored values */
    }
    // An inspected lot can share its id with a registry asset row. Listing both
    // would emit two options with the same key (and value), so the asset record
    // wins and the stock copy is skipped.
    const assetIdSet = new Set(assetRows.map((a) => a.id))
    const uniqueStockRows = stockRows.filter((s) => !assetIdSet.has(s.id))
    // Keep the original casing for the DB lookup (`account_code` is
    // case-sensitive); lowercase only when building the map key below.
    const stockCodes = [
      ...new Set(
        uniqueStockRows
          .map((s) => s.account_code?.trim())
          .filter((v): v is string => Boolean(v))
      ),
    ]
    // The delivery that stocked a row already holds the Stock Title/Type the
    // user picked (inventory has no columns for them). Newest delivery wins.
    const deliveryByCode = new Map<
      string,
      { title: string | null; type: string | null }
    >()
    if (stockCodes.length > 0) {
      try {
        const deliveries = await prisma.delivery.findMany({
          where: { account_code: { in: stockCodes } },
          orderBy: { created_at: 'desc' },
          select: {
            account_code: true,
            account_title: true,
            stock_type: true,
            asset_type: true,
          },
        })
        for (const d of deliveries) {
          const key = d.account_code?.trim().toLowerCase()
          if (key && !deliveryByCode.has(key)) {
            deliveryByCode.set(key, {
              title: d.account_title?.trim() || null,
              type: (d.stock_type ?? d.asset_type)?.trim() || null,
            })
          }
        }
      } catch {
        /* deliveries unavailable — catalog/stored values still apply */
      }
    }
    const customString = (raw: unknown, key: string): string | null => {
      if (!raw || typeof raw !== 'object') return null
      const v = (raw as Record<string, unknown>)[key]
      return typeof v === 'string' && v.trim() ? v.trim() : null
    }
    const catalogFor = (code: string | null) => {
      if (!code) return undefined
      const key = code.trim().toLowerCase()
      const exact = titleByCode.get(key)
      if (exact) return exact
      // Stock codes carry a generated sequence (43-435-46-0001) while the
      // catalog row is the base code — retry without the trailing segment.
      const base = key.replace(/-\d+$/, '')
      return base !== key ? titleByCode.get(base) : undefined
    }
    const deliveryFor = (code: string | null) =>
      code ? deliveryByCode.get(code.trim().toLowerCase()) : undefined
    const unified = [
      ...assetRows.map((a) => ({
        id: a.id,
        kind: 'asset' as const,
        tab: 'asset' as const,
        label: assetLabel(a),
        location: a.location,
        status: a.status,
        quantity: a.quantity,
        account_code: a.account_code,
        account_title:
          a.account_title ??
          a.account_name ??
          catalogFor(a.account_code)?.title ??
          null,
        asset_type: a.category ?? catalogFor(a.account_code)?.type ?? null,
        unit_cost: a.unit_cost != null ? Number(a.unit_cost) : null,
        disabledReason: assetOptionDisabledReason({
          source: 'asset',
          status: a.status,
          quantity: a.quantity,
          assigned_to: a.assigned_to,
          condition: a.condition,
        }),
      })),
      ...uniqueStockRows.map((s) => ({
        id: s.id,
        kind: 'stock' as const,
        // A passed inspection stocks asset-kind deliveries as quantity lots
        // in inventory; the Assets page lists those under "From inspected",
        // so they belong in the Asset tab here too (still quantity-tracked).
        tab: s.delivery_kind === 'asset' ? ('asset' as const) : ('stock' as const),
        label: assetLabel({
          qr_code: null,
          account_code: s.account_code,
          article: s.item_name,
          description: null,
        }),
        location: s.location,
        status: 'available' as string | null,
        quantity: s.quantity,
        account_code: s.account_code,
        account_title:
          customString(s.custom_fields, 'account_title') ??
          catalogFor(s.account_code)?.title ??
          deliveryFor(s.account_code)?.title ??
          null,
        asset_type:
          s.category ??
          customString(s.custom_fields, 'asset_type') ??
          catalogFor(s.account_code)?.type ??
          deliveryFor(s.account_code)?.type ??
          null,
        unit_cost: s.unit_cost != null ? Number(s.unit_cost) : null,
        disabledReason: assetOptionDisabledReason({ source: 'stock', quantity: s.quantity }),
      })),
    ]

    return {
      employees: profiles.map((p) => ({
        id: p.id,
        full_name: p.full_name ?? 'Unnamed',
        role: p.role,
      })),
      assets: unified,
    }
  } catch (e) {
    console.error('[getRequestFormOptions]', e)
    return { employees: [], assets: [] }
  }
  })
}

// ─── Create ──────────────────────────────────────────────────────────────────

export interface CreateRequestLineInput {
  assetId?: string
  /** Free-text item description ("Laptop for new hire"). Required per line. */
  description?: string
  quantity?: number
}

export interface CreateRequestInput {
  employeeId: string
  /**
   * Hand-typed requesting-employee name for someone with no account yet.
   * Resolved to (or creates) a directory profile so the request has a stable
   * employee id. Ignored when `employeeId` is set.
   */
  employeeName?: string
  requestType: string
  assetId?: string
  quantity?: number
  transferTo?: string
  newLocation?: string
  itemNeeded?: string
  reason: string
  /** Personnel recipient. Employees must pick one; personnel filing on
   *  behalf default to themselves so the request stays in their inbox. */
  recipientId?: string
  /** New-assignment line items (multi-item requests). Falls back to the
   *  legacy single assetId/itemNeeded/quantity fields when omitted. */
  items?: CreateRequestLineInput[]
}

export interface RequestState {
  success?: boolean
  error?: string
}

export async function createRequest(
  input: CreateRequestInput
): Promise<RequestState> {
  let employeeId = input.employeeId?.trim() ?? ''
  const requestType = input.requestType?.trim() ?? ''
  const assetId = input.assetId?.trim() || null
  const quantity = Math.floor(Number(input.quantity) || 0)
  const transferTo = input.transferTo?.trim() ?? ''
  const newLocation = input.newLocation?.trim() ?? ''
  const reason = input.reason?.trim() ?? ''

  if (!REQUEST_TYPES.includes(requestType as RequestType))
    return { error: 'Select a valid request type.' }
  if (!reason) return { error: 'A reason is required.' }

  // Recipient: the personnel this request is sent to. An explicit pick must
  // be an active personnel member; otherwise the signed-in filer becomes the
  // recipient so the request lands in their own inbox.
  let recipientId = input.recipientId?.trim() || null
  if (recipientId) {
    const recipient = await prisma.profile.findUnique({
      where: { id: recipientId },
      select: { id: true, role: true, status: true },
    })
    if (!recipient || recipient.role !== 'pgso_personnel' || recipient.status !== 'active')
      return { error: 'Select the personnel to send this request to.' }
  } else {
    try {
      const supabase = await createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      recipientId = user?.id ?? null
    } catch {
      recipientId = null
    }
    // Fail closed — never file a recipient-less row that would be visible
    // to every personnel inbox.
    if (!recipientId) return { error: 'You must be signed in to file a request.' }
  }

  // Stock replenishment is filed BY personnel FOR stocks (add stock /
  // restock low items). Requester defaults to the signed-in personnel user
  // so the admin can see who asked.
  if (requestType === 'stock_replenishment') {
    try {
      const supabase = await createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) return { error: 'You must be signed in to file a request.' }
      employeeId = user.id
    } catch {
      return { error: 'You must be signed in to file a request.' }
    }
    if (!assetId) return { error: 'Select the stock item to replenish.' }
    if (!Number.isInteger(quantity) || quantity < 1)
      return { error: 'Enter a quantity of at least 1.' }
    return createStockReplenishment({
      requesterId: employeeId,
      stockId: assetId,
      quantity,
      reason,
    })
  }

  if (!employeeId) {
    const manual = await resolveManualEmployee(input.employeeName ?? '', recipientId)
    if (!manual)
      return { error: 'Select the requesting employee, or type their name.' }
    employeeId = manual.id
  }

  // ── Resolve item lines ───────────────────────────────────────────────────
  // Every request type accepts multiple item lines. Legacy callers that send
  // only assetId/quantity become one synthesized line, so transfer / repair /
  // disposal keep behaving exactly as before. Every delivered item is an
  // asset; "stock" is just its quantity on hand.
  interface ValidLine {
    assetId: string | null
    kind: 'asset' | 'stock' | null
    description: string
    quantity: number
    unitCost: number | null
  }
  const rawLines: CreateRequestLineInput[] =
    input.items && input.items.length > 0
      ? input.items
      : assetId
        ? [{ assetId, description: input.itemNeeded, quantity }]
        : []

  const requiresItem =
    requestType === 'transfer' ||
    requestType === 'repair' ||
    requestType === 'disposal' ||
    requestType === 'return'
  if (requiresItem && rawLines.length === 0) {
    return {
      error:
        requestType === 'transfer'
          ? 'Select the item to transfer.'
          : requestType === 'repair'
            ? 'Select the item needing repair.'
            : requestType === 'return'
              ? 'Select the item to return.'
              : 'Select a registered asset to dispose.',
    }
  }

  const validLines: ValidLine[] = []
  let pickedFromHolder: string | null = null

  // Batch ID lookups once (was 2× findUnique per line, serial).
  const lineIds = [...new Set(rawLines.map((l) => l.assetId?.trim()).filter(Boolean) as string[])]
  const [batchAssets, batchStocks] = lineIds.length > 0
    ? await Promise.all([
        prisma.asset.findMany({
          where: { id: { in: lineIds } },
          select: {
            id: true,
            article: true,
            description: true,
            unit_cost: true,
            total_cost: true,
            status: true,
            quantity: true,
            assigned_to: true,
            end_user: true,
            location: true,
            condition: true,
          },
        }),
        prisma.inventoryItem.findMany({
          where: { id: { in: lineIds } },
          select: {
            id: true,
            item_name: true,
            quantity: true,
            unit_cost: true,
            location: true,
          },
        }),
      ])
    : [[], []]
  const assetById = new Map(batchAssets.map((a) => [a.id, a]))
  const stockById = new Map(batchStocks.map((s) => [s.id, s]))

  // Return requests are quantity-limited to the pieces this employee actually
  // holds for the asset (registry assignment, per-piece claims, or a legacy
  // issuance doc — the same view as the employee's Assigned page).
  const returnHeldById =
    requestType === 'return'
      ? await getHeldAssetQuantities(employeeId).catch(
          () => new Map<string, number>()
        )
      : new Map<string, number>()

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    const lineNo = `Item ${i + 1}`
    const lineAssetId = line.assetId?.trim() || null
    let lineDesc = line.description?.trim() ?? ''
    let kind: 'asset' | 'stock' | null = null
    let onHand = 0
    let snapCost: number | null = null
    let stockName: string | null = null
    let assetRow: (typeof batchAssets)[number] | null = null

    if (requestType === 'new_assignment' && !lineDesc)
      return { error: `${lineNo}: describe the item needed.` }

    if (lineAssetId) {
      assetRow = assetById.get(lineAssetId) ?? null
      const stock = stockById.get(lineAssetId) ?? null
      if (!assetRow && !stock)
        return { error: `${lineNo}: selected item no longer exists.` }
      kind = assetRow ? 'asset' : 'stock'
      onHand = stock?.quantity ?? 0
      stockName = stock?.item_name ?? null

      if (requestType === 'disposal' && !assetRow)
        return { error: `${lineNo}: select a registered asset to dispose.` }

      if (requestType === 'return') {
        if (!assetRow)
          return { error: `${lineNo}: select a registered asset to return.` }
        if (!returnHeldById.has(lineAssetId))
          return {
            error: `${lineNo}: this asset is not currently in the employee's custody.`,
          }
      }

      if (requestType === 'new_assignment' && assetRow) {
        const blocked = assetOptionDisabledReason({
          source: 'asset',
          status: assetRow.status,
          quantity: assetRow.quantity,
          assigned_to: assetRow.assigned_to,
          condition: assetRow.condition,
        })
        if (blocked) {
          const name = assetRow.article ?? assetRow.description ?? 'Selected asset'
          return {
            error:
              blocked === 'Already assigned'
                ? `${lineNo} (${name}) is already assigned and cannot be assigned again.`
                : blocked === 'Out of stock'
                  ? `${lineNo} (${name}) is out of stock.`
                  : blocked === 'Unserviceable'
                    ? `${lineNo} (${name}) is unserviceable and cannot be assigned until it is marked serviceable again.`
                    : `${lineNo} (${name}) is currently ${blocked.toLowerCase()} and cannot be assigned.`,
          }
        }
      }

      // A line without a description falls back to the item's own name so
      // transfer / repair / disposal lines still read sensibly on the QR.
      if (!lineDesc) {
        lineDesc = assetRow
          ? [assetRow.article, assetRow.description]
              .filter(Boolean)
              .join(' — ')
              .slice(0, 120)
          : stockName ?? ''
      }

      if (requestType === 'transfer' && i === 0) {
        // Previous holder before this transfer: assigned employee → end_user.
        pickedFromHolder = assetRow?.end_user?.trim() || null
        if (assetRow?.assigned_to) {
          try {
            const holderProfile = await prisma.profile.findUnique({
              where: { id: assetRow.assigned_to },
              select: { full_name: true },
            })
            if (holderProfile?.full_name?.trim())
              pickedFromHolder = holderProfile.full_name.trim()
          } catch {
            // best-effort only
          }
        } else if (stock) {
          pickedFromHolder = stock.location?.trim()
            ? `PGSO stock — ${stock.location.trim()}`
            : 'PGSO stock'
        }
      }

      const rawCost = assetRow
        ? (assetRow.unit_cost ?? assetRow.total_cost)
        : stock?.unit_cost
      const n = rawCost != null ? Number(rawCost) : NaN
      snapCost = Number.isFinite(n) && n >= 0 ? n : null
    } else if (requestType !== 'new_assignment') {
      return {
        error:
          requestType === 'transfer'
            ? 'Select the item to transfer.'
            : requestType === 'repair'
              ? 'Select the item needing repair.'
              : requestType === 'return'
                ? 'Select the item to return.'
                : 'Select a registered asset to dispose.',
      }
    }

    let qty = 1
    if (requestType === 'return') {
      qty = Math.floor(Number(line.quantity) || 0)
      if (!Number.isInteger(qty) || qty < 1)
        return { error: `${lineNo}: enter a return quantity of at least 1.` }
      const held = lineAssetId ? returnHeldById.get(lineAssetId) ?? 1 : 1
      if (qty > held)
        return {
          error: `${lineNo}: only ${held} unit${held === 1 ? '' : 's'} can be returned.`,
        }
    } else if (kind === 'stock') {
      qty = Math.floor(Number(line.quantity) || 0)
      if (!Number.isInteger(qty) || qty < 1)
        return { error: `${lineNo}: enter a quantity of at least 1.` }
      if (onHand <= 0)
        return {
          error: `${lineNo}: ${stockName ?? 'this stock item'} is out of stock.`,
        }
      if (qty > onHand)
        return { error: `${lineNo}: only ${onHand} on hand for this stock item.` }
    }
    validLines.push({ assetId: lineAssetId, kind, description: lineDesc, quantity: qty, unitCost: snapCost })
  }
  if (requestType === 'new_assignment' && validLines.length === 0)
    return { error: 'Add at least one item.' }

  // One request is either assets or stock — never a mix. The employee form
  // locks the pool with its Asset/Stock tab; this is the server-side guard.
  if (requestType === 'new_assignment') {
    const kinds = new Set(
      validLines.map((l) => l.kind).filter((k): k is 'asset' | 'stock' => !!k)
    )
    if (kinds.size > 1)
      return {
        error:
          'A request can contain assets or stock items, not both. Choose one item type and try again.',
      }
  }

  const itemSummary = validLines
    .filter((l) => l.description)
    .map((l) => (l.quantity > 1 ? `${l.description} (Qty: ${l.quantity})` : l.description))
    .join('\n')

  let description: string
  if (requestType === 'transfer') {
    if (!transferTo) return { error: 'Enter who the item transfers to.' }
    description =
      `Transfer to ${transferTo}` +
      (newLocation ? ` — ${newLocation}` : '') +
      (pickedFromHolder ? `\nFrom: ${pickedFromHolder}` : '') +
      (itemSummary ? `\nItems:\n${itemSummary}` : '') +
      `\n${reason}`
  } else if (requestType === 'repair') {
    description = `Repair needed\n${reason}`
  } else if (requestType === 'disposal') {
    description = `Disposal requested\n${reason}`
  } else if (requestType === 'return') {
    description = `Return requested\n${reason}`
  } else {
    description = `${itemSummary}\n${reason}`
  }

  let createdId: string | null = null
  try {
    const employee = await prisma.profile.findUnique({
      where: { id: employeeId },
      select: { id: true, role: true, status: true },
    })
    if (!employee) return { error: 'Selected employee no longer exists.' }
    if (employee.role !== 'employee' || employee.status !== 'active')
      return { error: 'Only active employees can file requests.' }

    // First picked item stays on requests.asset_id for backward compatibility
    // (legacy readers still fall back to it when the lines are missing).
    const firstPicked = validLines.find((l) => l.assetId)?.assetId ?? assetId
    const { randomUUID } = await import('crypto')
    const created = await prisma.request.create({
      data: {
        employee_id: employeeId,
        recipient_id: recipientId,
        request_type: requestType,
        asset_id: firstPicked,
        description,
        status: 'pending',
      },
      select: { id: true },
    })
    createdId = created.id
    if (validLines.length > 0) {
      // One transaction (was serial per-line INSERTs awaiting one by one).
      // All request types now persist their item lines so approvals can act
      // on every item; legacy single-item rows still synthesize one line.
      await prisma.$transaction(
        validLines.map((l) =>
          prisma.$executeRaw`
            INSERT INTO request_items (id, request_id, asset_id, description, quantity, unit_cost)
            VALUES (${randomUUID()}::uuid, ${created.id}::uuid, ${l.assetId}::uuid, ${l.description}, ${l.quantity}, ${l.unitCost})`
        )
      )
    }
  } catch (e) {
    console.error('[createRequest]', e)
    return { error: 'Failed to submit the request. Please try again.' }
  }

  try {
    const { getPersonnelScope: getScopeForAudit } = await import('@/lib/personnel-scope')
    const auditScope = await getScopeForAudit()
    if (auditScope.userId) {
      void writeAuditLog({
        userId: auditScope.userId,
        action: 'request:create',
        module: 'requests',
        details: {
          purpose: reason,
          summary: `${requestType} request for employee ${employeeId}${recipientId ? ` to personnel ${recipientId}` : ''}`,
          reference_id: createdId,
          request_type: requestType,
        },
      }).catch(() => {})
    }
  } catch {
    // best-effort only
  }

  // Await the Redis bust BEFORE reporting success: revalidatePath() below
  // only fires it off, and the client's immediate refetch would otherwise
  // win the race, serve pre-write rows, and re-cache them as fresh.
  const { bustPersonnelScopes } = await import('@/lib/personnel-cache')
  await bustPersonnelScopes(['requests', 'dashboard', 'documents', 'issues'])
  revalidatePath('/personnel/requests')
  return { success: true }
}

// ─── Stock replenishment (personnel → admin) ───────────────────────────────
// Personnel files an add-stock / restock request for an inventory item.
// The requester is the personnel user themselves (employee_id = personnel
// id). Admin reviews it on the Requests page; approval is a status change
// only — actual procurement is logged later as a delivery.

export interface StockReplenishmentInput {
  requesterId: string
  stockId: string
  quantity: number
  reason: string
}

export async function createStockReplenishment(
  input: StockReplenishmentInput
): Promise<RequestState> {
  const requesterId = input.requesterId?.trim() ?? ''
  const stockId = input.stockId?.trim() ?? ''
  const quantity = Math.floor(Number(input.quantity) || 0)
  const reason = input.reason?.trim() ?? ''

  if (!requesterId) return { error: 'You must be signed in to file a request.' }
  if (!stockId) return { error: 'Select the stock item to replenish.' }
  if (!Number.isInteger(quantity) || quantity < 1)
    return { error: 'Enter a quantity of at least 1.' }
  if (!reason) return { error: 'A reason is required.' }

  try {
    const [requester, stock] = await Promise.all([
      prisma.profile.findUnique({
        where: { id: requesterId },
        select: { id: true, role: true, status: true },
      }),
      prisma.inventoryItem.findUnique({
        where: { id: stockId },
        select: { id: true, item_name: true, quantity: true, unit: true, unit_cost: true },
      }),
    ])
    if (!requester) return { error: 'Your account was not found.' }
    if (requester.status !== 'active')
      return { error: 'Only active accounts can file requests.' }
    if (
      requester.role !== 'pgso_personnel' &&
      requester.role !== 'employee' &&
      requester.role !== 'super_admin'
    )
      return { error: 'Only personnel and admins can file stock requests.' }
    if (!stock) return { error: 'Selected stock item no longer exists.' }

    const unitCost =
      stock.unit_cost != null && Number.isFinite(Number(stock.unit_cost))
        ? Number(stock.unit_cost)
        : null
    const description =
      `Restock request: ${stock.item_name} — Qty: ${quantity}` +
      (stock.unit ? ` ${stock.unit}` : '') +
      ` (on hand: ${stock.quantity})\n${reason}`

    const { randomUUID } = await import('crypto')
    const created = await prisma.request.create({
      data: {
        employee_id: requesterId,
        request_type: 'stock_replenishment',
        asset_id: stockId,
        description,
        status: 'pending',
      },
      select: { id: true },
    })
    try {
      await prisma.$executeRaw`
        INSERT INTO request_items (id, request_id, asset_id, description, quantity, unit_cost)
        VALUES (${randomUUID()}::uuid, ${created.id}::uuid, ${stockId}::uuid, ${stock.item_name}, ${quantity}, ${unitCost})`
    } catch (e) {
      console.error('[createStockReplenishment:line]', e)
    }

    try {
      const supabase = await createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (user) {
        await writeAuditLog({
          userId: user.id,
          action: 'request:create',
          module: 'requests',
          details: {
            purpose: reason,
            summary: `Stock replenishment: ${stock.item_name} ×${quantity}`,
            reference_id: created.id,
            request_type: 'stock_replenishment',
          },
        })
      }
    } catch {
      // best-effort only
    }

    // Await the Redis bust BEFORE reporting success (see createRequest).
    const { bustPersonnelCache: bustStockCache } = await import('@/lib/personnel-cache')
    await bustStockCache()
    revalidatePath('/personnel/requests')
    revalidatePath('/personnel/stocks')
    revalidatePath('/super-admin/requests')
    return { success: true }
  } catch (e) {
    console.error('[createStockReplenishment]', e)
    return { error: 'Failed to submit the request. Please try again.' }
  }
}

// ─── Status workflow ─────────────────────────────────────────────────────────

const ALLOWED_TRANSITIONS: Record<string, RequestStatus[]> = {
  pending: ['approved', 'rejected'],
  approved: ['completed'],
  rejected: [],
  completed: [],
}

/** Optional second line for stock picks: "Qty: N". Exported for the issuance approval fallback on legacy rows. */
export async function parseQtyLine(description: string): Promise<number> {
  const m = description.match(/^Qty: (\d+)$/m)
  const n = m ? Number(m[1]) : NaN
  return Number.isInteger(n) && n > 0 ? n : 1
}
/** First line is machine-readable: "Transfer to NAME [— LOCATION]". */
function parseTransferLine(description: string): {
  transferTo: string
  newLocation: string
} {
  const first = description.split('\n')[0] ?? ''
  const m = first.match(/^Transfer to (.+?)(?: — (.+))?$/)
  return {
    transferTo: (m?.[1] ?? '').trim(),
    newLocation: (m?.[2] ?? '').trim(),
  }
}
/** Previous holder line for transfers: "From: NAME". Absent on old rows. */
function parseFromLine(description: string): string | null {
  const m = description.match(/^From: (.+)$/m)
  const s = (m?.[1] ?? '').trim()
  return s ? s : null
}

/** Repair descriptions are stored as "Repair needed\n<issue>". */
function parseRepairDescription(description: string): string {
  const lines = description.split('\n')
  if (/^Repair needed$/i.test(lines[0]?.trim() ?? '')) return lines.slice(1).join('\n').trim()
  return description.trim()
}

export async function setRequestStatus(
  id: string,
  status: RequestStatus,
  note?: string
): Promise<RequestState> {
  if (!REQUEST_STATUSES.includes(status))
    return { error: 'Invalid status.' }

  const remarks = note?.trim() ?? ''
  if (!remarks) return { error: 'Enter remarks for this action.' }

  // What the row actually ends up as (approvals that execute immediately are
  // closed out as completed); kept outside the try so the audit log sees it.
  let finalStatus: RequestStatus = status

  try {
    const supabaseEarly = await createClient()
    const {
      data: { user: actingUser },
    } = await supabaseEarly.auth.getUser()
    const current = await prisma.request.findUnique({ where: { id } })
    if (!current) return { error: 'Request not found.' }

    const allowed = ALLOWED_TRANSITIONS[current.status ?? 'pending'] ?? []
    if (!allowed.includes(status)) {
      return {
        error: `Cannot move a ${current.status ?? 'pending'} request to ${status}.`,
      }
    }

    // New assignments and asset transfers must go through the shared issuance
    // evaluation (issuance check → ₱50k PAR/ICS → sign → assign/transfer) so
    // the accountability document can never be skipped.
    if (
      (current.request_type === 'new_assignment' ||
        current.request_type === 'transfer') &&
      status === 'approved'
    ) {
      return {
        error:
          current.request_type === 'transfer'
            ? 'Transfers require issuance evaluation — use “Evaluate” to prepare the PAR/ICS, record the transfer, and close the request.'
            : 'New assignments require issuance evaluation — use “Evaluate” to check issuance, prepare the PAR/ICS, and assign.',
      }
    }

    // Approving a transfer / repair / stock replenishment executes its effect
    // below, so the request is closed out in the same step — no second
    // "Complete" click. New assignments never reach here (they go through the
    // issuance evaluation above), and rejections stay rejected.
    const finalStatusForRequest: RequestStatus =
      status === 'approved' &&
      current.request_type !== 'new_assignment' &&
      current.request_type !== 'transfer'
        ? 'completed'
        : status
    finalStatus = finalStatusForRequest
    const noteLabel =
      finalStatusForRequest === status ? status : `${status} & completed`

    await prisma.request.update({
      where: { id },
      data: {
        status: finalStatus,
        date_resolved: new Date(),
        description: `${current.description}\nNote (${noteLabel}): ${remarks}`,
      },
    })

    // Approving executes the transfer / assignment / repair. Every line is
    // acted on so a multi-item request moves / disposes / repairs all of its
    // items in one step. Legacy rows without stored lines fall back to the
    // single requests.asset_id.
    if (status === 'approved') {
      const storedLines =
        (await listRequestLines([current.id])).get(current.id) ?? []
      const effectLines: RequestLine[] =
        storedLines.length > 0
          ? storedLines
          : current.asset_id
            ? [
                {
                  id: '',
                  asset_id: current.asset_id,
                  description: '',
                  quantity: await parseQtyLine(current.description),
                  unit_cost: null,
                },
              ]
            : []

      if (current.request_type === 'transfer') {
        const { transferTo, newLocation } = parseTransferLine(
          current.description
        )
        for (const line of effectLines) {
          if (!line.asset_id) continue
          const asset = await prisma.asset.findUnique({
            where: { id: line.asset_id },
            select: { id: true },
          })
          if (asset) {
            await prisma.asset.update({
              where: { id: line.asset_id },
              data: {
                ...(transferTo ? { end_user: transferTo } : {}),
                ...(newLocation ? { location: newLocation } : {}),
              },
            })
          } else {
            // Stock (inventory) lot — transfer means issuing the requested
            // quantity out of stock (same convention as new assignments).
            const stock = await prisma.inventoryItem.findUnique({
              where: { id: line.asset_id },
              select: { quantity: true },
            })
            if (stock) {
              const qty = Math.min(line.quantity ?? 1, stock.quantity)
              await prisma.inventoryItem.update({
                where: { id: line.asset_id },
                data: { quantity: stock.quantity - qty },
              })
            }
          }
        }
      } else if (current.request_type === 'disposal') {
        // Disposal disposes the asset: it leaves the custodian's hands and is
        // marked disposed (the canonical registry status for an asset that is
        // no longer issuable). The request row stays as the audit trail for
        // the disposal report.
        for (const line of effectLines) {
          if (!line.asset_id) continue
          await prisma.asset
            .update({
              where: { id: line.asset_id },
              data: {
                status: 'disposed',
                condition: 'unserviceable',
                assigned_to: null,
              },
            })
            .catch(() => null)
        }
      } else if (current.request_type === 'return') {
        // Return gives the item(s) back to PGSO: release the assigned piece(s),
        // restore the lot quantity, and put the asset back in the available
        // pool so it can be issued again.
        for (const line of effectLines) {
          const assetId = line.asset_id
          if (!assetId) continue
          const qty = Math.max(1, Math.floor(line.quantity ?? 1))
          await prisma
            .$transaction(async (tx) => {
              const asset = await tx.asset.findUnique({
                where: { id: assetId },
                select: { id: true, quantity: true, status: true },
              })
              if (!asset) return
              const units = await tx.assetUnit.findMany({
                where: {
                  asset_id: assetId,
                  assigned_to: current.employee_id,
                  status: 'assigned',
                },
                orderBy: { assigned_at: 'asc' },
                take: qty,
                select: { id: true },
              })
              if (units.length > 0) {
                await tx.assetUnit.updateMany({
                  where: { id: { in: units.map((u) => u.id) } },
                  data: {
                    status: 'available',
                    assigned_to: null,
                    assigned_at: null,
                    issuance_id: null,
                  },
                })
              }
              // Legacy assets without piece records still return their lot
              // quantity; recorded pieces return exactly what was released.
              const released = units.length > 0 ? units.length : qty
              // Any piece still assigned to anyone keeps the asset in custody;
              // only an asset with no assigned pieces returns to the pool.
              const stillAssigned = await tx.assetUnit.count({
                where: { asset_id: assetId, status: 'assigned' },
              })
              const clearHolder = stillAssigned === 0
              await tx.asset.update({
                where: { id: assetId },
                data: {
                  ...(asset.quantity != null
                    ? { quantity: { increment: released } }
                    : {}),
                  ...(clearHolder
                    ? {
                        assigned_to: null,
                        end_user: null,
                        ...(isDisposedAssetStatus(asset.status)
                          ? {}
                          : { status: 'available' }),
                      }
                    : {}),
                },
              })
            })
            .catch(() => null)
        }
      } else if (current.request_type === 'new_assignment') {
        // Unreachable through this action (approval is blocked above and runs
        // through the issuance evaluation), kept as a safety net for legacy
        // rows that already reached `approved`.
        const employee = await prisma.profile.findUnique({
          where: { id: current.employee_id },
          select: { full_name: true },
        })
        for (const line of effectLines) {
          if (!line.asset_id) continue
          const asset = await prisma.asset.findUnique({
            where: { id: line.asset_id },
            select: { id: true },
          })
          if (asset) {
            await prisma.asset.update({
              where: { id: line.asset_id },
              data: {
                assigned_to: current.employee_id,
                ...(employee?.full_name ? { end_user: employee.full_name } : {}),
              },
            })
          } else {
            // Stock (inventory) pick — issue the requested quantity.
            const stock = await prisma.inventoryItem.findUnique({
              where: { id: line.asset_id },
              select: { quantity: true },
            })
            if (stock) {
              const qty = Math.min(line.quantity ?? 1, stock.quantity)
              await prisma.inventoryItem.update({
                where: { id: line.asset_id },
                data: { quantity: stock.quantity - qty },
              })
            }
          }
        }
      } else if (current.request_type === 'repair') {
        const repairDesc = parseRepairDescription(current.description)
        // Owner = the personnel the employee sent the request TO
        // (recipient_id), so the ticket lands in their repairs queue —
        // not whoever happened to click Approve. Falls back to the
        // approver only for legacy recipient-less requests.
        const ticketOwnerId = current.recipient_id ?? actingUser?.id ?? null
        for (const line of effectLines) {
          if (!line.asset_id) continue
          const [asset, stock] = await Promise.all([
            prisma.asset.findUnique({
              where: { id: line.asset_id },
              select: { id: true, status: true },
            }),
            prisma.inventoryItem.findUnique({
              where: { id: line.asset_id },
              select: { id: true },
            }),
          ])
          if (!asset && !stock) continue
          // An employee repair request puts the item out of service while the
          // ticket is open: Maintenance + Unserviceable. Disposed records stay
          // terminal (never resurrected by a stray repair request).
          if (asset && !isDisposedAssetStatus(asset.status)) {
            await prisma.asset
              .update({
                where: { id: line.asset_id },
                data: { status: 'maintenance', condition: 'unserviceable' },
              })
              .catch(() => null)
          }
          try {
            const { randomUUID } = await import('crypto')
            await prisma.$executeRaw`
              INSERT INTO repairs (id, asset_id, reported_by, repair_date, description, status, created_by)
              VALUES (${randomUUID()}::uuid, ${line.asset_id}::uuid, ${current.employee_id}::uuid, NOW()::date, ${repairDesc}, 'pending', ${ticketOwnerId}::uuid)`
          } catch {
            await prisma.repair.create({
              data: {
                asset_id: line.asset_id,
                reported_by: current.employee_id,
                repair_date: new Date(),
                description: repairDesc,
                status: 'pending',
              },
            })
          }
        }
      }
    }
  } catch (e) {
    console.error('[setRequestStatus]', e)
    return { error: 'Failed to update the request. Please try again.' }
  }

  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (user) {
      await writeAuditLog({
        userId: user.id,
        action: `request:${finalStatus}`,
        module: 'requests',
        details: {
          purpose: remarks,
          summary: `Request ${id.slice(0, 8).toUpperCase()} → ${finalStatus}`,
          reference_id: id,
          status: finalStatus,
        },
      })
    }
  } catch {
    // best-effort only
  }

  // Await the Redis bust BEFORE reporting success (see createRequest):
  // otherwise the client's immediate refetch wins the race and the refresh
  // shows the pre-write status.
  const { bustPersonnelCache: bustRequestCache } = await import('@/lib/personnel-cache')
  await bustRequestCache()
  revalidatePath('/personnel/requests')
  revalidatePath('/personnel/repairs')
  revalidatePath('/personnel/assets')
  revalidatePath('/super-admin/assets')
  return { success: true }
}

// ─── Request QR ──────────────────────────────────────────────────────────────
// Every request (pending / approved / completed / rejected — transfer,
// assignment, repair, disposal, or stock replenishment) has a scannable QR
// record so personnel, the employee, and the admin can verify it. The QR is
// scoped: employees see only their own / incoming requests, staff see all.
// Sanitized on purpose: identity + item + status + dates only — never costs.

export interface CompletedRequestQrLine {
  description: string
  quantity: number
}

export interface CompletedRequestQr {
  success?: boolean
  error?: string
  payload?: string
  dataUrl?: string
  meta?: {
    ref: string
    request_type: string
    status: string
    employee_name: string
    recipient_name: string | null
    asset_label: string | null
    item_count: number
    /** Total quantity (sum of lines; single-item qty otherwise). */
    quantity: number
    /** Transfer target ("Transfer to …"). Null unless transfer. */
    transfer_to: string | null
    /** Previous holder before a transfer ("From: …"). Null otherwise/unknown. */
    from_holder: string | null
    lines: CompletedRequestQrLine[]
    date_requested: string | null
    date_resolved: string | null
  }
}

export async function getCompletedRequestQr(
  requestId: string
): Promise<CompletedRequestQr> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return { error: 'You must be signed in to view this QR.' }

    const current = await prisma.request.findUnique({
      where: { id: requestId },
    })
    if (!current) return { error: 'Request not found.' }

    // Scope the QR: employees may only read their own requests or transfers
    // addressed to them; PGSO personnel and Super Admin may read the queue.
    const viewer = await prisma.profile
      .findUnique({
        where: { id: user.id },
        select: { role: true, full_name: true },
      })
      .catch(() => null)
    const canViewAll =
      viewer?.role === 'pgso_personnel' || viewer?.role === 'super_admin'
    const addressedToViewer =
      current.recipient_id === user.id ||
      (current.request_type === 'transfer' &&
        isTransferTo(current.description ?? '', viewer?.full_name ?? ''))
    if (
      !canViewAll &&
      current.employee_id !== user.id &&
      !addressedToViewer
    ) {
      return { error: 'You can only view QR records for your own requests.' }
    }

    const [profiles, labels] = await Promise.all([
      prisma.profile.findMany({ select: { id: true, full_name: true } }),
      getAssetLabelMap(),
    ])
    const names = new Map(profiles.map((p) => [p.id, p.full_name ?? '—']))
    const lineMap = await listRequestLines([current.id])
    const stored = lineMap.get(current.id) ?? []
    const lines: RequestLine[] =
      stored.length > 0
        ? stored
        : current.asset_id
          ? [
              {
                id: '',
                asset_id: current.asset_id,
                description: '',
                quantity: await parseQtyLine(current.description),
                unit_cost: null,
              },
            ]
          : []
    const asset_label =
      lines.length > 1
        ? `${lines.length} items — ${lineLabel(lines[0], labels)}`
        : lines.length === 1
          ? lineLabel(lines[0], labels)
          : current.asset_id
            ? (labels.get(current.asset_id)?.label ?? '—')
            : null

    const employee_name = names.get(current.employee_id) ?? 'Unknown employee'
    const recipient_name = current.recipient_id
      ? (names.get(current.recipient_id) ?? 'Unknown')
      : null
    const ref = current.id.slice(0, 8).toUpperCase()
    // Quantity + transfer parties. Transfers store "Transfer to …" on the
    // first line, "From: …" (previous holder) and "Qty: N" (stock lots) below.
    const { transferTo } = parseTransferLine(current.description)
    const transfer_to =
      current.request_type === 'transfer' && transferTo ? transferTo : null
    const from_holder =
      current.request_type === 'transfer'
        ? parseFromLine(current.description)
        : null
    const qrLines: CompletedRequestQrLine[] = lines.map((l) => ({
      description: l.description.trim() || lineLabel(l, labels),
      quantity: l.quantity ?? 1,
    }))
    const quantity =
      qrLines.length > 0
        ? qrLines.reduce((sum, l) => sum + (l.quantity || 0), 0)
        : await parseQtyLine(current.description)
    const payload = JSON.stringify({
      v: 1,
      kind: 'PGSO-REQUEST',
      ref,
      id: current.id,
      type: current.request_type,
      employee: employee_name,
      recipient: recipient_name,
      item: asset_label,
      items: lines.length,
      qty: quantity,
      from: from_holder,
      to: transfer_to,
      lines: qrLines,
      requested: current.date_requested?.toISOString() ?? null,
      resolved: current.date_resolved?.toISOString() ?? null,
      status: current.status ?? 'pending',
    })
    const dataUrl = await generateQrDataUrl(payload)
    if (!dataUrl) return { error: 'Failed to generate the QR. Please try again.' }
    return {
      success: true,
      payload,
      dataUrl,
      meta: {
        ref,
        request_type: current.request_type,
        status: current.status ?? 'pending',
        employee_name,
        recipient_name,
        asset_label,
        item_count: lines.length,
        quantity,
        transfer_to,
        from_holder,
        lines: qrLines,
        date_requested: current.date_requested?.toISOString() ?? null,
        date_resolved: current.date_resolved?.toISOString() ?? null,
      },
    }
  } catch (e) {
    console.error('[getCompletedRequestQr]', e)
    return { error: 'Failed to generate the QR. Please try again.' }
  }
}
