import type { DeliveryForInspection } from '../actions';
import iar from '@/app/personnel/inspections/[id]/iar/iar.module.css';

export interface IarHeader {
  entity: string;
  department: string;
  rcCode: string;
  fundCluster: string;
  iarNo: string;
  iarDate: string;
  invoiceNo: string;
  invoiceDate: string;
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** `en-PH` short date (e.g. "Nov 26, 2026") in Manila time. */
export function fmtIarDate(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'Asia/Manila',
  }).formatToParts(d);
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  const year = parts.find((p) => p.type === 'year')?.value ?? '';
  return MONTHS.includes(month) ? `${month} ${day}, ${year}` : '';
}

function val(v: string | null | undefined) {
  return v?.trim() ? v.trim() : '';
}

function peso(n: number | null) {
  if (n == null) return '';
  return n.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function Box({ checked }: { checked: boolean }) {
  return (
    <span className={iar.checkbox} aria-hidden="true">
      {checked ? '✓' : ''}
    </span>
  );
}

/**
 * Ruled Appendix 50 "Acceptance and Inspection Report" sheet, shared by the
 * inspections page/overlay and the documents overlay so every portal prints the
 * same form. The item table never truncates: deliveries with 20+ lines simply
 * grow more rows (a ruled minimum keeps the blank form looking official).
 */
export function IarSheet({
  delivery,
  header,
  inspectorName,
  inspectDate,
  scanUrl = '',
  showUnsavedBanner = false,
  minRows = 10,
}: {
  delivery: DeliveryForInspection;
  header: IarHeader;
  inspectorName: string;
  inspectDate: string;
  scanUrl?: string;
  showUnsavedBanner?: boolean;
  minRows?: number;
}) {
  const deliveryRef = delivery.id.slice(0, 8).toUpperCase();
  const inspection = delivery.inspection_data;
  const itemChecks = inspection?.item_checks ?? [];
  const checkFor = (itemId: string) =>
    itemChecks.find((c) => c.itemId === itemId);

  const rows = delivery.items.map((item) => {
    const check = checkFor(item.id);
    const qty = check?.actualQty ?? item.quantity;
    const unitCost = item.unit_cost ?? null;
    return {
      key: item.id,
      stockNo: val(delivery.account_code),
      description: item.item_name,
      unit: item.unit ?? '',
      qty,
      unitCost: peso(unitCost),
      totalCost: unitCost != null ? peso(unitCost * qty) : '',
    };
  });

  // Keep a ruled minimum, but never truncate: 20+ items grow the table (and
  // print onto additional pages, repeating the header).
  const blanks = Math.max(0, minRows - rows.length);

  const poDate = delivery.po_reference
    ? `${delivery.po_reference}${delivery.date_delivered ? ` / ${fmtIarDate(delivery.date_delivered)}` : ''}`
    : fmtIarDate(delivery.date_delivered);

  const passed =
    (inspection?.result ?? delivery.inspection_status) === 'passed';
  // A passed inspection means every PO quantity was received in full, so the
  // delivery is Complete for acceptance even when `delivery_status` hasn't been
  // flipped on the delivery row yet.
  const complete =
    passed || delivery.delivery_status === 'complete';
  const partial = !complete && delivery.delivery_status === 'partial';

  if (scanUrl) {
    return (
      <figure className={iar.scanWrap}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={scanUrl}
          alt={`Attached IAR scan for delivery ${deliveryRef}`}
          className={iar.scanImg}
          loading="lazy"
          decoding="async"
        />
        <figcaption className={iar.scanCap}>
          Attached IAR scan{header.iarNo ? ` — ${header.iarNo}` : ''} ·{' '}
          <a href={scanUrl} target="_blank" rel="noreferrer">
            Open full size
          </a>
        </figcaption>
      </figure>
    );
  }

  return (
    <>
      {showUnsavedBanner ? (
        <p className={iar.unsavedBanner} role="alert">
          No saved inspection for this delivery yet — Date Inspected and the
          Inspection Officer will be blank. Go back and click Record Inspection
          first.
        </p>
      ) : null}

      <article
        className={iar.airSheet}
        aria-label="Acceptance and Inspection Report"
      >
        <p className={iar.appendix}>Appendix 50</p>
        <h1 className={iar.title}>ACCEPTANCE AND INSPECTION REPORT</h1>

        <div className={iar.topBar}>
          <p className={iar.topBarItem}>
            <span className={iar.topBarLabel}>LGU :</span>
            <span className={iar.topBarValue}>
              {header.entity || 'PROVINCE OF DAVAO ORIENTAL'}
            </span>
          </p>
          <p className={iar.topBarItem}>
            <span className={iar.topBarLabel}>Fund :</span>
            <span className={iar.topBarValue}>{header.fundCluster}</span>
          </p>
        </div>

        <div className={iar.headerGrid}>
          <div className={iar.headerColLeft}>
            <div className={iar.field}>
              <span className={iar.fieldLabel}>Supplier :</span>
              <span className={iar.fieldValue}>{val(delivery.supplier)}</span>
            </div>
            <div className={iar.field}>
              <span className={iar.fieldLabel}>PO No./Date :</span>
              <span className={iar.fieldValue}>{val(poDate)}</span>
            </div>
            <div className={iar.field}>
              <span className={iar.fieldLabel}>
                Requisitioning Office/Dept. :
              </span>
              <span className={iar.fieldValue}>{header.department}</span>
            </div>
            <div className={iar.field}>
              <span className={iar.fieldLabel} aria-hidden="true">
                &nbsp;
              </span>
              <span className={iar.fieldValue}>&nbsp;</span>
            </div>
          </div>

          <div className={iar.headerColRight}>
            <div className={iar.field}>
              <span className={iar.fieldLabel}>AIR No. :</span>
              <span className={iar.fieldValue}>{header.iarNo}</span>
            </div>
            <div className={iar.field}>
              <span className={iar.fieldLabel}>Date :</span>
              <span className={iar.fieldValue}>
                {fmtIarDate(header.iarDate)}
              </span>
            </div>
            <div className={iar.field}>
              <span className={iar.fieldLabel}>Invoice No. :</span>
              <span className={iar.fieldValue}>{header.invoiceNo}</span>
            </div>
            <div className={iar.field}>
              <span className={iar.fieldLabel}>Date :</span>
              <span className={iar.fieldValue}>
                {fmtIarDate(header.invoiceDate)}
              </span>
            </div>
          </div>
        </div>

        <table className={iar.itemsTable}>
          <thead>
            <tr>
              <th className={`${iar.cellCenter} ${iar.cellStock}`}>
                Stock/
                <br />
                Property No.
              </th>
              <th className={iar.cellDesc}>Description</th>
              <th className={`${iar.cellCenter} ${iar.cellUnit}`}>Unit</th>
              <th className={`${iar.cellCenter} ${iar.cellQty}`}>Quantity</th>
              <th className={`${iar.cellRight} ${iar.cellCost}`}>Unit Cost</th>
              <th className={`${iar.cellRight} ${iar.cellTotal}`}>
                Total Cost
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td className={iar.cellCenter}>{r.stockNo}</td>
                <td>{r.description}</td>
                <td className={iar.cellCenter}>{r.unit}</td>
                <td className={iar.cellCenter}>{r.qty}</td>
                <td className={iar.cellRight}>{r.unitCost}</td>
                <td className={iar.cellRight}>{r.totalCost}</td>
              </tr>
            ))}
            {Array.from({ length: blanks }).map((_, i) => (
              <tr key={`blank-${i}`}>
                <td>&nbsp;</td>
                <td>&nbsp;</td>
                <td>&nbsp;</td>
                <td>&nbsp;</td>
                <td>&nbsp;</td>
                <td>&nbsp;</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className={iar.purpose}>
          <span className={iar.purposeLabel}>Purpose:</span>
          <span className={iar.purposeValue}>&nbsp;</span>
        </div>

        <div className={iar.bottomGrid}>
          <section className={iar.bottomLeft}>
            <p className={iar.bottomTitle}>ACCEPTANCE</p>
            <div className={iar.bottomBody}>
              <div className={iar.field}>
                <span className={iar.fieldLabel}>Date Received :</span>
                <span className={iar.fieldValue}>
                  {fmtIarDate(delivery.date_delivered)}
                </span>
              </div>
              <div className={iar.checkRow}>
                <Box checked={complete} />
                <span>Complete</span>
              </div>
              <div className={iar.checkRow}>
                <Box checked={partial} />
                <span>Partial (pls. specify)</span>
              </div>
              <div className={iar.sig}>
                <p className={iar.sigName}>{delivery.recipient_name ?? ''}</p>
                <p className={iar.sigLabel}>
                  Supply and/or Property Custodian
                </p>
              </div>
            </div>
          </section>

          <section className={iar.bottomRight}>
            <p className={iar.bottomTitle}>INSPECTION</p>
            <div className={iar.bottomBody}>
              <div className={iar.field}>
                <span className={iar.fieldLabel}>Date Inspected :</span>
                <span className={iar.fieldValue}>{fmtIarDate(inspectDate)}</span>
              </div>
              <div className={iar.checkRow}>
                <Box checked={passed} />
                <span>
                  Inspected, verified and found in order as to quantity and
                  specifications
                </span>
              </div>
              <div className={iar.sig}>
                <p className={iar.sigName}>{inspectorName}</p>
                <p className={iar.sigLabel}>
                  Inspection Officer/Inspection Committee
                </p>
              </div>
            </div>
          </section>
        </div>
      </article>
    </>
  );
}
