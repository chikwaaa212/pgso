import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { assetTagHref, parseAssetTagRef } from "../lib/asset-tag";

const ID = "11111111-2222-3333-4444-555555555555";

describe("parseAssetTagRef", () => {
  it("recognizes the asset tag URL the system generates", () => {
    assert.deepEqual(parseAssetTagRef(`http://localhost:3000/personnel/assets/${ID}`), {
      id: ID,
      kind: "asset",
    });
  });

  it("recognizes the tracked-piece tag URL", () => {
    assert.deepEqual(
      parseAssetTagRef(`https://pgso.example.gov.ph/personnel/assets/unit/${ID}`),
      { id: ID, kind: "unit" }
    );
  });

  it("recognizes the stock tag URL the system generates", () => {
    assert.deepEqual(
      parseAssetTagRef(`http://localhost:3000/personnel/stocks/${ID}`),
      { id: ID, kind: "stock" }
    );
  });

  it("still recognizes the legacy stock alias and super-admin stock paths", () => {
    assert.deepEqual(
      parseAssetTagRef(`http://localhost:3000/personnel/assets/stock/${ID}`),
      { id: ID, kind: "stock" }
    );
    assert.deepEqual(
      parseAssetTagRef(`http://localhost:3000/super-admin/assets/stock/${ID}`),
      { id: ID, kind: "stock" }
    );
  });

  it("recognizes the explicit JSON payload", () => {
    assert.deepEqual(
      parseAssetTagRef(JSON.stringify({ kind: "PGSO-ASSET", id: ID })),
      { id: ID, kind: "asset" }
    );
    assert.deepEqual(
      parseAssetTagRef(
        JSON.stringify({ kind: "PGSO-ASSET", id: ID, source: "stock" })
      ),
      { id: ID, kind: "stock" }
    );
  });

  it("ignores unrelated codes", () => {
    assert.equal(parseAssetTagRef("https://example.com/not-an-asset"), null);
    assert.equal(
      parseAssetTagRef(JSON.stringify({ kind: "PGSO-REQUEST", id: ID })),
      null
    );
  });
});

describe("assetTagHref", () => {
  it("round-trips through the generated stock URL", () => {
    const href = assetTagHref({ id: ID, kind: "stock" }, false);
    assert.equal(href, `/personnel/stocks/${ID}`);
    assert.deepEqual(parseAssetTagRef(`http://localhost:3000${href}`), {
      id: ID,
      kind: "stock",
    });
  });
});
