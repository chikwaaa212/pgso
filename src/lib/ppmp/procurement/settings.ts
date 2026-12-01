import "server-only";

import prisma from "@/lib/prisma";
import type { ModeRules, ProcurementSettings } from "./types";

/**
 * Frozen V1 defaults. These are seeded into the database too, so the BAC can
 * change them without a deploy. They are deliberately conservative; the mode
 * list is a starting point and must be verified against the current IRR.
 */
export const DEFAULT_MODE_RULES: ModeRules = {
  allowed_modes: [
    "Competitive Bidding",
    "Limited Source Bidding",
    "Direct Contracting",
    "Repeat Order",
    "Shopping",
    "Small Value Procurement",
    "Negotiated Procurement",
    "Agency-to-Agency",
    "Direct Acquisition",
    "Lease of Vehicles",
  ],
  synonyms: {
    "public bidding": "Competitive Bidding",
    "competitive public bidding": "Competitive Bidding",
    svp: "Small Value Procurement",
    "small value": "Small Value Procurement",
    shopping: "Shopping",
    negotiated: "Negotiated Procurement",
    "direct contracting": "Direct Contracting",
    "agency to agency": "Agency-to-Agency",
    a2a: "Agency-to-Agency",
    "repeat order": "Repeat Order",
    "direct acquisition": "Direct Acquisition",
  },
};

export const DEFAULT_VAGUE_TERMS = [
  "goods",
  "supplies",
  "materials",
  "items",
  "equipment",
  "miscellaneous",
  "others",
  "various",
  "consumables",
  "office supplies",
];

export const DEFAULT_PROCUREMENT_SETTINGS: ProcurementSettings = {
  version: 1,
  price_outlier_pct: 20,
  pareto_a_pct: 80,
  pareto_b_pct: 95,
  kraljic_spend_pct: 80,
  q4_bunch_threshold_pct: 40,
  splitting_min_count: 3,
  splitting_max_amount_cents: 5_000_000,
  line_tolerance_pct: 1,
  line_tolerance_min_cents: 100,
  large_lot_cents: 50_000_000,
  outlier_min_lines: 3,
  risk_min_samples: 3,
  risk_medium_delay_days: 14,
  risk_high_delay_days: 30,
  risk_medium_cost_ratio: 1.05,
  risk_high_cost_ratio: 1.1,
  office_aliases: {},
  vague_terms: DEFAULT_VAGUE_TERMS,
  mode_rules: DEFAULT_MODE_RULES,
};

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Normalize, validate and clamp settings coming from the API. */
export function sanitizeSettings(input: Partial<ProcurementSettings>): ProcurementSettings {
  const base = DEFAULT_PROCUREMENT_SETTINGS;
  const rules = input.mode_rules ?? base.mode_rules;
  const allowed = Array.isArray(rules.allowed_modes)
    ? rules.allowed_modes.map((m) => String(m).trim()).filter(Boolean)
    : base.mode_rules.allowed_modes;
  const synonyms: Record<string, string> = {};
  const synonymSource =
    rules.synonyms === undefined ? base.mode_rules.synonyms : rules.synonyms;
  if (synonymSource && typeof synonymSource === "object") {
    for (const [k, v] of Object.entries(synonymSource)) {
      const key = String(k).trim().toLowerCase();
      const val = String(v).trim();
      if (key && val) synonyms[key] = val;
    }
  }
  const paretoA = clampNumber(input.pareto_a_pct, 1, 99, base.pareto_a_pct);
  const paretoB = clampNumber(input.pareto_b_pct, paretoA + 1, 100, Math.max(base.pareto_b_pct, paretoA + 1));
  const officeAliases: Record<string, string> = {};
  if (input.office_aliases && typeof input.office_aliases === "object" && !Array.isArray(input.office_aliases)) {
    for (const [k, v] of Object.entries(input.office_aliases)) {
      const key = String(k).trim();
      const val = String(v).trim();
      if (key && val) officeAliases[key.toLowerCase()] = val;
    }
  }
  const vagueSource = Array.isArray(input.vague_terms) ? input.vague_terms : base.vague_terms;
  const vagueTerms = [
    ...new Set(vagueSource.map((t) => String(t).trim().toLowerCase()).filter(Boolean)),
  ];
  const mediumDelay = Math.round(
    clampNumber(input.risk_medium_delay_days, 0, 3650, base.risk_medium_delay_days)
  );
  const highDelay = Math.round(
    clampNumber(input.risk_high_delay_days, mediumDelay + 1, 3650, Math.max(base.risk_high_delay_days, mediumDelay + 1))
  );
  const mediumRatio = clampNumber(input.risk_medium_cost_ratio, 1, 10, base.risk_medium_cost_ratio);
  const highRatio = clampNumber(
    input.risk_high_cost_ratio,
    mediumRatio + 0.0001,
    10,
    Math.max(base.risk_high_cost_ratio, mediumRatio + 0.0001)
  );
  return {
    version: Number.isInteger(input.version) && (input.version as number) > 0 ? (input.version as number) : base.version,
    price_outlier_pct: clampNumber(input.price_outlier_pct, 0, 1000, base.price_outlier_pct),
    pareto_a_pct: paretoA,
    pareto_b_pct: paretoB,
    kraljic_spend_pct: clampNumber(input.kraljic_spend_pct, 1, 100, base.kraljic_spend_pct),
    q4_bunch_threshold_pct: clampNumber(input.q4_bunch_threshold_pct, 0, 100, base.q4_bunch_threshold_pct),
    splitting_min_count: Math.round(clampNumber(input.splitting_min_count, 2, 1000, base.splitting_min_count)),
    splitting_max_amount_cents: Math.round(
      clampNumber(input.splitting_max_amount_cents, 0, 2_000_000_000, base.splitting_max_amount_cents)
    ),
    line_tolerance_pct: clampNumber(input.line_tolerance_pct, 0, 50, base.line_tolerance_pct),
    line_tolerance_min_cents: Math.round(
      clampNumber(input.line_tolerance_min_cents, 0, 2_000_000_000, base.line_tolerance_min_cents)
    ),
    large_lot_cents: Math.round(clampNumber(input.large_lot_cents, 0, 2_000_000_000, base.large_lot_cents)),
    outlier_min_lines: Math.round(clampNumber(input.outlier_min_lines, 2, 1000, base.outlier_min_lines)),
    risk_min_samples: Math.round(clampNumber(input.risk_min_samples, 1, 1000, base.risk_min_samples)),
    risk_medium_delay_days: mediumDelay,
    risk_high_delay_days: highDelay,
    risk_medium_cost_ratio: mediumRatio,
    risk_high_cost_ratio: highRatio,
    office_aliases: officeAliases,
    vague_terms: vagueTerms.length > 0 ? vagueTerms : base.vague_terms,
    mode_rules: {
      allowed_modes: allowed.length > 0 ? allowed : base.mode_rules.allowed_modes,
      synonyms,
    },
  };
}

