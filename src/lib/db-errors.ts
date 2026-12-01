/**
 * Shared classification for database connectivity failures.
 *
 * A paused/unreachable Supabase project (`P1001`) is an infrastructure
 * condition, not a query bug: read paths already return safe empty fallbacks,
 * so it must not be logged through `console.error` (Next.js dev turns that
 * into a full-screen error overlay).
 */

const TRANSIENT_DB_CODES = new Set([
  'P1001', // can't reach database server
  'P1017', // server has closed the connection
  'P2024', // timed out fetching a pooled connection
  'P2036', // external connector error
])

export function isTransientDbError(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code
  if (code && TRANSIENT_DB_CODES.has(code)) return true
  const msg = String((e as Error | null)?.message ?? '').toLowerCase()
  return (
    msg.includes("can't reach database") ||
    msg.includes('timed out') ||
    msg.includes('connection closed') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('econnrefused')
  )
}

/**
 * Log a handled read failure without tripping the dev error overlay for
 * transient connectivity blips. Non-transient errors stay loud.
 */
export function logDbFallback(label: string, e: unknown): void {
  if (isTransientDbError(e)) {
    console.warn(
      `${label}: database unreachable — using an empty fallback.`,
      (e as Error | null)?.message ?? ''
    )
    return
  }
  console.error(label, e)
}
