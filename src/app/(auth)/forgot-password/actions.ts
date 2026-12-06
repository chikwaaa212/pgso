'use server'

import prisma from '@/lib/prisma'
import { writeAuditLog } from '@/lib/audit'
import { withIdempotency } from '@/lib/idempotency'
import { isMailerConfigured } from '@/lib/mailer'
import { passwordPolicyError } from '@/lib/password-policy'
import { createAdminClient } from '@/lib/supabase/admin'
import { findAuthUserByEmail } from '@/lib/signup-verification'
import {
  consumePasswordReset,
  issuePasswordResetCode,
  resolveResetToken,
  verifyPasswordResetCode,
} from '@/lib/password-reset'
import type { PasswordResetState } from '@/types'

const CODE_PATTERN = /^\d{6}$/

function readEmail(formData: FormData): string {
  return (((formData.get('email') as string) ?? '').trim()).toLowerCase()
}

/** Step 1 — emails a reset code to the account's address. */
export async function requestPasswordReset(
  _prevState: PasswordResetState,
  formData: FormData
): Promise<PasswordResetState> {
  const email = readEmail(formData)

  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { error: 'Enter a valid email address.' }
  }
  if (!isMailerConfigured()) {
    return {
      error:
        'Email verification is not configured. Add GMAIL and APP_PASSWORD to the environment, then try again.',
    }
  }

  try {
    await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:request-password-reset',
      async () => {
        const user = await findAuthUserByEmail(email)
        if (!user) {
          throw new Error('No account found for this email address.')
        }
        const profile = await prisma.profile.findUnique({
          where: { id: user.id },
          select: { full_name: true },
        })
        await issuePasswordResetCode({
          userId: user.id,
          email,
          fullName: profile?.full_name,
        })
        return { sent: true }
      }
    )
    return { needsVerification: true, email }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Could not send the reset code.' }
  }
}

/** Re-sends a reset code. */
export async function resendPasswordResetCode(
  _prevState: PasswordResetState,
  formData: FormData
): Promise<PasswordResetState> {
  const email = readEmail(formData)
  if (!email) return { error: 'Email is required.', needsVerification: true }

  try {
    await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:resend-password-reset',
      async () => {
        const user = await findAuthUserByEmail(email)
        if (!user) throw new Error('No account found for this email address.')
        const profile = await prisma.profile.findUnique({
          where: { id: user.id },
          select: { full_name: true },
        })
        await issuePasswordResetCode({
          userId: user.id,
          email,
          fullName: profile?.full_name,
        })
        return { sent: true }
      }
    )
    return { needsVerification: true, resent: true, email }
  } catch (e) {
    return {
      error: e instanceof Error ? e.message : 'Could not resend the reset code.',
      needsVerification: true,
      email,
    }
  }
}

/** Step 2 — checks the code and returns a short-lived reset token. */
export async function confirmPasswordResetCode(
  _prevState: PasswordResetState,
  formData: FormData
): Promise<PasswordResetState> {
  const email = readEmail(formData)
  const token = ((formData.get('token') as string) ?? '').trim().replace(/\s+/g, '')

  if (!email || !token) {
    return {
      error: 'Email and 6-digit code are required.',
      needsVerification: true,
      email,
    }
  }
  if (!CODE_PATTERN.test(token)) {
    return {
      error: 'Enter the 6-digit code from your email.',
      needsVerification: true,
      email,
    }
  }

  try {
    const outcome = await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:confirm-password-reset',
      async () => {
        const check = await verifyPasswordResetCode(email, token)
        if (!check.ok) throw new Error(check.error)
        return { resetToken: check.resetToken }
      }
    )
    return { email, resetToken: (outcome.result as { resetToken: string }).resetToken }
  } catch (e) {
    return {
      error: e instanceof Error ? e.message : 'Verification failed.',
      needsVerification: true,
      email,
    }
  }
}

/** Step 3 — validates the reset token and sets the new password. */
export async function resetPasswordWithCode(
  _prevState: PasswordResetState,
  formData: FormData
): Promise<PasswordResetState> {
  const email = readEmail(formData)
  const token = ((formData.get('resetToken') as string) ?? '').trim()
  const password = (formData.get('password') as string) ?? ''
  const confirm = (formData.get('confirm_password') as string) ?? ''

  if (!email || !token) {
    return { error: 'Your reset session expired. Start the reset again.' }
  }
  if (password !== confirm) {
    return { error: 'Passwords do not match.', email, resetToken: token }
  }
  const passwordError = passwordPolicyError(password)
  if (passwordError) {
    return { error: passwordError, email, resetToken: token }
  }

  try {
    await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:reset-password',
      async () => {
        const target = await resolveResetToken(email, token)
        if (!target) {
          throw new Error('This reset session expired. Start the reset again.')
        }

        const admin = createAdminClient()
        const { error } = await admin.auth.admin.updateUserById(target.userId, {
          password,
        })
        if (error) throw new Error(error.message)

        await consumePasswordReset(target.verificationId)

        try {
          await writeAuditLog({
            userId: target.userId,
            action: 'auth:password_reset',
            module: 'auth',
            details: {
              purpose: 'Password reset via emailed code',
              summary: `Password reset for ${email}`,
            },
          })
        } catch {
          // best-effort
        }

        return { done: true }
      }
    )
    return { success: true, email }
  } catch (e) {
    return {
      error: e instanceof Error ? e.message : 'Could not reset the password.',
      email,
      resetToken: token,
    }
  }
}
