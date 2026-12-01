import { getDashboardStats } from "@/app/personnel/inspections/actions";
import { getDepartmentOptions } from "@/app/personnel/department/actions";
import { cacheKey, withCache } from "@/lib/personnel-cache";
import prisma from "@/lib/prisma";
import { PersonnelNavbar } from "@/components/personnel/PersonnelNavbar";
import { PersonnelSidebar } from "@/components/personnel/PersonnelSidebar";

const ROLE_LABELS: Record<string, string> = {
  pgso_personnel: "PGSO Personnel",
  super_admin: "Super Admin",
  employee: "Employee",
};

async function getSidebarUser(): Promise<{ name: string; detail: string; office: string | null }> {
  const fallback = { name: "PGSO Personnel", detail: "Staff", office: null as string | null };
  try {
    // Single auth + single profile read: getCurrentUserId is per-request
    // memoized, and this one findUnique covers both scope display fields
    // (previously getPersonnelScope did role/status + this did a second
    // findUnique for the same row).
    const { getCurrentUserId } = await import("@/lib/personnel-scope");
    const userId = await getCurrentUserId();
    if (!userId) return fallback;
    // Profile display fields cached in Redis (120s, per-user key) so every
    // personnel navigation / refresh doesn't re-hit the database.
    const cached = await withCache(
      cacheKey("personnel:sidebar-user", { u: userId }),
      120,
      () =>
        prisma.profile
          .findUnique({
            where: { id: userId as string },
            select: { full_name: true, role: true, position: true, office: true },
          })
          .catch(() => null),
    );
    const profile = cached as {
      full_name: string | null;
      role: string | null;
      position: string | null;
      office: string | null;
    } | null;
    let email: string | undefined;
    if (!profile?.full_name?.trim()) {
      // Memoized + claims-first: shares the request's Auth verification
      // instead of paying for a second getUser() round-trip.
      const { getSessionIdentity } = await import("@/lib/personnel-scope");
      email = ((await getSessionIdentity()).email ?? undefined) || undefined;
    }
    const name =
      profile?.full_name?.trim() || email || fallback.name;
    const position = profile?.position?.trim();
    const office = profile?.office?.trim();
    const detail =
      [position, office].filter(Boolean).join(" · ") ||
      (profile?.role ? (ROLE_LABELS[profile.role] ?? profile.role) : fallback.detail);
    return { name, detail, office: office || null };
  } catch {
    return fallback;
  }
}

/**
 * Streams in parallel with the page — the layout no longer awaits this,
 * so back-navigation paints page content without waiting for badge counts.
 */
export async function PersonnelNavbarLoader() {
  const [stats, sidebarUser, departments] = await Promise.all([
    getDashboardStats(),
    getSidebarUser(),
    getDepartmentOptions().catch(() => []),
  ]);
  return (
    <PersonnelNavbar
      pendingInspections={stats.pendingInspections}
      pendingRequests={stats.pendingRequests}
      pendingRepairs={stats.pendingRepairs}
      totalDocuments={stats.totalDocuments}
      userName={sidebarUser.name}
      userDetail={sidebarUser.detail}
      currentDepartment={sidebarUser.office}
      departments={departments}
    />
  );
}

/**
 * Streams the desktop left rail. Shares the request-memoized dashboard stats
 * with the navbar loader, so the badge counts cost no extra queries.
 */
export async function PersonnelSidebarLoader() {
  const [stats, sidebarUser] = await Promise.all([
    getDashboardStats(),
    getSidebarUser(),
  ]);
  return (
    <PersonnelSidebar
      pendingInspections={stats.pendingInspections}
      pendingRequests={stats.pendingRequests}
      pendingRepairs={stats.pendingRepairs}
      totalDocuments={stats.totalDocuments}
      userName={sidebarUser.name}
      userDetail={sidebarUser.detail}
    />
  );
}

/**
 * @deprecated No longer a skeleton — the navbar is static chrome and must
 * never show a pulse placeholder. Kept for backwards-compat; renders the
 * real instant nav with default (zero-badge) props.
 */
export function PersonnelSidebarSkeleton() {
  return <PersonnelNavbar />;
}
