import iar from "./iar.module.css";

/**
 * Mirrors the Appendix 50 Acceptance and Inspection Report sheet: LGU/Fund
 * bar, header grid, ruled items table with unit/total cost, purpose line and
 * the acceptance/inspection blocks with signature lines — plus the
 * Previous AIRs history list below it.
 *
 * Lives next to the IAR page (instead of the shared receipt-skeleton)
 * because bundlers cannot resolve `[id]` segments in import paths.
 */

const LEFT_FIELDS = [
  "Supplier :",
  "PO No./Date :",
  "Requisitioning Office/Dept. :",
  "",
] as const;

const RIGHT_FIELDS = [
  "AIR No. :",
  "Date :",
  "Invoice No. :",
  "Date :",
] as const;

export function IarSheetSkeleton() {
  return (
    <>
      <article className={iar.airSheet} aria-hidden="true">
        <p className={iar.appendix}>Appendix 50</p>
        <h1 className={iar.title}>ACCEPTANCE AND INSPECTION REPORT</h1>

        <div className={iar.topBar}>
          <p className={iar.topBarItem}>
            <span className={iar.topBarLabel}>LGU :</span>
            <span className="my-auto block h-3 w-full animate-pulse rounded bg-black/10" />
          </p>
          <p className={iar.topBarItem}>
            <span className={iar.topBarLabel}>Fund :</span>
            <span className="my-auto block h-3 w-full animate-pulse rounded bg-black/10" />
          </p>
        </div>

        <div className={iar.headerGrid}>
          <div className={iar.headerColLeft}>
            {LEFT_FIELDS.map((label, i) => (
              <div key={`${label}-${i}`} className={iar.field}>
                <span className={iar.fieldLabel}>{label || "\u00a0"}</span>
                <span className="my-auto block h-3 w-full animate-pulse rounded bg-black/10" />
              </div>
            ))}
          </div>
          <div className={iar.headerColRight}>
            {RIGHT_FIELDS.map((label, i) => (
              <div key={`${label}-${i}`} className={iar.field}>
                <span className={iar.fieldLabel}>{label}</span>
                <span className="my-auto block h-3 w-full animate-pulse rounded bg-black/10" />
              </div>
            ))}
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
            {Array.from({ length: 10 }).map((_, r) => (
              <tr key={r}>
                <td>
                  <span className="block h-3 w-3/4 animate-pulse rounded bg-black/10" />
                </td>
                <td>
                  <span
                    className="block h-3 animate-pulse rounded bg-black/10"
                    style={{ opacity: 1 - r * 0.05, width: "85%" }}
                  />
                </td>
                <td>
                  <span className="mx-auto block h-3 w-8 animate-pulse rounded bg-black/10" />
                </td>
                <td>
                  <span className="mx-auto block h-3 w-10 animate-pulse rounded bg-black/10" />
                </td>
                <td>
                  <span className="ml-auto block h-3 w-10 animate-pulse rounded bg-black/10" />
                </td>
                <td>
                  <span className="ml-auto block h-3 w-12 animate-pulse rounded bg-black/10" />
                </td>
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
                <span className="my-auto block h-3 w-full animate-pulse rounded bg-black/10" />
              </div>
              <div className={iar.checkRow}>
                <span className={iar.checkbox} />
                <span className="block h-3 w-20 animate-pulse rounded bg-black/10" />
              </div>
              <div className={iar.checkRow}>
                <span className={iar.checkbox} />
                <span className="block h-3 w-48 animate-pulse rounded bg-black/10" />
              </div>
              <div className={iar.sig}>
                <span className="mx-auto block h-4 w-40 animate-pulse rounded bg-black/10" />
                <p className={iar.sigLabel}>Supply and/or Property Custodian</p>
              </div>
            </div>
          </section>

          <section className={iar.bottomRight}>
            <p className={iar.bottomTitle}>INSPECTION</p>
            <div className={iar.bottomBody}>
              <div className={iar.field}>
                <span className={iar.fieldLabel}>Date Inspected :</span>
                <span className="my-auto block h-3 w-full animate-pulse rounded bg-black/10" />
              </div>
              <div className={iar.checkRow}>
                <span className={iar.checkbox} />
                <span className="block h-3 w-full animate-pulse rounded bg-black/10" />
              </div>
              <div className={iar.sig}>
                <span className="mx-auto block h-4 w-40 animate-pulse rounded bg-black/10" />
                <p className={iar.sigLabel}>
                  Inspection Officer/Inspection Committee
                </p>
              </div>
            </div>
          </section>
        </div>
      </article>

      <section className={iar.history} aria-label="Previous AIRs">
        <h2 className={iar.historyTitle}>Previous AIRs</h2>
        <ul className={iar.historyList}>
          {Array.from({ length: 3 }).map((_, i) => (
            <li key={i} className={iar.historyItem}>
              <span className="inline-block h-[22px] w-20 animate-pulse rounded-full bg-navy-100" />
              <span className="inline-block h-3.5 w-28 animate-pulse rounded bg-navy-100" />
              <span className="inline-block h-3 w-48 animate-pulse rounded bg-navy-100" />
              <span className="inline-flex h-8 w-[70px] items-center justify-center rounded-[4px] bg-navy-100" />
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
