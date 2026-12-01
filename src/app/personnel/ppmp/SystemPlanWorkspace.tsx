"use client";

import { useState } from "react";
import { AlertTriangle, Download, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PageHeader } from "@/components/personnel/PageHeader";
import { useToast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { fetchSystemPpmpPlan } from "@/lib/ppmp/system-plan/actions";
import { planToDraftRows } from "@/lib/ppmp/system-plan/draft";
import { downloadSystemPlanExcel } from "@/lib/ppmp/system-plan/excel";
import type { PlanItemType, SystemPlanResult } from "@/lib/ppmp/system-plan/types";
import { GppbTemplateTable } from "./GppbTemplateTable";

type TypeOption = Extract<PlanItemType, "all" | "stock" | "asset">;

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-1.5", className)}>
      <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-navy-400">
        {label}
      </span>
      {children}
    </label>
  );
}

export function SystemPlanWorkspace() {
  const [rangeYears, setRangeYears] = useState(3);
  const [itemType, setItemType] = useState<TypeOption>("all");
  const [plan, setPlan] = useState<SystemPlanResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const { toast } = useToast();

  async function analyze() {
    setLoading(true);
    setError("");
    try {
      const res = await fetchSystemPpmpPlan({
        historyYears: rangeYears,
        assetClass: itemType,
        deriveFromTrend: true,
      });
      if (!res.success || !res.plan) {
        setError(res.error ?? "Could not analyze the system data.");
        setPlan(null);
        return;
      }
      setPlan(res.plan);
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
      setPlan(null);
    } finally {
      setLoading(false);
    }
  }

  async function handleExport() {
    if (!plan) return;
    setExporting(true);
    try {
      await downloadSystemPlanExcel(plan);
      toast({ title: "PPMP template downloaded", variant: "success" });
    } catch (e) {
      console.error(e);
      toast({ title: "Export failed", description: "Try again.", variant: "error" });
    } finally {
      setExporting(false);
    }
  }

  const rows = plan ? planToDraftRows(plan) : [];

  return (
    <section className="flex flex-col gap-4">
      <PageHeader
        title="PPMP analysis"
        subtitle="Turn recorded demand, issuances and pricing into a procurement plan you can export."
      />

      <div className="flex w-full justify-center pt-1">
        <Card className="w-full max-w-2xl overflow-hidden rounded-xl border-navy-200 p-0 shadow-sm">
          <div className="h-1 w-full bg-yellow-500" aria-hidden="true" />
          <div className="flex flex-col items-center gap-7 px-6 py-9 sm:px-10">
            <div className="flex flex-col items-center gap-2 text-center">
              <span className="mb-1 inline-flex size-12 items-center justify-center rounded-full bg-yellow-100 ring-1 ring-yellow-500/40">
                <Sparkles size={20} className="text-navy-800" aria-hidden="true" />
              </span>
              <h2 className="text-lg font-semibold tracking-tight text-navy-900">
                Analyze your procurement plan
              </h2>
              <p className="max-w-md text-sm leading-relaxed text-navy-600">
                Choose how far back to look and which items to include. We derive the
                plan from your recorded demand, stock levels and unit costs.
              </p>
            </div>

            <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-end sm:justify-center">
              <Field label="Analysis range" className="w-full sm:w-48">
                <Select
                  value={String(rangeYears)}
                  onValueChange={(value) => setRangeYears(Number(value))}
                >
                  <SelectTrigger className="h-10 w-full" aria-label="Analysis range">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-white">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        Last {n} fiscal year{n === 1 ? "" : "s"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field label="Item type" className="w-full sm:w-52">
                <Select
                  value={itemType}
                  onValueChange={(value) => setItemType(value as TypeOption)}
                >
                  <SelectTrigger className="h-10 w-full" aria-label="Item type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-white">
                    <SelectItem value="all">All item types</SelectItem>
                    <SelectItem value="stock">Stock items only</SelectItem>
                    <SelectItem value="asset">Asset items only</SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              <Button
                type="button"
                variant="warning"
                className="h-10 w-full gap-1.5 rounded-[5px] px-5 text-sm font-semibold sm:w-auto"
                onClick={() => void analyze()}
                disabled={loading}
              >
                {loading ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles size={15} aria-hidden="true" />
                )}
                Analyze PPMP
              </Button>
            </div>

            {error ? (
              <div
                className="flex w-full items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-left text-sm text-red-800"
                role="alert"
              >
                <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            ) : null}
          </div>
        </Card>
      </div>

      {plan ? (
        <Card className="overflow-hidden rounded-xl border-navy-200 p-0 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-100 bg-navy-100/60 px-4 py-2.5">
            <p className="text-xs font-semibold text-navy-700">
              PPMP FY {plan.options.targetYear} · {plan.officeLabel}
            </p>
            <Button
              type="button"
              variant="outline"
              className="h-8 gap-1.5 rounded-[5px] px-3 text-xs font-semibold"
              onClick={() => void handleExport()}
              disabled={exporting || rows.length === 0}
            >
              {exporting ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download size={13} aria-hidden="true" />
              )}
              Export template
            </Button>
          </div>
          <div className="min-w-0 p-4">
            <GppbTemplateTable
              rows={rows}
              targetYear={plan.options.targetYear}
              agency={plan.officeLabel}
            />
          </div>
        </Card>
      ) : null}
    </section>
  );
}
