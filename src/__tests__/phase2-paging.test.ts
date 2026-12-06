import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  clampPage,
  pageResponse,
  parsePage,
  totalPagesFor,
} from "../lib/paged";
import { PAGE_SIZE } from "../lib/constants";
import { invalidationFor } from "../lib/cache-invalidation";

const src = (p: string) =>
  readFileSync(new URL(p, import.meta.url), "utf8");

function fnBody(file: string, name: string): string {
  const start = file.indexOf(`export async function ${name}`);
  assert.ok(start >= 0, `${name} present`);
  const next = file.indexOf("export async function", start + 10);
  const chunk = file.slice(start, next < 0 ? undefined : next);
  // Also swallow following non-export helpers? No — Page fns are
  // self-contained; the next export boundary is exact.
  return chunk;
}

describe("paged envelope edges (PAGE_SIZE = 10)", () => {
  it("PAGE_SIZE is 10", () => {
    assert.strictEqual(PAGE_SIZE, 10);
  });
  it("0 rows: 1 empty page, page clamps to 1", () => {
    assert.strictEqual(totalPagesFor(0), 1);
    assert.strictEqual(clampPage(1, 0), 1);
    assert.strictEqual(clampPage(999, 0), 1);
    const e = pageResponse([], 0, 1);
    assert.deepStrictEqual([e.rows, e.data, e.total, e.page, e.totalPages], [[], [], 0, 1, 1]);
  });
  it("exactly 10 rows: single page", () => {
    const rows = Array.from({ length: 10 }, (_, i) => i);
    assert.strictEqual(totalPagesFor(10), 1);
    const e = pageResponse(rows, 10, 1);
    assert.strictEqual(e.rows.length, 10);
    assert.strictEqual(e.totalPages, 1);
  });
  it("11 rows: last page holds exactly 1 row", () => {
    assert.strictEqual(totalPagesFor(11), 2);
    const full = Array.from({ length: 11 }, (_, i) => i);
    const p2 = pageResponse(full.slice(10), 11, 2);
    assert.deepStrictEqual(p2.rows, [10]);
    assert.strictEqual(p2.page, 2);
    assert.strictEqual(p2.totalPages, 2);
  });
  it("out-of-range page clamps (never empty-blind)", () => {
    assert.strictEqual(clampPage(999, 30), 3);
    assert.strictEqual(clampPage(0, 30), 1);
    assert.strictEqual(clampPage(-4, 30), 1);
    assert.strictEqual(pageResponse([], 30, 999).page, 3);
    assert.strictEqual(pageResponse([], 30, 0).page, 1);
  });
  it("parsePage pins into 1..1000", () => {
    assert.strictEqual(parsePage(0), 1);
    assert.strictEqual(parsePage(9999), 1000);
    assert.strictEqual(parsePage("5"), 5);
  });
});

describe("super-admin Page readers: windowed, counted, keyed per filter set", () => {
  const browse = src("../app/super-admin/browse/actions.ts");
  for (const [fn, ns] of [
    ["browseDeliveriesPage", "super-admin:deliveries-page"],
    ["browseInspectionsPage", "super-admin:inspections-page"],
    ["browseIssuancesPage", "super-admin:issuances-page"],
    ["browseRequestsPage", "super-admin:requests-page"],
  ] as const) {
    it(`${fn}: scoped window cache keyed by page+filters (30s)`, () => {
      const body = fnBody(browse, fn);
      assert.match(body, new RegExp(`withScopedCache\\('${ns}', 30`));
      assert.match(body, /\}, \{ page, pageSize, q, docType \}\)|}, \{ page, pageSize, q \}\)/);
    });
    it(`${fn}: fixed PAGE_SIZE window + exact total envelope`, () => {
      const body = fnBody(browse, fn);
      assert.match(body, /const pageSize = PAGE_SIZE/);
      assert.match(body, /pageResponse\(rows, r\.total, page, pageSize\)/);
      // No bulk ROW takes: the only take above the window is the bounded
      // audit-log enrichment scan (indexed, mapped onto the 10-row window).
      for (const m of body.matchAll(/take:\s*(\d+)/g)) {
        const n = Number(m[1]);
        const line = body.slice(Math.max(0, (m.index ?? 0) - 200), (m.index ?? 0) + 20);
        assert.ok(
          n <= PAGE_SIZE || /auditLog/.test(line),
          `bulk take ${n} must only be the audit enrichment`
        );
      }
    });
    it(`${fn}: fail-closed before the cache read`, () => {
      const body = fnBody(browse, fn);
      assert.ok(
        body.indexOf("allowed()") < body.indexOf("withScopedCache"),
        "auth gate must precede the cache read"
      );
    });
  }
  it("browseRequestsPage carries the pending-replenishment count", () => {
    const body = fnBody(browse, "browseRequestsPage");
    assert.match(body, /pendingReplenishment/);
    assert.match(body, /request_type: 'stock_replenishment', status: 'pending'/);
  });
});

