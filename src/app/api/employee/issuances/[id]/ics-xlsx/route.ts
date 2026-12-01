import { getMyIssuanceDetail } from "@/app/employee/actions";
import { buildIcsWorkbook } from "@/lib/ics-excel";
import { buildIcsInput } from "@/lib/issuance-document";
import { requireEmployee } from "@/lib/auth-guard";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fileName(part: string) {
  return part.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "ICS";
}

// GET /api/employee/issuances/:id/ics-xlsx — own ICS records only.
// Order: 401 (anonymous) → 403 (wrong role) → 404 (not found / not mine /
// wrong type). Never reuses the personnel route; the lookup is scoped by
// employee_id server-side via getMyIssuanceDetail.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return new Response("ICS record not found.", { status: 404 });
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
  if (!r || r.doc_type !== "ICS") {
    return new Response("ICS record not found.", { status: 404 });
  }
  const wb = await buildIcsWorkbook(buildIcsInput(r));

  const raw = await wb.xlsx.writeBuffer();
  const body = new Uint8Array(raw as ArrayBuffer);
  const name = fileName(`ICS-${r.doc_no?.trim() || r.id.slice(0, 8).toUpperCase()}`);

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
