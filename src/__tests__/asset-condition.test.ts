import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isAssetUnserviceable,
  isDisposedAssetStatus,
  resolveAssetCondition,
} from "../lib/asset-condition";

describe("asset condition invariants", () => {
  it("recognizes disposed/retired terminal statuses", () => {
    assert.equal(isDisposedAssetStatus("disposed"), true);
    assert.equal(isDisposedAssetStatus(" Retired "), true);
    assert.equal(isDisposedAssetStatus("available"), false);
    assert.equal(isDisposedAssetStatus(null), false);
  });

  it("a disposed asset always reads unserviceable", () => {
    assert.equal(resolveAssetCondition("serviceable", "disposed"), "unserviceable");
    assert.equal(resolveAssetCondition("Serviceable", "retired"), "unserviceable");
  });

  it("leaves other rows untouched", () => {
    assert.equal(resolveAssetCondition("serviceable", "available"), "serviceable");
    assert.equal(resolveAssetCondition(null, "maintenance"), null);
  });

  it("disposed rows are never issuable", () => {
    assert.equal(isAssetUnserviceable("serviceable", "disposed"), true);
    assert.equal(isAssetUnserviceable("unserviceable", "maintenance"), true);
    assert.equal(isAssetUnserviceable("serviceable", "available"), false);
  });
});
