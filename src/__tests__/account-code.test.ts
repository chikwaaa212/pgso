import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ACCOUNT_CODE_PREFIX,
  isAccountCode,
  randomAccountCode,
} from "../lib/account-code";

describe("system account codes", () => {
  it("generates the AST/STK block template", () => {
    assert.equal(ACCOUNT_CODE_PREFIX.asset, "AST");
    assert.equal(ACCOUNT_CODE_PREFIX.stock, "STK");

    const asset = randomAccountCode("asset");
    const stock = randomAccountCode("stock");
    assert.match(asset, /^AST-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.match(stock, /^STK-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  });

  it("avoids ambiguous characters", () => {
    for (let i = 0; i < 100; i += 1) {
      const body = randomAccountCode("stock").slice(4);
      assert.doesNotMatch(body, /[0O1I]/);
    }
  });

  it("is random, not sequential", () => {
    const codes = new Set(
      Array.from({ length: 50 }, () => randomAccountCode("asset"))
    );
    assert.equal(codes.size, 50);
  });

  it("recognises new and legacy codes for the right kind", () => {
    const asset = randomAccountCode("asset");
    assert.ok(isAccountCode("asset", asset));
    assert.ok(isAccountCode("asset", asset.toLowerCase()));
    // Legacy sequential codes stay valid so existing rows can be edited.
    assert.ok(isAccountCode("asset", "AST-000-00-01"));
    assert.ok(isAccountCode("stock", "STK-001-23-45"));

    assert.ok(!isAccountCode("asset", randomAccountCode("stock")));
    assert.ok(!isAccountCode("asset", "AST-123-456"));
    assert.ok(!isAccountCode("stock", ""));
  });
});
