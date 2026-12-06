import { getMyIssuanceDetail } from "@/app/employee/actions";
import { buildRisWorkbook } from "@/lib/ris-excel";
import {
  buildRisInput,
  buildCompanionRisWorkbook,
} from "@/lib/issuance-document";
import { requireEmployee } from "@/lib/auth-guard";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fileName(part: string) {
  return part.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "RIS";
}

// GET /api/employee/issuances/:id/ris-xlsx — own RIS records only.
// Order: 401 (anonymous) → 403 (wrong role) → 404 (not found / not mine /
// wrong type). Never reuses the personnel route; the lookup is scoped by
// employee_id server-side via getMyIssuanceDetail.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return new Response("RIS record not found.", { status: 404 });
  }
  try {
    await requireEmployee();
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.startsWith("Forbidden")) {
      return new Response("Forbidden.", { status: 403 });
    }
    return new Response("Unauthorized.", { status: 401 });
  }
  const r = await getMyIssuanceDetail(id);
  if (!r) {
    return new Response("RIS record not found.", { status: 404 });
  }
  const risNo = (r.issuance_data as Record<string, string> | null)?.risNo?.trim();
  const isGenuineRis = r.doc_type === "RIS";
  if (!isGenuineRis && !risNo) {
    return new Response("RIS record not found.", { status: 404 });
  }

  let raw: ArrayBuffer;
  let docNo: string;
  if (isGenuineRis) {
    const wb = await buildRisWorkbook(buildRisInput(r));
    raw = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    docNo = r.doc_no?.trim() || r.id.slice(0, 8).toUpperCase();
  } else {
    const wb = await buildCompanionRisWorkbook(r);
    raw = wb.buffer.buffer.slice(
      wb.buffer.byteOffset,
      wb.buffer.byteOffset + wb.buffer.byteLength
    ) as ArrayBuffer;
    docNo = risNo!;
  }
  const body = new Uint8Array(raw);
  const name = fileName(`RIS-${docNo}`);

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
