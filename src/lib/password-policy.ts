/** Shared password policy for email/password self-registration. */

export interface PasswordRequirement {
  id: string
  label: string
  test: (value: string) => boolean
}

export const PASSWORD_REQUIREMENTS: PasswordRequirement[] = [
  { id: 'length', label: 'At least 8 characters', test: (v) => v.length >= 8 },
  { id: 'lower', label: 'One lowercase letter', test: (v) => /[a-z]/.test(v) },
  { id: 'upper', label: 'One uppercase letter', test: (v) => /[A-Z]/.test(v) },
  { id: 'number', label: 'One number', test: (v) => /\d/.test(v) },
  {
    id: 'special',
    label: 'One special character (!@#$%^&* etc.)',
    test: (v) => /[^A-Za-z0-9]/.test(v),
  },
]

export function unmetPasswordRequirements(value: string): PasswordRequirement[] {
  return PASSWORD_REQUIREMENTS.filter((req) => !req.test(value))
}

export function isStrongPassword(value: string): boolean {
  return unmetPasswordRequirements(value).length === 0
}

/** User-facing error for the first unmet requirement, or null when valid. */
export function passwordPolicyError(value: string): string | null {
  const missing = unmetPasswordRequirements(value)
  if (missing.length === 0) return null
  return `Password is not strong enough: ${missing.map((req) => req.label.toLowerCase()).join(', ')}.`
}
