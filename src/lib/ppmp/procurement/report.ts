import { normalizeRows } from "./normalize";
import { buildRiskProfile, highRiskCategories } from "./risk";
import type {
  AbcClass,
  Aggregates,
  AnalysisInputFile,
  ConsolidationEntry,
  DataQualitySummary,
  FileQuality,
  FlaggedItem,
  KraljicEntry,
  LargeLot,
  NormalizedLine,
  ParetoEntry,
  PriceOutlier,
  ProcurementReport,
  ProcurementSettings,
  RiskHistory,
  RiskProfile,
  ScheduleAnalysis,
  ScheduleBucket,
  SheetTotalCheck,
  SourceRef,
  SpendBucket,
  SplittingCandidate,
  ValidationIssue,
  VagueDescription,
} from "./types";

const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 10000) / 100 : 0;
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

/** Spend for a line, or null when the line cannot be totalled. */
function lineSpend(line: NormalizedLine): number | null {
  return line.totalAbcCents !== null && Number.isFinite(line.totalAbcCents)
    ? line.totalAbcCents
    : null;
}

function abcClass(cumulativePct: number, aPct: number, bPct: number): AbcClass {
  if (cumulativePct <= aPct + 1e-9) return "A";
  if (cumulativePct <= bPct + 1e-9) return "B";
  return "C";
}

function buildPareto(
  entries: { name: string; spendCents: number; lines: number }[],
  settings: ProcurementSettings
): ParetoEntry[] {
  const sorted = [...entries].sort((a, b) => b.spendCents - a.spendCents || a.name.localeCompare(b.name));
  const total = sum(sorted.map((e) => e.spendCents));
  let running = 0;
  return sorted.map((entry) => {
    running += entry.spendCents;
    const sharePct = pct(entry.spendCents, total);
    const cumulativePct = pct(running, total);
    return {
      ...entry,
      sharePct,
      cumulativePct,
      class: abcClass(cumulativePct, settings.pareto_a_pct, settings.pareto_b_pct),
    };
  });
}

function percentileThreshold(values: number[], percentile: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1));
  return sorted[idx];
}

function buildKraljic(
  lines: NormalizedLine[],
  settings: ProcurementSettings,
  riskByCategory: Map<string, number>
): KraljicEntry[] {
  const groups = new Map<string, { spend: number; lines: number }>();
  for (const line of lines) {
    const spend = lineSpend(line) ?? 0;
    const g = groups.get(line.category) ?? { spend: 0, lines: 0 };
    g.spend += spend;
    g.lines += 1;
    groups.set(line.category, g);
  }
  const total = sum([...groups.values()].map((g) => g.spend));
  const threshold = percentileThreshold([...groups.values()].map((g) => g.spend), settings.kraljic_spend_pct);
  const entries: KraljicEntry[] = [];
  for (const [category, g] of groups) {
    const risk = riskByCategory.get(category.toLowerCase()) ?? 3;
    const highSpend = g.spend >= threshold && g.spend > 0;
    const highRisk = risk >= 4;
    const quadrant = highSpend
      ? highRisk
        ? "Strategic"
        : "Leverage"
      : highRisk
        ? "Bottleneck"
        : "Routine";
    entries.push({
      category,
      spendCents: g.spend,
      spendSharePct: pct(g.spend, total),
      supplyRisk: risk,
      quadrant,
      lines: g.lines,
    });
  }
  return entries.sort((a, b) => b.spendCents - a.spendCents);
}

