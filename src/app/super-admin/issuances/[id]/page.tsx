import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { browseIssuance, browseRelatedIssuances } from "../../browse/actions";
import { AdminToolbar } from "@/components/super-admin/BrowseTable";
import { fmtDate } from "@/lib/format";
import { issuanceDocLabel } from "@/lib/issuance-rules";
import { IssuancePdfFrame } from "@/components/personnel/IssuancePdfFrame";
import receipt from "@/app/personnel/inspections/components/receipt.module.css";
import acc from "@/app/personnel/issuances/issuance.module.css";

export const metadata: Metadata = {
  title: "PAR / ICS Report (Oversight)",
};

export default async function SuperAdminIssuanceReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [issuance, others] = await Promise.all([
    browseIssuance(id),
    browseRelatedIssuances(id, 10),
  ]);
  if (!issuance) notFound();

  const docTitle = issuanceDocLabel(issuance.doc_type);
  const risNo =
    (issuance.issuance_data as Record<string, string> | null)?.risNo?.trim() ??
    "";

  return (
    <div className={receipt.page}>
      <AdminToolbar backHref="/super-admin/documents" backLabel="Documents" />

      <IssuancePdfFrame
        href={`/api/personnel/issuances/${issuance.id}/pdf`}
        title={`${docTitle} ${issuance.doc_no ?? ""}`.trim()}
      />

      {risNo ? (
        <p className={acc.historyList} style={{ marginTop: "0.5rem" }}>
          Companion{" "}
          <a
            href={`/api/personnel/issuances/${issuance.id}/pdf?doc=ris`}
            target="_blank"
            rel="noreferrer"
          >
            {risNo} (print)
          </a>{" "}
          ·{" "}
          <a href={`/api/personnel/issuances/${issuance.id}/ris-xlsx`}>
            {risNo} (Excel)
          </a>
        </p>
      ) : null}

      {others.length > 0 ? (
        <section className={acc.history} aria-label="Related issuances">
          <h2 className={acc.historyTitle}>
            Related issuances ({others.length})
          </h2>
          <ul className={acc.historyList}>
            {others.map((r) => (
              <li key={r.id} className={acc.historyItem}>
                <Link href={`/super-admin/issuances/${r.id}`}>
                  {r.doc_type}
                  {r.doc_no ? ` ${r.doc_no}` : ""} · {r.employee_name} · {fmtDate(r.created_at)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
