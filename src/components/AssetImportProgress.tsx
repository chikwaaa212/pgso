"use client";

import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import {
  dismissAssetImportJob,
  useAssetImportJob,
} from "@/lib/asset-import-job";
import type { ImportAssetsState } from "@/app/personnel/assets/actions";

function summaryLine(result: ImportAssetsState) {
  const parts = [
    `${result.created ?? 0} new ${result.created === 1 ? "item" : "items"} added`,
    (result.updated ?? 0) > 0
      ? `${result.updated} existing ${result.updated === 1 ? "item" : "items"} updated`
      : "",
    (result.masterDataCreated ?? 0) > 0
      ? `${result.masterDataCreated} new Master Data ${result.masterDataCreated === 1 ? "code" : "codes"} saved`
      : "",
    (result.skipped ?? 0) > 0
      ? `${result.skipped} ${result.skipped === 1 ? "row" : "rows"} skipped`
      : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

/**
 * Bottom-right progress card for Excel asset imports. It sits outside the
 * import dialog (mounted once in the root layout), so the user can close the
 * modal and keep working on any page while the import runs.
 */
export function AssetImportProgress() {
  const job = useAssetImportJob();

  if (job.status === "idle") return null;

  const errors = job.result?.errors ?? [];
  const running = job.status === "running";
  const success = job.status === "success";

  const tone = running
    ? "border-navy-300 bg-white text-navy-900"
    : success
      ? "border-green-300 bg-green-50 text-green-900"
      : "border-red-300 bg-red-50 text-red-900";

  return (
    <div
      role={success || running ? "status" : "alert"}
      aria-live="polite"
      className={`fixed bottom-4 right-4 z-[90] w-[22rem] max-w-[calc(100vw-2rem)] rounded-lg border p-4 text-sm shadow-lg ${tone}`}
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0">
          {running ? (
            <Loader2 className="size-5 animate-spin text-navy-700" />
          ) : success ? (
            <CheckCircle2 className="size-5 text-green-700" />
          ) : (
            <AlertTriangle className="size-5 text-red-700" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {running
              ? "Importing assets…"
              : success
                ? "Import finished"
                : "Import needs attention"}
          </p>

          {running ? (
            <>
              <p className="mt-1 break-words text-xs text-navy-700">
                {job.fileName || "Working on your file"}
              </p>
              <p className="mt-2 text-xs text-navy-600">
                You can keep working or open another page — this keeps running
                and we&apos;ll show the result here.
              </p>
            </>
          ) : success ? (
            <>
              <p className="mt-1 break-words text-xs">
                {summaryLine(job.result ?? {})}
              </p>
              {errors.length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs font-semibold">
                    View {errors.length} row {errors.length === 1 ? "note" : "notes"}
                  </summary>
                  <ul className="mt-1 max-h-40 list-disc space-y-1 overflow-y-auto pl-4 text-xs">
                    {errors.map((message, index) => (
                      <li key={index}>{message}</li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p className="mt-1 text-xs">Every row was imported cleanly.</p>
              )}
            </>
          ) : (
            <>
              <p className="mt-1 break-words text-xs">
                {job.result?.error ??
                  "Nothing was saved. Please check the file and try again."}
              </p>
              {errors.length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs font-semibold">
                    View {errors.length} row {errors.length === 1 ? "note" : "notes"}
                  </summary>
                  <ul className="mt-1 max-h-40 list-disc space-y-1 overflow-y-auto pl-4 text-xs">
                    {errors.map((message, index) => (
                      <li key={index}>{message}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </div>

        {!running ? (
          <button
            type="button"
            onClick={dismissAssetImportJob}
            className="shrink-0 rounded p-1 opacity-70 transition-opacity hover:opacity-100"
            aria-label="Dismiss import result"
          >
            <X className="size-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
