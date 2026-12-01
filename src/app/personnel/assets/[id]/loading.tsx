import d from "./detail.module.css";

/**
 * Record-detail skeleton — mirrors the redesigned AssetDetailEditor (hero,
 * summary cards, toolbar, main sections, and action rail) so content swaps in
 * without a layout jump.
 */

const SECTIONS = [
  { title: "Identification", fields: 7 },
  { title: "Item Details", fields: 6 },
  { title: "Financial", fields: 4 },
];

function Bar({ className }: { className: string }) {
  return <span aria-hidden="true" className={`${className} animate-pulse rounded bg-navy-100`} />;
}

export default function AssetDetailLoading() {
  return (
    <section className={d.page} aria-busy="true" aria-label="Loading record details">
      <div className={d.crumbs} aria-hidden="true">
        <Bar className="h-3.5 w-24" />
        <span className={d.crumbSep}>/</span>
        <Bar className="h-3.5 w-40" />
      </div>

      {/* Hero */}
      <header className={d.hero} aria-hidden="true">
        <div className={d.heroTop}>
          <span className={d.heroIcon} />
          <div className={d.heroText}>
            <Bar className="h-2.5 w-32" />
            <Bar className="mt-1 h-6 w-64" />
            <div className="flex flex-wrap gap-3">
              <Bar className="h-3 w-24" />
              <Bar className="h-3 w-28" />
              <Bar className="h-3 w-20" />
            </div>
          </div>
          <div className={d.heroActions}>
            <Bar className="h-8 w-20 rounded-md" />
            <Bar className="h-8 w-24 rounded-md" />
          </div>
        </div>
        <div className={d.badgeRow}>
          <Bar className="h-5 w-20 rounded-full" />
          <Bar className="h-5 w-24 rounded-full" />
          <Bar className="h-5 w-28 rounded-full" />
        </div>
      </header>

      {/* Summary cards */}
      <div className={d.statGrid} aria-hidden="true">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className={d.statCard}>
            <span className={d.statIconPreload} />
            <div className={d.statBody}>
              <Bar className="h-2.5 w-16" />
              <Bar className="h-4 w-24" />
              <Bar className="h-2.5 w-28" />
            </div>
          </div>
        ))}
      </div>

      {/* Toolbar */}
      <div className={d.toolbar} aria-hidden="true">
        <div className="flex gap-2">
          <Bar className="h-7 w-28" />
          <Bar className="h-7 w-24" />
        </div>
        <Bar className="h-9 w-64 rounded-lg" />
      </div>

      <div className={d.layout} aria-hidden="true">
        <div className={d.main}>
          <div className={d.holderCard}>
            <span className={d.skeletonAvatar} />
            <div className={d.holderText}>
              <Bar className="h-2.5 w-24" />
              <Bar className="h-4 w-40" />
              <Bar className="h-3 w-52" />
            </div>
          </div>

          {SECTIONS.map((section) => (
            <section key={section.title} className={d.card}>
              <div className={d.cardHead}>
                <span className={d.cardIcon} />
                <div className={d.cardTitles}>
                  <Bar className="h-3.5 w-32" />
                  <Bar className="h-2.5 w-56" />
                </div>
                <Bar className="ml-auto h-4 w-14 rounded-full" />
              </div>
              <div className={d.cardBody}>
                <div className={d.fields}>
                  {Array.from({ length: section.fields }).map((_, i) => (
                    <div key={i} className={d.field}>
                      <Bar className="h-2.5 w-20" />
                      <Bar className="h-4 w-3/4" />
                    </div>
                  ))}
                </div>
              </div>
            </section>
          ))}
        </div>

        <aside className={d.rail}>
          <div className={d.qrCard}>
            <div className={d.qrHead}>
              <Bar className="h-3 w-24" />
              <Bar className="h-7 w-16 rounded-md" />
            </div>
            <Bar className="h-[7.5rem] w-[7.5rem] rounded-lg" />
            <Bar className="h-3.5 w-28" />
            <Bar className="h-2.5 w-36" />
          </div>

          <div className={d.unitCard}>
            <div className={d.unitHead}>
              <span className={d.cardIcon} />
              <Bar className="h-3.5 w-28" />
            </div>
            <div className={d.unitBody}>
              <Bar className="h-16 w-full rounded-lg" />
            </div>
          </div>

          <div className={d.card}>
            <div className={d.cardHead}>
              <span className={d.cardIcon} />
              <Bar className="h-3.5 w-28" />
            </div>
            <div className={d.quickList}>
              <Bar className="h-9 w-full rounded-lg" />
              <Bar className="h-9 w-full rounded-lg" />
              <Bar className="h-9 w-full rounded-lg" />
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