describe("users + logs Page readers", () => {
  it("getUsersPage: window + per-filter total, roster filter in DB", () => {
    const body = fnBody(src("../app/super-admin/users/actions.ts"), "getUsersPage");
    assert.match(body, /withScopedCache\('super-admin:users-page', 30/);
    assert.match(body, /\}, \{ page, pageSize, q, role, status \}\)/);
    assert.match(body, /NOT: \[\{ status: 'pending' \}\]/);
    assert.match(body, /skip: \(page - 1\) \* pageSize/);
    assert.match(body, /pageResponse\(mapped, total, page, pageSize\)/);
    assert.ok(!/take:\s*300/.test(body), "no 300-row snapshot");
  });
  it("getLogsPage: window + per-filter total + module options", () => {
    const file = src("../app/super-admin/logs/actions.ts");
    const body = fnBody(file, "getLogsPage");
    assert.match(body, /withScopedCache\('super-admin:logs-page', 30/);
    assert.match(body, /LIMIT \$\{pageSize\} OFFSET \$\{offset\}/);
    assert.match(body, /SELECT COUNT\(\*\)::bigint AS count/);
    assert.match(file, /export async function getAdminLogModules/);
  });
  it("inventory stats carry the no-threshold count (additive)", () => {
    const body = src("../app/personnel/stocks/actions.ts");
    assert.match(body, /none: number/);
    assert.match(body, /reorder_threshold IS NULL/);
  });
});

