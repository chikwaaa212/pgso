'use server'

import { cookies, headers } from 'next/headers'
import { createClient, createStatelessAuthClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import prisma from '@/lib/prisma'
import { writeAuditLog } from '@/lib/audit'
import { authErrorMessage } from '@/lib/auth-error'
import { withIdempotency } from '@/lib/idempotency'
import { OTP_CODE_LENGTH } from '@/lib/otp'
import { passwordPolicyError } from '@/lib/password-policy'
import { findAuthUserByEmail } from '@/lib/signup-verification'
import { redirect, unstable_rethrow } from 'next/navigation'
import type { LoginState, SignupState } from '@/types'
import { OAUTH_PROVIDER, SIGNUP_ROLE_COOKIE, OAUTH_MODE_COOKIE, parseSignupRole, parseOAuthMode } from './oauth'

const roleRoutes: Record<string, string> = {
  super_admin: '/super-admin/dashboard',
  pgso_personnel: '/personnel/dashboard',
  employee: '/employee/dashboard',
}

/**
 * Matches Supabase/GoTrue "this address is already confirmed" failures across
 * verify + resend, so the UI can route to sign-in instead of saying
 * "request a new code" (which can never succeed for a confirmed address).
 */
function isAlreadyVerifiedMessage(message: string): boolean {
  const m = (message ?? '').toLowerCase()
  return (
    m.includes('already confirmed') ||
    m.includes('already registered') ||
    m.includes('already in use') ||
    m.includes('already exists') ||
    m.includes('email address is already')
  )
}

/** Only same-origin absolute paths are honored (open-redirect guard). */
function safeNextParam(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null
  if (!value.startsWith('/') || value.startsWith('//')) return null
  return value
}

function roleAllowsPath(role: string, path: string): boolean {
  if (path === '/' || path.startsWith('/login') || path.startsWith('/signup'))
    return true
  const m = path.match(/^\/(super-admin|personnel|employee)(\/|$)/)
  if (!m) return true
  const map: Record<string, string> = {
    'super-admin': 'super_admin',
    personnel: 'pgso_personnel',
    employee: 'employee',
  }
  return role === map[m[1]]
}

async function callbackOrigin(): Promise<string> {
  // Prefer the configured app URL — request headers (esp. x-forwarded-host)
  // can be spoofed behind proxies that pass them through, which would leak
  // the OAuth code to an attacker host via redirectTo.
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '')
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      // fall through to headers
    }
  }
  const list = await headers()
  const host = list.get('x-forwarded-host') ?? list.get('host') ?? 'localhost:3000'
  const proto = list.get('x-forwarded-proto') ?? 'http'
  return `${proto}://${host}`
}

/**
 * Starts Supabase OAuth (PKCE), distinguishing Sign in from Sign up.
 *
 * - Sign up (`mode=signup`, role picked on the signup page): first-time
 *   Google users get a PENDING profile — a Super Admin must approve before
 *   sign-in works.
 * - Sign in (`mode=signin`, login page): first-time Google users get NO
 *   profile — the callback bounces them to login?notice=no-account.
 * Returning users (any role) keep their existing profile and sign straight
 * in (subject to pending/inactive checks in the callback).
 */
export async function signInWithOAuth(formData?: FormData): Promise<never> {
  const rawNext =
    formData instanceof FormData ? (formData.get('next') as string | null) : null
  const rawRole =
    formData instanceof FormData ? (formData.get('role') as string | null) : null
  const rawMode =
    formData instanceof FormData ? (formData.get('mode') as string | null) : null
  const next = safeNextParam(rawNext)
  const role = parseSignupRole(rawRole)
  const mode = parseOAuthMode(rawMode)

  // Remember role + mode across the Google round-trip (10 min TTL).
  // The callback consumes + clears them. Validation happens again there.
  try {
    const jar = await cookies()
    jar.set(SIGNUP_ROLE_COOKIE, role, {
      path: '/',
      maxAge: 600,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
    })
    jar.set(OAUTH_MODE_COOKIE, mode, {
      path: '/',
      maxAge: 600,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
    })
  } catch {
    // best-effort: callback falls back to employee/signin when cookies are missing
  }

  const supabase = await createClient()
  const base = await callbackOrigin()
  const redirectTo = next
    ? `${base}/auth/callback?next=${encodeURIComponent(next)}`
    : `${base}/auth/callback`
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: OAUTH_PROVIDER,
    options: {
      redirectTo,
    },
  })
  if (error || !data.url) {
    redirect(`/login?notice=oauth-error`)
  }
  redirect(data.url)
}

