import { getMyIssuanceDetail } from "@/app/employee/actions";
import { requireEmployee } from "@/lib/auth-guard";
import { buildIssuanceWorkbook, buildCompanionRisWorkbook } from "@/lib/issuance-document";
import { PdfUnavailableError, convertXlsxToPdf } from "@/lib/xlsx-to-pdf";
import { etagForText, notModified } from "@/lib/etag";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/employee/issuances/:id/pdf — own PAR/ICS records only, rendered
// with the official spreadsheet template. Order: 401 (anonymous) → 403 (wrong
// role) → 404 (not found / not mine). Never reuses the personnel route.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return new Response("Issuance record not found.", { status: 404 });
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
  if (!r || (r.doc_type !== "PAR" && r.doc_type !== "ICS" && r.doc_type !== "RIS")) {
    return new Response("Issuance record not found.", { status: 404 });
  }

  let workbook: Awaited<ReturnType<typeof buildIssuanceWorkbook>>;
  try {
    const wantsRis = new URL(req.url).searchParams.get("doc") === "ris";
    const risNo = (r.issuance_data as Record<string, string> | null)?.risNo?.trim();
    if (wantsRis && !risNo) {
      return new Response("This issuance has no RIS.", { status: 404 });
    }
    workbook = wantsRis
      ? await buildCompanionRisWorkbook(r)
      : await buildIssuanceWorkbook(r);
  } catch (e) {
    console.error("[employee-issuance-pdf] build failed", e);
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
    console.error("[employee-issuance-pdf] conversion failed", e);
    return new Response("Could not generate the PDF preview.", {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
