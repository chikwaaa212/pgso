import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AIR_ITEM_ROWS,
  BLANK_AIR_INPUT,
  buildAirWorkbook,
  type AirExcelInput,
} from "../lib/air-excel";

async function airSheet(input: AirExcelInput) {
  const ws = (await buildAirWorkbook(input)).getWorksheet("ACCEPTANCE ");
  assert.ok(ws, "AIR worksheet exists");
  return ws;
}

describe("AIR workbook (Acceptance template)", () => {
  it("writes the header fields into the official template cells", async () => {
    const ws = await airSheet({
      ...BLANK_AIR_INPUT,
      entity: "PROVINCE OF DAVAO ORIENTAL",
      fundCluster: "GF-0100",
      supplier: "Supplier Test",
      poNoDate: "PO-STK-0023 / Nov 26, 2026",
      department: "PGSO",
      iarNo: "IAR-2026-003",
      iarDate: "Nov 26, 2026",
      invoiceNo: "INV-2026-003",
    });

    assert.equal(ws.getCell("A4").value, "LGU : PROVINCE OF DAVAO ORIENTAL");
    assert.equal(ws.getCell("D4").value, "Fund  : GF-0100");
    assert.equal(ws.getCell("B6").value, "Supplier Test");
    assert.equal(ws.getCell("E6").value, "IAR-2026-003");
    assert.equal(ws.getCell("B7").value, "PO-STK-0023 / Nov 26, 2026");
    assert.equal(ws.getCell("E7").value, "Nov 26, 2026");
    assert.equal(
      ws.getCell("A8").value,
      " Requisitioning Office/Dept. : PGSO"
    );
    assert.equal(ws.getCell("E8").value, "INV-2026-003");

    // Six ruled columns: Stock/Property No. · Description · Unit · Quantity ·
    // Unit Cost · Total Cost.
    assert.equal(ws.getCell("A11").value, "Stock/ Property No.");
    assert.equal(ws.getCell("B11").value, "Description");
    assert.equal(ws.getCell("C11").value, "Unit");
    assert.equal(ws.getCell("D11").value, "Quantity");
    assert.equal(ws.getCell("E11").value, "Unit Cost");
    assert.equal(ws.getCell("F11").value, "Total Cost");
  });

  it("keeps the ruled minimum rows even for a short delivery", async () => {
    const ws = await airSheet(BLANK_AIR_INPUT);

    for (let i = 0; i < AIR_ITEM_ROWS; i++) {
      const row = 12 + i;
      for (const col of ["A", "B", "C", "D", "E", "F"]) {
        assert.equal(
          ws.getCell(`${col}${row}`).border?.top?.style,
          "thin",
          `${col}${row} is ruled`
        );
      }
    }

    // The footer never collides with the last ruled line.
    const footerRow = 15 + (AIR_ITEM_ROWS - 3);
    assert.equal(ws.getCell(`A${footerRow}`).value, "Purpose:");
    assert.ok(12 + AIR_ITEM_ROWS - 1 < footerRow);
  });

  it("checks the Inspection box only when the verdict passed", async () => {
    const extra = AIR_ITEM_ROWS - 3;
    const checkCell = `C${20 + extra}`;
    const expected = "Inspected, verified and found in order as to quantity and specifications";

    const passed = await airSheet({
      ...BLANK_AIR_INPUT,
      inspectionPassed: true,
    });
    assert.equal(passed.getCell(checkCell).value, `☑  ${expected}`);

    const returned = await airSheet({
      ...BLANK_AIR_INPUT,
      inspectionPassed: false,
    });
    assert.equal(returned.getCell(checkCell).value, `☐  ${expected}`);
  });

  it("writes every line and pushes the footer down for 20+ items", async () => {
    const count = 25;
    const items = Array.from({ length: count }, (_, i) => ({
      stockNo: `STK-${i + 1}`,
      description: `Item ${i + 1}`,
      unit: "piece",
      qty: i + 1,
      unitCost: 100,
    }));

    const ws = await airSheet({
      ...BLANK_AIR_INPUT,
      items,
      inspectorName: "Inspector Test",
      custodianName: "Custodian Test",
      dateInspected: "Nov 26, 2026",
      dateReceived: "Nov 26, 2026",
      complete: true,
      inspectionPassed: true,
    });

    const lastItemRow = 12 + count - 1;
    assert.equal(ws.getCell(`A${lastItemRow}`).value, `STK-${count}`);
    assert.equal(ws.getCell(`B${lastItemRow}`).value, `Item ${count}`);
    assert.equal(ws.getCell(`D${lastItemRow}`).value, count);
    assert.equal(ws.getCell(`E${lastItemRow}`).value, 100);
    assert.equal(
      (ws.getCell(`F${lastItemRow}`).value as { result?: number }).result,
      count * 100
    );

    const extra = count - 3;
    const footerRow = 15 + extra;
    assert.equal(ws.getCell(`A${footerRow}`).value, "Purpose:");
    assert.equal(ws.getCell(`A${footerRow + 2}`).value, "ACCEPTANCE");
    assert.equal(ws.getCell(`C${footerRow + 2}`).value, "INSPECTION");
    assert.equal(ws.getCell(`A${25 + extra}`).value, "Custodian Test");
    assert.equal(ws.getCell(`C${25 + extra}`).value, "Inspector Test");
    assert.ok(lastItemRow < footerRow, "items do not overlap the footer");
  });
});