export async function login(
  _prevState: LoginState,
  formData: FormData
): Promise<LoginState> {
  const email = formData.get('email') as string
  const password = formData.get('password') as string
  const remember = formData.get('remember') === 'on'

  if (!email || !password) {
    return { error: 'Email and password are required.' }
  }

  try {
    const tStart = Date.now()
    let tAuth = 0
    let tRole = 0
    const tFlip = 0
    // Login is naturally idempotent (signing in twice yields the same
    // session), so it skips the idempotency-key table entirely — that table
    // costs 3 DB round-trips per login (claim + complete + stale reclaim)
    // for no benefit here. Writes (signup/verify) keep withIdempotency.
    // "Remember me" off → session cookies that die when the browser closes.
    const supabase = await createClient({ persistSession: remember })
    let t0 = Date.now()
    const { data: signInData, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    })
    tAuth = Date.now() - t0

    if (error) {
      // Password correct but inbox not verified yet — surface a typed
      // state (not just text) so login can deep-link to the OTP step.
      if ((error.message ?? '').toLowerCase().includes('email not confirmed')) {
        throw Object.assign(
          new Error(
            'Please verify your email first — enter the 6-digit code we sent, then sign in.'
          ),
          { needsVerification: true, email }
        )
      }
      throw new Error(error.message)
    }

    // Reuse the user from signInWithPassword — no extra getUser() Auth
    // round-trip (was +1 RTT per login on the critical path).
    const user = signInData.user
    if (!user) {
      throw new Error('Login failed')
    }

    t0 = Date.now()
    const profile = await prisma.profile.findUnique({
      where: { id: user.id },
      select: { role: true, status: true },
    })
    tRole = Date.now() - t0

    if (!profile) {
      throw new Error('Profile not found. Contact your administrator.')
    }

    if (profile.status === 'inactive') {
      await supabase.auth.signOut()
      throw new Error('Your account is inactive.')
    }

    // Self-registrations wait for Super Admin approval: a verified but
    // still-pending account cannot sign in. The session is revoked so
    // middleware (which also blocks pending) never sees a half-authed user.
    if (profile.status === 'pending') {
      await supabase.auth.signOut()
      throw Object.assign(
        new Error(
          'Your account is waiting for Super Admin approval. You will be able to sign in once it is approved.'
        ),
        { needsApproval: true, email }
      )
    }

    const role = profile.role
    const userId = user.id

    // Mirror the "Remember me" choice in a long-lived flag cookie. Middleware
    // uses it to keep refreshed auth cookies persistent (checked) or
    // session-scoped (unchecked).
    try {
      const jar = await cookies()
      if (remember) {
        jar.set('pgso_persist', '1', {
          path: '/',
          maxAge: 400 * 24 * 60 * 60,
          sameSite: 'lax',
          secure: process.env.NODE_ENV === 'production',
        })
      } else {
        jar.delete('pgso_persist')
      }
    } catch {
      /* best-effort */
    }

    try {
      if (process.env.PERF_TRACE === '1') {
        console.log(
          `[perf login] total ${Date.now() - tStart}ms = auth ${tAuth}ms + role ${tRole}ms + flip ${tFlip}ms`
        )
      }
    } catch {
      /* ignore */
    }

    // Fire-and-forget: audit must never block the login redirect.
    void writeAuditLog({
      userId,
      action: 'auth:login',
      module: 'auth',
      details: {
        purpose: 'User sign-in',
        summary: `Signed in as ${email}`,
      },
    }).catch(() => {})

    // Guests bounced by middleware carry ?next=<protected path>.
    // Honor it only when it is same-origin AND allowed for this role —
    // otherwise fall back to the role dashboard (never an open redirect).
    const requested = safeNextParam(formData.get('next') as string | null)
    const fallback = roleRoutes[role] || '/'
    if (requested && roleAllowsPath(role, requested)) {
      // "/" itself role-routes in middleware, so send role home directly.
      redirect(requested === '/' ? fallback : requested)
    }
    redirect(fallback)
  } catch (e) {
    unstable_rethrow(e)
    if (e instanceof Error) {
      const extra = e as Error & { needsVerification?: boolean; needsApproval?: boolean; email?: string }
      if (extra.needsVerification) {
        return { error: extra.message, email: extra.email, needsVerification: true }
      }
      if (extra.needsApproval) {
        return { error: extra.message, email: extra.email, needsApproval: true }
      }
      return { error: extra.message }
    }
    return { error: 'Login failed' }
  }
}

