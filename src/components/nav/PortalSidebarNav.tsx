"use client";

import type { ComponentType, SVGProps } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { navPrefetchProps } from "@/lib/nav-prefetch";
import styles from "./PortalSidebar.module.css";

export interface PortalSidebarLink {
  label: string;
  href: string;
  description: string;
  icon: ComponentType<SVGProps<SVGSVGElement> & { size?: number | string }>;
  /** Optional pending count / queue size rendered at the row's trailing edge. */
  badge?: number;
}

export interface PortalSidebarGroup {
  title: string;
  /** Short helper line shown as the section title tooltip. */
  hint?: string;
  links: PortalSidebarLink[];
}

const defaultFormatBadge = (count: number) =>
  count > 99 ? "99+" : String(count);

/**
 * Shared desktop left rail for every portal. Vercel-dashboard layout: a
 * compact workspace header, flat section labels and full-width rounded nav
 * rows, with the signed-in account pinned to the bottom. Colors stay on the
 * portal navy / yellow palette. Hidden below 1024px — the mobile sheets in
 * the navbars carry the same links.
 */
export function PortalSidebarNav({
  dashboard,
  groups,
  userName = "User",
  userDetail = "Staff",
  ariaLabel,
  workspaceDetail,
  formatBadge = defaultFormatBadge,
}: {
  dashboard: PortalSidebarLink;
  groups: PortalSidebarGroup[];
  userName?: string;
  userDetail?: string;
  ariaLabel: string;
  /** Subtitle under the workspace name in the header, e.g. "Employee workspace". */
  workspaceDetail: string;
  formatBadge?: (count: number) => string;
}) {
  const pathname = usePathname();

  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(href + "/");

  const DashboardIcon = dashboard.icon;
  const initial = (userName.trim().charAt(0) || "U").toUpperCase();

  return (
    <aside className={styles.sidebar} aria-label={ariaLabel}>
      <div className={styles.context}>
        <Image
          src="/province-seal.png"
          alt=""
          width={24}
          height={24}
          aria-hidden="true"
          className={styles.contextMark}
        />
        <span className={styles.contextText}>
          <span className={styles.contextName}>PGSO-PSMS</span>
          <span className={styles.contextDetail}>{workspaceDetail}</span>
        </span>
      </div>

      <nav className={styles.nav} aria-label={ariaLabel}>
        <Link
          href={dashboard.href}
          className={styles.link}
          data-active={isActive(dashboard.href)}
          aria-current={isActive(dashboard.href) ? "page" : undefined}
          {...navPrefetchProps(dashboard.href)}
        >
          <DashboardIcon size={16} aria-hidden="true" className={styles.icon} />
          <span className={styles.label}>{dashboard.label}</span>
        </Link>

        {groups.map((group) => {
          const groupBadge = group.links.reduce(
            (sum, link) => sum + (link.badge ?? 0),
            0
          );
          return (
            <div key={group.title} className={styles.section}>
              <div className={styles.sectionHead}>
                <span className={styles.sectionLabel} title={group.hint}>
                  {group.title}
                </span>
                {groupBadge > 0 && (
                  <span
                    className={styles.sectionBadge}
                    aria-label={`${groupBadge} pending`}
                  >
                    {formatBadge(groupBadge)}
                  </span>
                )}
              </div>
              {group.links.map((link) => {
                const Icon = link.icon;
                const active = isActive(link.href);
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={styles.link}
                    data-active={active}
                    aria-current={active ? "page" : undefined}
                    title={link.description}
                    {...navPrefetchProps(link.href)}
                  >
                    <Icon size={16} aria-hidden="true" className={styles.icon} />
                    <span className={styles.label}>{link.label}</span>
                    {(link.badge ?? 0) > 0 && (
                      <span
                        className={styles.badge}
                        aria-label={`${link.badge} pending`}
                      >
                        {formatBadge(link.badge ?? 0)}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>

      <div className={styles.footer}>
        <span className={styles.avatar} aria-hidden="true">
          {initial}
        </span>
        <span className={styles.footerText}>
          <span className={styles.footerName}>{userName}</span>
          <span className={styles.footerDetail}>{userDetail}</span>
        </span>
      </div>
    </aside>
  );
}
