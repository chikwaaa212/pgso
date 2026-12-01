"use client";

import { PortalSidebarNav } from "@/components/nav/PortalSidebarNav";
import { useUnreadDocuments } from "@/hooks/use-unread-documents";
import { buildPersonnelNav, formatBadge } from "./personnel-nav";

/**
 * Desktop left rail for the personnel portal, grouped by workflow. Uses the
 * shared Vercel-style portal rail (workspace header, flat sections, pinned
 * account row) with the same pending-count badges as before.
 */
export function PersonnelSidebar({
  pendingInspections = 0,
  pendingRequests = 0,
  pendingRepairs = 0,
  totalDocuments = 0,
  userName = "PGSO Personnel",
  userDetail = "Staff",
}: {
  pendingInspections?: number;
  pendingRequests?: number;
  pendingRepairs?: number;
  totalDocuments?: number;
  userName?: string;
  userDetail?: string;
}) {
  // Decrement the Documents badge as receipts are opened — no reload needed.
  const unreadDocuments = useUnreadDocuments(totalDocuments);
  const { dashboard, groups } = buildPersonnelNav({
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
      ariaLabel="Personnel sidebar"
      workspaceDetail="Personnel workspace"
      formatBadge={formatBadge}
    />
  );
}
