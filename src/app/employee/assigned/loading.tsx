import { ClipboardList, Package, Search } from "lucide-react";
import shell from "../page-shell.module.css";

/**
 * My Assets skeleton - mirrors the real page (page head, tabbed toolbar and
 * the data table) so content swaps in without layout shift. Static chrome
 * renders as real text; only live values pulse.
 */

const HEADERS = [
  "Item",
  "Type",
  "Account code",
  "Qty",
  "Status",
  "Received",
  "Tag",
] as const;

function TextPulse({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`block animate-pulse rounded bg-navy-100 ${className}`}
    />
  );
}

function PillPulse({ className = "w-16" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`block h-[18px] animate-pulse rounded-full bg-navy-100 ${className}`}
    />
  );
}

export default function EmployeeAssignedLoading() {
  return (
    <section
      className={shell.page}
      aria-busy="true"
      aria-label="Loading my assets"
    >
      <header className={shell.pageHead}>
        <div className={shell.headText}>
          <h1 className={shell.title}>Assigned</h1>
        </div>
      </header>

      <section className={shell.panel}>
        <header className={shell.panelHead}>
          <div className={shell.panelHeadText}>
            <h2 className={shell.panelTitle}>
              <Package size={15} aria-hidden="true" />
              Assigned &amp; transferred to me
            </h2>
            <p className={shell.panelSub}>
              Property issued under your name, plus transfers others addressed
              to you.
            </p>
          </div>
          <div className={shell.panelActions} aria-hidden="true">
            <span className={shell.countBadge}>
              <TextPulse className="h-2.5 w-4" />
            </span>
          </div>
        </header>

        <div className={shell.toolbar} aria-hidden="true">
          <div className={shell.search}>
            <Search className={shell.searchIcon} aria-hidden="true" />
            <span className="block h-8 w-full animate-pulse rounded-md bg-navy-100" />
          </div>
          <div className={shell.filters}>
            {[120, 136].map((w, i) => (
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
                {HEADERS.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 6 }).map((_, r) => (
                <tr key={r} style={{ opacity: 1 - r * 0.08 }}>
                  {HEADERS.map((h) => (
                    <td key={h}>
                      {h === "Status" ? (
                        <PillPulse />
                      ) : h === "Tag" ? (
                        <span className="inline-flex h-7 items-center rounded-[0.3125rem] border border-navy-200 px-2.5 text-[0.6875rem] font-semibold opacity-60">
                          <ClipboardList size={11} aria-hidden="true" />
                        </span>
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
