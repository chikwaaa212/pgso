import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ISSUANCE_THRESHOLD,
  issuanceDocLabel,
  issuanceDocSlug,
  resolveDocType,
  resolveIssuanceDocType,
} from "../lib/issuance-rules";

describe("issuance document rules", () => {
  it("asset amounts keep the ₱50,000 PAR/ICS threshold", () => {
    assert.strictEqual(resolveDocType(ISSUANCE_THRESHOLD), "ICS");
    assert.strictEqual(resolveDocType(ISSUANCE_THRESHOLD + 0.01), "PAR");
    assert.strictEqual(
      resolveIssuanceDocType(["asset"], ISSUANCE_THRESHOLD + 1),
      "PAR"
    );
  });

  it("stock-only lines always use a RIS, whatever the value", () => {
    assert.strictEqual(resolveIssuanceDocType(["stock"], 0), "RIS");
    assert.strictEqual(
      resolveIssuanceDocType(["stock", "stock"], 999_999),
      "RIS"
    );
  });

  it("mixed or unknown lines fall back to the value rule", () => {
    assert.strictEqual(
      resolveIssuanceDocType(["asset", "stock"], ISSUANCE_THRESHOLD + 1),
      "PAR"
    );
    assert.strictEqual(resolveIssuanceDocType([null], 10), "ICS");
    assert.strictEqual(resolveIssuanceDocType([], 10), "ICS");
  });

  it("labels and download slugs cover PAR, ICS and RIS", () => {
    assert.strictEqual(issuanceDocLabel("PAR"), "Property Acknowledgment Receipt");
    assert.strictEqual(issuanceDocLabel("ICS"), "Inventory Custodian Slip");
    assert.strictEqual(issuanceDocLabel("RIS"), "Requisition and Issue Slip");
    assert.strictEqual(issuanceDocSlug("PAR"), "par-xlsx");
    assert.strictEqual(issuanceDocSlug("ICS"), "ics-xlsx");
    assert.strictEqual(issuanceDocSlug("RIS"), "ris-xlsx");
  });
});
