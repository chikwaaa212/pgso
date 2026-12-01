import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BLANK_ICS_INPUT,
  ICS_ITEM_ROWS,
  buildIcsWorkbook,
  type IcsExcelInput,
} from "../lib/ics-excel";

async function icsSheet(input: IcsExcelInput) {
  const ws = (await buildIcsWorkbook(input)).getWorksheet("ICS");
  assert.ok(ws, "ICS worksheet exists");
  return ws;
}

describe("ICS workbook (reference template)", () => {
  it("writes the header fields into the official template cells", async () => {
    const ws = await icsSheet({
      ...BLANK_ICS_INPUT,
      entity: "PROVINCE OF DAVAO ORIENTAL",
      fundCluster: "GF-0100",
      icsNo: "ICS-2026-001",
      docDate: "Nov 29, 2026",
    });

    assert.equal(ws.getCell("A7").value, "LGU:  PROVINCE OF DAVAO ORIENTAL");
    assert.equal(ws.getCell("A8").value, "Fund : GF-0100");
    assert.equal(ws.getCell("G8").value, "ICS No : ICS-2026-001");

    // The reference header row: Qty · Unit · Description · Inventory Item No.
    // · Date Acquired · Amount (Unit Cost / Total Cost) · Estimated Useful Life
    assert.equal(ws.getCell("A10").value, "Qty.");
    assert.equal(ws.getCell("C10").value, "Description");
    assert.equal(ws.getCell("D10").value, "Inventory Item No.");
    assert.equal(ws.getCell("E10").value, "Date Acquired");
    assert.equal(ws.getCell("F10").value, "Amount");
    assert.equal(ws.getCell("F11").value, "Unit Cost");
    assert.equal(ws.getCell("G11").value, "Total Cost");
    assert.equal(ws.getCell("H10").value, "Estimated Useful Life");

    // Every ruled line exists even when the issuance has fewer items.
    for (let i = 0; i < ICS_ITEM_ROWS; i++) {
      const row = 12 + i;
      for (const col of ["A", "B", "C", "D", "E", "F", "G", "H"]) {
        assert.equal(
          ws.getCell(`${col}${row}`).border?.top?.style,
          "thin",
          `${col}${row} is ruled`
        );
      }
    }
  });

  it("maps the supplier block and both signature columns", async () => {
    const ws = await icsSheet({
      ...BLANK_ICS_INPUT,
      supplier: "LAPTOP PC OUTLET",
      invoiceNo: "12967",
      invoiceDate: "Oct 6, 2026",
      poNo: "PO-1",
      poDate: "Oct 1, 2026",
      prNo: "PR-1",
      prDate: "Sep 30, 2026",
      accountCode: "5-02-03-010",
      receivedFromName: "DANILO A. CONDE, PME, MPA",
      receivedFromPosition: "OIC - Prov'l Gov't. Asst. Dept. Head - PGSO",
      receivedFromDate: "Nov 29, 2026",
      receivedByName: "END USER",
      receivedByPosition: "Prov'l Gov't. Dept. Head",
      receivedByDate: "Nov 29, 2026",
    });

    assert.equal(ws.getCell("C23").value, "LAPTOP PC OUTLET");
    assert.equal(ws.getCell("C24").value, "12967");
    assert.equal(ws.getCell("E24").value, "Oct 6, 2026");
    assert.equal(ws.getCell("C25").value, "PO-1");
    assert.equal(ws.getCell("E25").value, "Oct 1, 2026");
    assert.equal(ws.getCell("C26").value, "PR-1");
    assert.equal(ws.getCell("E26").value, "Sep 30, 2026");
    assert.equal(ws.getCell("C27").value, "5-02-03-010");

    // The label and value read as one continuous row (client request): no
    // vertical rule between the supplier/invoice/PO/PR/account labels and the
    // values, and every label cell spans A:B.
    for (const row of [23, 24, 25]) {
      assert.ok(
        (ws.model.merges ?? []).includes(`A${row}:B${row}`),
        `A${row}:B${row} is merged`
      );
    }
    for (const row of [23, 24, 25, 26, 27]) {
      assert.equal(ws.getCell(`B${row}`).border?.right, undefined);
      assert.equal(ws.getCell(`C${row}`).border?.left, undefined);
    }

    assert.equal(ws.getCell("A28").value, "Received  by:");
    assert.equal(ws.getCell("D28").value, "Issued by: ");
    assert.equal(ws.getCell("A31").value, "END USER");
    assert.equal(ws.getCell("D31").value, "DANILO A. CONDE, PME, MPA");
    assert.equal(ws.getCell("A34").value, "Prov'l Gov't. Dept. Head");
    assert.equal(
      ws.getCell("D34").value,
      "OIC - Prov'l Gov't. Asst. Dept. Head - PGSO"
    );
    // Dates sit on the ruled line above the printed "Date" label.
    assert.equal(ws.getCell("A36").value, "Nov 29, 2026");
    assert.equal(ws.getCell("D36").value, "Nov 29, 2026");
    assert.equal(ws.getCell("A37").value, "Date");
    assert.equal(ws.getCell("D37").value, "Date");
  });

  it("writes every line and moves the footer below extra rows", async () => {
    const count = ICS_ITEM_ROWS + 3;
    const items = Array.from({ length: count }, (_, i) => ({
      quantity: i + 1,
      unit: "pc",
      unitCost: 100,
      totalCost: (i + 1) * 100,
      description: `Item ${i + 1}`,
      inventoryItemNo: `INV-${i + 1}`,
      dateAcquired: "Oct 6, 2026",
      estUsefulLife: "5",
    }));

    const ws = await icsSheet({
      ...BLANK_ICS_INPUT,
      receivedFromName: "CUSTODIAN",
      receivedByName: "END USER",
      items,
    });

    const lastItemRow = 12 + count - 1;
    assert.equal(ws.getCell(`A${lastItemRow}`).value, count);
    assert.equal(ws.getCell(`C${lastItemRow}`).value, `Item ${count}`);
    assert.equal(ws.getCell(`E${lastItemRow}`).value, "Oct 6, 2026");
    assert.equal(ws.getCell(`F${lastItemRow}`).value, 100);
    assert.equal(ws.getCell(`H${lastItemRow}`).value, "5");

    const footerRow = 15 + (count - ICS_ITEM_ROWS);
    assert.ok(lastItemRow < footerRow, "items do not overlap the signatures");
    assert.equal(ws.getCell(`C${footerRow}`).value, "x-x-x Nothing followsx-x-x");
    assert.equal(ws.getCell(`E${footerRow}`).value, "TOTAL");
    assert.equal(ws.getCell(`A${footerRow + 13}`).value, "Received  by:");
    assert.equal(ws.getCell(`D${footerRow + 13}`).value, "Issued by: ");
    assert.equal(ws.getCell(`A${footerRow + 16}`).value, "END USER");
    assert.equal(ws.getCell(`D${footerRow + 16}`).value, "CUSTODIAN");
  });

  it("keeps the signature block's ruled box intact after extra item rows", async () => {
    const count = ICS_ITEM_ROWS + 3;
    const items = Array.from({ length: count }, (_, i) => ({
      quantity: 1,
      unit: "pc",
      unitCost: 100,
      totalCost: 100,
      description: `Item ${i + 1}`,
      inventoryItemNo: `INV-${i + 1}`,
      dateAcquired: "Oct 6, 2026",
      estUsefulLife: "5",
    }));

    const ws = await icsSheet({
      ...BLANK_ICS_INPUT,
      receivedFromName: "CUSTODIAN",
      receivedByName: "END USER",
      items,
    });

    // Merged ranges render from their master cell, so read the border there.
    const borderOn = (address: string, side: "left" | "right" | "top" | "bottom") => {
      const cell = ws.getCell(address);
      const target = cell.master ? ws.getCell(cell.master.address) : cell;
      return target.border?.[side]?.style;
    };

    // The footer moved down by the extra rows; the signature block keeps its
    // centre divider (C right or D left) and the form's right edge on every
    // row — merging used to drop them and print a broken vertical line.
    const signatureStart = 28 + (count - ICS_ITEM_ROWS);
    for (let r = signatureStart; r < signatureStart + 10; r++) {
      assert.ok(
        borderOn(`C${r}`, "right") === "thin" ||
          borderOn(`D${r}`, "left") === "thin",
        `centre divider is ruled on row ${r}`
      );
      assert.equal(borderOn(`H${r}`, "right"), "thin", `right edge is ruled on row ${r}`);
    }
  });
});
