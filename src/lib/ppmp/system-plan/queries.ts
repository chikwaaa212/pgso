import "server-only";

import prisma from "@/lib/prisma";
import { withScopedCache } from "@/lib/personnel-cache";
import {
  getCachedProfileRow,
  getPersonnelScope,
  type PersonnelScope,
} from "@/lib/personnel-scope";
import { recentFiscalYears } from "@/lib/ppmp/analytics/consumption";
import { buildSystemPlan, classifyAssetClass, planKey, recommendedModeFor } from "./plan";
import {
  analyzePlanProcurement,
  deriveCategoryRisk,
  planCategory,
} from "./procurement";
import type {
  PlanAssetClass,
  PlanAssetRow,
  PlanClassTotals,
  PlanDeliveryLine,
  PlanInventoryRow,
  PlanIssuanceLine,
  PlanRequestLine,
  PlanSignals,
  SystemPlanItem,
  SystemPlanOptions,
  SystemPlanResult,
} from "./types";

const CACHE_TTL = 60;
const MAX_ISSUANCES = 20_000;
const MAX_DELIVERIES = 5_000;
const MAX_ASSETS = 10_000;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizePlanOptions(
  raw: Partial<SystemPlanOptions> = {}
): SystemPlanOptions {
  const targetYear = clampInt(
    raw.targetYear,
    2000,
    2100,
    new Date().getFullYear() + 1
  );
  const classes = [
    "supply",
    "semi_expendable",
    "ppe",
    "stock",
    "asset",
    "all",
  ] as const;
  return {
    targetYear,
    historyYears: clampInt(raw.historyYears, 1, 5, 3),
    growthPct: clampNum(raw.growthPct, -50, 100, 5),
    pricePct: clampNum(raw.pricePct, 0, 50, 3),
    office: raw.office?.trim() ? raw.office.trim() : null,
    category: raw.category?.trim() ? raw.category.trim() : null,
    assetClass: classes.includes(raw.assetClass as (typeof classes)[number])
      ? (raw.assetClass as SystemPlanOptions["assetClass"])
      : "all",
    deriveFromTrend: Boolean(raw.deriveFromTrend),
  };
}

