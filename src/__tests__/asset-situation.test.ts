import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assetSituation } from "../lib/asset-situation";

describe("assetSituation", () => {
  it("terminal registry states win over in-flight requests", () => {
    assert.equal(
      assetSituation({ kind: "asset", status: "disposed" }, { pendingTransfer: true }).label,
      "Disposed"
    );
    assert.equal(assetSituation({ kind: "asset", status: "lost" }).tone, "bad");
  });

  it("reflects pending requests and open repair tickets", () => {
    assert.equal(
      assetSituation({ kind: "asset", status: "available" }, { pendingDisposal: true }).label,
      "For disposal"
    );
    assert.equal(
      assetSituation({ kind: "asset", status: "available" }, { openRepair: true }).label,
      "Under repair"
    );
    assert.equal(
      assetSituation({ kind: "asset", status: "available" }, { pendingTransfer: true }).label,
      "For transfer"
    );
    assert.equal(
      assetSituation({ kind: "asset", status: "available" }, { pendingReturn: true }).label,
      "For return"
    );
  });

  it("an assigned item reads as held, and a transferred arrival says so", () => {
    assert.equal(assetSituation({ kind: "asset", status: "available" }).label, "In my hand");
    assert.equal(assetSituation({ kind: "asset", status: "in use" }).label, "In my hand");
    assert.equal(
      assetSituation({ kind: "asset", status: "available" }, { transferredToMe: true }).label,
      "Transferred to me"
    );
    assert.equal(assetSituation({ kind: "asset", status: "maintenance" }).label, "Under repair");
  });

  it("a returned item reads as returned, not in my hand", () => {
    assert.equal(
      assetSituation(
        { kind: "asset", status: "available" },
        { returned: true, notHeld: true }
      ).label,
      "Returned"
    );
    assert.equal(
      assetSituation(
        { kind: "asset", status: "available" },
        { notHeld: true, transferredToMe: true }
      ).label,
      "Not in your custody"
    );
    // Still held (nothing returned by this employee yet).
    assert.equal(
      assetSituation(
        { kind: "asset", status: "available" },
        { returned: true, notHeld: false }
      ).label,
      "In my hand"
    );
  });

  it("stock rows stay consumable", () => {
    assert.equal(assetSituation({ kind: "stock", status: null }).label, "Consumable");
  });
});
