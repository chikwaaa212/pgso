import { getIssuance } from "@/app/personnel/issuances/actions";
import { buildRisWorkbook } from "@/lib/ris-excel";
import { buildRisInput } from "@/lib/issuance-document";
import { denyIssuanceDownload } from "../guard";
import { createClient } from "@/lib/supabase/server";
import prisma from "@/lib/prisma";
import { PERSONNEL_API_ROLES, isUuid, resolveApiAccess } from "@/lib/api-guard";

export const runtime = "nodejs";

function fileName(part: string) {
  return part.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "RIS";
}

// GET /api/personnel/issuances/:id/ris-xlsx — the official Requisition and
// Issue Slip template filled with this stock issuance. Guard order:
// UUID → 401 (anonymous) → 403 (wrong role) → 404 (not found / not mine /
// wrong type). Row-level isolation comes from the scoped getIssuance lookup
// below (created_by = caller for personnel, all rows for super_admin).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isUuid(id)) {
    return new Response("RIS record not found.", { status: 404 });
  }
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const profile = user
      ? await prisma.profile
          .findUnique({ where: { id: user.id }, select: { role: true, status: true } })
          .catch(() => null)
      : null;
    const access = resolveApiAccess(
      { userId: user?.id ?? null, role: profile?.role ?? null, status: profile?.status ?? null },
      PERSONNEL_API_ROLES
    );
    if (access === 401) return new Response("Unauthorized.", { status: 401 });
    if (access === 403) return new Response("Forbidden.", { status: 403 });
  } catch {
    return new Response("Unauthorized.", { status: 401 });
  }
  const r = await getIssuance(id);
  if (!r || r.doc_type !== "RIS") {
    return new Response("RIS record not found.", { status: 404 });
  }
  const denied = await denyIssuanceDownload(r.employee_id);
  if (denied) return denied;
  const wb = await buildRisWorkbook(buildRisInput(r));

  const raw = await wb.xlsx.writeBuffer();
  const body = new Uint8Array(raw as ArrayBuffer);
  const name = fileName(`RIS-${r.doc_no?.trim() || r.id.slice(0, 8).toUpperCase()}`);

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
