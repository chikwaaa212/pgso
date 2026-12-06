'use server'

import { revalidatePath } from 'next/cache'
import prisma from '@/lib/prisma'
import { requireEmployee } from '@/lib/auth-guard'
import { cacheKey, cacheGet, cacheSet, bustCachePrefixes } from '@/lib/personnel-cache'
import {
  createRequest,
  parseQtyLine,
  type RequestLine,
  type RequestRow,
} from '@/app/personnel/requests/actions'
import { isTransferTo, selectIncomingIds } from '@/lib/transfer-target'
import {
  assetSituation,
  type AssetSituation,
} from '@/lib/asset-situation'
import { getHeldAssetQuantities } from '@/lib/held-assets'
import type { IssuanceDetail } from '@/app/personnel/issuances/actions'
import { generateAssetUnitQrDataUrl } from '@/lib/qrcode'

export interface MyAssetUnit {
  id: string
  item_code: string
  status: string | null
  assigned_at: string | null
  /** Full name of the custodian (the signed-in employee). */
  holder_name: string | null
  /** Personnel who issued/assigned the piece (issuance "Issued by"). */
  issued_by: string | null
  qr_data_url: string
}

export interface MyAssetRow {
  id: string
  property_number: string | null
  qr_code: string | null
  account_code: string | null
  article: string | null
  description: string | null
  status: string | null
  condition: string | null
  location: string | null
  /** 'asset' = registry asset · 'stock' = consumable/stock lot from an issuance doc. */
  kind: 'asset' | 'stock'
  /**
   * How the item reached the employee: linked to an issuance doc filed
   * through a request, issued directly by personnel (no request), or a
   * registry assignment with no issuance doc on record.
   */
  source: 'registered' | 'request' | 'direct'
  quantity: number | null
  unit: string | null
  doc_no: string | null
  doc_type: string | null
  doc_date: string | null
  /** Companion RIS saved with a PAR/ICS. */
  ris_no?: string | null
  /** Issuance record behind the row (null for plain registry assignments). */
  issuance_id: string | null
  /** Registry asset / inventory lot behind the row (null for legacy lines). */
  asset_id: string | null
  /**
   * Human-facing state for the Status column: in my hand, transferred to me,
   * returned, under repair, for repair, for return, for transfer, for
   * disposal, disposed, lost, or consumable. Folds the registry status
   * together with open repair tickets and pending requests.
   */
  situation: AssetSituation
  /** True when a recorded transfer brought this item to the employee. */
  transferredToMe?: boolean
  /** Individually tracked pieces issued to this employee. */
  units?: MyAssetUnit[]
}

export interface MyDocRow {
  id: string
  doc_type: string
  doc_no: string | null
  doc_date: string | null
  quantity: number
  asset_label: string | null
  downloadHref: string
  /** Companion RIS saved with a PAR/ICS — downloadable as its own sheet. */
  ris_no?: string | null
}

interface MyIssuanceRaw {
  id: string
  doc_type: string
  doc_no: string | null
  doc_date: Date | string | null
  asset_id: string | null
  inventory_id: string | null
  employee_id?: string | null
  request_id: string | null
  quantity: number
  unit_cost?: unknown
  total_amount?: unknown
  issuance_data: Record<string, unknown> | null
  image_url?: string | null
  created_at: Date | string | null
  created_by?: string | null
}

interface IssuanceLineShape {
  label?: unknown
  description?: unknown
  unit?: unknown
  quantity?: unknown
  propertyNo?: unknown
  inventoryItemNo?: unknown
  assetId?: unknown
  inventoryId?: unknown
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null
}

/**
 * Assets currently assigned to the signed-in employee — PLUS every
 * stock/consumable lot issued to them.
 *
 * Registry assets flip `assigned_to` on issue, but stock issues only
 * decrement inventory (and consolidated multi-line docs null out the FK
 * columns), so a pure `assets WHERE assigned_to = me` query hides most of
 * what the employee actually received — especially direct (request-less)
 * assignments. We therefore union the registry rows with the employee's
 * issuance lines: lines already covered by a registry row are skipped,
 * everything else surfaces as a `stock` row tagged `request`/`direct`.
 *
 * A registry-asset doc line can outlive custody (returned, disposed,
 * reassigned away). It stays visible as history, but its Status is resolved
 * as Returned / not in custody rather than "In my hand".
 */
