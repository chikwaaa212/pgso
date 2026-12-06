import 'server-only'

import { randomUUID } from 'crypto'

import prisma from '@/lib/prisma'
import { writeAuditLog } from '@/lib/audit'

export const MANUAL_EMPLOYEE_MAX_NAME = 120

/** Normalize a hand-typed employee name (collapse spaces, trim, cap length). */
export function cleanManualEmployeeName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MANUAL_EMPLOYEE_MAX_NAME)
}

export interface ResolvedManualEmployee {
  id: string
  full_name: string
}

/**
 * Resolve a name typed by personnel/admin for a recipient who has no account
 * yet. Existing employee directory rows are reused; otherwise a directory-only
 * profile is created (role `employee`, active, no employee number) so requests,
 * issuances, assignments, and reports can still reference a stable id.
 *
 * Returns null when the name is blank or the write fails — callers surface a
 * normal validation error in that case.
 */
export async function resolveManualEmployee(
  rawName: string,
  actorId?: string | null
): Promise<ResolvedManualEmployee | null> {
  const fullName = cleanManualEmployeeName(rawName)
  if (!fullName) return null

  try {
    const existing = await prisma.profile.findFirst({
      where: {
        full_name: { equals: fullName, mode: 'insensitive' },
        role: 'employee',
      },
      orderBy: [{ status: 'asc' }, { created_at: 'asc' }],
      select: { id: true, full_name: true },
    })
    if (existing) {
      return { id: existing.id, full_name: existing.full_name ?? fullName }
    }

    const id = randomUUID()
    await prisma.profile.create({
      data: {
        id,
        full_name: fullName,
        role: 'employee',
        status: 'active',
        profile_completed: true,
        profile_completed_at: new Date(),
      },
    })

    if (actorId) {
      await writeAuditLog({
        userId: actorId,
        action: 'employee.manual.create',
        module: 'employees',
        details: {
          summary: `Added offline employee "${fullName}" from a typed name`,
          reference_id: id,
        },
      })
    }

    // The employee pick-lists are cached for 60s — drop them so the record is
    // immediately selectable on the next form open.
    try {
      const { bustCachePrefixes } = await import('@/lib/personnel-cache')
      await bustCachePrefixes([
        'personnel:issuance-form-options',
        'personnel:request-form-options',
      ])
    } catch {
      /* cache is optional in local/dev setups */
    }

    return { id, full_name: fullName }
  } catch (e) {
    console.error('[resolveManualEmployee]', e)
    return null
  }
}
