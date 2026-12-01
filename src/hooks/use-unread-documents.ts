"use client"

import { useEffect, useState } from 'react'

/** Fired when the viewer opens a document receipt for the first time. */
export const DOCUMENT_VIEWED_EVENT = 'pgso:document-viewed'

export interface DocumentViewedDetail {
  /** How many unread documents this view cleared. Defaults to 1. */
  count?: number
}

/**
 * Tell the portal chrome that a document receipt was opened. The sidebar /
 * mobile sheet listens and decrements its Documents badge immediately, so the
 * count falls as the user reads files instead of waiting for a full reload.
 */
export function notifyDocumentViewed(count = 1) {
  if (typeof window === 'undefined') return
  const decrement = Math.max(0, Math.floor(count))
  if (decrement === 0) return
  window.dispatchEvent(
    new CustomEvent<DocumentViewedDetail>(DOCUMENT_VIEWED_EVENT, {
      detail: { count: decrement },
    })
  )
}

/**
 * Per-viewer unread-document count for the nav badges. Starts from the
 * server-rendered total and decrements locally whenever a receipt is opened;
 * a later server render (fresh load) re-syncs the authoritative value.
 */
export function useUnreadDocuments(initial: number): number {
  const [count, setCount] = useState(initial)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-sync after a fresh server render
    setCount(initial)
  }, [initial])

  useEffect(() => {
    const onViewed = (event: Event) => {
      const detail = (event as CustomEvent<DocumentViewedDetail>).detail
      const decrement = Math.max(0, Math.floor(detail?.count ?? 1))
      if (decrement === 0) return
      setCount((prev) => Math.max(0, prev - decrement))
    }
    window.addEventListener(DOCUMENT_VIEWED_EVENT, onViewed)
    return () => window.removeEventListener(DOCUMENT_VIEWED_EVENT, onViewed)
  }, [])

  return count
}