function buildConsolidation(lines: NormalizedLine[]): ConsolidationEntry[] {
  const groups = new Map<
    string,
    {
      item: string;
      unit: string | null;
      offices: Set<string>;
      spend: number;
      quantity: number | null;
      count: number;
      uacs: Set<string>;
      sources: SourceRef[];
    }
  >();
  for (const line of lines) {
    const key = `${line.item.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${(line.unit ?? "").toLowerCase()}`;
    const g = groups.get(key) ?? {
      item: line.item,
      unit: line.unit,
      offices: new Set<string>(),
      spend: 0,
      quantity: 0,
      count: 0,
      uacs: new Set<string>(),
      sources: [],
    };
    g.offices.add(line.office);
    g.spend += lineSpend(line) ?? 0;
    g.quantity = g.quantity === null || line.quantity === null ? g.quantity : g.quantity + line.quantity;
    g.count += 1;
    if (line.uacsCode) g.uacs.add(line.uacsCode);
    if (g.sources.length < 20) g.sources.push(line.source);
    groups.set(key, g);
  }
  return [...groups.entries()]
    .filter(([, g]) => g.offices.size >= 2)
    .map(([itemKey, g]) => ({
      itemKey,
      item: g.item,
      unit: g.unit,
      offices: [...g.offices].sort(),
      officeCount: g.offices.size,
      totalSpendCents: g.spend,
      totalQuantity: g.quantity,
      lines: g.count,
      uacsCodes: [...g.uacs].sort(),
      sources: g.sources,
    }))
    .sort((a, b) => b.totalSpendCents - a.totalSpendCents);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

function buildOutliers(lines: NormalizedLine[], settings: ProcurementSettings): PriceOutlier[] {
  const groups = new Map<string, NormalizedLine[]>();
  for (const line of lines) {
    if (line.unitPriceCents === null || line.unitPriceCents <= 0) continue;
    const key = `${line.item.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${(line.unit ?? "").toLowerCase()}`;
    const list = groups.get(key) ?? [];
    list.push(line);
    groups.set(key, list);
  }
  const outliers: PriceOutlier[] = [];
  for (const [itemKey, list] of groups) {
    if (list.length < settings.outlier_min_lines) continue;
    const med = median(list.map((l) => l.unitPriceCents as number));
    if (med <= 0) continue;
    for (const line of list) {
      const price = line.unitPriceCents as number;
      const deviation = ((price - med) / med) * 100;
      if (deviation > settings.price_outlier_pct) {
        outliers.push({
          itemKey,
          item: line.item,
          office: line.office,
          unit: line.unit,
          unitPriceCents: price,
          medianPriceCents: med,
          deviationPct: Math.round(deviation * 100) / 100,
          quantity: line.quantity,
          totalAbcCents: line.totalAbcCents,
          source: line.source,
        });
      }
    }
  }
  return outliers.sort((a, b) => b.deviationPct - a.deviationPct).slice(0, 200);
}

function buildSchedule(lines: NormalizedLine[], settings: ProcurementSettings): ScheduleAnalysis {
  const monthlyRaw = new Map<number, { lines: number; spend: number }>();
  let unscheduledLines = 0;
  let unscheduledSpend = 0;
  for (const line of lines) {
    const spend = lineSpend(line) ?? 0;
    if (line.scheduledMonth === null) {
      unscheduledLines += 1;
      unscheduledSpend += spend;
      continue;
    }
    const g = monthlyRaw.get(line.scheduledMonth) ?? { lines: 0, spend: 0 };
    g.lines += 1;
    g.spend += spend;
    monthlyRaw.set(line.scheduledMonth, g);
  }
  const totalSpend = sum([...monthlyRaw.values()].map((m) => m.spend));
  const totalLines = lines.length;
  const monthly: ScheduleBucket[] = [];
  for (let month = 1; month <= 12; month++) {
    const g = monthlyRaw.get(month) ?? { lines: 0, spend: 0 };
    monthly.push({
      month: month as ScheduleBucket["month"],
      label: MONTH_LABELS[month - 1],
      lines: g.lines,
      spendCents: g.spend,
      sharePct: pct(g.spend, totalSpend),
    });
  }
  const quarters = ([1, 2, 3, 4] as const).map((q) => {
    const months = monthly.filter((m) => Math.ceil(m.month / 3) === q);
    const spend = sum(months.map((m) => m.spendCents));
    const count = sum(months.map((m) => m.lines));
    return { quarter: q, lines: count, spendCents: spend, sharePct: pct(spend, totalSpend) };
  });
  const q4 = quarters[3];
  const q4LineSharePct = pct(q4.lines, totalLines);

  const offices = [...new Set(lines.map((l) => l.office))];
  const byOffice = offices.map((office) => {
    const rows = lines.filter((l) => l.office === office);
    const spend = sum(rows.map((l) => lineSpend(l) ?? 0));
    const q4Spend = sum(
      rows.filter((l) => l.scheduledMonth !== null && l.scheduledMonth >= 10).map((l) => lineSpend(l) ?? 0)
    );
    const q4Lines = rows.filter((l) => l.scheduledMonth !== null && l.scheduledMonth >= 10).length;
    const q4SpendSharePct = pct(q4Spend, spend);
    return {
      office,
      q4SpendSharePct,
      q4Lines,
      lines: rows.length,
      bunching: q4SpendSharePct > settings.q4_bunch_threshold_pct,
    };
  }).sort((a, b) => b.q4SpendSharePct - a.q4SpendSharePct);

  return {
    monthly,
    quarters,
    q4SpendSharePct: q4.sharePct,
    q4LineSharePct,
    q4Bunching: q4.sharePct > settings.q4_bunch_threshold_pct,
    byOffice,
    unscheduledLines,
    unscheduledSpendCents: unscheduledSpend,
  };
}

function buildSplitting(lines: NormalizedLine[], settings: ProcurementSettings): SplittingCandidate[] {
  const groups = new Map<string, NormalizedLine[]>();
  for (const line of lines) {
    if (line.totalAbcCents === null || line.totalAbcCents <= 0) continue;
    const key = `${line.office}|${line.category}`;
    const list = groups.get(key) ?? [];
    list.push(line);
    groups.set(key, list);
  }
  const candidates: SplittingCandidate[] = [];
  for (const [, list] of groups) {
    if (list.length < settings.splitting_min_count) continue;
    const totals = list.map((l) => l.totalAbcCents as number);
    const total = sum(totals);
    const largest = Math.max(...totals);
    // Many small purchases: every line is under the cap but together they are
    // not. This is a review flag, never a finding of wrongdoing.
    if (total <= settings.splitting_max_amount_cents) continue;
    if (largest > settings.splitting_max_amount_cents) continue;
    const modes = new Map<string, number>();
    for (const l of list) {
      const mode = l.procurementMode ?? "Blank mode";
      modes.set(mode, (modes.get(mode) ?? 0) + 1);
    }
    const mode = [...modes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    candidates.push({
      office: list[0].office,
      category: list[0].category,
      mode,
      lineCount: list.length,
      totalCents: total,
      largestLineCents: largest,
      items: [...new Set(list.map((l) => l.item))].slice(0, 12),
      uacsCodes: [...new Set(list.map((l) => l.uacsCode).filter((c): c is string => Boolean(c)))].slice(0, 12),
      sources: list.slice(0, 20).map((l) => l.source),
    });
  }
  return candidates.sort((a, b) => b.totalCents - a.totalCents);
}

function buildLargeLots(lines: NormalizedLine[], settings: ProcurementSettings): LargeLot[] {
  return lines
    .filter((l) => l.totalAbcCents !== null && l.totalAbcCents >= settings.large_lot_cents)
    .map((l) => ({
      office: l.office,
      item: l.item,
      category: l.category,
      totalCents: l.totalAbcCents as number,
      mode: l.procurementMode,
      quantity: l.quantity,
      source: l.source,
    }))
    .sort((a, b) => b.totalCents - a.totalCents)
    .slice(0, 100);
}

const VAGUE_STOPWORDS = new Set([
  "and", "of", "for", "the", "to", "in", "with", "or", "a", "an", "per", "ng", "sa",
]);

function buildVagueDescriptions(lines: NormalizedLine[], settings: ProcurementSettings): VagueDescription[] {
  const terms = new Set(settings.vague_terms.map((t) => t.toLowerCase().trim()).filter(Boolean));
  const out: VagueDescription[] = [];
  for (const line of lines) {
    const text = line.item.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const tokens = text.split(" ").filter((t) => t && !VAGUE_STOPWORDS.has(t));
    const allGeneric = tokens.length > 0 && tokens.every((t) => terms.has(t));
    const tooShort = text.replace(/\s/g, "").length <= 3;
    if (!allGeneric && !tooShort) continue;
    out.push({
      office: line.office,
      item: line.item,
      category: line.category,
      totalCents: line.totalAbcCents,
      reason: tooShort
        ? "Description is too short to identify the item."
        : "Description only uses generic wording; the actual item cannot be identified.",
      source: line.source,
    });
    if (out.length >= 200) break;
  }
  return out;
}

function buildAggregates(lines: NormalizedLine[]): Aggregates {
  const make = (pick: (l: NormalizedLine) => string): SpendBucket[] => {
    const groups = new Map<string, { spend: number; lines: number }>();
    for (const line of lines) {
      const key = pick(line);
      const g = groups.get(key) ?? { spend: 0, lines: 0 };
      g.spend += lineSpend(line) ?? 0;
      g.lines += 1;
      groups.set(key, g);
    }
    const total = sum([...groups.values()].map((g) => g.spend));
    return [...groups.entries()]
      .map(([name, g]) => ({ name, spendCents: g.spend, lines: g.lines, sharePct: pct(g.spend, total) }))
      .sort((a, b) => b.spendCents - a.spendCents);
  };
  return {
    byOffice: make((l) => l.office),
    byCategory: make((l) => l.category),
    byMode: make((l) => l.procurementMode ?? "Blank / unrecognised"),
    byMonth: make((l) => (l.scheduledMonth === null ? "Unscheduled" : MONTH_LABELS[l.scheduledMonth - 1])),
  };
}

function buildFlagged(
  lines: NormalizedLine[],
  issues: ValidationIssue[],
  outliers: PriceOutlier[],
  consolidation: ConsolidationEntry[],
  schedule: ScheduleAnalysis,
  splitting: SplittingCandidate[],
  largeLots: LargeLot[],
  vague: VagueDescription[],
  settings: ProcurementSettings,
  risk: RiskProfile
): FlaggedItem[] {
  const flags: FlaggedItem[] = [];
  const lineById = new Map(lines.map((l) => [l.id, l]));

  for (const issue of issues) {
    if (issue.severity !== "error") continue;
    const line = lineById.get(issue.lineId);
    flags.push({
      priority: issue.code === "TOTAL_MISMATCH" || issue.code === "BLANK_MODE" ? "High" : "Medium",
      kind: "DATA_QUALITY",
      ruleId: issue.code,
      office: issue.office,
      item: issue.item,
      category: line?.category ?? "Uncategorized",
      finding: issue.message,
      impactCents: line?.totalAbcCents ?? null,
      source: issue.source,
      sources: [issue.source],
    });
  }

  for (const outlier of outliers) {
    flags.push({
      priority: outlier.deviationPct >= 100 ? "High" : "Medium",
      kind: "PRICE_OUTLIER",
      ruleId: "PRICE_MEDIAN_DEVIATION",
      office: outlier.office,
      item: outlier.item,
      category: "Price check",
      finding: `${outlier.office} quotes ₱${(outlier.unitPriceCents / 100).toLocaleString("en-PH")} per ${outlier.unit ?? "unit"} for "${outlier.item}", ${outlier.deviationPct.toFixed(1)}% above the median of ₱${(outlier.medianPriceCents / 100).toLocaleString("en-PH")}.`,
      impactCents: outlier.totalAbcCents,
      source: outlier.source,
      sources: [outlier.source],
    });
  }

  for (const c of consolidation) {
    flags.push({
      priority: c.totalSpendCents >= 1_000_000_00 ? "High" : "Medium",
      kind: "CONSOLIDATION",
      ruleId: "CONSOLIDATION_MULTI_OFFICE",
      office: c.offices.join(", "),
      item: c.item,
      category: "Cross-office",
      finding: `${c.offices.length} offices have ${c.lines} lines for "${c.item}" totaling ₱${(c.totalSpendCents / 100).toLocaleString("en-PH")}. Consider consolidating the requirement.`,
      impactCents: c.totalSpendCents,
      source: c.sources[0] ?? null,
      sources: c.sources,
    });
  }

  for (const s of splitting) {
    flags.push({
      priority: "High",
      kind: "CONTRACT_SPLITTING",
      ruleId: "SPLITTING_SMALL_PURCHASES",
      office: s.office,
      item: s.items.slice(0, 3).join("; ") || s.category,
      category: s.category,
      finding: `${s.office} has ${s.lineCount} small purchases in "${s.category}" totaling ₱${(s.totalCents / 100).toLocaleString("en-PH")} (largest line ₱${(s.largestLineCents / 100).toLocaleString("en-PH")}). Review whether the requirement should have been one procurement.`,
      impactCents: s.totalCents,
      source: s.sources[0] ?? null,
      sources: s.sources,
    });
  }

  for (const o of schedule.byOffice) {
    if (!o.bunching) continue;
    flags.push({
      priority: "Medium",
      kind: "Q4_BUNCHING",
      ruleId: "Q4_BUNCHING",
      office: o.office,
      item: "All scheduled procurement",
      category: "Schedule",
      finding: `${o.office} schedules ${o.q4SpendSharePct.toFixed(1)}% of its spend in Q4 (${o.q4Lines} lines). Spread procurement earlier to reduce year-end bunching.`,
      impactCents: null,
      source: null,
      sources: lines
        .filter((l) => l.office === o.office && l.scheduledMonth !== null && l.scheduledMonth >= 10)
        .slice(0, 20)
        .map((l) => l.source),
    });
  }

  if (schedule.unscheduledLines > 0) {
    flags.push({
      priority: "Low",
      kind: "SCHEDULE_MISSING",
      ruleId: "SCHEDULE_MISSING",
      office: "Multiple",
      item: "Unscheduled lines",
      category: "Schedule",
      finding: `${schedule.unscheduledLines} line(s) have no readable scheduled month.`,
      impactCents: schedule.unscheduledSpendCents || null,
      source: null,
      sources: lines
        .filter((l) => l.scheduledMonth === null)
        .slice(0, 20)
        .map((l) => l.source),
    });
  }

  for (const lot of largeLots) {
    flags.push({
      priority: "High",
      kind: "LARGE_LOT",
      ruleId: "LARGE_SINGLE_LOT",
      office: lot.office,
      item: lot.item,
      category: lot.category,
      finding: `${lot.office} has one line for "${lot.item}" worth ₱${(lot.totalCents / 100).toLocaleString("en-PH")}${lot.mode ? ` under ${lot.mode}` : ""}. Verify the lot size and supporting documents.`,
      impactCents: lot.totalCents,
      source: lot.source,
      sources: [lot.source],
    });
  }

  for (const v of vague) {
    flags.push({
      priority: v.totalCents !== null && v.totalCents >= settings.large_lot_cents ? "Medium" : "Low",
      kind: "VAGUE_DESCRIPTION",
      ruleId: "VAGUE_DESCRIPTION",
      office: v.office,
      item: v.item,
      category: v.category,
      finding: `${v.office} has a line described only as "${v.item}". ${v.reason}`,
      impactCents: v.totalCents,
      source: v.source,
      sources: [v.source],
    });
  }

  const categorySpend = new Map<string, { spend: number; sources: SourceRef[] }>();
  for (const line of lines) {
    const key = line.category.toLowerCase();
    const entry = categorySpend.get(key) ?? { spend: 0, sources: [] };
    entry.spend += lineSpend(line) ?? 0;
    if (entry.sources.length < 20) entry.sources.push(line.source);
    categorySpend.set(key, entry);
  }
  for (const score of highRiskCategories(risk)) {
    const spend = categorySpend.get(score.name.toLowerCase());
    flags.push({
      priority: "High",
      kind: "HISTORICAL_RISK",
      ruleId: "HISTORICAL_RISK_HIGH",
      office: "Historical records",
      item: score.name,
      category: score.name,
      finding: `Historical records put category "${score.name}" at ${score.overall.score?.toFixed(1)}/100 overall risk (${score.sampleSize} record(s)). ${score.reasons.join(" ")}`,
      impactCents: spend?.spend ?? null,
      source: null,
      sources: spend?.sources ?? [],
    });
  }

  const rank = { High: 0, Medium: 1, Low: 2 } as const;
  return flags.sort(
    (a, b) => rank[a.priority] - rank[b.priority] || (b.impactCents ?? 0) - (a.impactCents ?? 0)
  );
}

function buildDataQuality(
  lines: NormalizedLine[],
  issues: ValidationIssue[],
  files: AnalysisInputFile[],
  settings: ProcurementSettings
): DataQualitySummary {
  const counts: Record<string, number> = {};
  for (const issue of issues) counts[issue.code] = (counts[issue.code] ?? 0) + 1;

  const byFile = new Map<
    string,
    { filename: string; lines: number; errors: number; warnings: number; infos: number }
  >();
  for (const file of files) {
    byFile.set(file.fileId, { filename: file.filename, lines: 0, errors: 0, warnings: 0, infos: 0 });
  }
  for (const line of lines) {
    const entry = byFile.get(line.source.fileId);
    if (entry) entry.lines += 1;
  }
  for (const issue of issues) {
    const entry = byFile.get(issue.source.fileId);
    if (!entry) continue;
    if (issue.severity === "error") entry.errors += 1;
    else if (issue.severity === "warning") entry.warnings += 1;
    else entry.infos += 1;
  }
  const fileQuality: FileQuality[] = [...byFile.entries()]
    .map(([fileId, f]) => ({
      fileId,
      filename: f.filename,
      lines: f.lines,
      errors: f.errors,
      warnings: f.warnings,
      infos: f.infos,
      score: Math.max(0, Math.round(100 - f.errors * 15 - f.warnings * 4 - f.infos * 1)),
    }))
    .sort((a, b) => a.score - b.score);

  const sheetChecks: SheetTotalCheck[] = [];
  for (const file of files) {
    for (const sheetTotal of file.sheetTotals ?? []) {
      if (sheetTotal.declaredCents === null) continue;
      const parsedCents = sum(
        lines
          .filter((l) => l.source.fileId === file.fileId && l.source.sheet === sheetTotal.sheet)
          .map((l) => lineSpend(l) ?? 0)
      );
      const tolerance = Math.max(
        Math.round(Math.abs(sheetTotal.declaredCents) * (settings.line_tolerance_pct / 100)),
        settings.line_tolerance_min_cents
      );
      const differenceCents = parsedCents - sheetTotal.declaredCents;
      sheetChecks.push({
        fileId: file.fileId,
        filename: file.filename,
        sheet: sheetTotal.sheet,
        declaredCents: sheetTotal.declaredCents,
        parsedCents,
        differenceCents,
        ok: Math.abs(differenceCents) <= tolerance,
      });
    }
    for (const summary of file.summaryTotals ?? []) {
      if (summary.declaredCents === null) continue;
      const parsedCents = sum(
        lines.filter((l) => l.source.fileId === file.fileId).map((l) => lineSpend(l) ?? 0)
      );
      const tolerance = Math.max(
        Math.round(Math.abs(summary.declaredCents) * (settings.line_tolerance_pct / 100)),
        settings.line_tolerance_min_cents
      );
      const differenceCents = parsedCents - summary.declaredCents;
      sheetChecks.push({
        fileId: file.fileId,
        filename: file.filename,
        sheet: `Summary · ${summary.sheet}`,
        declaredCents: summary.declaredCents,
        parsedCents,
        differenceCents,
        ok: Math.abs(differenceCents) <= tolerance,
      });
    }
  }

  return {
    issues,
    counts,
    totalIssues: issues.length,
    blockingErrors: issues.filter((i) => i.severity === "error").length,
    files: fileQuality,
    sheetChecks,
  };
}

/** Run the full deterministic procurement analysis (no AI, no I/O). */
export function runProcurementAnalysis(
  files: AnalysisInputFile[],
  settings: ProcurementSettings,
  riskByCategory: Map<string, number> = new Map(),
  history: RiskHistory = { apps: [], pmrs: [] }
): ProcurementReport {
  const { lines, issues } = normalizeRows(files, settings);
  const withTotals = lines.filter((l) => l.totalAbcCents !== null);

  const categorySpend = new Map<string, { spend: number; lines: number }>();
  const itemSpend = new Map<string, { spend: number; lines: number }>();
  const officeSpend = new Map<string, { spend: number; lines: number }>();
  for (const line of lines) {
    const spend = lineSpend(line) ?? 0;
    const c = categorySpend.get(line.category) ?? { spend: 0, lines: 0 };
    c.spend += spend;
    c.lines += 1;
    categorySpend.set(line.category, c);
    const i = itemSpend.get(line.item) ?? { spend: 0, lines: 0 };
    i.spend += spend;
    i.lines += 1;
    itemSpend.set(line.item, i);
    const o = officeSpend.get(line.office) ?? { spend: 0, lines: 0 };
    o.spend += spend;
    o.lines += 1;
    officeSpend.set(line.office, o);
  }

  const paretoCats = buildPareto(
    [...categorySpend.entries()].map(([name, g]) => ({ name, spendCents: g.spend, lines: g.lines })),
    settings
  );
  const paretoOffices = buildPareto(
    [...officeSpend.entries()].map(([name, g]) => ({ name, spendCents: g.spend, lines: g.lines })),
    settings
  );
  // Classify the full item set first: cumulative percentages are meaningless
  // if the tail is trimmed before the running total is computed.
  const paretoItems = buildPareto(
    [...itemSpend.entries()].map(([name, g]) => ({ name, spendCents: g.spend, lines: g.lines })),
    settings
  ).slice(0, 100);

  const outliers = buildOutliers(lines, settings);
  const consolidation = buildConsolidation(lines);
  const schedule = buildSchedule(lines, settings);
  const splitting = buildSplitting(lines, settings);
  const largeLots = buildLargeLots(lines, settings);
  const vagueDescriptions = buildVagueDescriptions(lines, settings);
  const aggregates = buildAggregates(lines);
  const dataQuality = buildDataQuality(lines, issues, files, settings);
  const risk = buildRiskProfile({ history, lines, settings });

  const totalAbc = sum(lines.map((l) => lineSpend(l) ?? 0));
  const fiscalYears = [...new Set(lines.map((l) => l.fiscalYear).filter((y): y is number => typeof y === "number"))].sort();

  const limitations: string[] = [];
  if (files.length === 0) limitations.push("No workbook rows were available.");
  if (withTotals.length < lines.length) {
    limitations.push(
      `${lines.length - withTotals.length} line(s) have no total ABC and were excluded from spend totals and Pareto shares.`
    );
  }
  if (schedule.unscheduledLines > 0) {
    limitations.push(
      `${schedule.unscheduledLines} line(s) have no readable scheduled month; monthly and Q4 distribution exclude them.`
    );
  }
  if (lines.some((l) => l.unitPriceCents === null)) {
    limitations.push("Some lines have no unit price, so price-outlier detection only covers the lines that do.");
  }
  if (lines.some((l) => !l.procurementMode)) {
    limitations.push("Blank procurement modes were flagged but cannot be classified by mode until corrected.");
  }
  if (riskByCategory.size === 0) {
    limitations.push(
      "No supply-risk scores are configured, so every category uses the default risk of 3. Add scores in the category-risk panel for a meaningful Kraljic matrix."
    );
  }
  if (fiscalYears.length > 1) {
    limitations.push(
      "Lines from multiple fiscal years are combined; filter to one year before comparing spend levels."
    );
  }
  for (const riskLimitation of risk.limitations) limitations.push(riskLimitation);

  const flagged = buildFlagged(
    lines,
    issues,
    outliers,
    consolidation,
    schedule,
    splitting,
    largeLots,
    vagueDescriptions,
    settings,
    risk
  );

  return {
    overview: {
      files: files.length,
      offices: new Set(lines.map((l) => l.office)).size,
      categories: new Set(lines.map((l) => l.category)).size,
      lines: lines.length,
      totalAbcCents: totalAbc,
      usableLines: withTotals.length,
      mismatchedLines: dataQuality.counts.TOTAL_MISMATCH ?? 0,
      missingModeLines: dataQuality.counts.BLANK_MODE ?? 0,
      invalidMonthLines: dataQuality.counts.INVALID_MONTH ?? 0,
      fiscalYears,
    },
    pareto: { categories: paretoCats, offices: paretoOffices, items: paretoItems },
    kraljic: buildKraljic(lines, settings, riskByCategory),
    consolidation,
    outliers,
    schedule,
    splitting,
    largeLots,
    vagueDescriptions,
    aggregates,
    dataQuality,
    flagged,
    risk,
    settings,
    limitations,
  };
}
