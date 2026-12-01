import { ClipboardList, Search } from "lucide-react";
import shell from "../page-shell.module.css";

/**
 * My Requests skeleton - mirrors the real page (page head and the filterable
 * history table) so content swaps in without layout shift. Interactive
 * controls render as inert pulses.
 */

const HISTORY_HEADERS = [
  "Type",
  "Sent to",
  "Item",
  "Reason",
  "Status",
  "Filed",
  "Resolved",
  "QR",
] as const;

function TextPulse({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`block animate-pulse rounded bg-navy-100 ${className}`}
    />
  );
}

export default function EmployeeRequestsLoading() {
  return (
    <section
      className={shell.page}
      aria-busy="true"
      aria-label="Loading my requests"
    >
      <header className={shell.pageHead}>
        <div className={shell.headText}>
          <h1 className={shell.title}>My Requests</h1>
        </div>
        <div className={shell.headActions} aria-hidden="true">
          <span className="h-8 w-24 animate-pulse rounded-md bg-navy-100" />
          <span className="h-8 w-32 animate-pulse rounded-md bg-navy-100" />
        </div>
      </header>

      <section className={shell.panel}>
        <header className={shell.panelHead}>
          <div className={shell.panelHeadText}>
            <h2 className={shell.panelTitle}>
              <ClipboardList size={15} aria-hidden="true" />
              Request history
            </h2>
            <p className={shell.panelSub}>
              Newest first, with live status and a QR record for every request.
            </p>
          </div>
        </header>

        <div className={shell.toolbar} aria-hidden="true">
          <div className={shell.search}>
            <Search className={shell.searchIcon} aria-hidden="true" />
            <span className="block h-8 w-full animate-pulse rounded-md bg-navy-100" />
          </div>
          <div className={shell.filters}>
            {[52, 72, 78, 88, 74].map((w, i) => (
              <span
                key={i}
                className="h-8 animate-pulse rounded-md bg-navy-100"
                style={{ width: w }}
              />
            ))}
          </div>
        </div>

        <div className={shell.tableWrap}>
          <table className={shell.table} aria-hidden="true">
            <thead>
              <tr>
                {HISTORY_HEADERS.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 4 }).map((_, r) => (
                <tr key={r} style={{ opacity: 1 - r * 0.08 }}>
                  {HISTORY_HEADERS.map((h) => (
                    <td key={h}>
                      {h === "Status" ? (
                        <span className="block h-[18px] w-16 animate-pulse rounded-full bg-navy-100" />
                      ) : h === "QR" ? (
                        <span className="inline-flex h-7 items-center rounded-[0.3125rem] border border-navy-200 px-2.5 text-[0.6875rem] font-semibold opacity-60">
                          View QR
                        </span>
                      ) : h === "Item" ? (
                        <TextPulse className="h-3 w-32" />
                      ) : h === "Reason" ? (
                        <TextPulse className="h-3 w-40" />
                      ) : (
                        <TextPulse className="h-3 w-20" />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </section>
  );
}
