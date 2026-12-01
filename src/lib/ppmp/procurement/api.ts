import "server-only";

import prisma from "@/lib/prisma";
import { createClient } from "@/lib/supabase/server";
import { PERSONNEL_API_ROLES, resolveApiAccess } from "@/lib/api-guard";

export interface ProcurementApiIdentity {
  userId: string;
  isSuperAdmin: boolean;
}

/**
 * Shared route guard: authenticate (401), authorize personnel/super_admin
 * (403), then return the identity. Route-specific lookups happen after this.
 */
export async function requireProcurementApi(): Promise<
  { ok: true; identity: ProcurementApiIdentity } | { ok: false; response: Response }
> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const profile = user
      ? await prisma.profile
          .findUnique({ where: { id: user.id }, select: { role: true, status: true } })
          .catch(() => null)
      : null;
    const access = resolveApiAccess(
      { userId: user?.id ?? null, role: profile?.role ?? null, status: profile?.status ?? null },
      PERSONNEL_API_ROLES
    );
    if (access === 401) return { ok: false, response: new Response("Unauthorized.", { status: 401 }) };
    if (access === 403) return { ok: false, response: new Response("Forbidden.", { status: 403 }) };
    return {
      ok: true,
      identity: { userId: user!.id, isSuperAdmin: profile!.role === "super_admin" },
    };
  } catch {
    return { ok: false, response: new Response("Unauthorized.", { status: 401 }) };
  }
}

/** True when `userId` may read a run owned by `ownerId`. */
export function canReadRun(
  identity: ProcurementApiIdentity,
  ownerId: string
): boolean {
  return identity.isSuperAdmin || identity.userId === ownerId;
}
