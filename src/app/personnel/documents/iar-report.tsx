"use client";

import type { DeliveryForInspection, IarRecordRow } from "../inspections/actions";
import { IarSheet, type IarHeader } from "../inspections/components/iar-sheet";

function val(v: string | null | undefined) {
  return v?.trim() ? v.trim() : "";
}

/** The Appendix-50 AIR sheet, shared with the inspections page, for overlays. */
export function IarReportSheet({
  delivery,
  record,
}: {
  delivery: DeliveryForInspection;
  record: IarRecordRow;
}) {
  const inspection = delivery.inspection_data;

  if (record.kind === "attached" && record.iar_image_url) {
    const header: IarHeader = {
      entity: "",
      department: "",
      rcCode: "",
      fundCluster: "",
      iarNo: val(record.iar_no),
      iarDate: record.iar_date ?? "",
      invoiceNo: "",
      invoiceDate: "",
    };
    return (
      <IarSheet
        delivery={delivery}
        header={header}
        inspectorName={record.inspector_name ?? inspection?.inspector_name ?? ""}
        inspectDate={record.inspection_date ?? inspection?.inspection_date ?? ""}
        scanUrl={record.iar_image_url}
      />
    );
  }

  const d = (record.iar_data ?? {}) as Record<string, string>;
  const header: IarHeader = {
    entity: val(d.entity),
    department: val(d.department),
    rcCode: val(d.rcCode),
    fundCluster: val(d.fundCluster),
    iarNo: val(record.iar_no),
    iarDate: record.iar_date ?? "",
    invoiceNo: val(record.iar_invoice_no),
    invoiceDate: record.iar_invoice_date ?? "",
  };

  return (
    <IarSheet
      delivery={delivery}
      header={header}
      inspectorName={record.inspector_name ?? inspection?.inspector_name ?? ""}
      inspectDate={record.inspection_date ?? inspection?.inspection_date ?? ""}
    />
  );
}
