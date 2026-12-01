/**
 * System-owned account code format shared by deliveries and the asset
 * registry: `AST-xxxx-xxxx` for assets and `STK-xxxx-xxxx` for stocks.
 *
 * Codes are random rather than sequential, so allocating one never needs to
 * scan existing records — it is instant. Uniqueness is guaranteed by a small
 * existence check at write time (see `resolveItemCodes` / the asset allocator).
 *
 * Pure helpers only (safe to import from client or server).
 */
export const ACCOUNT_CODE_PREFIX = { asset: 'AST', stock: 'STK' } as const

export type AccountCodeKind = keyof typeof ACCOUNT_CODE_PREFIX

/** Ambiguous characters (0/O, 1/I) are excluded so printed codes stay readable. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Accepts both the random format and legacy sequential codes like AST-000-00-01. */
const CODE_PATTERNS: Record<AccountCodeKind, RegExp> = {
  asset: /^AST-(?:[A-Z0-9]{4}-[A-Z0-9]{4}|\d{3}-\d{2}-\d{2})$/i,
  stock: /^STK-(?:[A-Z0-9]{4}-[A-Z0-9]{4}|\d{3}-\d{2}-\d{2})$/i,
}

function randomIndex(size: number): number {
  const cryptoApi = globalThis.crypto
  if (cryptoApi?.getRandomValues) {
    const buffer = new Uint32Array(1)
    cryptoApi.getRandomValues(buffer)
    return buffer[0] % size
  }
  return Math.floor(Math.random() * size)
}

function randomBlock(): string {
  let block = ''
  for (let i = 0; i < 4; i += 1) {
    block += CODE_ALPHABET[randomIndex(CODE_ALPHABET.length)]
  }
  return block
}

/** A random `AST-xxxx-xxxx` / `STK-xxxx-xxxx` code (no database access). */
export function randomAccountCode(kind: AccountCodeKind): string {
  return `${ACCOUNT_CODE_PREFIX[kind]}-${randomBlock()}-${randomBlock()}`
}

/** True when `code` already matches the system template for `kind`. */
export function isAccountCode(
  kind: AccountCodeKind,
  code: string | null | undefined
): boolean {
  return CODE_PATTERNS[kind].test((code ?? '').trim())
}
