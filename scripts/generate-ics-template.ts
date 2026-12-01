// Generates the blank, printable ICS template used for issuance downloads.
// Run: npx tsx scripts/generate-ics-template.ts
// Layout lives in public/templates/ICS.xlsx (single source of truth).
import { BLANK_ICS_INPUT, buildIcsWorkbook } from "../src/lib/ics-excel.ts";

const OUT = "public/templates/ICS-TEMPLATE.xlsx";

const wb = await buildIcsWorkbook(BLANK_ICS_INPUT);
await wb.xlsx.writeFile(OUT);
console.log(`wrote ${OUT}`);
