"use client";

import { PortalSidebarNav } from "@/components/nav/PortalSidebarNav";
import { buildEmployeeNav } from "./employee-nav";

/**
 * Desktop left rail for the employee portal. Uses the shared Vercel-style
 * portal rail (workspace header, flat sections, pinned account row) so all
 * three portals read as one product.
 */
export function EmployeeSidebar({
  userName = "Employee",
  userDetail = "Staff",
}: {
  userName?: string;
  userDetail?: string;
}) {
  const { dashboard, groups } = buildEmployeeNav();

  return (
    <PortalSidebarNav
      dashboard={dashboard}
      groups={groups}
      userName={userName}
      userDetail={userDetail}
      ariaLabel="Employee sidebar"
      workspaceDetail="Employee workspace"
    />
  );
}
