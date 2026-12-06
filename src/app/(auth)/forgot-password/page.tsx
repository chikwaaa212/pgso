'use client'

import { useActionState, useState } from 'react'
import Link from 'next/link'
import { Eye, EyeOff } from 'lucide-react'
import { motion } from 'framer-motion'
import {
  confirmPasswordResetCode,
  requestPasswordReset,
  resendPasswordResetCode,
  resetPasswordWithCode,
} from './actions'
import type { PasswordResetState } from '@/types'
import { PASSWORD_REQUIREMENTS, isStrongPassword } from '@/lib/password-policy'
import { SubmitButton } from '@/components/ui/submit-button'
import { Card } from '@/components/ui/card'
import styles from '../login/page.module.css'

const INITIAL: PasswordResetState = { error: undefined }
const CODE_LENGTH = 6

export default function ForgotPasswordPage() {
  const [requestState, requestAction] = useActionState<PasswordResetState, FormData>(
    requestPasswordReset,
    INITIAL
  )
  const [confirmState, confirmAction] = useActionState<PasswordResetState, FormData>(
    confirmPasswordResetCode,
    INITIAL
  )
  const [resendState, resendAction] = useActionState<PasswordResetState, FormData>(
    resendPasswordResetCode,
    INITIAL
  )
  const [resetState, resetAction] = useActionState<PasswordResetState, FormData>(
    resetPasswordWithCode,
    INITIAL
  )

  const [requestKey] = useState(() => crypto.randomUUID())
  const [confirmKey] = useState(() => crypto.randomUUID())
  const [resendKey, setResendKey] = useState(() => crypto.randomUUID())
  const [resetKey] = useState(() => crypto.randomUUID())

  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [clientError, setClientError] = useState<string | null>(null)

  const email =
    requestState.email ?? confirmState.email ?? resendState.email ?? resetState.email ?? ''
  const resetToken = resetState.resetToken ?? confirmState.resetToken ?? ''

  const needsCode =
    requestState.needsVerification ||
    confirmState.needsVerification ||
    resendState.needsVerification
  const step = resetState.success
    ? 'done'
    : resetToken
      ? 'reset'
      : needsCode
        ? 'verify'
        : 'request'

  function handleResetSubmit(event: React.FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget)
    const value = String(data.get('password') ?? '')
    if (!isStrongPassword(value)) {
      event.preventDefault()
      setClientError('Please meet all password requirements below.')
      return
    }
    if (data.get('password') !== data.get('confirm_password')) {
      event.preventDefault()
      setClientError('Passwords do not match.')
      return
    }
    setClientError(null)
  }

  return (
    <motion.div
      className={styles.pageWrapper}
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: 'easeOut' }}
    >
      <Card className={styles.card}>
        {step === 'request' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Forgot password?</h1>
              <p className={styles.description}>
                Enter the email address on your account. We&apos;ll send a {CODE_LENGTH}-digit code
                to reset your password.
              </p>
            </div>

            <form action={requestAction} className={styles.form}>
              <input type="hidden" name="idempotencyKey" value={requestKey} />

              <div className={styles.field}>
                <label htmlFor="email" className={styles.label}>
                  Email address
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  required
                  className={styles.input}
                  placeholder="you@example.com"
                  autoComplete="email"
                />
              </div>

              {requestState.error && (
                <p className={styles.error} role="alert">
                  {requestState.error}
                </p>
              )}

              <SubmitButton
                variant="primary"
                className={styles.submitButton}
                pendingLabel="Sending code…"
              >
                Send reset code
              </SubmitButton>
            </form>

            <p className={styles.footerText}>
              Remembered it?{' '}
              <Link href="/login" className={styles.link}>
                Back to sign in
              </Link>
            </p>
          </>
        )}

        {step === 'verify' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Enter reset code</h1>
              <p className={styles.description}>
                We sent a {CODE_LENGTH}-digit code to <strong>{email}</strong>. Enter it to choose a
                new password.
              </p>
            </div>

            {(confirmState.error ?? resendState.error) && (
              <p className={styles.error} role="alert">
                {confirmState.error ?? resendState.error}
              </p>
            )}

            {resendState.resent && (
              <p className={styles.notice} role="status">
                A new code was sent to {email}.
              </p>
            )}

            <form action={confirmAction} className={styles.form}>
              <input type="hidden" name="idempotencyKey" value={confirmKey} />
              <input type="hidden" name="email" value={email} />

              <div className={styles.field}>
                <label htmlFor="token" className={styles.label}>
                  Reset code
                </label>
                <input
                  id="token"
                  name="token"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={CODE_LENGTH}
                  pattern={`[0-9]{${CODE_LENGTH}}`}
                  className={styles.input}
                  placeholder={'0'.repeat(CODE_LENGTH)}
                  style={{
                    letterSpacing: '0.5em',
                    textAlign: 'center',
                    fontSize: '1.25rem',
                    fontWeight: 700,
                  }}
                />
              </div>

              <SubmitButton
                variant="primary"
                className={styles.submitButton}
                pendingLabel="Verifying…"
              >
                Verify code
              </SubmitButton>
            </form>

            <form
              action={resendAction}
              style={{ marginTop: '0.75rem' }}
              onSubmit={() => setResendKey(crypto.randomUUID())}
            >
              <input type="hidden" name="idempotencyKey" value={resendKey} />
              <input type="hidden" name="email" value={email} />
              <SubmitButton
                variant="outline"
                className={styles.submitButton}
                pendingLabel="Sending…"
              >
                Resend code
              </SubmitButton>
            </form>

            <p className={styles.footerText}>
              Wrong email?{' '}
              <Link href="/forgot-password" className={styles.link}>
                Start over
              </Link>
            </p>
          </>
        )}

        {step === 'reset' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Create a new password</h1>
              <p className={styles.description}>
                Set a new password for <strong>{email}</strong>.
              </p>
            </div>

            <form action={resetAction} className={styles.form} onSubmit={handleResetSubmit}>
              <input type="hidden" name="idempotencyKey" value={resetKey} />
              <input type="hidden" name="email" value={email} />
              <input type="hidden" name="resetToken" value={resetToken} />

              <div className={styles.field}>
                <label htmlFor="password" className={styles.label}>
                  New password
                </label>
                <div className={styles.passwordWrapper}>
                  <input
                    id="password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    className={styles.passwordInput}
                    placeholder="Create a strong password"
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <button
                    type="button"
                    className={styles.passwordToggle}
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? (
                      <EyeOff className={styles.passwordIcon} />
                    ) : (
                      <Eye className={styles.passwordIcon} />
                    )}
                  </button>
                </div>
                <ul
                  aria-label="Password requirements"
                  style={{
                    listStyle: 'none',
                    margin: '0.5rem 0 0',
                    padding: 0,
                    display: 'grid',
                    gap: '0.125rem',
                    fontSize: '0.75rem',
                  }}
                >
                  {PASSWORD_REQUIREMENTS.map((req) => {
                    const met = req.test(password)
                    return (
                      <li
                        key={req.id}
                        style={{
                          color: met ? '#15803d' : 'var(--color-navy-500, #64748b)',
                          fontWeight: met ? 600 : 400,
                        }}
                      >
                        {met ? '✓' : '○'} {req.label}
                      </li>
                    )
                  })}
                </ul>
              </div>

              <div className={styles.field}>
                <label htmlFor="confirm_password" className={styles.label}>
                  Retype new password
                </label>
                <div className={styles.passwordWrapper}>
                  <input
                    id="confirm_password"
                    name="confirm_password"
                    type={showConfirm ? 'text' : 'password'}
                    required
                    minLength={8}
                    className={styles.passwordInput}
                    placeholder="Re-enter your new password"
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className={styles.passwordToggle}
                    onClick={() => setShowConfirm(!showConfirm)}
                    aria-label={showConfirm ? 'Hide password' : 'Show password'}
                    aria-pressed={showConfirm}
                  >
                    {showConfirm ? (
                      <EyeOff className={styles.passwordIcon} />
                    ) : (
                      <Eye className={styles.passwordIcon} />
                    )}
                  </button>
                </div>
              </div>

              {(clientError || resetState.error) && (
                <p className={styles.error} role="alert">
                  {clientError ?? resetState.error}
                </p>
              )}

              <SubmitButton
                variant="primary"
                className={styles.submitButton}
                pendingLabel="Saving password…"
              >
                Reset password
              </SubmitButton>
            </form>

            <p className={styles.footerText}>
              Need a new code?{' '}
              <Link href="/forgot-password" className={styles.link}>
                Start over
              </Link>
            </p>
          </>
        )}

        {step === 'done' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Password updated</h1>
              <p className={styles.description}>
                Your password was changed successfully. Sign in with your new password.
              </p>
            </div>

            <p className={styles.notice} role="status">
              If your account is still awaiting Super Admin approval, you&apos;ll be able to sign in
              once it is activated.
            </p>

            <Link href="/login?notice=password-reset" className={styles.link}>
              <span style={{ display: 'block', textAlign: 'center' }}>Go to sign in</span>
            </Link>
          </>
        )}
      </Card>
    </motion.div>
  )
}
