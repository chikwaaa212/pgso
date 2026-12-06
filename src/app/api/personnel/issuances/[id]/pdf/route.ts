import { getIssuance } from "@/app/personnel/issuances/actions";
import { denyIssuanceDownload } from "../guard";
import { createClient } from "@/lib/supabase/server";
import prisma from "@/lib/prisma";
import { PERSONNEL_API_ROLES, isUuid, resolveApiAccess } from "@/lib/api-guard";
import { buildIssuanceWorkbook, buildCompanionRisWorkbook } from "@/lib/issuance-document";
import {
  PdfUnavailableError,
  convertXlsxToPdf,
} from "@/lib/xlsx-to-pdf";
import { etagForText, notModified } from "@/lib/etag";

export const runtime = "nodejs";

// GET /api/personnel/issuances/:id/pdf — the filled PAR/ICS workbook rendered
// to PDF by the spreadsheet engine, so the printed preview is byte-for-byte
// the client's official template (logo, borders, merges).
//
// Guard order: UUID → 401 (anonymous) → 403 (wrong role) → 404 (not found /
// not mine). Row-level isolation comes from the scoped getIssuance lookup
// (created_by = caller for personnel, all rows for super_admin).
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!isUuid(id)) {
    return new Response("Issuance record not found.", { status: 404 });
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
  if (
    !r ||
    (r.doc_type !== "PAR" && r.doc_type !== "ICS" && r.doc_type !== "RIS")
  ) {
    return new Response("Issuance record not found.", { status: 404 });
  }
  const denied = await denyIssuanceDownload(r.employee_id);
  if (denied) return denied;

  // `?doc=ris` prints the companion Risk saved on a PAR/ICS record (the RIS
  // second step). Genuine RIS records print their own form without the param.
  const wantsRis = new URL(req.url).searchParams.get("doc") === "ris";
  const risNo = (r.issuance_data as Record<string, string> | null)?.risNo?.trim();
  if (wantsRis && !risNo) {
    return new Response("This issuance has no RIS.", { status: 404 });
  }

  let workbook: Awaited<ReturnType<typeof buildIssuanceWorkbook>>;
  try {
    workbook = wantsRis
      ? await buildCompanionRisWorkbook(r)
      : await buildIssuanceWorkbook(r);
  } catch (e) {
    console.error("[issuance-pdf] build failed", e);
    return new Response("Could not build this document.", {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const etag = etagForText(workbook.signature);
  const cached = notModified(req, etag);
  if (cached) return cached;

  try {
    const pdf = await convertXlsxToPdf(workbook.buffer, workbook.signature);
    return new Response(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${workbook.baseName}.pdf"`,
        "Cache-Control": "private, max-age=600",
        ETag: etag,
      },
    });
  } catch (e) {
    if (e instanceof PdfUnavailableError) {
      return new Response("PDF preview is not available on this server.", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }
    console.error("[issuance-pdf] conversion failed", e);
    return new Response("Could not generate the PDF preview.", {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
