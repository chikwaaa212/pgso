'use client';

import { notFound, usePathname } from 'next/navigation';
import { getIarSnapshot } from '../actions';
import { useCachedAction } from '@/hooks/use-cached-action';
import { CLIENT_CACHE_KEYS } from '@/lib/client-cache';
import { ReceiptActions } from './receipt-actions';
import receipt from './receipt.module.css';
import iar from '@/app/personnel/inspections/[id]/iar/iar.module.css';
import { IarRemoveButton } from '@/components/personnel/IarAttach';
import { inspectionHref } from '@/lib/inspection-ref';
import { portalFromPathname } from '@/lib/portal-path';
import { IarSheet, fmtIarDate } from './iar-sheet';

function val(v: string | null | undefined) {
  return v?.trim() ? v.trim() : '';
}

function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-PH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  });
}

function recordTone(result: string | null) {
  if (result === 'passed') return 'ok';
  if (result === 'failed') return 'bad';
  if (result === 'partial') return 'warn';
  return 'info';
}

/**
 * Shared Inspection & Acceptance Report renderer. The full page keeps the
 * toolbar + history; the overlay shows the same sheet without navigation.
 */
export function IarReportView({
  deliveryParam,
  recordParam = null,
  variant = 'page',
}: {
  deliveryParam: string;
  recordParam?: string | null;
  variant?: 'page' | 'overlay';
}) {
  const portal = portalFromPathname(usePathname());
  const { data: snapshot, loading } = useCachedAction(
    `${CLIENT_CACHE_KEYS.iar}:${deliveryParam}:${recordParam ?? ''}`,
    () => getIarSnapshot(deliveryParam),
    { staleTime: 30_000 }
  );

  if (loading) {
    return (
      <p className="py-12 text-center text-sm font-medium text-navy-500">
        Loading AIR / IAR…
      </p>
    );
  }

  const delivery = snapshot?.delivery ?? null;
  if (!delivery) {
    if (variant === 'page') notFound();
    return (
      <p className="py-12 text-center text-sm font-medium text-red-600">
        This AIR / IAR record could not be loaded.
      </p>
    );
  }

  const records = snapshot?.records ?? [];
  const selected = recordParam
    ? (records.find((r) => r.id === recordParam) ?? records[0] ?? null)
    : (records[0] ?? null);

  const inspection = delivery.inspection_data;

  let scanUrl = '';
  let header = {
    entity: '',
    department: '',
    rcCode: '',
    fundCluster: '',
    iarNo: '',
    iarDate: '',
    invoiceNo: '',
    invoiceDate: '',
  };
  let viewInspector = inspection?.inspector_name ?? '';
  let viewInspectDate = inspection?.inspection_date ?? '';

  if (selected) {
    viewInspector = selected.inspector_name ?? viewInspector;
    viewInspectDate = selected.inspection_date ?? viewInspectDate;
    if (selected.kind === 'attached' && selected.iar_image_url) {
      scanUrl = selected.iar_image_url;
    } else {
      const d = (selected.iar_data ?? {}) as Record<string, string>;
      header = {
        entity: val(d.entity),
        department: val(d.department),
        rcCode: val(d.rcCode),
        fundCluster: val(d.fundCluster),
        iarNo: val(selected.iar_no),
        iarDate: selected.iar_date ?? '',
        invoiceNo: val(selected.iar_invoice_no),
        invoiceDate: selected.iar_invoice_date ?? '',
      };
    }
  } else {
    // Legacy AIRs saved before the history feature.
    const savedIar = (inspection?.iar_data ?? {}) as Record<string, string>;
    header = {
      entity: val(savedIar.entity),
      department: val(savedIar.department),
      rcCode: val(savedIar.rcCode),
      fundCluster: val(savedIar.fundCluster),
      iarNo: val(inspection?.iar_no),
      iarDate: inspection?.iar_date ?? '',
      invoiceNo: val(inspection?.iar_invoice_no),
      invoiceDate: inspection?.iar_invoice_date ?? '',
    };
    scanUrl = inspection?.iar_image_url ?? '';
  }

  const view = scanUrl ? 'scan' : 'form';

  const excelParams = new URLSearchParams({
    entity: header.entity,
    department: header.department,
    rcCode: header.rcCode,
    fundCluster: header.fundCluster,
    iarNo: header.iarNo,
    iarDate: header.iarDate,
    invoiceNo: header.invoiceNo,
    invoiceDate: header.invoiceDate,
  });

  const sheet = (
    <IarSheet
      delivery={delivery}
      header={header}
      inspectorName={viewInspector}
      inspectDate={viewInspectDate}
      scanUrl={scanUrl}
      showUnsavedBanner={!inspection}
    />
  );

  if (variant === 'overlay') {
    return sheet;
  }

  return (
    <div className={receipt.page}>
      <ReceiptActions
        deliveryId={delivery.id}
        excelHref={
          view === 'form'
            ? `/api/personnel/inspections/${delivery.id}/air-xlsx?${excelParams.toString()}`
            : undefined
        }
      >
        {view === 'scan' ? (
          <IarRemoveButton
            deliveryId={delivery.id}
            recordId={selected?.id}
            imageUrl={scanUrl}
          />
        ) : null}
      </ReceiptActions>

      {sheet}

      {records.length > 0 ? (
        <section className={iar.history} aria-label="Previous AIRs">
          <h2 className={iar.historyTitle}>
            Previous AIRs ({records.length})
          </h2>
          <ul className={iar.historyList}>
            {records.map((r) => {
              const isCurrent = selected?.id === r.id;
              const result = r.inspection_result
                ? r.inspection_result.charAt(0).toUpperCase() +
                  r.inspection_result.slice(1)
                : '—';
              return (
                <li
                  key={r.id}
                  className={iar.historyItem}
                  data-current={isCurrent}
                >
                  <span
                    className={iar.historyKind}
                    data-kind={r.kind === 'attached' ? 'scan' : 'form'}
                  >
                    {r.kind === 'attached' ? 'Attached' : 'Generated'}
                  </span>
                  <span className={iar.historyMain}>
                    {r.iar_no ?? 'Attached scan'}
                  </span>
                  <span className={iar.historyMeta}>
                    <span
                      className={iar.historyResult}
                      data-tone={recordTone(r.inspection_result)}
                    >
                      {result}
                    </span>
                    {' · '}
                    {r.inspector_name ?? '—'}
                    {' · inspected '}
                    {fmtIarDate(r.inspection_date)}
                  </span>
                  <span className={iar.historyTime}>
                    {r.kind === 'attached' ? 'Attached ' : 'Generated '}
                    {fmtDateTime(r.created_at)}
                  </span>
                  {isCurrent ? (
                    <span className={iar.historyCurrent}>Viewing</span>
                  ) : (
                    <a
                      className={iar.historyView}
                      href={`${inspectionHref(delivery.id, '/iar', portal)}?record=${r.id}`}
                    >
                      View
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
