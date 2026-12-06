'use client'

import { useActionState, useState } from 'react'
import Link from 'next/link'
import { Eye, EyeOff } from 'lucide-react'
import { motion } from 'framer-motion'
import { resendSignupOtp, signup, verifySignupOtp } from '../auth'
import { OAuthButton } from '../oauth-button'
import type { SelfRegisterRole } from '../oauth'
import type { SignupState } from '@/types'
import { PASSWORD_REQUIREMENTS, isStrongPassword } from '@/lib/password-policy'
import { SubmitButton } from '@/components/ui/submit-button'
import { Card } from '@/components/ui/card'
import styles from '../login/page.module.css'

const INITIAL: SignupState = { error: undefined }
const CODE_LENGTH = 6

const ROLE_OPTIONS: { value: SelfRegisterRole; title: string; hint: string }[] = [
  { value: 'employee', title: 'Employee', hint: 'File requests & track issuances' },
  { value: 'pgso_personnel', title: 'PGSO Personnel', hint: 'Manage assets, deliveries & issuances' },
]

function RolePicker({
  role,
  onChange,
}: {
  role: SelfRegisterRole
  onChange: (r: SelfRegisterRole) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Account type"
      style={{
        display: 'grid',
        gap: '0.5rem',
        gridTemplateColumns: '1fr 1fr',
        marginBottom: '1rem',
      }}
    >
      {ROLE_OPTIONS.map((opt) => {
        const selected = role === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(opt.value)}
            style={{
              textAlign: 'left',
              borderRadius: '0.5rem',
              border: selected
                ? '2px solid var(--color-yellow-500)'
                : '1px solid var(--color-navy-300)',
              background: selected ? 'rgba(245, 197, 2, 0.08)' : 'transparent',
              padding: '0.625rem 0.75rem',
              cursor: 'pointer',
            }}
          >
            <span style={{ display: 'block', fontWeight: 700, fontSize: '0.875rem' }}>
              {opt.title}
            </span>
            <span style={{ display: 'block', fontSize: '0.75rem', opacity: 0.75 }}>{opt.hint}</span>
          </button>
        )
      })}
    </div>
  )
}

export default function SignupPage() {
  const [role, setRole] = useState<SelfRegisterRole>('employee')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [password, setPassword] = useState('')
  const [clientError, setClientError] = useState<string | null>(null)

  const [signupState, signupAction] = useActionState<SignupState, FormData>(signup, INITIAL)
  const [verifyState, verifyAction] = useActionState<SignupState, FormData>(
    verifySignupOtp,
    INITIAL
  )
  const [resendState, resendAction] = useActionState<SignupState, FormData>(
    resendSignupOtp,
    INITIAL
  )

  const [signupKey] = useState(() => crypto.randomUUID())
  const [verifyKey] = useState(() => crypto.randomUUID())
  const [resendKey, setResendKey] = useState(() => crypto.randomUUID())

  const email = verifyState.email ?? signupState.email ?? resendState.email ?? ''
  const activeRole = (verifyState.role ?? signupState.role ?? role) as SelfRegisterRole

  const alreadyVerified =
    signupState.alreadyVerified || verifyState.alreadyVerified || resendState.alreadyVerified
  const approved = signupState.needsApproval || verifyState.needsApproval
  const needsCode =
    signupState.needsVerification || verifyState.needsVerification || resendState.needsVerification

  const step = alreadyVerified ? 'signin' : approved ? 'approval' : needsCode ? 'verify' : 'form'

  function handleSignupSubmit(event: React.FormEvent<HTMLFormElement>) {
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
        {step === 'form' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Create your account</h1>
              <p className={styles.description}>
                Sign up with your email and a verification code, or continue with Google. A Super
                Admin reviews and approves your account before you can sign in.
              </p>
            </div>

            <OAuthButton mode="signup" role={role} />

            <form action={signupAction} className={styles.form} onSubmit={handleSignupSubmit}>
              <input type="hidden" name="idempotencyKey" value={signupKey} />
              <input type="hidden" name="role" value={role} />

              <div className={styles.field}>
                <label htmlFor="full_name" className={styles.label}>
                  Full name
                </label>
                <input
                  id="full_name"
                  name="full_name"
                  type="text"
                  required
                  className={styles.input}
                  placeholder="Juan Dela Cruz"
                  autoComplete="name"
                />
              </div>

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

              <div className={styles.field}>
                <label htmlFor="password" className={styles.label}>
                  Password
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
                  Confirm password
                </label>
                <div className={styles.passwordWrapper}>
                  <input
                    id="confirm_password"
                    name="confirm_password"
                    type={showConfirm ? 'text' : 'password'}
                    required
                    minLength={8}
                    className={styles.passwordInput}
                    placeholder="Re-enter your password"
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

              <div>
                <span className={styles.label}>Account type</span>
                <div style={{ marginTop: '0.5rem' }}>
                  <RolePicker role={role} onChange={setRole} />
                </div>
              </div>

              {(clientError || signupState.error) && (
                <p className={styles.error} role="alert">
                  {clientError ?? signupState.error}
                </p>
              )}

              <SubmitButton
                variant="primary"
                className={styles.submitButton}
                pendingLabel="Creating account…"
              >
                Create account
              </SubmitButton>
            </form>

            <p style={{ marginTop: '1rem', fontSize: '0.75rem', opacity: 0.75, textAlign: 'center' }}>
              We&apos;ll email you a {CODE_LENGTH}-digit code to verify your address.
            </p>
          </>
        )}

        {step === 'verify' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Verify your email</h1>
              <p className={styles.description}>
                We sent a {CODE_LENGTH}-digit code to <strong>{email}</strong>. Enter it below to
                confirm your address.
              </p>
            </div>

            {(verifyState.error ?? resendState.error) && (
              <p className={styles.error} role="alert">
                {verifyState.error ?? resendState.error}
              </p>
            )}

            {resendState.resent && (
              <p className={styles.notice} role="status">
                A new code was sent to {email}.
              </p>
            )}

            <form action={verifyAction} className={styles.form}>
              <input type="hidden" name="idempotencyKey" value={verifyKey} />
              <input type="hidden" name="email" value={email} />
              <input type="hidden" name="role" value={activeRole} />

              <div className={styles.field}>
                <label htmlFor="token" className={styles.label}>
                  Verification code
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
                Verify email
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
              <Link href="/signup" className={styles.link}>
                Start over
              </Link>
            </p>
          </>
        )}

        {step === 'approval' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Email verified</h1>
              <p className={styles.description}>
                <strong>{email}</strong> is confirmed. Your account is now waiting for Super Admin
                approval — you&apos;ll be able to sign in once it is activated.
              </p>
            </div>

            <p className={styles.notice} role="status">
              Keep an eye out for approval, then sign in with your email and password.
            </p>

            <Link href="/login" className={styles.link}>
              <span style={{ display: 'block', textAlign: 'center' }}>Go to sign in</span>
            </Link>
          </>
        )}

        {step === 'signin' && (
          <>
            <div className={styles.header}>
              <h1 className={styles.title}>Email already verified</h1>
              <p className={styles.description}>
                This address is already confirmed. Sign in with your password, or wait for Super
                Admin approval if you just registered.
              </p>
            </div>

            <Link href="/login" className={styles.link}>
              <span style={{ display: 'block', textAlign: 'center' }}>Go to sign in</span>
            </Link>
          </>
        )}

        {step === 'form' && (
          <p className={styles.footerText}>
            Already have an account?{' '}
            <Link href="/login" className={styles.link}>
              Sign in
            </Link>
          </p>
        )}
      </Card>
    </motion.div>
  )
}