export async function getMyAssets(
  opts: { includeQr?: boolean } = {}
): Promise<MyAssetRow[]> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return []
  }
  // QR SVGs are only rendered inside the "View QR" overlay, which now calls
  // `getMyAssetUnitQr` on demand. The bulk read defaults to no QR data URLs;
  // pass `includeQr: true` only when a caller really needs every tag inline.
  const includeQr = opts.includeQr === true
  // Auth first, then scoped read-through (per-employee key: never shared).
  const ck = cacheKey('employee:my-assets', { u: userId, qr: includeQr ? 1 : 0 })
  try {
    const hit = await cacheGet<MyAssetRow[]>(ck)
    if (hit) return hit
  } catch {
    /* fall through to DB */
  }
  try {
    const [assets, docs, myUnits] = await Promise.all([
      prisma.asset.findMany({
        where: { assigned_to: userId },
        orderBy: { account_code: 'asc' },
        select: {
          id: true,
          property_number: true,
          qr_code: true,
          account_code: true,
          article: true,
          description: true,
          status: true,
          condition: true,
          location: true,
        },
      }),
      // Raw SQL like the personnel issuance module (works even when the
      // generated client predates the issuance_records migration).
      prisma.$queryRaw<MyIssuanceRaw[]>`
        SELECT id::text AS id, doc_type, doc_no, doc_date,
               asset_id::text AS asset_id, inventory_id::text AS inventory_id,
               request_id::text AS request_id, quantity, issuance_data,
               created_by::text AS created_by, created_at
        FROM issuance_records WHERE employee_id = ${userId}::uuid
        ORDER BY created_at DESC`,
      // Individually tracked pieces currently in this employee's custody.
      prisma.assetUnit
        .findMany({
          where: { assigned_to: userId },
          orderBy: { assigned_at: 'desc' },
          select: {
            id: true,
            item_code: true,
            status: true,
            assigned_at: true,
            asset_id: true,
            inventory_id: true,
            issuance_id: true,
          },
        })
        .catch(() => []),
    ])

    // "Issued by" comes from the issuance snapshot (`fromName` — the custodian
    // who signed the PAR/ICS), falling back to the account that filed it.
    const snapIssuerByDoc = new Map<string, string>()
    for (const d of docs) {
      const from = str(
        (d.issuance_data as Record<string, unknown> | null)?.['fromName']
      )
      if (from) snapIssuerByDoc.set(d.id, from)
    }
    const issuerProfileIds = [
      ...new Set(
        docs
          .map((d) => d.created_by ?? null)
          .filter((v): v is string => !!v)
      ),
    ]
    const issuerProfiles = issuerProfileIds.length
      ? await prisma.profile
          .findMany({
            where: { id: { in: issuerProfileIds } },
            select: { id: true, full_name: true },
          })
          .catch(() => [] as { id: string; full_name: string | null }[])
      : []
    const issuerProfileName = new Map(
      issuerProfiles.map((p) => [p.id, p.full_name ?? null])
    )
    const issuerByDoc = new Map<string, string | null>()
    for (const d of docs) {
      issuerByDoc.set(
        d.id,
        snapIssuerByDoc.get(d.id) ??
          (d.created_by ? issuerProfileName.get(d.created_by) ?? null : null)
      )
    }

    const unitRows: MyAssetUnit[] = await Promise.all(
      myUnits.map(async (u) => ({
        id: u.id,
        item_code: u.item_code,
        status: u.status,
        assigned_at: u.assigned_at?.toISOString() ?? null,
        holder_name: null,
        issued_by: u.issuance_id
          ? issuerByDoc.get(u.issuance_id) ?? null
          : null,
        qr_data_url: includeQr
          ? await generateAssetUnitQrDataUrl(u.id).catch(() => '')
          : '',
      }))
    )
    if (includeQr && unitRows.length > 0) {
      const me = await prisma.profile
        .findUnique({ where: { id: userId }, select: { full_name: true } })
        .catch(() => null)
      for (const row of unitRows) row.holder_name = me?.full_name ?? null
    }
    const unitsByAsset = new Map<string, MyAssetUnit[]>()
    const unitsByInventory = new Map<string, MyAssetUnit[]>()
    myUnits.forEach((u, i) => {
      const bucket = u.asset_id ? unitsByAsset : unitsByInventory
      const key = (u.asset_id ?? u.inventory_id) as string
      if (!key) return
      const list = bucket.get(key) ?? []
      list.push(unitRows[i])
      bucket.set(key, list)
    })

    const assetIds = new Set(assets.map((a) => a.id))
    const docByAsset = new Map<string, MyIssuanceRaw>()
    const inventoryIds = new Set<string>()
    for (const d of docs) {
      if (d.asset_id && !docByAsset.has(d.asset_id)) docByAsset.set(d.asset_id, d)
      if (d.inventory_id) inventoryIds.add(d.inventory_id)
      const data = d.issuance_data as { lines?: unknown } | null
      if (data && Array.isArray(data.lines)) {
        for (const raw of data.lines as IssuanceLineShape[]) {
          if (typeof raw?.inventoryId === 'string' && raw.inventoryId)
            inventoryIds.add(raw.inventoryId)
        }
      }
    }
    const stocks = inventoryIds.size > 0
      ? await prisma.inventoryItem
          .findMany({
            where: { id: { in: [...inventoryIds] } },
            select: { id: true, item_name: true, account_code: true, unit: true },
          })
          .catch(() => [])
      : []
    const stockMap = new Map(stocks.map((s) => [s.id, s]))

    // Which issuance docs were generated by a transfer? Those items reached
    // the employee through a transfer, so the Status column can say so.
    const docRequestIds = [
      ...new Set(docs.map((d) => d.request_id).filter((v): v is string => !!v)),
    ]
    const transferRequestIds = new Set(
      docRequestIds.length > 0
        ? (
            await prisma.request
              .findMany({
                where: { id: { in: docRequestIds }, request_type: 'transfer' },
                select: { id: true },
              })
              .catch(() => [] as { id: string }[])
          ).map((r) => r.id)
        : []
    )

    // Docs can reference registry assets that are no longer assigned to
    // this employee (reassigned away, seeded history). Resolve those for
    // labels so the row still reads as the real item, not "Issued item".
    const orphanAssetIds = new Set<string>()
    const lineAssetIdOf = (line: IssuanceLineShape): string | null =>
      typeof line.assetId === 'string' && line.assetId ? line.assetId : null
    for (const d of docs) {
      const data = d.issuance_data as { lines?: unknown } | null
      const rawLines = data && Array.isArray(data.lines) ? (data.lines as IssuanceLineShape[]) : null
      const ids =
        rawLines && rawLines.length > 0
          ? rawLines.map(lineAssetIdOf)
          : [d.asset_id]
      for (const id of ids) {
        if (id && !assetIds.has(id)) orphanAssetIds.add(id)
      }
    }
    const orphanAssets =
      orphanAssetIds.size > 0
        ? await prisma.asset
            .findMany({
              where: { id: { in: [...orphanAssetIds] } },
              select: {
                id: true,
                property_number: true,
                qr_code: true,
                account_code: true,
                article: true,
                description: true,
                unit: true,
                status: true,
              },
            })
            .catch(() => [])
        : []
    const orphanMap = new Map(orphanAssets.map((a) => [a.id, a]))

    const isoDate = (v: Date | string | null): string | null => {
      if (!v) return null
      const d = v instanceof Date ? v : new Date(v)
      if (Number.isNaN(d.getTime())) return null
      return d.toISOString().slice(0, 10)
    }
    const sourceOf = (d: MyIssuanceRaw): 'request' | 'direct' =>
      d.request_id ? 'request' : 'direct'

    const rows: MyAssetRow[] = assets.map((a) => {
      const linked = docByAsset.get(a.id)
      const transferredToMe = !!(
        linked?.request_id && transferRequestIds.has(linked.request_id)
      )
      return {
        ...a,
        kind: 'asset' as const,
        source: linked ? sourceOf(linked) : ('registered' as const),
        quantity: null,
        unit: null,
        doc_no: linked?.doc_no ?? null,
        doc_type: linked?.doc_type ?? null,
        doc_date: linked ? isoDate(linked.doc_date) : null,
        ris_no: str(
          (linked?.issuance_data as Record<string, unknown> | null)?.['risNo']
        ),
        issuance_id: linked?.id ?? null,
        asset_id: a.id,
        situation: assetSituation(
          { kind: 'asset', status: a.status },
          { transferredToMe }
        ),
        transferredToMe,
        units: unitsByAsset.get(a.id) ?? [],
      }
    })

    // Issuance lines with no registry row: stock lots (+ assets deleted
    // after issue). One row per doc line — each issuance is its own
    // accountability event.
    docs.forEach((d, docIdx) => {
      const data = (d.issuance_data ?? {}) as Record<string, unknown>
      const rawLines = Array.isArray((data as { lines?: unknown }).lines)
        ? ((data as { lines?: unknown[] }).lines as IssuanceLineShape[])
        : null
      const lines: IssuanceLineShape[] =
        rawLines && rawLines.length > 0
          ? rawLines
          : [
              {
                label: data.description ?? data.lineLabel,
                description: data.description,
                unit: data.unit,
                quantity: d.quantity,
                propertyNo: data.propertyNo,
                inventoryItemNo: data.inventoryItemNo,
                assetId: d.asset_id,
                inventoryId: d.inventory_id,
              },
            ]
      lines.forEach((line, lineIdx) => {
        const lineAssetId = lineAssetIdOf(line)
        if (lineAssetId && assetIds.has(lineAssetId)) return // shown above
        // Registry assets use `assigned_to` / piece claims as custody. A doc
        // line without either is history (returned, disposed, reassigned
        // away): keep the row so the employee can still open the PAR/ICS, but
        // the live-situation pass below marks it Returned / not held.
        const lineInvId =
          typeof line.inventoryId === 'string' && line.inventoryId
            ? line.inventoryId
            : null
        const stock = lineInvId ? stockMap.get(lineInvId) : undefined
        const orphan = lineAssetId ? orphanMap.get(lineAssetId) : undefined
        const qtyRaw = Number(line.quantity)
        rows.push({
          id: `${d.id}:${docIdx}:${lineIdx}`,
          property_number: str(line.propertyNo) ?? orphan?.property_number ?? null,
          qr_code: orphan?.qr_code ?? null,
          account_code: stock?.account_code ?? str(line.inventoryItemNo) ?? orphan?.account_code ?? null,
          article:
            str(line.label) ??
            str(line.description) ??
            stock?.item_name ??
            orphan?.article ??
            orphan?.description ??
            'Issued item',
          description:
            str(line.description) ?? stock?.item_name ?? orphan?.description ?? null,
          status: lineAssetId ? orphan?.status ?? null : null,
          condition: null,
          location: null,
          // A registry-asset line whose asset row is gone (deleted /
          // reassigned away) still reads as an asset, not a consumable.
          kind: lineAssetId ? 'asset' : 'stock',
          source: sourceOf(d),
          quantity: Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.floor(qtyRaw) : d.quantity,
          unit: str(line.unit) ?? stock?.unit ?? orphan?.unit ?? null,
          doc_no: d.doc_no,
          doc_type: d.doc_type,
          doc_date: isoDate(d.doc_date),
          ris_no: str(data.risNo),
          issuance_id: d.id,
          asset_id: lineAssetId,
          situation: assetSituation(
            { kind: lineAssetId ? 'asset' : 'stock', status: orphan?.status ?? null },
            {
              transferredToMe: !!(
                d.request_id && transferRequestIds.has(d.request_id)
              ),
            }
          ),
          transferredToMe: !!(
            d.request_id && transferRequestIds.has(d.request_id)
          ),
          units: lineInvId
            ? unitsByInventory.get(lineInvId) ?? []
            : lineAssetId
              ? unitsByAsset.get(lineAssetId) ?? []
              : [],
        })
      })
    })

    // ── Live situation (status column) ─────────────────────────────────────
    // Fold the registry status together with work in flight: an open repair
    // ticket, or a pending transfer/disposal request the employee filed.
    const rowAssetIds = [
      ...new Set(
        rows.map((r) => r.asset_id).filter((v): v is string => !!v)
      ),
    ]
    if (rowAssetIds.length > 0) {
      const assetIdSet = new Set(rowAssetIds)
      const [pendingReqRows, openRepairs, returnedRows] = await Promise.all([
        prisma
          .$queryRaw<
            Array<{
              request_type: string
              asset_id: string | null
              request_asset_id: string | null
            }>
          >`
            SELECT r.request_type,
                   ri.asset_id::text AS asset_id,
                   r.asset_id::text AS request_asset_id
            FROM requests r
            LEFT JOIN request_items ri ON ri.request_id = r.id
            WHERE r.employee_id = ${userId}::uuid
              AND r.status = 'pending'
              AND r.request_type IN ('transfer', 'disposal', 'repair', 'return')`
          .catch(() => []),
        prisma.repair
          .findMany({
            where: {
              asset_id: { in: rowAssetIds },
              status: { in: ['pending', 'in_progress'] },
            },
            select: { asset_id: true },
          })
          .catch(() => [] as { asset_id: string }[]),
        // Completed returns let a history row read "Returned" rather than a
        // vague "not in custody".
        prisma
          .$queryRaw<Array<{ asset_id: string | null; request_asset_id: string | null }>>`
            SELECT ri.asset_id::text AS asset_id,
                   r.asset_id::text AS request_asset_id
            FROM requests r
            LEFT JOIN request_items ri ON ri.request_id = r.id
            WHERE r.employee_id = ${userId}::uuid
              AND r.status = 'completed'
              AND r.request_type = 'return'`
          .catch(() => []),
      ])
      const returnedIds = new Set<string>()
      for (const row of returnedRows) {
        for (const id of [row.asset_id, row.request_asset_id]) {
          if (id && assetIdSet.has(id)) returnedIds.add(id)
        }
      }
      const pendingByAsset = new Map<
        string,
        { transfer: boolean; disposal: boolean; repair: boolean; return: boolean }
      >()
      for (const row of pendingReqRows) {
        for (const id of [row.asset_id, row.request_asset_id]) {
          if (!id || !assetIdSet.has(id)) continue
          const flags =
            pendingByAsset.get(id) ?? {
              transfer: false,
              disposal: false,
              repair: false,
              return: false,
            }
          if (row.request_type === 'transfer') flags.transfer = true
          if (row.request_type === 'disposal') flags.disposal = true
          if (row.request_type === 'repair') flags.repair = true
          if (row.request_type === 'return') flags.return = true
          pendingByAsset.set(id, flags)
        }
      }
      const openRepairIds = new Set(openRepairs.map((r) => r.asset_id))
      for (const row of rows) {
        if (!row.asset_id) continue
        const flags = pendingByAsset.get(row.asset_id)
        // Custody: a registry assignment (assets query) or an assigned piece.
        const inCustody =
          assetIds.has(row.asset_id) || unitsByAsset.has(row.asset_id)
        row.situation = assetSituation(
          { kind: row.kind, status: row.status },
          {
            openRepair: openRepairIds.has(row.asset_id),
            pendingRepair: flags?.repair ?? false,
            pendingTransfer: flags?.transfer ?? false,
            pendingReturn: flags?.return ?? false,
            pendingDisposal: flags?.disposal ?? false,
            transferredToMe: row.transferredToMe ?? false,
            returned: !inCustody && returnedIds.has(row.asset_id),
            notHeld: !inCustody,
          }
        )
      }
    }

    await cacheSet(ck, rows, 60).catch(() => {})
    return rows
  } catch (e) {
    console.error('[getMyAssets]', e)
    return []
  }
}

