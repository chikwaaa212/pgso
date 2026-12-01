import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BLANK_PAR_INPUT,
  buildParWorkbook,
  type ParExcelInput,
} from "../lib/par-excel";

async function parSheet(input: ParExcelInput) {
  const ws = (await buildParWorkbook(input)).getWorksheet("PAR");
  assert.ok(ws, "PAR worksheet exists");
  return ws;
}

describe("PAR workbook (reference template)", () => {
  it("writes the header and signature fields into the official cells", async () => {
    const ws = await parSheet({
      ...BLANK_PAR_INPUT,
      fundCluster: "GF-0100",
      parNo: "PAR-2026-001",
      receivedName: "END USER",
      receivedPosition: "Prov'l Gov't. Dept. Head",
      receivedDate: "Nov 29, 2026",
      issuedName: "CUSTODIAN",
      issuedPosition: "Supply Officer",
      issuedDate: "Nov 29, 2026",
      items: [
        {
          quantity: 1,
          unit: "pc",
          description: "Laptop",
          propertyNo: "P-1",
          dateAcquired: "Oct 6, 2026",
          unitPrice: 55_000,
          amount: 55_000,
        },
      ],
    });

    assert.equal(ws.getCell("A7").value, "LGU : PROVINCE OF DAVAO ORIENTAL");
    assert.equal(ws.getCell("A8").value, "Fund : GF-0100");
    assert.equal(ws.getCell("H8").value, "PAR-2026-001");
    assert.equal(ws.getCell("D10").value, "Laptop");
    assert.equal(ws.getCell("A24").value, "END USER");
    assert.equal(ws.getCell("E24").value, "CUSTODIAN");
  });

  it("adds a ruled row per item and pushes the footer down", async () => {
    const count = 6; // template ships three item rows
    const items = Array.from({ length: count }, (_, i) => ({
      quantity: i + 1,
      unit: "pc",
      description: `Item ${i + 1}`,
      propertyNo: `P-${i + 1}`,
      dateAcquired: "Oct 6, 2026",
      unitPrice: 100,
      amount: (i + 1) * 100,
    }));

    const ws = await parSheet({
      ...BLANK_PAR_INPUT,
      items,
      receivedName: "END USER",
      issuedName: "CUSTODIAN",
    });

    const extraRows = count - 3;
    for (let i = 0; i < count; i++) {
      const row = 10 + i;
      assert.equal(ws.getCell(`D${row}`).value, `Item ${i + 1}`);
      assert.equal(ws.getCell(`B${row}`).value, i + 1);
      assert.equal(ws.getCell(`H${row}`).value, `${(i + 1) * 100}.00`);
    }

    // The signature block moved below every item line instead of overlapping.
    const lastItemRow = 10 + count - 1;
    const receivedNameRow = 24 + extraRows;
    assert.ok(lastItemRow < 13 + extraRows, "items do not overlap the footer");
    assert.equal(ws.getCell(`A${receivedNameRow}`).value, "END USER");
    assert.equal(ws.getCell(`E${receivedNameRow}`).value, "CUSTODIAN");
    assert.equal(ws.pageSetup.printArea, `A1:H${31 + extraRows}`);
  });
});
