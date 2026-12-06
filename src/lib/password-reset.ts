import 'server-only'

import prisma from '@/lib/prisma'
import { sendPasswordResetCodeEmail } from '@/lib/mailer'
import {
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MINUTES,
  RESET_TOKEN_TTL_MINUTES,
  codesMatch,
  cooldownMessage,
  cooldownRemainingSeconds,
  generateCode,
  generateResetToken,
  hashCode,
  hashResetToken,
  normalizeEmail,
} from '@/lib/otp'

export const PASSWORD_RESET_CODE_LENGTH = 6
export const PASSWORD_RESET_TTL_MINUTES = OTP_TTL_MINUTES
export const PASSWORD_RESET_TOKEN_TTL_MINUTES = RESET_TOKEN_TTL_MINUTES

/** Creates (or rotates) a password-reset code and emails it through Gmail. */
export async function issuePasswordResetCode({
  userId,
  email,
  fullName,
}: {
  userId: string
  email: string
  fullName?: string | null
}): Promise<void> {
  const normalized = normalizeEmail(email)
  const now = new Date()

  const existing = await prisma.passwordResetVerification.findUnique({
    where: { email: normalized },
    select: { sent_at: true, consumed_at: true },
  })

  if (existing && !existing.consumed_at) {
    const wait = cooldownRemainingSeconds(existing.sent_at, now.getTime())
    if (wait > 0) throw new Error(cooldownMessage(wait))
  }

  const code = generateCode()
  const expiresAt = new Date(now.getTime() + OTP_TTL_MINUTES * 60 * 1000)

  await prisma.passwordResetVerification.upsert({
    where: { email: normalized },
    update: {
      user_id: userId,
      code_hash: hashCode(normalized, code),
      attempts: 0,
      sent_at: now,
      expires_at: expiresAt,
      reset_token_hash: null,
      reset_token_expires_at: null,
      verified_at: null,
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
    await sendPasswordResetCodeEmail({
      to: normalized,
      code,
      fullName,
      expiresInMinutes: OTP_TTL_MINUTES,
    })
  } catch {
    await prisma.passwordResetVerification
      .delete({ where: { email: normalized } })
      .catch(() => {})
    throw new Error(
      'Could not send the reset email. Check the Gmail app password configuration and try again.'
    )
  }
}

export type VerifyResetCodeResult =
  | { ok: true; resetToken: string }
  | { ok: false; error: string }

/**
 * Verifies the emailed reset code. On success returns a short-lived reset
 * token (kept in the client form) that authorises the password change.
 */
export async function verifyPasswordResetCode(
  email: string,
  code: string
): Promise<VerifyResetCodeResult> {
  const normalized = normalizeEmail(email)
  const submitted = code.replace(/\s+/g, '')

  const record = await prisma.passwordResetVerification.findUnique({
    where: { email: normalized },
    select: {
      id: true,
      code_hash: true,
      attempts: true,
      expires_at: true,
      consumed_at: true,
    },
  })

  if (!record || record.consumed_at) {
    return { ok: false, error: 'No active reset code. Request a new one.' }
  }
  if (record.expires_at.getTime() < Date.now()) {
    return { ok: false, error: 'This code has expired. Request a new one.' }
  }
  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    return { ok: false, error: 'Too many incorrect attempts. Request a new code.' }
  }

  if (!codesMatch(hashCode(normalized, submitted), record.code_hash)) {
    const attempts = record.attempts + 1
    await prisma.passwordResetVerification.update({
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

  const resetToken = generateResetToken()
  await prisma.passwordResetVerification.update({
    where: { id: record.id },
    data: {
      reset_token_hash: hashResetToken(resetToken),
      reset_token_expires_at: new Date(
        Date.now() + RESET_TOKEN_TTL_MINUTES * 60 * 1000
      ),
      verified_at: new Date(),
      attempts: 0,
    },
  })

  return { ok: true, resetToken }
}

/** Returns the account behind a valid reset token, or null. */
export async function resolveResetToken(
  email: string,
  token: string
): Promise<{ userId: string; verificationId: string } | null> {
  const normalized = normalizeEmail(email)
  if (!token) return null

  const record = await prisma.passwordResetVerification.findUnique({
    where: { email: normalized },
    select: {
      id: true,
      user_id: true,
      reset_token_hash: true,
      reset_token_expires_at: true,
      consumed_at: true,
    },
  })

  if (
    !record ||
    record.consumed_at ||
    !record.reset_token_hash ||
    !record.reset_token_expires_at
  ) {
    return null
  }
  if (record.reset_token_expires_at.getTime() < Date.now()) return null
  if (!codesMatch(hashResetToken(token), record.reset_token_hash)) return null

  return { userId: record.user_id, verificationId: record.id }
}

/** Burns the reset record once the password was successfully changed. */
export async function consumePasswordReset(verificationId: string): Promise<void> {
  await prisma.passwordResetVerification.update({
    where: { id: verificationId },
    data: {
      consumed_at: new Date(),
      reset_token_hash: null,
      reset_token_expires_at: null,
    },
  })
}
