/**
 * Turns Supabase/GoTrue auth errors into user-facing copy. Email codes are now
 * verified by Supabase, so its messages (invalid/expired OTP, rate limits) are
 * the ones users will actually hit.
 */
export function authErrorMessage(error: {
  message?: string
  status?: number
}): string {
  const message = (error.message ?? '').toLowerCase()

  if (
    error.status === 429 ||
    message.includes('rate limit') ||
    message.includes('too many')
  ) {
    return 'Too many attempts. Please wait a minute and try again.'
  }
  if (
    message.includes('expired') ||
    message.includes('invalid') ||
    message.includes('token has expired')
  ) {
    return 'That code is invalid or expired. Request a new one.'
  }
  if (message.includes('email not confirmed')) {
    return 'Please confirm your email address first.'
  }
  return error.message || 'Something went wrong. Please try again.'
}