/**
 * Self-registration with Email + Password + OTP (Super Admin approval required).
 *
 * The Supabase user is created unconfirmed through the Admin API, then Supabase
 * emails the 6-digit code from the project's "Confirm signup" template (its
 * custom SMTP sender). The profile is created PENDING — after the code is
 * verified the user still waits for a Super Admin to approve (activate) the
 * account before sign-in works.
 */
export async function signup(_prevState: SignupState, formData: FormData): Promise<SignupState> {
  const email = (((formData.get('email') as string) ?? '').trim().toLowerCase())
  const password = (formData.get('password') as string) ?? ''
  const full_name = ((formData.get('full_name') as string) ?? '').trim()
  const role = parseSignupRole(formData.get('role'))

  if (!full_name || !email || !password) {
    return { error: 'Name, email, and password are required.' }
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { error: 'Enter a valid email address.' }
  }
  const passwordError = passwordPolicyError(password)
  if (passwordError) {
    return { error: passwordError }
  }

  try {
    await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:signup',
      async () => {
        const admin = createAdminClient()
        let userId: string
        let createdNow = false

        const { data, error } = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: false,
          user_metadata: { full_name, role },
        })

        if (error || !data.user) {
          const message = (error?.message ?? '').toLowerCase()
          const alreadyExists =
            message.includes('already') ||
            message.includes('exists') ||
            message.includes('registered')

          if (!alreadyExists) {
            throw new Error(error?.message || 'Signup failed.')
          }

          // Resume an interrupted signup (user created but never verified)
          // instead of stranding the address. Confirmed accounts must sign in.
          const existing = await findAuthUserByEmail(email)
          if (!existing || existing.confirmed) {
            throw new Error(
              'An account with this email already exists. Sign in instead, or use a different email.'
            )
          }

          userId = existing.id
          const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
            password,
            user_metadata: { full_name, role },
          })
          if (updateError) throw new Error(updateError.message)
        } else {
          userId = data.user.id
          createdNow = true
        }

        try {
          await prisma.profile.upsert({
            where: { id: userId },
            update: { full_name, role, status: 'pending' },
            create: { id: userId, full_name, role, status: 'pending' },
            select: { id: true },
          })
        } catch {
          if (createdNow) await admin.auth.admin.deleteUser(userId).catch(() => {})
          throw new Error('Failed to create profile. Please try again.')
        }

        try {
          // Let Supabase send the "Confirm signup" template (its custom SMTP),
          // with {{ .Token }} rendered as the 6-digit code the UI asks for.
          const supabase = await createClient()
          const { error: sendError } = await supabase.auth.resend({
            type: 'signup',
            email,
            options: { emailRedirectTo: `${await callbackOrigin()}/auth/callback` },
          })
          if (sendError) throw new Error(authErrorMessage(sendError))
        } catch (e) {
          if (createdNow) {
            // Roll back the half-made account so a retry starts clean.
            await admin.auth.admin.deleteUser(userId).catch(() => {})
            await prisma.profile.deleteMany({ where: { id: userId } }).catch(() => {})
          }
          throw e
        }

        try {
          await writeAuditLog({
            userId,
            action: 'auth:signup',
            module: 'auth',
            details: {
              purpose: 'Self-registration (email+code)',
              summary: `Self-registered ${email} as ${role}, pending email verification`,
            },
          })
        } catch {
          // audit is best-effort
        }

        return { userId }
      }
    )

    return { needsVerification: true, email, role }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Signup failed.' }
  }
}

/**
 * Verifies the 6-digit code emailed by `signup`. On success the Supabase email
 * is confirmed and the profile is left PENDING — the client shows a
 * "waiting for approval" panel instead of redirecting to a dashboard.
 */