/** Load the latest settings row; falls back to defaults if the DB is unavailable. */
export async function loadProcurementSettings(): Promise<ProcurementSettings> {
  try {
    const rows = await prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM ppmp_procurement_settings ORDER BY version DESC LIMIT 1`;
    const row = rows[0];
    if (!row) return DEFAULT_PROCUREMENT_SETTINGS;
    return sanitizeSettings({
      version: Number(row.version),
      price_outlier_pct: Number(row.price_outlier_pct),
      pareto_a_pct: Number(row.pareto_a_pct),
      pareto_b_pct: Number(row.pareto_b_pct),
      kraljic_spend_pct: Number(row.kraljic_spend_pct),
      q4_bunch_threshold_pct: Number(row.q4_bunch_threshold_pct),
      splitting_min_count: Number(row.splitting_min_count),
      splitting_max_amount_cents: Number(row.splitting_max_amount_cents),
      line_tolerance_pct: row.line_tolerance_pct === undefined ? undefined : Number(row.line_tolerance_pct),
      line_tolerance_min_cents:
        row.line_tolerance_min_cents === undefined ? undefined : Number(row.line_tolerance_min_cents),
      large_lot_cents: row.large_lot_cents === undefined ? undefined : Number(row.large_lot_cents),
      outlier_min_lines: row.outlier_min_lines === undefined ? undefined : Number(row.outlier_min_lines),
      risk_min_samples: row.risk_min_samples === undefined ? undefined : Number(row.risk_min_samples),
      risk_medium_delay_days:
        row.risk_medium_delay_days === undefined ? undefined : Number(row.risk_medium_delay_days),
      risk_high_delay_days:
        row.risk_high_delay_days === undefined ? undefined : Number(row.risk_high_delay_days),
      risk_medium_cost_ratio:
        row.risk_medium_cost_ratio === undefined ? undefined : Number(row.risk_medium_cost_ratio),
      risk_high_cost_ratio:
        row.risk_high_cost_ratio === undefined ? undefined : Number(row.risk_high_cost_ratio),
      office_aliases: row.office_aliases as Record<string, string> | undefined,
      vague_terms: row.vague_terms as string[] | undefined,
      mode_rules: row.mode_rules as ModeRules,
    });
  } catch (e) {
    console.error("[loadProcurementSettings]", e);
    return DEFAULT_PROCUREMENT_SETTINGS;
  }
}

/** Canonical mode for a raw cell value (case/whitespace tolerant). */
export function normalizeMode(raw: string | null | undefined, rules: ModeRules): string | null {
  const value = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  const allowed = rules.allowed_modes;
  const exact = allowed.find((m) => m.toLowerCase() === lower);
  if (exact) return exact;
  const synonym = rules.synonyms[lower];
  if (synonym) {
    const canonical = allowed.find((m) => m.toLowerCase() === synonym.toLowerCase());
    return canonical ?? synonym;
  }
  // Loose containment (e.g. "Small Value Procurement (SVP)").
  const contained = allowed.find((m) => lower.includes(m.toLowerCase()));
  return contained ?? value;
}

export function isAllowedMode(mode: string | null, rules: ModeRules): boolean {
  if (!mode) return false;
  return rules.allowed_modes.some((m) => m.toLowerCase() === mode.toLowerCase());
}

function officeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function diceCoefficient(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const gram = a.slice(i, i + 2);
    bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1);
  }
  let intersection = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const gram = b.slice(i, i + 2);
    const count = bigrams.get(gram) ?? 0;
    if (count > 0) {
      bigrams.set(gram, count - 1);
      intersection++;
    }
  }
  return (2 * intersection) / (a.length - 1 + b.length - 1);
}

/**
 * Canonical office name using the user-approved alias table, then a strict
 * fuzzy match. Unmatched values are returned cleaned, never guessed.
 */
export function normalizeOfficeName(
  raw: string | null | undefined,
  aliases: Record<string, string>
): string {
  const cleaned = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Unassigned";
  const key = officeKey(cleaned);
  if (!key) return cleaned;
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (officeKey(alias) === key) return canonical;
  }
  let best = "";
  let bestScore = 0;
  for (const [alias, canonical] of Object.entries(aliases)) {
    const score = diceCoefficient(key, officeKey(alias));
    if (score > bestScore) {
      bestScore = score;
      best = canonical;
    }
  }
  return bestScore >= 0.9 ? best : cleaned;
}
