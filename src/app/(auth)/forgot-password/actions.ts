'use server'

import { writeAuditLog } from '@/lib/audit'
import { authErrorMessage } from '@/lib/auth-error'
import { withIdempotency } from '@/lib/idempotency'
import { issueResetHandoffToken, resolveResetHandoffToken } from '@/lib/otp'
import { passwordPolicyError } from '@/lib/password-policy'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient, createStatelessAuthClient } from '@/lib/supabase/server'
import type { PasswordResetState } from '@/types'

const CODE_PATTERN = /^\d{6}$/

function readEmail(formData: FormData): string {
  return (((formData.get('email') as string) ?? '').trim()).toLowerCase()
}

/**
 * Public origin for the link Supabase puts in the reset email. The app only
 * verifies the emailed code, so the link target is secondary; keep it on the
 * reset page in case a user clicks through.
 */
function appOrigin(): string {
  return (
    (process.env.NEXT_PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '') ||
    'http://localhost:3000'
  )
}

/**
 * Step 1 — asks Supabase to email its "Reset password" template. Supabase
 * deliberately reports success for unknown addresses, so this no longer
 * reveals whether an account exists.
 */
export async function requestPasswordReset(
  _prevState: PasswordResetState,
  formData: FormData
): Promise<PasswordResetState> {
  const email = readEmail(formData)

  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { error: 'Enter a valid email address.' }
  }

  try {
    await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:request-password-reset',
      async () => {
        const supabase = await createClient()
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${appOrigin()}/forgot-password`,
        })
        if (error) throw new Error(authErrorMessage(error))
        return { sent: true }
      }
    )
    return { needsVerification: true, email }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Could not send the reset code.' }
  }
}

/** Re-sends the Supabase recovery code. */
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
        const supabase = await createClient()
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${appOrigin()}/forgot-password`,
        })
        if (error) throw new Error(authErrorMessage(error))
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

/**
 * Step 2 — verifies the recovery code with Supabase and returns a short-lived,
 * server-signed handoff token authorising the password change. The stateless
 * client is used so verifying does not create a real sign-in session.
 */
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
        const auth = createStatelessAuthClient()
        const { data, error } = await auth.auth.verifyOtp({
          email,
          token,
          type: 'recovery',
        })
        if (error || !data.user) {
          throw new Error(authErrorMessage(error ?? { message: 'Verification failed.' }))
        }
        return { resetToken: issueResetHandoffToken(data.user.id) }
      }
    )
    return {
      email,
      resetToken: (outcome.result as { resetToken: string }).resetToken,
    }
  } catch (e) {
    return {
      error: e instanceof Error ? e.message : 'Verification failed.',
      needsVerification: true,
      email,
    }
  }
}

/** Step 3 — validates the handoff token and sets the new password. */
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

  const userId = resolveResetHandoffToken(token)
  if (!userId) {
    return { error: 'This reset session expired. Start the reset again.' }
  }

  try {
    await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:reset-password',
      async () => {
        const admin = createAdminClient()
        const { error } = await admin.auth.admin.updateUserById(userId, {
          password,
        })
        if (error) throw new Error(authErrorMessage(error))

        try {
          await writeAuditLog({
            userId,
            action: 'auth:password_reset',
            module: 'auth',
            details: {
              purpose: 'Password reset via Supabase email code',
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