describe("converted pages fetch windows, not snapshots", () => {
  for (const [file, fetcher] of [
    ["../app/super-admin/users/page.tsx", "getUsersPage"],
    ["../app/super-admin/issues/page.tsx", "getPublicIssuesPage"],
  ] as const) {
    it(`${file}: server window + server total + pager`, () => {
      const body = src(file);
      assert.ok(body.includes(fetcher), `must fetch via ${fetcher}`);
      assert.match(body, /paged\?\.total \?\? 0/);
      assert.match(body, /TablePager/);
      assert.ok(!/take:\s*(300|500)/.test(body), "no bulk take on the page");
    });
  }
  it("super-admin stocks: one bounded window, then local search/filter/page", () => {
    const body = src("../app/super-admin/stocks/page.tsx");
    assert.ok(body.includes("getInventoryPage"), "must fetch via getInventoryPage");
    assert.match(body, /pageSize: FETCH_LIMIT/);
    assert.match(body, /const filtered = useMemo/);
    assert.match(body, /filtered\.slice/);
    assert.match(body, /TablePager/);
    // Search must not be a server filter any more — typing filters in memory.
    assert.match(body, /getInventoryPage\(\{ page: 1, pageSize: FETCH_LIMIT \}\)/);
  });
  it("super-admin logs table: server window + server total + pager", () => {
    const body = src("../app/super-admin/logs/logs-table.tsx");
    assert.ok(body.includes("getLogsPage"), "must fetch via getLogsPage");
    assert.match(body, /const total = data\?\.total \?\? 0/);
    assert.match(body, /TablePager/);
    assert.ok(!/take:\s*(300|500)/.test(body), "no bulk take on the page");
  });
  it("super-admin deliveries/inspections/requests/repairs reuse the personnel pages", () => {
    assert.match(
      src("../app/super-admin/deliveries/page.tsx"),
      /personnel\/deliveries\/page/
    );
    assert.match(
      src("../app/super-admin/inspections/page.tsx"),
      /personnel\/inspections\/page/
    );
    assert.match(
      src("../app/super-admin/requests/page.tsx"),
      /personnel\/requests\/page/
    );
    assert.match(
      src("../app/super-admin/repairs/page.tsx"),
      /personnel\/repairs\/page/
    );
  });
  it("super-admin deliveries can be logged and inspected; other records stay read-only", () => {
    // Logging is allowed for both personnel and super admins.
    assert.match(
      src("../app/personnel/deliveries/actions.ts"),
      /scope\.isPersonnel[\s\S]{0,120}permission to log deliveries/
    );
    // Inspections are own-data for everyone — admins can process the
    // deliveries they logged, and nobody can inspect another user's record.
    assert.match(
      src("../app/personnel/deliveries/actions.ts"),
      /exists\.received_by !== user\.id/
    );
    // Editing a logged delivery and attaching an IAR stay admin-restricted,
    // but admins may generate the IAR for records they logged and inspected —
    // the ownership check inside saveAir guards it.
    assert.match(
      src("../app/personnel/deliveries/actions.ts"),
      /scope\.isSuperAdmin[\s\S]{0,120}read-only access to deliveries/
    );
    assert.match(
      src("../app/personnel/inspections/actions.ts"),
      /delivery\.received_by === user\.id[\s\S]{0,200}manage your own deliveries/
    );
    assert.doesNotMatch(
      src("../app/personnel/inspections/actions.ts"),
      /inspectionScope\.isSuperAdmin[\s\S]{0,120}read-only access to inspections/
    );
    assert.match(
      src("../app/personnel/inspections/actions.ts"),
      /attachScope\.isSuperAdmin[\s\S]{0,120}read-only access to inspections/
    );
    // The shared deliveries list offers Log delivery in both portals.
    assert.match(
      src("../app/personnel/deliveries/delivery-table.tsx"),
      /LogDeliveryModal/
    );
    // Row actions are gated per record: admins only act on deliveries they
    // logged, everyone else's rows stay behind the view dialog.
    assert.match(
      src("../app/personnel/inspections/page.tsx"),
      /canManage && isEditable/
    );
    // The Action column no longer carries a separate "View Details" trigger;
    // clicking a row opens the inspection history dialog instead.
    assert.match(
      src("../app/personnel/inspections/page.tsx"),
      /InspectionHistoryDialog/
    );
    assert.doesNotMatch(
      src("../app/personnel/inspections/page.tsx"),
      /ViewInspectionDialog/
    );
    // The admin detail route shows the form for its own deliveries and the
    // read-only receipt for everyone else's.
    const detail = src("../app/super-admin/inspections/[id]/page.tsx");
    assert.match(detail, /inspections\/\[id\]\/receipt\/page/);
    assert.match(detail, /delivery\.received_by === userId/);
    assert.match(detail, /InspectionForm/);
  });
  it("inventory/issues reuse the shared (global-scope) readers", () => {
    assert.match(src("../app/super-admin/stocks/page.tsx"), /pageSize: FETCH_LIMIT/);
    assert.match(src("../app/super-admin/issues/page.tsx"), /FIXED_PAGE_SIZE/);
  });
});

describe("window invalidation: totals bust with their resource", () => {
  const cacheSrc = src("../lib/personnel-cache.ts");
  it("personnel write scopes cover the new admin page namespaces", () => {
    for (const ns of [
      "super-admin:deliveries-page",
      "super-admin:inspections-page",
      "super-admin:issuances-page",
      "super-admin:requests-page",
      "super-admin:users-page",
    ]) {
      assert.ok(cacheSrc.includes(`'${ns}'`), `${ns} must be busted by its resource writes`);
    }
  });
  it("invalidation map documents the new namespaces", () => {
    assert.ok(invalidationFor("delivery")?.server.includes("super-admin:deliveries-page"));
    assert.ok(invalidationFor("inspection")?.server.includes("super-admin:inspections-page"));
    assert.ok(invalidationFor("issuance")?.server.includes("super-admin:issuances-page"));
    assert.ok(invalidationFor("request")?.server.includes("super-admin:requests-page"));
    assert.ok(invalidationFor("user")?.server.includes("super-admin:users-page"));
    assert.ok(invalidationFor("logs")?.server.includes("super-admin:logs-page"));
  });
});
