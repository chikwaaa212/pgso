import 'server-only'

import prisma from '@/lib/prisma'
import { sendSignupCodeEmail } from '@/lib/mailer'
import {
  OTP_CODE_LENGTH,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MINUTES,
  codesMatch,
  cooldownMessage,
  cooldownRemainingSeconds,
  generateCode,
  hashCode,
  normalizeEmail,
} from '@/lib/otp'

/** Number of digits in the emailed signup code. */
export const SIGNUP_CODE_LENGTH = OTP_CODE_LENGTH
/** How long a code stays valid. */
export const SIGNUP_CODE_TTL_MINUTES = OTP_TTL_MINUTES

export interface IssueSignupCodeInput {
  userId: string
  email: string
  fullName?: string | null
}

/**
 * Creates (or rotates) the verification code for an email and sends it
 * through Gmail. Throws a user-facing message when the code cannot be sent.
 */
export async function issueSignupCode({
  userId,
  email,
  fullName,
}: IssueSignupCodeInput): Promise<void> {
  const normalized = normalizeEmail(email)
  const now = new Date()

  const existing = await prisma.signupVerification.findUnique({
    where: { email: normalized },
    select: { sent_at: true, consumed_at: true },
  })

  if (existing && !existing.consumed_at) {
    const wait = cooldownRemainingSeconds(existing.sent_at, now.getTime())
    if (wait > 0) throw new Error(cooldownMessage(wait))
  }

  const code = generateCode()
  const expiresAt = new Date(now.getTime() + OTP_TTL_MINUTES * 60 * 1000)

  await prisma.signupVerification.upsert({
    where: { email: normalized },
    update: {
      user_id: userId,
      code_hash: hashCode(normalized, code),
      attempts: 0,
      sent_at: now,
      expires_at: expiresAt,
      consumed_at: null,
    },
    create: {
      email: normalized,
      user_id: userId,
      code_hash: hashCode(normalized, code),
      sent_at: now,
      expires_at: expiresAt,
    },
  })

  try {
    await sendSignupCodeEmail({
      to: normalized,
      code,
      fullName,
      expiresInMinutes: OTP_TTL_MINUTES,
    })
  } catch {
    // Do not leave a usable code behind when delivery failed — the user
    // could never read it and a resend would be blocked by the cooldown.
    await prisma.signupVerification
      .delete({ where: { email: normalized } })
      .catch(() => {})
    throw new Error(
      'Could not send the verification email. Check the Gmail app password configuration and try again.'
    )
  }
}

export type VerifySignupCodeResult =
  | { ok: true; userId: string; verificationId: string }
  | { ok: false; error: string }

/**
 * Checks a submitted signup code. The code stays valid until
 * `consumeSignupVerification` runs — call that only after the email was
 * successfully confirmed in Supabase, so a failure does not burn the code.
 */
export async function verifySignupCode(
  email: string,
  code: string
): Promise<VerifySignupCodeResult> {
  const normalized = normalizeEmail(email)
  const submitted = code.replace(/\s+/g, '')

  const record = await prisma.signupVerification.findUnique({
    where: { email: normalized },
    select: {
      id: true,
      user_id: true,
      code_hash: true,
      attempts: true,
      expires_at: true,
      consumed_at: true,
    },
  })

  if (!record || record.consumed_at) {
    return { ok: false, error: 'No active verification code. Request a new one.' }
  }
  if (record.expires_at.getTime() < Date.now()) {
    return { ok: false, error: 'This code has expired. Request a new one.' }
  }
  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    return { ok: false, error: 'Too many incorrect attempts. Request a new code.' }
  }

  if (!codesMatch(hashCode(normalized, submitted), record.code_hash)) {
    const attempts = record.attempts + 1
    await prisma.signupVerification.update({
      where: { id: record.id },
      data: { attempts },
    })
    const left = Math.max(OTP_MAX_ATTEMPTS - attempts, 0)
    return {
      ok: false,
      error:
        left > 0
          ? `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.`
          : 'Too many incorrect attempts. Request a new code.',
    }
  }

  return { ok: true, userId: record.user_id, verificationId: record.id }
}

/** Marks a verification code as used after the email was confirmed. */
export async function consumeSignupVerification(verificationId: string): Promise<void> {
  await prisma.signupVerification.update({
    where: { id: verificationId },
    data: { consumed_at: new Date(), attempts: 0 },
  })
}

/** Finds the Supabase user id tied to a pending verification, if any. */
export async function findSignupVerificationUser(email: string): Promise<string | null> {
  const record = await prisma.signupVerification.findUnique({
    where: { email: normalizeEmail(email) },
    select: { user_id: true },
  })
  return record?.user_id ?? null
}

/**
 * Reads the Auth user behind an email address (read-only).
 *
 * Used when `admin.createUser` reports the address already exists, to resume
 * an interrupted signup instead of stranding the user, and by the password
 * reset flow to resolve the target account. Returns null when the auth schema
 * cannot be read, so callers can fall back gracefully.
 */
export async function findAuthUserByEmail(
  email: string
): Promise<{ id: string; confirmed: boolean } | null> {
  try {
    const rows = await prisma.$queryRaw<
      Array<{ id: string; email_confirmed_at: Date | null }>
    >`
      SELECT id, email_confirmed_at
      FROM auth.users
      WHERE lower(email) = ${normalizeEmail(email)}
      LIMIT 1
    `
    const row = rows[0]
    if (!row) return null
    return { id: row.id, confirmed: Boolean(row.email_confirmed_at) }
  } catch {
    return null
  }
}
