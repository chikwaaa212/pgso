import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  currentDocumentYear,
  documentNumberPrefix,
  formatDocumentNumber,
  highestDocumentSequence,
  nextDocumentNumber,
} from "../lib/document-number";

describe("document numbering", () => {
  it("formats PREFIX-YYYY-NNN with three digits", () => {
    assert.strictEqual(documentNumberPrefix("PAR", 2026), "PAR-2026-");
    assert.strictEqual(formatDocumentNumber("PAR", 2026, 1), "PAR-2026-001");
    assert.strictEqual(formatDocumentNumber("ICS", 2026, 14), "ICS-2026-014");
  });

  it("takes the highest number in the same type/year", () => {
    const existing = [
      "PAR-2026-001",
      "PAR-2026-007",
      "PAR-2025-099",
      "ICS-2026-050",
      null,
      "VOL-PAR-2026-900",
    ];
    assert.strictEqual(
      highestDocumentSequence(existing, "PAR-2026-"),
      7
    );
    assert.strictEqual(nextDocumentNumber(existing, "PAR", 2026), "PAR-2026-008");
    assert.strictEqual(nextDocumentNumber(existing, "ICS", 2026), "ICS-2026-051");
    assert.strictEqual(nextDocumentNumber(existing, "RIS", 2026), "RIS-2026-001");
  });

  it("passes 999 without breaking the sort", () => {
    assert.strictEqual(
      nextDocumentNumber(["PAR-2026-999"], "PAR", 2026),
      "PAR-2026-1000"
    );
  });

  it("uses the Philippine year for suggested numbers", () => {
    // 2025-12-31T16:30:00Z is already 2026-01-01 in Manila (UTC+8).
    assert.strictEqual(
      currentDocumentYear(new Date("2025-12-31T16:30:00Z")),
      2026
    );
    assert.strictEqual(
      currentDocumentYear(new Date("2025-06-15T04:00:00Z")),
      2025
    );
  });
});
