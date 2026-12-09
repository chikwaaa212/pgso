import 'server-only'

import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/** Shared one-time-code primitives used by signup + password reset. */

export const OTP_CODE_LENGTH = 6
export const OTP_TTL_MINUTES = 10
export const OTP_RESEND_SECONDS = 60
export const OTP_MAX_ATTEMPTS = 5
/** How long the short-lived password reset token stays valid after code verification. */
export const RESET_TOKEN_TTL_MINUTES = 15

/**
 * HMAC key. Codes are only 6 digits, so the stored hash must not be
 * reversible without a server-only secret. Falls back to the service-role key
 * (already server-only and high entropy) when no dedicated secret is set.
 */
function hashSecret(): string {
  const secret =
    process.env.SIGNUP_OTP_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    ''
  if (!secret) {
    throw new Error('Verification secret is not configured.')
  }
  return secret
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function hashCode(email: string, code: string): string {
  return createHmac('sha256', hashSecret())
    .update(`${normalizeEmail(email)}:${code}`)
    .digest('hex')
}

export function hashResetToken(token: string): string {
  return createHmac('sha256', hashSecret()).update(`reset:${token}`).digest('hex')
}

export function generateCode(length = OTP_CODE_LENGTH): string {
  let code = ''
  for (let i = 0; i < length; i += 1) {
    code += String(randomInt(0, 10))
  }
  return code
}

export function generateResetToken(): string {
  return randomBytes(32).toString('hex')
}

/**
 * Short-lived, stateless handoff between "recovery code verified" and "set a
 * new password". Supabase verifies the OTP; we only need to carry the proven
 * user id to the next server action without creating an auth session (which
 * middleware would treat as a real sign-in). The token is HMAC-signed with the
 * same server-only secret as the codes and never stored.
 */
interface ResetHandoffPayload {
  sub: string
  exp: number
}

function signHandoffPayload(payload: string): string {
  return createHmac('sha256', hashSecret()).update(`handoff:${payload}`).digest('hex')
}

export function issueResetHandoffToken(
  userId: string,
  ttlMinutes = RESET_TOKEN_TTL_MINUTES
): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, exp: Date.now() + ttlMinutes * 60 * 1000 })
  ).toString('base64url')
  return `${payload}.${signHandoffPayload(payload)}`
}

/** Returns the user id behind a valid, unexpired handoff token, else null. */
export function resolveResetHandoffToken(token: string): string | null {
  const [payload, signature] = (token ?? '').split('.')
  if (!payload || !signature) return null
  if (!codesMatch(signature, signHandoffPayload(payload))) return null

  try {
    const data = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as Partial<ResetHandoffPayload>
    if (typeof data.sub !== 'string' || typeof data.exp !== 'number') return null
    if (Date.now() > data.exp) return null
    return data.sub
  } catch {
    return null
  }
}

export function codesMatch(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** Seconds the caller must wait before another code can be sent, or 0. */
export function cooldownRemainingSeconds(
  lastSentAt: Date | null | undefined,
  now = Date.now()
): number {
  if (!lastSentAt) return 0
  const elapsed = Math.floor((now - lastSentAt.getTime()) / 1000)
  return Math.max(OTP_RESEND_SECONDS - elapsed, 0)
}

export function cooldownMessage(seconds: number): string {
  return `Please wait ${seconds} second${seconds === 1 ? '' : 's'} before requesting another code.`
}
