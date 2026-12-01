/**
 * Super Admin door to the same system-data PPMP plan builder. Middleware keeps
 * /personnel/* and /super-admin/* separate, so this re-export is the admin
 * route; the builder widens scope and shows an office selector for admins.
 */
export { default, metadata } from "@/app/personnel/ppmp/page";