/**
 * QR data URL for one tracked piece the signed-in employee holds. The
 * Assigned page no longer ships a data URL for every unit in the bulk read;
 * the "View QR" overlay calls this when it opens.
 */
export async function getMyAssetUnitQr(unitId: string): Promise<string> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return ''
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(unitId)) {
    return ''
  }
  try {
    const unit = await prisma.assetUnit.findFirst({
      where: { id: unitId, assigned_to: userId },
      select: { id: true },
    })
    if (!unit) return ''
    return await generateAssetUnitQrDataUrl(unit.id).catch(() => '')
  } catch (e) {
    console.error('[getMyAssetUnitQr]', e)
    return ''
  }
}

/** PAR / ICS documents issued to the signed-in employee, newest first. */
export async function getMyDocs(
  opts: { limit?: number } = {}
): Promise<MyDocRow[]> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return []
  }
  const rawLimit = Math.floor(Number(opts.limit))
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : null
  const dk = cacheKey('employee:my-docs', { u: userId, l: limit ?? 'all' })
  try {
    const hit = await cacheGet<MyDocRow[]>(dk)
    if (hit) return hit
  } catch {
    /* fall through to DB */
  }
  try {
    const docs = await prisma.issuanceRecord.findMany({
      where: { employee_id: userId },
      orderBy: { created_at: 'desc' },
      ...(limit ? { take: limit } : {}),
      select: {
        id: true,
        doc_type: true,
        doc_no: true,
        doc_date: true,
        quantity: true,
        asset_id: true,
        issuance_data: true,
      },
    })
    const assets = await prisma.asset.findMany({
      where: { id: { in: docs.map((d) => d.asset_id).filter((v): v is string => !!v) } },
      select: { id: true, qr_code: true, account_code: true, article: true, description: true },
    })
    const labels = new Map(
      assets.map((a) =>
        [a.id, [a.qr_code ?? a.account_code, a.article, a.description].filter(Boolean).join(' — ').slice(0, 80) || 'Asset'] as const
      )
    )
    const myDocs: MyDocRow[] = docs.map((d) => ({
      id: d.id,
      doc_type: d.doc_type,
      doc_no: d.doc_no,
      doc_date: d.doc_date?.toISOString().slice(0, 10) ?? null,
      quantity: d.quantity,
      asset_label: d.asset_id ? (labels.get(d.asset_id) ?? null) : null,
      downloadHref: `/api/employee/issuances/${d.id}/${
        d.doc_type === 'ICS'
          ? 'ics-xlsx'
          : d.doc_type === 'RIS'
            ? 'ris-xlsx'
            : 'par-xlsx'
      }`,
      ris_no:
        (d.issuance_data as Record<string, string> | null)?.risNo?.trim() || null,
    }))
    await cacheSet(dk, myDocs, 60).catch(() => {})
    return myDocs
  } catch (e) {
    console.error('[getMyDocs]', e)
    return []
  }
}

