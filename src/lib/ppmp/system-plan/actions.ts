"use server";

import { createHash } from "node:crypto";

import { writeAuditLog } from "@/lib/audit";
import { getPersonnelScope } from "@/lib/personnel-scope";
import { getSystemPpmpPlan } from "./queries";
import type { SystemPlanOptions, SystemPlanResult } from "./types";

interface SystemPlanResponse {
  success?: boolean;
  error?: string;
  plan?: SystemPlanResult;
}

interface FinalizeResponse {
  success?: boolean;
  error?: string;
  fingerprint?: string;
  finalizedAt?: string;
  lines?: number;
  budgetCents?: number;
  officeLabel?: string;
  targetYear?: number;
}

/** Server action wrapper so the plan builder can run without a page reload. */
export async function fetchSystemPpmpPlan(
  options: Partial<SystemPlanOptions> = {}
): Promise<SystemPlanResponse> {
  try {
    const plan = await getSystemPpmpPlan(options);
    return { success: true, plan };
  } catch (error) {
    console.error("[fetchSystemPpmpPlan]", error);
    return { error: "Could not build the plan from system data. Try again." };
  }
}

/** Stable fingerprint of the figures that actually get procured. */
function fingerprintPlan(plan: SystemPlanResult): string {
  const payload = plan.items
    .filter((item) => item.qtyBase > 0)
    .map((item) => ({
      k: item.itemKey,
      q: item.qtyBase,
      qs: item.quarters,
      c: item.unitCostCents,
      t: item.totalCents,
    }));
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Personnel finalize their own plan. There is no admin approval gate: the
 * action re-reads the plan from the database (never trusting the client),
 * records an audit entry with the totals and a content fingerprint, and returns
 * the fingerprint so it can be printed on the exported PPMP.
 */
export async function finalizeSystemPpmpPlan(
  options: Partial<SystemPlanOptions> = {}
): Promise<FinalizeResponse> {
  try {
    const scope = await getPersonnelScope();
    if (!scope.userId || scope.isEmpty) {
      return { error: "Only active personnel can finalize a PPMP." };
    }

    const plan = await getSystemPpmpPlan(options);
    const lines = plan.items.filter((item) => item.qtyBase > 0).length;
    if (lines === 0) {
      return { error: "There are no priced plan lines to finalize yet." };
    }

    const fingerprint = fingerprintPlan(plan);
    const finalizedAt = new Date().toISOString();
    await writeAuditLog({
      userId: scope.userId,
      action: "ppmp.finalize",
      module: "ppmp",
      details: {
        purpose: "Finalize annual PPMP",
        summary: `Finalized PPMP FY${plan.options.targetYear} for ${plan.officeLabel}: ${lines} line(s), ₱${(
          plan.totals.budgetCents / 100
        ).toLocaleString("en-PH", { minimumFractionDigits: 2 })}.`,
        reference_id: fingerprint,
        target_year: plan.options.targetYear,
        office: plan.officeLabel,
        lines,
        budget_cents: plan.totals.budgetCents,
        by_class: plan.totals.byClass,
        history_years: plan.years,
        generated_at: plan.generatedAt,
        finalized_at: finalizedAt,
        fingerprint,
      },
    });

    return {
      success: true,
      fingerprint,
      finalizedAt,
      lines,
      budgetCents: plan.totals.budgetCents,
      officeLabel: plan.officeLabel,
      targetYear: plan.options.targetYear,
    };
  } catch (error) {
    console.error("[finalizeSystemPpmpPlan]", error);
    return { error: "Could not finalize the plan. Try again." };
  }
}
