import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createClient } from '@/lib/supabase/server'
import prisma from '@/lib/prisma'
import { writeAuditLog } from '@/lib/audit'
import { SIGNUP_ROLE_COOKIE, OAUTH_MODE_COOKIE, parseOAuthMode } from '@/app/(auth)/oauth'

const roleRoutes: Record<string, string> = {
  super_admin: '/super-admin/dashboard',
  pgso_personnel: '/personnel/dashboard',
  employee: '/employee/dashboard',
}

/** Only same-origin paths are honored for `next` (open-redirect guard). */
function safeNext(value: string | null): string {
  if (value && value.startsWith('/') && !value.startsWith('//')) return value
  return '/'
}

/**
 * Absolute origin to redirect back to.
 *
 * `new URL(request.url).origin` is the *internal* address the Next server is
 * bound to (behind Render that is `http://localhost:10000`), not the public
 * host the browser used. Prefer the configured public app URL, then the
 * proxy's forwarded headers, and only fall back to the request URL.
 */
function resolveOrigin(request: Request): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '')
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      // fall through to headers
    }
  }
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  const proto = request.headers.get('x-forwarded-proto') ?? 'https'
  if (host) return `${proto}://${host}`
  return new URL(request.url).origin
}

function parseRole(value: string | null | undefined): 'employee' | 'pgso_personnel' {
  return value === 'pgso_personnel' ? 'pgso_personnel' : 'employee'
}

async function auditBestEffort(entry: {
  userId: string
  action: string
  summary: string
}) {
  try {
    await writeAuditLog({
      userId: entry.userId,
      action: entry.action,
      module: 'auth',
      details: { purpose: 'OAuth sign-in', summary: entry.summary },
    })
  } catch {
    // audit is best-effort
  }
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url)
  const origin = resolveOrigin(request)
  const code = requestUrl.searchParams.get('code')
  const next = safeNext(requestUrl.searchParams.get('next'))

  if (code) {
    const supabase = await createClient()
    const { error } = await supabase.auth.exchangeCodeForSession(code)

    if (!error) {
      const {
        data: { user },
      } = await supabase.auth.getUser()

      if (user) {
        const email = user.email ?? 'unknown email'
        const fullName =
          (user.user_metadata?.full_name as string | undefined)?.trim() ||
          (user.user_metadata?.name as string | undefined)?.trim() ||
          email.split('@')[0] ||
          'Employee'

        // Role the user picked on the signup page (cookie set before the
        // Google round-trip). Falls back to the invite metadata, then employee.
        // Mode tells whether this started from Sign in (login page) or Sign up.
        let requestedRole: 'employee' | 'pgso_personnel' = 'employee'
        let oauthMode: 'signin' | 'signup' = 'signin'
        try {
          const jar = await cookies()
          requestedRole = parseRole(jar.get(SIGNUP_ROLE_COOKIE)?.value)
          oauthMode = parseOAuthMode(jar.get(OAUTH_MODE_COOKIE)?.value)
          jar.delete(SIGNUP_ROLE_COOKIE)
          jar.delete(OAUTH_MODE_COOKIE)
        } catch {
          requestedRole = parseRole(user.user_metadata?.role as string | undefined)
        }

        let profile = await prisma.profile
          .findUnique({
            where: { id: user.id },
            select: { id: true, role: true, status: true },
          })
          .catch(() => null)

        // Collect audit writes and flush them concurrently before
        // redirecting — order between them doesn't matter.
        const pendingAudits: Promise<void>[] = []

        // No system account for this Google email.
        // - Sign up → create a PENDING self-registration (waits for approval).
        // - Sign in → reject: no profile is created, bounce to login.
        if (!profile) {
          if (oauthMode === 'signin') {
            await supabase.auth.signOut()
            pendingAudits.push(
              auditBestEffort({
                userId: user.id,
                action: 'auth:oauth_no_account',
                summary: `OAuth sign-in rejected for ${email}: no system account`,
              })
            )
            await Promise.allSettled(pendingAudits)
            return NextResponse.redirect(`${origin}/login?notice=no-account`)
          }
          profile = await prisma.profile
            .create({
              data: {
                id: user.id,
                full_name: fullName,
                role: requestedRole,
                status: 'pending',
              },
              select: { id: true, role: true, status: true },
            })
            .catch(() => null)
          if (profile) {
            pendingAudits.push(
              auditBestEffort({
                userId: user.id,
                action: 'auth:signup_oauth',
                summary: `OAuth self-registration for ${email} as ${profile.role}, pending approval`,
              })
            )
          }
        }

        // Only active accounts may continue — pending waits for approval,
        // inactive is blocked (mirrors login + middleware).
        if (!profile) {
          await supabase.auth.signOut()
          return NextResponse.redirect(`${origin}/login?notice=oauth-error`)
        }
        if (profile.status === 'inactive') {
          await supabase.auth.signOut()
          return NextResponse.redirect(`${origin}/login?notice=inactive`)
        }
        if (profile.status === 'pending') {
          await supabase.auth.signOut()
          return NextResponse.redirect(`${origin}/login?notice=pending`)
        }

        pendingAudits.push(
          auditBestEffort({
            userId: user.id,
            action: 'auth:login_oauth',
            summary: `OAuth sign-in as ${email}`,
          })
        )
        await Promise.allSettled(pendingAudits)
        const fallback = roleRoutes[profile.role] || '/employee/dashboard'
        // Honor `next` only when it matches the user's role area.
        const m = next.match(/^\/(super-admin|personnel|employee)(\/|$)/)
        if (m) {
          const map: Record<string, string> = {
            'super-admin': 'super_admin',
            personnel: 'pgso_personnel',
            employee: 'employee',
          }
          if (profile.role !== map[m[1]]) {
            return NextResponse.redirect(`${origin}${fallback}`)
          }
          return NextResponse.redirect(`${origin}${next}`)
        }
        return NextResponse.redirect(`${origin}${fallback}`)
      }
    }
  }

  return NextResponse.redirect(`${origin}${next}`)
}