function cents(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * The asset registry only holds property, so a row without an explicit label
 * is PPE. Semi-expendable property is recognised by its category/account text.
 */
function registryAssetClass(row: {
  category?: string | null;
  account_title?: string | null;
  account_name?: string | null;
}): PlanAssetClass {
  const label = `${row.category ?? ""} ${row.account_title ?? ""} ${row.account_name ?? ""}`;
  if (/semi[\s-]*expendable/i.test(label)) return "semi_expendable";
  return "ppe";
}

interface IssuanceRow {
  id: string;
  doc_type: string;
  doc_no: string | null;
  doc_date: Date | null;
  created_at: Date | null;
  quantity: number;
  unit_cost: unknown;
  issuance_data: unknown;
  asset_id: string | null;
  inventory_id: string | null;
  request_id: string | null;
}

function issuanceLines(row: IssuanceRow): PlanIssuanceLine[] {
  const data = (row.issuance_data ?? {}) as Record<string, unknown>;
  const lines = Array.isArray(data.lines) ? data.lines : [];
  const docLabel =
    [row.doc_type, row.doc_no].filter(Boolean).join(" ") || `record ${row.id.slice(0, 8)}`;
  const date = toIso(row.doc_date ?? row.created_at);
  const unlinked = !row.asset_id && !row.inventory_id;
  const fallbackCost = cents(row.unit_cost);

  if (lines.length > 0) {
    const out: PlanIssuanceLine[] = [];
    for (const raw of lines) {
      if (!raw || typeof raw !== "object") continue;
      const line = raw as Record<string, unknown>;
      const description = String(line.description ?? "").trim();
      if (!description) continue;
      const qty = Number(line.quantity);
      out.push({
        id: row.id,
        requestId: row.request_id,
        description,
        unit: typeof line.unit === "string" ? line.unit : null,
        quantity: Number.isFinite(qty) ? qty : row.quantity,
        unitCostCents: cents(line.unit_cost ?? line.unitCost) ?? fallbackCost,
        date,
        docLabel,
        unlinked,
      });
    }
    if (out.length > 0) return out;
  }

  const description = String(data.description ?? "").trim();
  if (!description) return [];
  return [
    {
      id: row.id,
      requestId: row.request_id,
      description,
      unit: typeof data.unit === "string" ? data.unit : null,
      quantity: row.quantity,
      unitCostCents: fallbackCost,
      date,
      docLabel,
      unlinked,
    },
  ];
}

async function officeMemberIds(office: string | null): Promise<string[] | null> {
  if (!office) return null;
  const rows = await prisma.profile
    .findMany({
      where: {
        status: "active",
        OR: [{ office }, { department: office }],
      },
      select: { id: true },
      take: 5_000,
    })
    .catch(() => []);
  return rows.map((r) => r.id);
}

export async function loadAvailableOffices(
  scope: PersonnelScope
): Promise<string[]> {
  if (!scope.isSuperAdmin) return [];
  const rows = await prisma.profile
    .findMany({
      where: { office: { not: null }, status: "active" },
      select: { office: true },
      distinct: ["office"],
      take: 500,
    })
    .catch(() => []);
  return rows
    .map((r) => (r.office ?? "").trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

async function loadPlan(
  scope: PersonnelScope,
  options: SystemPlanOptions,
  officeLabel: string,
  memberIds: string[] | null,
  selfFallback: boolean,
  allRecords: boolean
): Promise<SystemPlanResult> {
  const years = recentFiscalYears(options.historyYears);
  const start = new Date(Date.UTC(years[0], 0, 1));
  const scopedIds =
    memberIds && memberIds.length > 0
      ? memberIds
      : scope.userId
        ? [scope.userId]
        : [];
  const ownerFilter = allRecords
    ? null
    : {
        OR: [
          { employee_id: { in: scopedIds } },
          // A PGSO user's own issuance work: they processed the release even
          // when the recipient belongs to another office, so the consumption
          // trend must count it.
          { created_by: { in: scopedIds } },
        ],
      };
  const receivedFilter = allRecords ? {} : { received_by: { in: scopedIds } };

  const requestWhere = allRecords
    ? {
        AND: [
          { status: "approved" },
          {
            OR: [
              { date_requested: { gte: start } },
              { date_requested: null, date_resolved: null },
            ],
          },
        ],
      }
    : {
        AND: [
          { status: "approved" },
          {
            OR: [
              { date_requested: { gte: start } },
              { date_requested: null, date_resolved: null },
            ],
          },
          {
            OR: [
              { employee_id: { in: scopedIds } },
              { recipient_id: { in: scopedIds } },
            ],
          },
        ],
      };

  const [inventoryRows, issuanceRows, requestRows, deliveryRows, assetRows, assetUnitRows, repairGroups] =
    await Promise.all([
      prisma.inventoryItem
        .findMany({
          select: {
            id: true,
            item_name: true,
            unit: true,
            quantity: true,
            unit_cost: true,
            category: true,
            account_code: true,
            delivery_kind: true,
          },
        })
        .catch(() => []),
      prisma.issuanceRecord
        .findMany({
          where: ownerFilter
            ? {
                AND: [
                  ownerFilter,
                  {
                    OR: [
                      { doc_date: { gte: start } },
                      { doc_date: null, created_at: { gte: start } },
                    ],
                  },
                ],
              }
            : {
                OR: [
                  { doc_date: { gte: start } },
                  { doc_date: null, created_at: { gte: start } },
                ],
              },
          orderBy: { created_at: "desc" },
          take: MAX_ISSUANCES,
          select: {
            id: true,
            doc_type: true,
            doc_no: true,
            doc_date: true,
            created_at: true,
            quantity: true,
            unit_cost: true,
            issuance_data: true,
            asset_id: true,
            inventory_id: true,
            request_id: true,
          },
        })
        .catch(() => [] as IssuanceRow[]),
      prisma.request
        .findMany({
          where: requestWhere,
          orderBy: { date_requested: "desc" },
          take: 5_000,
          select: {
            id: true,
            status: true,
            date_requested: true,
            items: {
              select: {
                id: true,
                description: true,
                quantity: true,
                unit_cost: true,
              },
            },
          },
        })
        .catch(() => []),
      prisma.delivery
        .findMany({
          where: {
            ...receivedFilter,
            OR: [
              { date_delivered: { gte: start } },
              { date_delivered: null, created_at: { gte: start } },
            ],
          },
          orderBy: { created_at: "desc" },
          take: MAX_DELIVERIES,
          select: {
            id: true,
            supplier: true,
            date_delivered: true,
            created_at: true,
            asset_type: true,
            delivery_kind: true,
            account_title: true,
            items: {
              select: {
                id: true,
                item_name: true,
                unit: true,
                quantity: true,
                unit_cost: true,
              },
            },
          },
        })
        .catch(() => []),
      prisma.asset
        .findMany({
          select: {
            id: true,
            article: true,
            account_name: true,
            account_title: true,
            description: true,
            unit: true,
            unit_cost: true,
            category: true,
            condition: true,
            status: true,
            date_acquired: true,
            assigned_to: true,
            created_at: true,
            quantity: true,
          },
          take: MAX_ASSETS,
        })
        .catch(() => []),
      prisma.assetUnit
        .findMany({
          where: {
            assigned_to: { not: null },
            assigned_at: { gte: start },
          },
          orderBy: { assigned_at: "desc" },
          take: MAX_ASSETS,
          select: {
            id: true,
            item_code: true,
            asset_id: true,
            inventory_id: true,
            assigned_to: true,
            assigned_at: true,
            issuance_id: true,
            asset: {
              select: {
                id: true,
                article: true,
                account_name: true,
                account_title: true,
                description: true,
                unit: true,
                unit_cost: true,
              },
            },
            inventory: {
              select: {
                id: true,
                item_name: true,
                unit: true,
                unit_cost: true,
              },
            },
          },
        })
        .catch(() => []),
      prisma.repair
        .groupBy({
          by: ["asset_id"],
          _count: { _all: true },
          _sum: { cost: true },
        })
        .catch(() => []),
    ]);

  const repairByAsset = new Map<
    string,
    { count: number; costCents: number }
  >();
  for (const group of repairGroups as Array<{
    asset_id: string;
    _count: { _all: number };
    _sum: { cost: unknown };
  }>) {
    repairByAsset.set(group.asset_id, {
      count: group._count._all,
      costCents: cents(group._sum.cost) ?? 0,
    });
  }

  const deliveryByKey = new Map<
    string,
    { assetType: string | null; category: string | null }
  >();
  const deliveryLines: PlanDeliveryLine[] = [];
  for (const delivery of deliveryRows as Array<{
    id: string;
    supplier: string | null;
    date_delivered: Date | null;
    created_at: Date | null;
    asset_type: string | null;
    delivery_kind: string | null;
    account_title: string | null;
    items: Array<{
      id: string;
      item_name: string;
      unit: string | null;
      quantity: number;
      unit_cost: unknown;
    }>;
  }>) {
    const date = toIso(delivery.date_delivered ?? delivery.created_at);
    const category = delivery.asset_type ?? delivery.account_title ?? null;
    for (const item of delivery.items) {
      deliveryLines.push({
        id: `${delivery.id}:${item.id}`,
        itemName: item.item_name,
        unit: item.unit,
        quantity: item.quantity,
        unitCostCents: cents(item.unit_cost),
        date,
        supplier: delivery.supplier,
        assetType: delivery.asset_type,
        deliveryKind: delivery.delivery_kind,
        category,
      });
      const key = planKey(item.item_name, item.unit);
      if (!deliveryByKey.has(key)) {
        deliveryByKey.set(key, {
          assetType: delivery.asset_type,
          category,
        });
      }
    }
  }

  const inventory: PlanInventoryRow[] = (
    inventoryRows as Array<{
      id: string;
      item_name: string;
      unit: string | null;
      quantity: number;
      unit_cost: unknown;
      category: string | null;
      account_code: string | null;
      delivery_kind: string | null;
    }>
  ).map((row) => {
    const key = planKey(row.item_name, row.unit);
    const fromDelivery = deliveryByKey.get(key);
    return {
      id: row.id,
      itemName: row.item_name,
      unit: row.unit,
      quantity: row.quantity,
      unitCostCents: cents(row.unit_cost),
      category: row.category ?? fromDelivery?.category ?? null,
      accountCode: row.account_code,
      deliveryKind: row.delivery_kind,
      assetType: fromDelivery?.assetType ?? null,
    };
  });

  // Inventory and asset rows that carry asset metadata. A usage line linked to
  // one of these rows must keep its asset class; otherwise every assigned or
  // issued asset looks like a consumable and disappears from "Asset items only".
  const inventoryClassById = new Map<string, PlanAssetClass>();
  for (const row of inventory) {
    const hinted = classifyAssetClass(row.assetType, row.deliveryKind, row.category);
    if (hinted !== "supply") inventoryClassById.set(row.id, hinted);
  }

  const assetClassById = new Map<string, PlanAssetClass>();
  for (const asset of assetRows as Array<{
    id: string;
    category: string | null;
    account_title: string | null;
    account_name: string | null;
  }>) {
    assetClassById.set(asset.id, registryAssetClass(asset));
  }

  const issuance: PlanIssuanceLine[] = (
    issuanceRows as IssuanceRow[]
  ).flatMap((row) => {
    const hint = row.asset_id
      ? assetClassById.get(row.asset_id)
      : row.inventory_id
        ? inventoryClassById.get(row.inventory_id)
        : undefined;
    const lines = issuanceLines(row);
    return hint ? lines.map((line) => ({ ...line, assetClass: hint })) : lines;
  });

  // Requests carry no unit column. Reuse the unit the same description uses in
  // inventory/issuance so the backlog joins the right item key.
  const unitByDescription = new Map<string, string | null>();
  for (const row of inventory) {
    unitByDescription.set(planKey(row.itemName, null), row.unit);
  }
  for (const line of issuance) {
    unitByDescription.set(planKey(line.description, null), line.unit);
  }

  const requestLines: PlanRequestLine[] = [];
  for (const request of requestRows as Array<{
    id: string;
    status: string | null;
    date_requested: Date | null;
    items: Array<{
      id: string;
      description: string;
      quantity: number;
      unit_cost: unknown;
    }>;
  }>) {
    for (const item of request.items) {
      const description = String(item.description ?? "").trim();
      if (!description) continue;
      const unit = unitByDescription.get(planKey(description, null)) ?? null;
      requestLines.push({
        id: request.id,
        description,
        unit,
        quantity: item.quantity,
        status: request.status,
        date: toIso(request.date_requested),
      });
    }
  }

  const assets: PlanAssetRow[] = (
    assetRows as Array<{
      id: string;
      article: string | null;
      account_name: string | null;
      account_title: string | null;
      description: string | null;
      unit: string | null;
      unit_cost: unknown;
      category: string | null;
      condition: string | null;
      status: string | null;
      date_acquired: Date | null;
      assigned_to: string | null;
      created_at: Date | null;
      quantity: number | null;
    }>
  )
    .map((asset): PlanAssetRow | null => {
      const description =
        asset.article ??
        asset.account_name ??
        asset.description ??
        asset.account_title ??
        "";
      if (!description) return null;
      const repair = repairByAsset.get(asset.id);
      return {
        id: asset.id,
        description,
        unit: asset.unit,
        unitCostCents: cents(asset.unit_cost),
        category: asset.category,
        condition: asset.condition,
        status: asset.status,
        dateAcquired: toIso(asset.date_acquired),
        repairCount: repair?.count ?? 0,
        repairCostCents: repair?.costCents ?? 0,
        assetClass: assetClassById.get(asset.id) ?? registryAssetClass(asset),
      };
    })
    .filter((row): row is PlanAssetRow => row !== null);

  // Assignments are consumption too. The issuance flow writes an
  // IssuanceRecord, but older/demo assignments only stamp `assigned_to` (and
  // sometimes an AssetUnit). Without this fallback those items look like they
  // were never issued, so the trend reads 0 and the PPMP stays almost empty.
  const assignedAssetIds = new Set<string>();
  for (const row of issuanceRows as IssuanceRow[]) {
    if (row.asset_id) assignedAssetIds.add(row.asset_id);
  }

  type AssetUnitRow = {
    id: string;
    item_code: string;
    asset_id: string | null;
    inventory_id: string | null;
    assigned_to: string | null;
    assigned_at: Date | null;
    issuance_id: string | null;
    asset: {
      article: string | null;
      account_name: string | null;
      account_title: string | null;
      description: string | null;
      unit: string | null;
      unit_cost: unknown;
    } | null;
    inventory: {
      item_name: string;
      unit: string | null;
      unit_cost: unknown;
    } | null;
  };

  const assignmentLines: PlanIssuanceLine[] = [];
  for (const unit of assetUnitRows as AssetUnitRow[]) {
    if (unit.issuance_id) continue;
    // The asset registry has no office column, so scope an assignment through
    // the employee it was assigned to. Otherwise every office's assets would
    // feed this office's plan.
    if (!allRecords && unit.assigned_to && !scopedIds.includes(unit.assigned_to)) {
      continue;
    }
    const target = unit.asset ?? unit.inventory;
    if (!target) continue;
    const description = (
      ("article" in target ? target.article : null) ??
      ("account_name" in target ? target.account_name : null) ??
      ("description" in target ? target.description : null) ??
      ("account_title" in target ? target.account_title : null) ??
      ("item_name" in target ? target.item_name : null) ??
      ""
    ).trim();
    if (!description) continue;
    assignmentLines.push({
      id: `unit:${unit.id}`,
      requestId: null,
      description,
      unit: target.unit ?? null,
      quantity: 1,
      unitCostCents: cents(target.unit_cost),
      date: toIso(unit.assigned_at),
      docLabel: `Assigned ${unit.item_code}`,
      unlinked: false,
      assetClass: unit.asset_id
        ? assetClassById.get(unit.asset_id) ?? "ppe"
        : unit.inventory_id
          ? inventoryClassById.get(unit.inventory_id) ?? "ppe"
          : "ppe",
    });
    if (unit.asset_id) assignedAssetIds.add(unit.asset_id);
  }

  const inWindowYear = (iso: string | null): boolean =>
    iso !== null && years.includes(new Date(iso).getUTCFullYear());

  for (const asset of assetRows as Array<{
    id: string;
    article: string | null;
    account_name: string | null;
    account_title: string | null;
    description: string | null;
    unit: string | null;
    unit_cost: unknown;
    date_acquired: Date | null;
    assigned_to: string | null;
    created_at: Date | null;
    quantity: number | null;
  }>) {
    if (!asset.assigned_to || assignedAssetIds.has(asset.id)) continue;
    if (!allRecords && !scopedIds.includes(asset.assigned_to)) continue;
    const description = (
      asset.article ??
      asset.account_name ??
      asset.description ??
      asset.account_title ??
      ""
    ).trim();
    if (!description) continue;
    const acquired = toIso(asset.date_acquired);
    const created = toIso(asset.created_at);
    const dated = inWindowYear(acquired) ? acquired : inWindowYear(created) ? created : null;
    assignmentLines.push({
      id: `asset:${asset.id}`,
      requestId: null,
      description,
      unit: asset.unit,
      quantity: Math.max(1, asset.quantity ?? 1),
      unitCostCents: cents(asset.unit_cost),
      // Currently assigned assets with no in-window acquisition date still
      // count as this year's demand, but the placeholder date must not be read
      // as a Q4 purchase (that would put every line in Q4).
      date: dated ?? new Date().toISOString(),
      docLabel: "Assigned asset",
      unlinked: false,
      approxDate: dated === null,
      assetClass: assetClassById.get(asset.id) ?? "ppe",
    });
    assignedAssetIds.add(asset.id);
  }

  issuance.push(...assignmentLines);

  const signals: PlanSignals = {
    issuanceLines: issuance,
    requestLines,
    inventory,
    deliveryLines,
    assets,
  };

  const built = buildSystemPlan(signals, options);

  const wantCategory = (options.category ?? "").trim().toLowerCase();
  const items = built.items.filter((item) => {
    if (options.assetClass === "stock" && item.assetClass !== "supply") {
      return false;
    }
    if (options.assetClass === "asset" && item.assetClass === "supply") {
      return false;
    }
    if (
      options.assetClass !== "all" &&
      options.assetClass !== "stock" &&
      options.assetClass !== "asset" &&
      item.assetClass !== options.assetClass
    ) {
      return false;
    }
    if (!wantCategory) return true;
    const haystack = `${item.category ?? ""} ${item.description}`.toLowerCase();
    return haystack.includes(wantCategory);
  });

  const riskInput = new Map<
    string,
    { category: string; suppliers: Set<string>; prices: number[]; purchases: number }
  >();
  for (const line of deliveryLines) {
    const category = (line.category ?? "").trim();
    if (!category) continue;
    const key = category.toLowerCase();
    const entry = riskInput.get(key) ?? {
      category,
      suppliers: new Set<string>(),
      prices: [],
      purchases: 0,
    };
    if (line.supplier) entry.suppliers.add(line.supplier);
    if (line.unitCostCents !== null && line.unitCostCents > 0) {
      entry.prices.push(line.unitCostCents);
    }
    entry.purchases += 1;
    riskInput.set(key, entry);
  }
  const { riskByCategory, driversByCategory } = deriveCategoryRisk(
    [...riskInput.values()]
  );

  const analysis = analyzePlanProcurement(items, options, officeLabel, {
    riskByCategory,
    driversByCategory,
  });

  // Attach the Pareto and Kraljic results to every line so the plan itself uses
  // them: ABC orders the template, and the Kraljic quadrant chooses the
  // recommended procurement mode. The evidence stays in the analysis sheets,
  // not in the template's Remarks column.
  const abcByName = new Map(
    analysis.paretoItems.map((entry) => [entry.name, entry.class])
  );
  const kraljicByCategory = new Map(
    analysis.kraljic.map((entry) => [entry.category.trim().toLowerCase(), entry])
  );
  for (const item of items) {
    item.abcClass = abcByName.get(item.description) ?? "C";
    const kraljic = kraljicByCategory.get(
      planCategory(item).trim().toLowerCase()
    );
    item.kraljicQuadrant = kraljic?.quadrant ?? "Routine";
    item.supplyRisk = kraljic?.supplyRisk ?? 3;
    item.kraljicDrivers = kraljic?.drivers ?? [];
    item.recommendedMode = recommendedModeFor(item.totalCents, item.kraljicQuadrant);
  }
  const abcRank: Record<"A" | "B" | "C", number> = { A: 0, B: 1, C: 2 };
  items.sort(
    (a, b) =>
      abcRank[a.abcClass ?? "C"] - abcRank[b.abcClass ?? "C"] ||
      (b.totalCents ?? 0) - (a.totalCents ?? 0) ||
      a.description.localeCompare(b.description)
  );

  const byClass: Record<SystemPlanItem["assetClass"], PlanClassTotals> = {
    supply: { items: 0, budgetCents: 0 },
    semi_expendable: { items: 0, budgetCents: 0 },
    ppe: { items: 0, budgetCents: 0 },
  };
  let budgetCents = 0;
  for (const item of items) {
    const bucket = byClass[item.assetClass];
    bucket.items += 1;
    bucket.budgetCents += item.totalCents ?? 0;
    budgetCents += item.totalCents ?? 0;
  }

  const limitations = [...built.limitations, ...analysis.limitations].slice(0, 10);
  if (selfFallback) {
    limitations.unshift(
      "Your profile has no office/department set, so demand is limited to records tied to your own account. Ask an administrator to set your office to plan office-wide."
    );
  }
  if (!scope.isSuperAdmin || options.office) {
    limitations.push(
      "Asset replacement counts use the shared asset registry, which has no office column, so they can include assets held by other offices."
    );
  }

  return {
    generatedAt: new Date().toISOString(),
    options,
    officeLabel,
    availableOffices: await loadAvailableOffices(scope),
    years: built.years,
    items,
    totals: {
      items: items.length,
      withHistory: items.filter((i) => i.confidence !== "none").length,
      withoutHistory: items.filter((i) => i.confidence === "none").length,
      budgetCents,
      byClass,
    },
    dataQuality: built.dataQuality,
    limitations,
    analysis,
  };
}

/**
 * Read the system-data PPMP plan for the signed-in user's scope.
 *
 * Personnel are scoped to their office/department (falling back to their own
 * records when no office is set); Super Admin sees every office and may switch.
 */
export async function getSystemPpmpPlan(
  rawOptions: Partial<SystemPlanOptions> = {}
): Promise<SystemPlanResult> {
  const options = normalizePlanOptions(rawOptions);
  const scope = await getPersonnelScope();

  const emptyOptions = options;
  if (scope.isEmpty || !scope.userId) {
    return {
      generatedAt: new Date().toISOString(),
      options: emptyOptions,
      officeLabel: options.office ?? "All offices",
      availableOffices: [],
      years: recentFiscalYears(options.historyYears),
      items: [],
      totals: {
        items: 0,
        withHistory: 0,
        withoutHistory: 0,
        budgetCents: 0,
        byClass: {
          supply: { items: 0, budgetCents: 0 },
          semi_expendable: { items: 0, budgetCents: 0 },
          ppe: { items: 0, budgetCents: 0 },
        },
      },
      dataQuality: {
        issuanceLines: 0,
        matchedLines: 0,
        unmatchedLines: 0,
        unlinkedLines: 0,
        requestsConsidered: 0,
        inventoryRows: 0,
        deliveryRows: 0,
        assetRows: 0,
      },
      limitations: ["Sign in as active personnel or Super Admin to build a plan."],
      analysis: {
        totalSpendCents: 0,
        paretoItems: [],
        paretoCategories: [],
        kraljic: [],
        concentrationNote: "No data.",
        limitations: [],
      },
    };
  }

  const profile = await getCachedProfileRow(scope.userId);
  const scopeOffice = scope.isSuperAdmin ? options.office : profile.office;
  const allRecords = scope.isSuperAdmin && !options.office;
  const selfFallback = !scope.isSuperAdmin && !(profile.office ?? "").trim();
  const officeLabel = scope.isSuperAdmin
    ? options.office ?? "All offices"
    : (profile.office ?? "").trim() || "My records";
  const memberIds = scopeOffice ? await officeMemberIds(scopeOffice) : null;

  return withScopedCache(
    "ppmp:system-plan",
    CACHE_TTL,
    () => loadPlan(scope, options, officeLabel, memberIds, selfFallback, allRecords),
    {
      v: 6,
      o: officeLabel,
      y: options.targetYear,
      h: options.historyYears,
      c: options.category ?? "",
      k: options.assetClass,
      g: options.growthPct,
      p: options.pricePct,
      t: options.deriveFromTrend ? 1 : 0,
    }
  );
}