/** Total PAR / ICS documents issued to the signed-in employee. */
export async function getMyDocsCount(): Promise<number> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return 0
  }
  const ck = cacheKey('employee:my-docs-count', { u: userId })
  try {
    const hit = await cacheGet<number>(ck)
    if (typeof hit === 'number') return hit
  } catch {
    /* fall through to DB */
  }
  try {
    const total = await prisma.issuanceRecord.count({ where: { employee_id: userId } })
    await cacheSet(ck, total, 60).catch(() => {})
    return total
  } catch (e) {
    console.error('[getMyDocsCount]', e)
    return 0
  }
}

export interface MyRequestSummary {
  total: number
  counts: {
    pending: number
    approved: number
    completed: number
    rejected: number
  }
  /** Newest rows only — enough for the dashboard preview. */
  latest: RequestRow[]
}

/**
 * Dashboard read for "My requests": one grouped count plus the newest few
 * rows. Avoids loading the whole request window (with its profile/label/line
 * joins) just to count statuses and render four preview rows.
 */
export async function getMyRequestSummary(limit = 4): Promise<MyRequestSummary> {
  const empty: MyRequestSummary = {
    total: 0,
    counts: { pending: 0, approved: 0, completed: 0, rejected: 0 },
    latest: [],
  }
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return empty
  }
  const rawLimit = Math.floor(Number(limit))
  const take = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 20) : 4
  try {
    const { getRequestsPage } = await import('@/app/personnel/requests/actions')
    const [page, grouped] = await Promise.all([
      getRequestsPage({ employeeId: userId, page: 1, pageSize: take }),
      prisma.$queryRaw<Array<{ status: string | null; count: bigint }>>`
        SELECT status, COUNT(*)::bigint AS count
        FROM requests
        WHERE employee_id = ${userId}::uuid
        GROUP BY status`,
    ])
    const counts = { pending: 0, approved: 0, completed: 0, rejected: 0 }
    let total = 0
    for (const row of grouped) {
      const n = Number(row.count ?? 0)
      total += n
      if (row.status && row.status in counts) {
        counts[row.status as keyof typeof counts] += n
      }
    }
    return { total, counts, latest: page.rows }
  } catch (e) {
    console.error('[getMyRequestSummary]', e)
    return empty
  }
}

