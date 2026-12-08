"use client";

import { useSyncExternalStore } from "react";
import {
  importAssetsFromExcel,
  type ImportAssetsState,
} from "@/app/personnel/assets/actions";
import { CLIENT_CACHE_KEYS, bustClientCache } from "@/lib/client-cache";
import { resourcePrefix } from "@/lib/query-keys";

export type AssetImportStatus = "idle" | "running" | "success" | "error";

export interface AssetImportJob {
  status: AssetImportStatus;
  fileName: string;
  startedAt: number | null;
  finishedAt: number | null;
  result: ImportAssetsState | null;
}

const IDLE: AssetImportJob = {
  status: "idle",
  fileName: "",
  startedAt: null,
  finishedAt: null,
  result: null,
};

let job: AssetImportJob = IDLE;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeAssetImportJob(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAssetImportJob(): AssetImportJob {
  return job;
}

/** Server render has no job — keeps hydration deterministic. */
function getServerAssetImportJob(): AssetImportJob {
  return IDLE;
}

/**
 * Module-level job used by both the import dialog and the floating progress
 * card. Living outside React means the import keeps running when the user
 * closes the modal or navigates to another page.
 */
export function useAssetImportJob(): AssetImportJob {
  return useSyncExternalStore(
    subscribeAssetImportJob,
    getAssetImportJob,
    getServerAssetImportJob
  );
}

/** Bust every client cache a completed import may have changed. */
function bustAfterImport() {
  bustClientCache([
    "pgso:master-data:active",
    CLIENT_CACHE_KEYS.adminMasterData,
    CLIENT_CACHE_KEYS.dashboard,
    CLIENT_CACHE_KEYS.issuances,
    CLIENT_CACHE_KEYS.logs,
    resourcePrefix("super-admin", "master-data"),
    resourcePrefix("personnel", "assets"),
    resourcePrefix("super-admin", "assets"),
    resourcePrefix("personnel", "dashboard"),
    resourcePrefix("personnel", "issuances"),
    resourcePrefix("personnel", "logs"),
    resourcePrefix("personnel", "reports-"),
    resourcePrefix("super-admin", "reports-"),
  ]);
}

/**
 * Start an asset import in the background. Returns false when another import
 * is already running so the caller can keep the dialog open.
 */
export async function startAssetImport(
  formData: FormData,
  options: { onSuccess?: () => void } = {}
): Promise<boolean> {
  if (job.status === "running") return false;

  const file = formData.get("file");
  const fileName = file instanceof File ? file.name : "";
  job = {
    status: "running",
    fileName,
    startedAt: Date.now(),
    finishedAt: null,
    result: null,
  };
  emit();

  try {
    const result = await importAssetsFromExcel({} as ImportAssetsState, formData);
    if (result.success) {
      bustAfterImport();
      try {
        options.onSuccess?.();
      } catch {
        // A navigation-triggered unmount must not break the job.
      }
    }
    job = {
      ...job,
      status: result.success ? "success" : "error",
      finishedAt: Date.now(),
      result,
    };
  } catch (error) {
    job = {
      ...job,
      status: "error",
      finishedAt: Date.now(),
      result: {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "The import could not finish. Please try again.",
      },
    };
  }
  emit();
  return true;
}

/** Clear a finished job. Never hides a running import. */
export function dismissAssetImportJob() {
  if (job.status === "running") return;
  job = IDLE;
  emit();
}
