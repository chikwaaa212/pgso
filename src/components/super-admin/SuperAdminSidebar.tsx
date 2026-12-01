"use client";

import { PortalSidebarNav } from "@/components/nav/PortalSidebarNav";
import { useUnreadDocuments } from "@/hooks/use-unread-documents";
import { buildSuperAdminNav, formatBadge } from "./super-admin-nav";

/**
 * Desktop left rail for the super-admin portal, grouped by workflow. Uses the
 * shared Vercel-style portal rail (workspace header, flat sections, pinned
 * account row) with the same pending-count badges as before.
 */
export function SuperAdminSidebar({
  pendingAccounts = 0,
  pendingInspections = 0,
  pendingRequests = 0,
  pendingRepairs = 0,
  totalDocuments = 0,
  userName = "Administrator",
  userDetail = "Administrator",
}: {
  pendingAccounts?: number;
  pendingInspections?: number;
  pendingRequests?: number;
  pendingRepairs?: number;
  totalDocuments?: number;
  userName?: string;
  userDetail?: string;
}) {
  // Decrement the Documents badge as receipts are opened — no reload needed.
  const unreadDocuments = useUnreadDocuments(totalDocuments);
  const { dashboard, groups } = buildSuperAdminNav({
    pendingAccounts,
    pendingInspections,
    pendingRequests,
    pendingRepairs,
    totalDocuments: unreadDocuments,
  });

  return (
    <PortalSidebarNav
      dashboard={dashboard}
      groups={groups}
      userName={userName}
      userDetail={userDetail}
      ariaLabel="Super admin sidebar"
      workspaceDetail="Administration"
      formatBadge={formatBadge}
    />
  );
}
