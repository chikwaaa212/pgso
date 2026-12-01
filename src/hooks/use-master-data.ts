"use client";

import { useEffect, useState } from "react";
import { getClientCache, setClientCache } from "@/lib/client-cache";
import { defaultsFor } from "@/lib/query-keys";

export interface MasterCatalogOption {
  account_code: string;
  account_title: string;
  asset_type: string;
}

export interface MasterUnitOption {
  name: string;
  abbreviation: string | null;
}

interface MasterDataState {
  catalog: MasterCatalogOption[];
  units: string[];
  /** Active "Stock titles" from Master Data — the title pick-list for stock lots. */
  stockTitles: string[];
  loaded: boolean;
}

/**
 * Active Master Data for strict-mode dropdowns. Falls back to empty lists
 * (callers keep legacy inputs) when the fetch fails or nothing is seeded.
 *
 * Static lookup: cached 30min stale / 60min max (shared `query-keys`
 * `static` preset), persisted across reloads (non-sensitive), deduped
 * in-flight, conditional revalidation via ETag (304 → keep cached).
 */
const MASTER_DATA_KEY = "pgso:master-data:active:v2";
const MASTER_ETAG_KEY = "pgso:master-data:etag";
let masterInflight: Promise<MasterDataState> | null = null;

/**
 * Units must always be plain strings. The API sends `{ name, abbreviation }`
 * objects, while older/foreign cached payloads may hold bare names — coerce
 * both shapes so the unit pick-list never comes up empty.
 */
function normalizeUnits(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const name = (entry as { name?: unknown }).name;
        if (typeof name === 'string') return name;
      }
      return "";
    })
    .map((name) => name.trim())
    .filter(Boolean);
}

/**
 * Stock titles must always be plain strings. Older API responses (and
 * persisted cache entries written from them) stored `{ name }` objects, so
 * coerce both shapes and drop anything empty.
 */
function normalizeStockTitles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") return entry;
      if (entry && typeof entry === "object") {
        const name = (entry as { name?: unknown }).name;
        if (typeof name === "string") return name;
      }
      return "";
    })
    .map((name) => name.trim())
    .filter(Boolean);
}

function readEtag(): string | null {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return null;
    return window.sessionStorage.getItem(MASTER_ETAG_KEY);
  } catch {
    return null;
  }
}

function writeEtag(etag: string | null): void {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return;
    if (etag) window.sessionStorage.setItem(MASTER_ETAG_KEY, etag);
  } catch {
    // ignore
  }
}

export function useMasterData(): MasterDataState {
  const [state, setState] = useState<MasterDataState>({
    catalog: [],
    units: [],
    stockTitles: [],
    loaded: false,
  });

  useEffect(() => {
    let cancelled = false;
    const { staleTime, maxAge } = defaultsFor("static");
    const load = (): Promise<MasterDataState> => {
      if (masterInflight) return masterInflight;
      masterInflight = (async (): Promise<MasterDataState> => {
        const headers: Record<string, string> = {};
        const etag = readEtag();
        if (etag) headers["If-None-Match"] = etag;
        const res = await fetch("/api/master-data", { headers });
        if (res.status === 304) {
          const cached = getClientCache<MasterDataState>(MASTER_DATA_KEY);
          if (cached) {
            return {
              ...cached.data,
              units: normalizeUnits(cached.data.units),
              stockTitles: normalizeStockTitles(cached.data.stockTitles),
              loaded: true,
            };
          }
          // ETag matched but no local copy (cleared storage) — refetch plain.
          const retry = await fetch("/api/master-data", { cache: "no-store" });
          if (retry.status === 401 || retry.status === 403) {
            // Not signed in (or no access) — expected on public/auth pages.
            // Fail silent with empty lists; never throw or log.
            const stale = getClientCache<MasterDataState>(MASTER_DATA_KEY);
            if (stale) {
              return {
                ...stale.data,
                units: normalizeUnits(stale.data.units),
                stockTitles: normalizeStockTitles(stale.data.stockTitles),
                loaded: true,
              };
            }
            return { catalog: [], units: [], stockTitles: [], loaded: true };
          }
          if (!retry.ok) throw new Error(`HTTP ${retry.status}`);
          const json = (await retry.json()) as {
            catalog?: MasterCatalogOption[];
            units?: MasterUnitOption[];
            stockTitles?: unknown;
          };
          const next: MasterDataState = {
            catalog: Array.isArray(json.catalog) ? json.catalog : [],
            units: normalizeUnits(json.units),
            stockTitles: normalizeStockTitles(json.stockTitles),
            loaded: true,
          };
          writeEtag(retry.headers.get("etag"));
          setClientCache(MASTER_DATA_KEY, next);
          return next;
        }
        if (res.status === 401 || res.status === 403) {
          // Not signed in (or no access) — expected on public/auth pages and
          // during session bootstrap. Fail silent: reuse any persisted copy,
          // else empty lists. Never cache the empty result and never throw.
          const stale = getClientCache<MasterDataState>(MASTER_DATA_KEY);
          if (stale) {
            return {
              ...stale.data,
              stockTitles: normalizeStockTitles(stale.data.stockTitles),
              loaded: true,
            };
          }
          return { catalog: [], units: [], stockTitles: [], loaded: true };
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          catalog?: MasterCatalogOption[];
          units?: MasterUnitOption[];
          stockTitles?: unknown;
        };
        const next: MasterDataState = {
          catalog: Array.isArray(json.catalog) ? json.catalog : [],
          units: normalizeUnits(json.units),
          stockTitles: normalizeStockTitles(json.stockTitles),
          loaded: true,
        };
        writeEtag(res.headers.get("etag"));
        setClientCache(MASTER_DATA_KEY, next);
        return next;
      })();
      const cleanup = () => {
        if (masterInflight === loadPromise) masterInflight = null;
      };
      const loadPromise: Promise<MasterDataState> = masterInflight;
      void loadPromise.then(cleanup, cleanup);
      return loadPromise;
    };
    void (async () => {
      // Instant paint from persisted static cache (same-tab reload safe:
      // master data holds no per-user rows). Stale-but-usable entries still
      // revalidate silently below.
      try {
        const cached = getClientCache<MasterDataState>(MASTER_DATA_KEY);
        // Payloads written before Stock titles or units existed are treated as
        // stale so the pick-lists revalidate instead of staying empty.
        const hasStockTitles = Array.isArray(cached?.data.stockTitles);
        const hasUnits = Array.isArray(cached?.data.units);
        if (cached && Date.now() - cached.fetchedAt < maxAge) {
          if (!cancelled) {
            setState({
              ...cached.data,
              units: normalizeUnits(cached.data.units),
              stockTitles: normalizeStockTitles(cached.data.stockTitles),
              loaded: true,
            });
          }
          if (
            Date.now() - cached.fetchedAt <= staleTime &&
            hasStockTitles &&
            hasUnits
          ) {
            return;
          }
        }
      } catch {
        /* ignore */
      }
      try {
        const next = await load();
        if (!cancelled) setState(next);
      } catch (e) {
        if (!cancelled) {
          // Auth failures are routine (signed-out / bootstrapping session) —
          // stay silent. Only surface unexpected failures.
          if (
            e instanceof Error &&
            /HTTP\s?(401|403)/.test(e.message)
          ) {
            setState((s) => ({ ...s, loaded: true }));
          } else {
            console.error("[useMasterData]", e);
            setState((s) => ({ ...s, loaded: true }));
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
