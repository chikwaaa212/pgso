import type { CanonicalPpmpRow } from "../types";
import { isAllowedMode, normalizeMode, normalizeOfficeName } from "./settings";
import type {
  AnalysisInputFile,
  MonthIndex,
  NormalizedLine,
  ProcurementSettings,
  ValidationIssue,
  ValidationCode,
  Severity,
} from "./types";

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9,
  sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

/** Best-effort month (1–12) from a schedule cell. Returns null when unclear. */
export function monthFromText(raw: string | null | undefined): MonthIndex | null {
  const text = (raw ?? "").trim().toLowerCase();
  if (!text) return null;
  const named = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/);
  if (named) {
    const m = MONTHS[named[1]];
    if (m) return m as MonthIndex;
  }
  // 2026-06-01 or 2026/06
  const iso = text.match(/\b(?:19|20)\d{2}[-/](\d{1,2})(?:[-/]|$)/);
  if (iso) {
    const m = Number(iso[1]);
    if (m >= 1 && m <= 12) return m as MonthIndex;
  }
  // 06/2026
  const slash = text.match(/\b(\d{1,2})\/(?:19|20)\d{2}\b/);
  if (slash) {
    const m = Number(slash[1]);
    if (m >= 1 && m <= 12) return m as MonthIndex;
  }
  return null;
}

function monthOf(row: CanonicalPpmpRow): MonthIndex | null {
  if (row.scheduled_months && row.scheduled_months.length > 0) {
    const m = row.scheduled_months[0];
    if (m >= 1 && m <= 12) return m as MonthIndex;
  }
  return (
    monthFromText(row.start) ??
    monthFromText(row.end) ??
    monthFromText(row.delivery) ??
    null
  );
}

function cleanText(value: string | null | undefined, fallback: string): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text || fallback;
}

/** Build the normalized line table from parsed workbook rows. */
export function normalizeRows(
  files: AnalysisInputFile[],
  settings: ProcurementSettings
): { lines: NormalizedLine[]; issues: ValidationIssue[] } {
  const lines: NormalizedLine[] = [];
  const issues: ValidationIssue[] = [];
  const seen = new Map<string, string>();

  const addIssue = (
    line: NormalizedLine,
    severity: Severity,
    code: ValidationCode,
    message: string
  ) => {
    issues.push({
      lineId: line.id,
      severity,
      code,
      message,
      office: line.office,
      item: line.item,
      rowNumber: line.source.row,
      source: line.source,
    });
  };

  for (const file of files) {
    file.rows.forEach((row, index) => {
      const office = normalizeOfficeName(row.office, settings.office_aliases);
      const category = cleanText(row.category, cleanText(row.project, "Uncategorized"));
      const item = cleanText(row.description, "Unnamed item");
      const unit = row.unit ? cleanText(row.unit, "") : null;
      const quantity = row.qty;
      const unitPrice =
        row.price_cents ??
        (quantity && quantity > 0 && row.total_cents !== null
          ? Math.round(row.total_cents / quantity)
          : null);
      let total =
        row.total_cents ??
        row.budget_cents ??
        (quantity !== null && unitPrice !== null ? Math.round(quantity * unitPrice) : null);

      // A child that inherited the lot budget must not add it to spend; only
      // the parent project row carries the lot budget into the total.
      if (
        (row.budget_scope === "inherited" || row.budget_scope === null) &&
        row.total_cents === null
      ) {
        total = null;
      }

      const mode = normalizeMode(row.mode, settings.mode_rules);
      const scheduledMonth = monthOf(row);

      const id = `${file.fileId}:${row.source.sheet}:${row.source.row}:${index}`;
      const line: NormalizedLine = {
        id,
        source: {
          fileId: file.fileId,
          filename: file.filename,
          sheet: row.source.sheet,
          row: row.source.row,
          hash8: row.source.hash8,
        },
        office,
        fund: row.source_funds ? cleanText(row.source_funds, "") || null : null,
        papCode: row.pap_code ?? null,
        uacsCode: row.uacs_code ?? null,
        item,
        category,
        unit,
        quantity,
        unitPriceCents: unitPrice,
        totalAbcCents: total,
        procurementMode: mode,
        scheduledMonth,
        fiscalYear: row.fiscal_year ?? file.fiscalYear,
      };
      lines.push(line);

      // --- Validation (requirement 4) ---
      if (quantity === null) {
        addIssue(line, "warning", "MISSING_QUANTITY", "Quantity is blank or not machine-readable.");
      }
      if (unitPrice === null) {
        addIssue(line, "warning", "MISSING_UNIT_PRICE", "Unit price is blank; price checks were skipped.");
      }
      if (total === null) {
        addIssue(line, "warning", "MISSING_TOTAL", "Total ABC is blank; this line is excluded from spend totals.");
      }
      if (quantity !== null && unitPrice !== null && total !== null) {
        const expected = Math.round(quantity * unitPrice);
        const tolerance = Math.max(
          Math.round(Math.abs(expected) * (settings.line_tolerance_pct / 100)),
          settings.line_tolerance_min_cents
        );
        if (Math.abs(total - expected) > tolerance) {
          addIssue(
            line,
            "error",
            "TOTAL_MISMATCH",
            `Quantity × unit price = ₱${(expected / 100).toLocaleString("en-PH")}, but total ABC is ₱${(total / 100).toLocaleString("en-PH")}.`
          );
        }
      }
      if (!row.mode || !row.mode.trim()) {
        addIssue(line, "error", "BLANK_MODE", "No recommended mode of procurement.");
      } else if (!isAllowedMode(mode, settings.mode_rules)) {
        addIssue(
          line,
          "warning",
          "INVALID_MODE",
          `Mode "${row.mode.trim()}" is not in the configured allowed list. Verify against the current IRR.`
        );
      }
      if (scheduledMonth === null) {
        addIssue(line, "warning", "INVALID_MONTH", "No valid scheduled month could be read from the schedule columns.");
      }
      if (office === "Unassigned") {
        addIssue(line, "warning", "UNASSIGNED_OFFICE", "Office/end-user was not stated in the workbook.");
      }

      for (const note of row.calc_notes ?? []) {
        if (/lump-sum|not stated|shares the parent/i.test(note)) {
          addIssue(line, "info", "MISSING_QUANTITY", note);
        }
      }

      const dupeKey = [office, item.toLowerCase(), unit ?? "", total ?? "", scheduledMonth ?? ""].join("|");
      const prior = seen.get(dupeKey);
      if (prior) {
        addIssue(line, "warning", "DUPLICATE_LINE", "Same item, office, amount and month appears more than once.");
      } else {
        seen.set(dupeKey, id);
      }
    });
  }

  return { lines, issues };
}
