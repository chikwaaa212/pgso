// Generates the blank, printable AIR template used by the Templates gallery.
// Run: npx tsx scripts/generate-air-template.ts
// Source layout lives in
// public/new templates/split/AIR-Acceptance-and-Inspection-Report.xlsx.
import { BLANK_AIR_INPUT, buildAirWorkbook } from "../src/lib/air-excel.ts";

const OUT = "public/templates/AIR-TEMPLATE.xlsx";

const wb = await buildAirWorkbook(BLANK_AIR_INPUT);
await wb.xlsx.writeFile(OUT);
console.log(`wrote ${OUT}`);