export async function verifySignupOtp(
  _prevState: SignupState,
  formData: FormData
): Promise<SignupState> {
  const email = (((formData.get('email') as string) ?? '').trim().toLowerCase())
  const token = ((formData.get('token') as string) ?? '').trim().replace(/\s+/g, '')
  const role = parseSignupRole(formData.get('role'))

  if (!email || !token) {
    return {
      error: `Email and ${OTP_CODE_LENGTH}-digit code are required.`,
      needsVerification: true,
      email,
    }
  }
  if (!/^\d{6}$/.test(token)) {
    return {
      error: `Enter the ${OTP_CODE_LENGTH}-digit code from your email.`,
      needsVerification: true,
      email,
    }
  }

  try {
    const outcome = await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:verify-signup-otp',
      async () => {
        // Supabase validates the emailed OTP and confirms the address. The
        // stateless client is used so verifying does not create a browser
        // session for a still-pending account (middleware would sign it out).
        const auth = createStatelessAuthClient()
        const { data: verified, error } = await auth.auth.verifyOtp({
          email,
          token,
          type: 'signup',
        })
        if (error || !verified.user) {
          throw new Error(authErrorMessage(error ?? { message: 'Verification failed.' }))
        }

        const userId = verified.user.id
        const metadata = verified.user.user_metadata ?? {}
        const fullName =
          ((metadata.full_name as string | undefined)?.trim() ?? '') ||
          email.split('@')[0] ||
          'User'
        const metaRole = parseSignupRole((metadata.role as string | undefined) ?? role)

        try {
          await prisma.profile.upsert({
            where: { id: userId },
            update: { full_name: fullName, role: metaRole, status: 'pending' },
            create: {
              id: userId,
              full_name: fullName,
              role: metaRole,
              status: 'pending',
            },
            select: { id: true },
          })
        } catch {
          throw new Error('Email verified but profile setup failed. Try signing in.')
        }

        try {
          await writeAuditLog({
            userId,
            action: 'auth:signup_verified',
            module: 'auth',
            details: {
              purpose: 'Self-registration email verified',
              summary: `Verified ${email} as ${metaRole}, pending approval`,
            },
          })
        } catch {
          // best-effort
        }

        return { role: metaRole, userId }
      }
    )

    const verifiedRole = (outcome.result as { role: string }).role
    return { needsApproval: true, email, role: verifiedRole }
  } catch (e) {
    unstable_rethrow(e)
    const message = e instanceof Error ? e.message : 'Verification failed.'
    if (isAlreadyVerifiedMessage(message)) {
      return { error: undefined, alreadyVerified: true, email }
    }
    return {
      error: message,
      needsVerification: true,
      email,
    }
  }
}

/** Re-sends the signup confirmation code through Supabase. */
export async function resendSignupOtp(
  _prevState: SignupState,
  formData: FormData
): Promise<SignupState> {
  const email = (((formData.get('email') as string) ?? '').trim().toLowerCase())
  if (!email) return { error: 'Email is required.', needsVerification: true }

  try {
    await withIdempotency(
      formData.get('idempotencyKey') as string,
      'auth:resend-signup-otp',
      async () => {
        const supabase = await createClient()
        const { error } = await supabase.auth.resend({
          type: 'signup',
          email,
          options: { emailRedirectTo: `${await callbackOrigin()}/auth/callback` },
        })
        if (error) throw new Error(authErrorMessage(error))
        return { sent: true }
      }
    )
    return { needsVerification: true, resent: true, email }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Could not resend code.'
    if (isAlreadyVerifiedMessage(message)) {
      return { error: undefined, alreadyVerified: true, email }
    }
    return {
      error: message,
      needsVerification: true,
      email,
    }
  }
}

export async function logout() {
  const supabase = await createClient()
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.auth as any).getClaims().catch(() => ({ data: null }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sub = (data?.claims as any)?.sub as string | undefined
    if (sub) {
      const { bustRoleCache } = await import('@/lib/personnel-scope')
      bustRoleCache(sub)
      const { bustMiddlewareRoleCache } = await import('@/lib/personnel-cache')
      await bustMiddlewareRoleCache(sub).catch(() => {})
    } else {
      const { bustRoleCache } = await import('@/lib/personnel-scope')
      bustRoleCache()
    }
  } catch {
    /* best-effort */
  }
  await supabase.auth.signOut()
  try {
    const jar = await cookies()
    jar.delete('pgso_persist')
  } catch {
    /* best-effort */
  }
  redirect('/login')
}
