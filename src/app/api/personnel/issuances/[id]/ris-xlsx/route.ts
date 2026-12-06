import { getIssuance } from "@/app/personnel/issuances/actions";
import { buildRisWorkbook } from "@/lib/ris-excel";
import {
  buildRisInput,
  buildCompanionRisWorkbook,
} from "@/lib/issuance-document";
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
  if (!r) {
    return new Response("RIS record not found.", { status: 404 });
  }
  const risNo = (r.issuance_data as Record<string, string> | null)?.risNo?.trim();
  // Genuine RIS records print their own form; PAR/ICS records print the
  // companion RIS captured on the second dialog step.
  const isGenuineRis = r.doc_type === "RIS";
  if (!isGenuineRis && !risNo) {
    return new Response("RIS record not found.", { status: 404 });
  }
  const denied = await denyIssuanceDownload(r.employee_id);
  if (denied) return denied;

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