/** Requests filed by the signed-in employee, newest first. */
export async function getMyRequests(): Promise<RequestRow[]> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return []
  }
  try {
    const { getRequestsPage } = await import('@/app/personnel/requests/actions')
    const { rows } = await getRequestsPage({ employeeId: userId, page: 1, pageSize: 500 })
    return rows
  } catch (e) {
    console.error('[getMyRequests]', e)
    return []
  }
}

/**
 * Full PAR/ICS record for the modal overlay, scoped to the signed-in
 * employee. The personnel `getIssuance` filters by `created_by` (the
 * issuing personnel), so employees can never read through it — this is
 * the employee-side equivalent, filtered by `employee_id` (the receiver).
 * Returns the shared `IssuanceDetail` shape so the same PAR/ICS report
 * sheets render for both roles.
 */
export async function getMyIssuanceDetail(id: string): Promise<IssuanceDetail | null> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return null
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    return null
  // Auth first, then scoped read-through (30s, per-record + per-user).
  const dk2 = cacheKey('employee:issuance-detail', { u: userId, id })
  try {
    const hit = await cacheGet<IssuanceDetail | null>(dk2)
    if (hit) return hit
  } catch {
    /* fall through to DB */
  }
  try {
    // Raw SQL like the personnel issuance module (works even when the
    // generated client predates the issuance_records migration).
    const rows = await prisma.$queryRaw<MyIssuanceRaw[]>`
      SELECT id::text AS id, doc_type, doc_no, doc_date,
             asset_id::text AS asset_id, inventory_id::text AS inventory_id,
             employee_id::text AS employee_id, request_id::text AS request_id,
             quantity, unit_cost, total_amount, issuance_data, image_url,
             created_at, created_by::text AS created_by
      FROM issuance_records WHERE id = ${id}::uuid AND employee_id = ${userId}::uuid`
    const r = rows[0]
    if (!r) return null
    const receiverId = r.employee_id ?? userId

    const num = (v: unknown): number | null => {
      if (v === null || v === undefined) return null
      const n = Number(v)
      return Number.isFinite(n) ? n : null
    }
    const isoDay = (v: Date | string | null): string | null => {
      if (!v) return null
      const d = v instanceof Date ? v : new Date(v)
      if (Number.isNaN(d.getTime())) return null
      return d.toISOString().slice(0, 10)
    }
    const isoFull = (v: Date | string | null): string | null => {
      if (!v) return null
      const d = v instanceof Date ? v : new Date(v)
      if (Number.isNaN(d.getTime())) return null
      return d.toISOString()
    }

    const [profile, asset, stock] = await Promise.all([
      prisma.profile
        .findUnique({ where: { id: receiverId }, select: { full_name: true } })
        .catch(() => null),
      r.asset_id
        ? prisma.asset
            .findUnique({
              where: { id: r.asset_id },
              select: {
                qr_code: true, property_number: true, account_code: true,
                article: true, description: true, unit: true,
                unit_cost: true, total_cost: true, date_acquired: true,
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

    const fallbackItem = r.asset_id && asset
      ? { qr_code: asset.qr_code, account_code: asset.account_code, article: asset.article, description: asset.description }
      : r.inventory_id && stock
        ? { account_code: stock.account_code, item_name: stock.item_name }
        : null
    const bits = fallbackItem
      ? ([
          (fallbackItem as { qr_code?: string | null }).qr_code ??
            (fallbackItem as { account_code?: string | null }).account_code,
          (fallbackItem as { article?: string | null }).article ??
            (fallbackItem as { item_name?: string | null }).item_name,
          (fallbackItem as { description?: string | null }).description,
        ].filter(Boolean) as string[])
      : []
    let itemLabel = bits.length > 0 ? bits.join(' — ').slice(0, 80) : 'Item'
    try {
      const lines = (r.issuance_data as { lines?: unknown } | null)?.lines
      if (Array.isArray(lines) && lines.length > 0) {
        const first = lines[0] as { description?: unknown; label?: unknown }
        const firstText =
          (typeof first?.description === 'string' && first.description.trim()) ||
          (typeof first?.label === 'string' && first.label.trim()) ||
          ''
        itemLabel =
          lines.length > 1
            ? firstText
              ? `${lines.length} items — ${firstText}`.slice(0, 80)
              : `${lines.length} items`
            : firstText
              ? firstText.slice(0, 80)
              : itemLabel
      }
    } catch {
      /* keep fallback label */
    }

    const detail: IssuanceDetail = {
      id: r.id,
      doc_type: r.doc_type,
      doc_no: r.doc_no,
      doc_date: isoDay(r.doc_date),
      asset_id: r.asset_id,
      inventory_id: r.inventory_id,
      employee_id: receiverId,
      employee_name: profile?.full_name ?? 'Unknown employee',
      request_id: r.request_id,
      quantity: r.quantity,
      unit_cost: num(r.unit_cost),
      total_amount: num(r.total_amount),
      item_label: itemLabel,
      issuance_data: (r.issuance_data as Record<string, string> | null) ?? null,
      image_url: r.image_url ?? null,
      created_at: isoFull(r.created_at),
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
    await cacheSet(dk2, detail, 30).catch(() => {})
    return detail
  } catch (e) {
    console.error('[getMyIssuanceDetail]', e)
    return null
  }
}

export interface MyAssetRequestRow extends RequestRow {
  /** 'mine' = filed by me · 'incoming' reserved for scoped incoming reader. */
  direction: 'mine' | 'incoming'
}

/**
 * Scoped incoming-transfer reader: returns ONLY transfer requests addressed
 * exactly to the signed-in employee's full name, with minimal columns.
 *
 * Two bounded steps (never the whole queue):
 *  1. Scan recent transfers with minimal columns ({id, description} only,
 *     capped at 200) and keep exact name matches (capped at 20).
 *  2. Enrich ONLY those IDs to full RequestRow shape (profiles + labels +
 *     lines restricted to the matched IDs).
 * Fail-closed: unknown name, no matches, or any error → [].
 */
async function getIncomingTransferRows(
  userId: string,
  fullName: string
): Promise<RequestRow[]> {
  const name = (fullName ?? '').trim()
  if (!name) return []
  try {
    // Step 1 — minimal candidate scan (id + description only).
    const candidates = await prisma.request
      .findMany({
        where: { request_type: 'transfer' },
        orderBy: { date_requested: 'desc' },
        take: 200,
        select: { id: true, description: true },
      })
      .catch(() => [])
    const ids = selectIncomingIds(candidates, name, 20).filter(
      (id) => typeof id === 'string' && id.length > 0
    )
    if (ids.length === 0) return []

    // Step 2 — enrich ONLY the matched IDs (minimal columns throughout).
    const matched = await prisma.request.findMany({
      where: { id: { in: ids } },
      orderBy: { date_requested: 'desc' },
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
    })
    // Belt and suspenders: re-verify exact address on the enriched rows so
    // a rename between the two queries can never leak a row.
    const verified = matched.filter((r) => isTransferTo(r.description ?? '', name))
    if (verified.length === 0) return []

    const personIds = [
      ...new Set(
        verified.flatMap((r) => [r.employee_id, r.recipient_id].filter(Boolean) as string[])
      ),
    ]
    const assetIds = [
      ...new Set(verified.map((r) => r.asset_id).filter((v): v is string => !!v)),
    ]
    const [profiles, assetRows, stockRows, lineRows] = await Promise.all([
      personIds.length > 0
        ? prisma.profile
            .findMany({
              where: { id: { in: personIds } },
              select: { id: true, full_name: true },
            })
            .catch(() => [] as { id: string; full_name: string | null }[])
        : Promise.resolve([] as { id: string; full_name: string | null }[]),
      assetIds.length > 0
        ? prisma.asset
            .findMany({
              where: { id: { in: assetIds } },
              select: { id: true, qr_code: true, account_code: true, article: true, description: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
      assetIds.length > 0
        ? prisma.inventoryItem
            .findMany({
              where: { id: { in: assetIds } },
              select: { id: true, item_name: true, account_code: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
      prisma.$queryRaw<
        Array<{ id: string; request_id: string; asset_id: string | null; description: string; quantity: number; unit_cost: unknown }>
      >`
        SELECT id::text AS id, request_id::text AS request_id,
               asset_id::text AS asset_id, description, quantity, unit_cost
        FROM request_items WHERE request_id = ANY(${verified.map((r) => r.id)}::uuid[])
        ORDER BY created_at ASC`.catch(() => []),
    ])

    const names = new Map(profiles.map((p) => [p.id, p.full_name ?? '—']))
    const labels = new Map<string, { label: string; account_code: string | null }>()
    for (const a of assetRows) {
      const bits = [a.qr_code ?? a.account_code, a.article, a.description].filter(Boolean) as string[]
      labels.set(a.id, {
        label: bits.length > 0 ? bits.join(' — ').slice(0, 80) : 'Asset',
        account_code: a.account_code,
      })
    }
    for (const s of stockRows) {
      const bits = [s.account_code, s.item_name].filter(Boolean) as string[]
      labels.set(s.id, {
        label: bits.length > 0 ? bits.join(' — ').slice(0, 80) : 'Asset',
        account_code: s.account_code,
      })
    }
    const lineMap = new Map<string, RequestLine[]>()
    for (const row of lineRows) {
      const list = lineMap.get(row.request_id) ?? []
      const n = row.unit_cost != null ? Number(row.unit_cost) : NaN
      list.push({
        id: row.id,
        asset_id: row.asset_id,
        description: row.description ?? '',
        quantity: row.quantity ?? 1,
        unit_cost: Number.isFinite(n) && n >= 0 ? n : null,
      })
      lineMap.set(row.request_id, list)
    }

    const rows: RequestRow[] = await Promise.all(
      verified.map(async (r) => {
        const stored = lineMap.get(r.id) ?? []
        const lines: RequestLine[] =
          stored.length > 0
            ? stored
            : r.asset_id
              ? [
                  {
                    id: '',
                    asset_id: r.asset_id,
                    description: '',
                    quantity: await parseQtyLine(r.description),
                    unit_cost: null,
                  },
                ]
              : []
        const firstLabel = (l: RequestLine): string => {
          if (l.asset_id) {
            const saved = labels.get(l.asset_id)?.label
            if (saved) return l.quantity > 1 ? `${saved} ×${l.quantity}` : saved
          }
          const text = l.description.trim().slice(0, 80) || 'Item'
          return l.quantity > 1 ? `${text} ×${l.quantity}` : text
        }
        const label =
          lines.length > 1
            ? `${lines.length} items — ${firstLabel(lines[0])}`
            : lines.length === 1
              ? firstLabel(lines[0])
              : r.asset_id
                ? (labels.get(r.asset_id)?.label ?? '—')
                : null
        const codes = new Set<string>()
        for (const l of lines) {
          if (l.asset_id) {
            const code = labels.get(l.asset_id)?.account_code?.trim()
            if (code) codes.add(code)
          }
        }
        if (r.asset_id) {
          const code = labels.get(r.asset_id)?.account_code?.trim()
          if (code) codes.add(code)
        }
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
          account_code: codes.size > 0 ? [...codes].join(', ') : null,
          lines,
          item_count: lines.length,
        }
      })
    )
    void userId
    return rows
  } catch (e) {
    console.error('[getIncomingTransferRows]', e)
    return []
  }
}

/**
 * Requests to surface on My Assets: everything I filed plus transfers
 * others addressed exactly to my name. Newest first. Fail-closed to
 * own + incoming rows only (never the global queue).
 */
export async function getMyAssetRequests(): Promise<MyAssetRequestRow[]> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return []
  }
  const rk = cacheKey('employee:my-asset-requests', { u: userId })
  try {
    const hit = await cacheGet<MyAssetRequestRow[]>(rk)
    if (hit) return hit
  } catch {
    /* fall through to DB */
  }
  try {
    const { getRequestsPage } = await import('@/app/personnel/requests/actions')
    const [profile, mine] = await Promise.all([
      prisma.profile.findUnique({
        where: { id: userId },
        select: { full_name: true },
      }),
      getRequestsPage({ employeeId: userId, page: 1, pageSize: 500 }).then((r) => r.rows),
    ])
    const myName = (profile?.full_name ?? '').trim()
    // Incoming transfers addressed exactly to me (scoped reader: ONLY those
    // rows, minimal columns, capped at 20 — never the global queue).
    const incoming = await getIncomingTransferRows(userId, myName)
    const seen = new Set(mine.map((r) => r.id))
    const merged: MyAssetRequestRow[] = [
      ...mine.map((r) => ({ ...r, direction: 'mine' as const })),
      ...incoming
        .filter((r) => !seen.has(r.id))
        .map((r) => ({ ...r, direction: 'incoming' as const })),
    ]
    const time = (v: string | null) => {
      const t = v ? new Date(v).getTime() : NaN
      return Number.isFinite(t) ? t : -1
    }
    merged.sort((a, b) => time(b.date_requested) - time(a.date_requested))
    await cacheSet(rk, merged, 30).catch(() => {})
    return merged
  } catch (e) {
    console.error('[getMyAssetRequests]', e)
    return []
  }
}

export interface MyRequestOptions {
  assets: {
    id: string
    label: string
    disabledReason: string | null
    kind: 'asset' | 'stock'
    quantity: number | null
    /** True when this asset is currently assigned to the signed-in employee. */
    heldByMe: boolean
    /** Pieces of this asset currently assigned to the employee (return cap). */
    heldQuantity?: number
  }[]
  personnel: { id: string; label: string }[]
  /** Active employee accounts — the transfer "send to" picker. Empty means
   *  the form falls back to a free-text name. */
  employees: { id: string; full_name: string }[]
}

/** Asset + personnel picker options for the employee request form (requester is always self).
 *
 * Server-side search (`q`) with a small page (PAGE_SIZE per source) — never
 * the 500-row catalog slice. Returns ONLY the fields the picker displays
 * (id/label/disabledReason/kind/quantity/heldByMe + personnel id/label).
 * Held assets (assigned_to = me) always come along — transfer/repair filter
 * to them client-side, so they must survive any search.
 */
export async function getMyRequestOptions(
  opts: { q?: string } = {}
): Promise<MyRequestOptions> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return { assets: [], personnel: [], employees: [] }
  }
  const q = String(opts.q ?? '').trim().slice(0, 60)
  const ok = cacheKey('employee:my-request-options', { u: userId, q })
  try {
    const hit = await cacheGet<MyRequestOptions>(ok)
    if (hit) return hit
  } catch {
    /* fall through to DB */
  }
  try {
    const { PAGE_SIZE } = await import('@/lib/constants')
    const { assetOptionDisabledReason } = await import('@/lib/asset-option')
    // Dropdown-only picker: the empty-query window returns the full catalog
    // (same 500-row cap as the personnel request dialog) so every asset and
    // stock lot the admin maintains is listed. Text search keeps the smaller
    // PAGE_SIZE window.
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
        : {}
    const stockWhere =
      q !== ''
        ? {
            OR: [
              { item_name: { contains: q, mode: 'insensitive' as const } },
              { account_code: { contains: q, mode: 'insensitive' as const } },
            ],
          }
        : {}
    // Each branch degrades independently: a transient pooler blip (P1001
    // can't-reach-database, P1017, P2024) on one query must not wipe out the
    // branches that succeeded. The outer catch stays as the final guard so
    // this action never throws and never crashes the page.
    // Custody can live on `assets.assigned_to`, on `asset_units` pieces, or on
    // a legacy issuance doc. The Assigned page unions all three, so the return
    // picker must use the same view — otherwise the employee sees "In my hand"
    // on one page and "nothing issued to you" on the other.
    const heldQtyById = await getHeldAssetQuantities(userId).catch(
      () => new Map<string, number>()
    )
    const [held, catalogAssets, catalogStocks, staff, employees] = await Promise.all([
      prisma.asset
        .findMany({
          where: { id: { in: [...heldQtyById.keys()] } },
          orderBy: { created_at: 'desc' },
          take: 100,
          select: {
            id: true,
            qr_code: true,
            account_code: true,
            article: true,
            description: true,
            status: true,
            quantity: true,
            condition: true,
          },
        })
        .catch(() => []),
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
            status: true,
            quantity: true,
            assigned_to: true,
            condition: true,
          },
        })
        .catch(() => []),
      prisma.inventoryItem
        .findMany({
          where: stockWhere,
          orderBy: { item_name: 'asc' },
          take: pickLimit,
          select: { id: true, item_name: true, account_code: true, quantity: true },
        })
        .catch(() => []),
      prisma.profile
        .findMany({
          where: { status: 'active', role: 'pgso_personnel' },
          orderBy: { full_name: 'asc' },
          select: { id: true, full_name: true, position: true, office: true },
        })
        .catch(() => []),
      // Transfer destinations: active employee accounts. Personnel handle
      // requests but are never the receiving employee, so they are excluded.
      prisma.profile
        .findMany({
          where: { status: 'active', role: 'employee' },
          orderBy: { full_name: 'asc' },
          select: { id: true, full_name: true },
        })
        .catch(() => []),
    ])
    const heldIds = new Set(heldQtyById.keys())
    const labelOf = (a: {
      qr_code: string | null
      account_code: string | null
      article: string | null
      description: string | null
    }): string => {
      const bits = [a.qr_code ?? a.account_code, a.article, a.description].filter(
        Boolean
      ) as string[]
      return bits.length > 0 ? bits.join(' — ').slice(0, 80) : 'Asset'
    }
    // Held first (transfer/repair source), then catalog matches, de-duplicated.
    const seen = new Set<string>()
    const assets: MyRequestOptions['assets'] = []
    const pushAsset = (row: {
      id: string
      qr_code: string | null
      account_code: string | null
      article: string | null
      description: string | null
      status: string | null
      quantity: number | null
      assigned_to?: string | null
      condition?: string | null
    }) => {
      if (seen.has(row.id)) return
      seen.add(row.id)
      const heldByMe = heldIds.has(row.id)
      assets.push({
        id: row.id,
        label: `${labelOf(row)} · Asset`,
        // A held asset that turned unserviceable must not be offered as the
        // source of a new transfer/repair assignment.
        disabledReason: heldByMe
          ? null
          : assetOptionDisabledReason({
              source: 'asset',
              status: row.status,
              quantity: row.quantity,
              assigned_to: row.assigned_to ?? null,
              condition: row.condition,
            }),
        kind: 'asset',
        quantity: row.quantity,
        heldByMe,
        // Fall back to 1: a held legacy asset may have no unit records yet,
        // but it is still one returnable piece.
        heldQuantity: heldByMe ? heldQtyById.get(row.id) ?? 1 : undefined,
      })
    }
    for (const h of held) pushAsset({ ...h, assigned_to: userId })
    for (const a of catalogAssets) pushAsset(a)
    for (const s of catalogStocks) {
      if (seen.has(s.id)) continue
      seen.add(s.id)
      assets.push({
        id: s.id,
        label: `${labelOf({ qr_code: null, account_code: s.account_code, article: s.item_name, description: null })} · Stock`,
        disabledReason:
          typeof s.quantity === 'number' && s.quantity <= 0 ? 'Out of stock' : null,
        kind: 'stock',
        quantity: s.quantity,
        heldByMe: false,
      })
    }
    const options: MyRequestOptions = {
      assets,
      personnel: staff.map((p) => ({
        id: p.id,
        label: [p.full_name ?? 'Unnamed', [p.position, p.office].filter(Boolean).join(' · ') || null]
          .filter(Boolean)
          .join(' — '),
      })),
      employees: employees
        .filter((p) => p.id !== userId)
        .map((p) => ({ id: p.id, full_name: p.full_name ?? 'Unnamed' })),
    }
    await cacheSet(ok, options, 60).catch(() => {})
    return options
  } catch (e) {
    console.error('[getMyRequestOptions]', e)
    return { assets: [], personnel: [], employees: [] }
  }
}

export interface CreateMyRequestInput {
  requestType: string
  recipientId: string
  assetId?: string
  quantity?: number
  transferTo?: string
  newLocation?: string
  itemNeeded?: string
  reason: string
  /** Multi-item lines. Any request type may carry several items; when
   *  omitted the legacy single assetId/quantity fields are used. */
  items?: { assetId?: string; description?: string; quantity?: number }[]
}

/** Held-item guard for transfer / repair / disposal / return requests. */
async function validateHeldRequestInput(
  input: CreateMyRequestInput,
  userId: string
): Promise<{ error?: string }> {
  // Every line must be an item currently in the employee's hand. The form
  // only offers held items, but the IDs can be spoofed, so verify them all.
  const pickedIds = (
    input.items && input.items.length > 0
      ? input.items.map((l) => l.assetId?.trim())
      : [input.assetId?.trim()]
  ).filter((v): v is string => !!v)
  if (pickedIds.length === 0) {
    return {
      error:
        input.requestType === 'transfer'
          ? 'Select one of your assigned items to transfer.'
          : input.requestType === 'repair'
            ? 'Select one of your assigned items to repair.'
            : input.requestType === 'return'
              ? 'Select one of your assigned items to return.'
              : 'Select one of your assigned items to dispose.',
    }
  }
  try {
    // Same custody view as the Assigned page and the return picker: registry
    // assignment, per-piece `asset_units` claims, or a legacy issuance doc.
    const heldById = await getHeldAssetQuantities(userId)
    if (pickedIds.some((id) => !heldById.has(id))) {
      return {
        error:
          input.requestType === 'transfer'
            ? 'You can only transfer items currently in your custody.'
            : input.requestType === 'repair'
              ? 'You can only request repair for items currently in your custody.'
              : input.requestType === 'return'
                ? 'You can only return items currently in your custody.'
                : 'You can only request disposal for items currently in your custody.',
      }
    }

    // Returning a lot can cover several pieces — cap each line at the number
    // of pieces the employee actually holds (fall back to 1 for a legacy
    // asset without piece records).
    if (input.requestType === 'return') {
      const lines =
        input.items && input.items.length > 0
          ? input.items
          : [{ assetId: input.assetId, quantity: input.quantity }]
      for (const line of lines) {
        const assetId = line.assetId?.trim()
        if (!assetId) continue
        const qty = Math.floor(Number(line.quantity) || 1)
        if (!Number.isInteger(qty) || qty < 1) {
          return { error: 'Enter a return quantity of at least 1.' }
        }
        const heldCount = heldById.get(assetId) ?? 1
        if (qty > heldCount) {
          return {
            error: `You can only return up to ${heldCount} unit${
              heldCount === 1 ? '' : 's'
            } of this item.`,
          }
        }
      }
    }
  } catch (e) {
    console.error('[createMyRequest:held-check]', e)
    return { error: 'Could not verify the selected item. Please try again.' }
  }
  return {}
}

/** File a request as the signed-in employee (requester cannot be spoofed). */
export async function createMyRequest(
  input: CreateMyRequestInput
): Promise<{ success?: boolean; error?: string }> {
  let userId = ''
  try {
    ;({ userId } = await requireEmployee())
  } catch {
    return { error: 'You must be signed in as an employee to file a request.' }
  }
  if (input.requestType === 'stock_replenishment') {
    return { error: 'Stock replenishment is filed by PGSO personnel.' }
  }
  if (!input.recipientId?.trim()) {
    return { error: 'Select the personnel to send this request to.' }
  }
  // Transfers move custody and repairs act on items in hand — the employee
  // may only transfer, report repair for, or return an asset that is currently
  // assigned to them (in their hand). Stock lots live in PGSO central stock,
  // not in anyone's hand, so they cannot be transferred or repaired away.
  if (
    input.requestType === 'transfer' ||
    input.requestType === 'repair' ||
    input.requestType === 'disposal' ||
    input.requestType === 'return'
  ) {
    const held = await validateHeldRequestInput(input, userId)
    if (held.error) return { error: held.error }
  }
  const res = await createRequest({
    employeeId: userId,
    requestType: input.requestType,
    recipientId: input.recipientId,
    assetId: input.assetId,
    quantity: input.quantity,
    transferTo: input.transferTo,
    newLocation: input.newLocation,
    itemNeeded: input.itemNeeded,
    reason: input.reason,
    items: input.items,
  })
  if (res.success) {
    // Narrow bust: own employee snapshots + personnel request queue/badges.
    await bustCachePrefixes(['employee:', 'personnel:request', 'personnel:dashboard']).catch(() => {})
    revalidatePath('/employee/requests')
  }
  return res
}

