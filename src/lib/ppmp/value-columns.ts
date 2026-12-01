/**
 * Deterministic value-based column detection.
 *
 * Header text can be missing, wrong, merged or in another language. This
 * module scores a column by what its cells actually look like and returns the
 * most likely canonical field plus a confidence. No AI, no network.
 */

export type ValueConfidence = "high" | "medium" | "low";

export interface ColumnValueScore {
  index: number;
  field: string | null;
  confidence: ValueConfidence;
  evidence: string[];
  scores: Record<string, number>;
}

const MODE_WORDS = [
  "competitive bidding",
  "public bidding",
  "limited source",
  "direct contracting",
  "repeat order",
  "shopping",
  "small value",
  "svp",
  "negotiated",
  "agency to agency",
  "agency-to-agency",
  "a2a",
  "direct acquisition",
  "lease of vehicles",
  "alternative mode",
];

const OFFICE_WORDS = [
  "office",
  "division",
  "department",
  "hospital",
  "school",
  "college",
  "city",
  "municipal",
  "provincial",
  "district",
  "center",
  "unit",
  "lgu",
  "pnp",
  "bfp",
  "deped",
  "doh",
  "da",
  "denr",
];

const FUND_WORDS = ["fund", "trust", "special account", "appropriation", "budget"];

function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isDateText(value: string): boolean {
  return (
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}\b/i.test(value) ||
    /\b\d{1,2}\/\d{4}\b/.test(value) ||
    /\b(?:19|20)\d{2}-\d{2}-\d{2}\b/.test(value) ||
    /\bQ[1-4]\b/i.test(value)
  );
}

/** Local numeric parser so this module stays pure (no server-only imports). */
function numericValue(raw: string): number | null {
  let s = raw.trim();
  if (!s || isDateText(s)) return null;
  const hasCurrency = /[₱₽$]|\bphp\b/i.test(s);
  s = s.replace(/[₱₽$]/g, "").replace(/\bphp\b/gi, "").replace(/,/g, "").trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return hasCurrency ? n : n;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function ratio(hits: number, total: number): number {
  return total > 0 ? hits / total : 0;
}

function confidenceFor(score: number): ValueConfidence {
  if (score >= 0.85) return "high";
  if (score >= 0.6) return "medium";
  return "low";
}

/**
 * Score one column. `samples` is row-major: samples[row][columnIndex].
 * Empty cells are ignored. Returns a zero score when there is too little data.
 */
export function scoreColumnValues(
  index: number,
  samples: string[][],
  modeKeywords: string[] = MODE_WORDS
): ColumnValueScore {
  const values = samples
    .map((row) => (row[index] ?? "").trim())
    .filter((v) => v !== "");
  const scores: Record<string, number> = {};
  const evidence: string[] = [];
  if (values.length < 2) {
    return { index, field: null, confidence: "low", evidence: ["fewer than 2 sample cells"], scores };
  }

  const total = values.length;
  const numeric = values.map(numericValue).filter((n): n is number => n !== null);
  const numericRatio = ratio(numeric.length, total);
  const currencyHits = values.filter((v) => /[₱₽$]|\bphp\b/i.test(v)).length;
  const commaHits = values.filter((v) => /\d{1,3}(,\d{3})+/.test(v)).length;
  const decimalHits = values.filter((v) => /^-?[\d,]+\.\d{1,2}$/.test(v.trim())).length;
  const integerHits = numeric.filter((n) => Number.isInteger(n) && n >= 0 && n <= 10000).length;
  const qtyTextHits = values.filter((v) => /^\d{1,4}\s*[a-zA-Z]/.test(v)).length;
  const dateHits = values.filter(isDateText).length;
  const modeHits = values.filter((v) =>
    modeKeywords.some((k) => norm(v).includes(norm(k)))
  ).length;
  const officeHits = values.filter((v) => {
    const n = v.toLowerCase();
    return OFFICE_WORDS.some((w) => n.includes(w));
  }).length;
  const fundHits = values.filter((v) => {
    const n = v.toLowerCase();
    return FUND_WORDS.some((w) => n.includes(w));
  }).length;
  const codeHits = values.filter((v) => /^\d{2}(?:-\d{2}){2,}/.test(v.trim())).length;
  const alphaHits = values.filter((v) => /[a-zA-Z]/.test(v)).length;
  const longTextHits = values.filter((v) => v.replace(/[^a-zA-Z]/g, "").length >= 10).length;
  const avgLength = values.reduce((a, v) => a + v.length, 0) / total;
  const numericMedian = numeric.length > 0 ? median(numeric) : 0;

  scores.mode = ratio(modeHits, total);
  scores.date = ratio(dateHits, total);
  scores.code = ratio(codeHits, total);
  scores.office = ratio(officeHits, total);
  scores.source_funds = ratio(fundHits, total);
  scores.money = Math.max(ratio(numeric.length, total), ratio(currencyHits, total));
  scores.qty = Math.max(ratio(integerHits, total), ratio(qtyTextHits, total));
  scores.description = ratio(longTextHits, total) * ratio(alphaHits, total);

  let field: string | null = null;
  let best = 0;
  let reason = "";

  const consider = (candidate: string, score: number, why: string) => {
    if (score > best) {
      best = score;
      field = candidate;
      reason = why;
    }
  };

  if (scores.mode >= 0.6) consider("mode", scores.mode, "matches procurement-mode wording");
  if (scores.date >= 0.6) consider("start", scores.date, "contains month/quarter text or real dates");
  if (scores.code >= 0.6) consider("uacs", scores.code, "matches dashed account-code shape");
  if (scores.office >= 0.5) consider("office", scores.office, "values look like office/end-user names");
  if (scores.source_funds >= 0.6) consider("source_funds", scores.source_funds, "values look like fund names");
  if (scores.description >= 0.5 && scores.mode < 0.6 && scores.date < 0.6) {
    consider("description", scores.description, "long alphabetic descriptions");
  }
  if (scores.money >= 0.8 && numericRatio >= 0.8 && scores.qty < 0.8) {
    const large = numericMedian >= 1000 || currencyHits > 0 || commaHits > 0 || decimalHits > 0;
    if (large) consider("money", scores.money, "numeric amounts");
  }
  if (scores.qty >= 0.7 && numericRatio >= 0.7) {
    const plainSmall = numericMedian <= 10000 && currencyHits === 0 && decimalHits === 0;
    if (plainSmall) consider("qty", scores.qty, "small whole numbers / '10 reams' text");
  }

  if (!field) {
    return {
      index,
      field: null,
      confidence: "low",
      evidence: [`unrecognised values (n=${total}, avg length ${avgLength.toFixed(1)})`],
      scores,
    };
  }

  evidence.push(`${reason}; ${total} sample cell(s)`);
  if (field === "money") evidence.push("amount column; header decides price vs budget/total");
  if (field === "qty" && qtyTextHits > 0) evidence.push("cells combine quantity and unit");

  return { index, field, confidence: confidenceFor(best), evidence, scores };
}

/** Score every column in a sample grid. */
export function detectColumnValues(
  samples: string[][],
  colCount: number,
  modeKeywords?: string[]
): ColumnValueScore[] {
  const out: ColumnValueScore[] = [];
  for (let c = 0; c < colCount; c++) out.push(scoreColumnValues(c, samples, modeKeywords));
  return out;
}
