import styles from '@/components/recommendations/recommendations.module.css'

export default function RecommendationsLoading() {
  return (
    <section className={styles.page} aria-busy="true" aria-label="Loading recommendations">
      <div className={styles.content}>
        <div className={styles.skeletonHeader} />
        <div className={styles.skeletonStats} aria-hidden="true">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className={styles.skeletonStat} />
          ))}
        </div>
        <div className={styles.skeletonCards} aria-hidden="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className={styles.skeletonCard} />
          ))}
        </div>
      </div>
    </section>
  )
}
