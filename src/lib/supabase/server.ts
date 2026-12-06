import 'server-only'

import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

/**
 * Creates the SSR Supabase client.
 *
 * `persistSession: false` writes the auth cookies as **session cookies**
 * (no `maxAge`/`expires`), so closing the browser signs the user out. The
 * login action uses it when "Remember me" is unchecked. `@supabase/ssr`
 * otherwise forces a 400-day `maxAge` on every auth cookie.
 */
export async function createClient(
  options: { persistSession?: boolean } = {}
) {
  const cookieStore = await cookies()
  const persistSession = options.persistSession !== false

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options: cookieOptions }) => {
              if (persistSession) {
                cookieStore.set(name, value, cookieOptions)
                return
              }
              // Strip expiry so the browser treats it as a session cookie.
              const sessionOptions = { ...cookieOptions }
              delete sessionOptions.maxAge
              delete sessionOptions.expires
              cookieStore.set(name, value, sessionOptions)
            })
          } catch {
            // Called from a Server Component where cookies are read-only.
            // The middleware refreshes the session, so this can be ignored.
          }
        },
      },
    }
  )
}
