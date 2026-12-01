import "server-only";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Render a filled workbook to PDF with the local LibreOffice engine.
 *
 * Using the real spreadsheet renderer (rather than re-drawing the form in
 * HTML) is what makes the on-screen preview and the printed page match the
 * client's Excel template exactly — same logo, fonts, borders and merges.
 *
 * If LibreOffice is not installed the helper throws `PdfUnavailableError`;
 * callers fall back to the HTML form so the app still works.
 */

const CONVERT_TIMEOUT_MS = 45_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 24;

/**
 * Bump whenever the workbook layout/template changes. It participates in both
 * the PDF cache key and the HTTP ETag so browsers and the disk cache cannot
 * serve a preview rendered from an older template.
 */
export const PDF_LAYOUT_VERSION = "par-v7";

const cache = new Map<string, { buffer: Buffer; at: number }>();

export class PdfUnavailableError extends Error {
  constructor(message = "LibreOffice is not available on this server.") {
    super(message);
    this.name = "PdfUnavailableError";
  }
}

function candidatePaths(): string[] {
  const env = [process.env.LIBREOFFICE_SOFFICE, process.env.SOFFICE_PATH];
  const win = [
    "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
    "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
  ];
  const mac = ["/Applications/LibreOffice.app/Contents/MacOS/soffice"];
  const linux = ["/usr/bin/soffice", "/usr/local/bin/soffice", "/usr/bin/libreoffice"];
  return [...env, ...win, ...mac, ...linux, "soffice"].filter(
    (p): p is string => typeof p === "string" && p.length > 0
  );
}

let resolved: { value: string | null } | null = null;

/** Ask a bare `soffice` on PATH whether it really exists. */
function probeBinary(binary: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(binary, ["--version"], {
      windowsHide: true,
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 5_000);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/** Locate a usable `soffice` binary once per process. */
export async function resolveSoffice(): Promise<string | null> {
  if (resolved) return resolved.value;
  for (const candidate of candidatePaths()) {
    if (candidate === "soffice") {
      // Bare command: confirm it is actually on PATH before claiming support.
      if (await probeBinary(candidate)) {
        resolved = { value: candidate };
        return candidate;
      }
      continue;
    }
    try {
      await access(candidate, fsConstants.X_OK);
      resolved = { value: candidate };
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  resolved = { value: null };
  return null;
}

/** True when PDF rendering is possible (used to choose the preview mode). */
export async function isPdfConversionAvailable(): Promise<boolean> {
  return (await resolveSoffice()) !== null;
}

// LibreOffice's headless profile is single-instance; serialise conversions so
// two preview requests cannot fight over the same install.
let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * LibreOffice spends noticeable time creating a fresh user profile on every
 * launch. Reuse one profile per server process (conversions are serialised, so
 * the profile is never used concurrently) to make the second and later
 * previews much faster.
 */
let sharedProfileDir: Promise<string> | null = null;

function getSharedProfileDir(): Promise<string> {
  if (!sharedProfileDir) {
    sharedProfileDir = mkdtemp(path.join(os.tmpdir(), "pgso-lo-profile-")).catch(
      (e) => {
        sharedProfileDir = null;
        throw e;
      }
    );
  }
  return sharedProfileDir;
}

function waitForFile(file: string, timeoutMs: number): Promise<Buffer> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const buffer = await readFile(file);
        if (buffer.length > 0) {
          resolve(buffer);
          return;
        }
      } catch {
        // not written yet
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error("Timed out waiting for LibreOffice to write the PDF."));
        return;
      }
      setTimeout(tick, 250);
    };
    void tick();
  });
}

function runSoffice(
  binary: string,
  profileDir: string,
  outDir: string,
  inputFile: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      binary,
      [
        `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
        "--headless",
        "--norestore",
        "--invisible",
        "--nodefault",
        "--nolockcheck",
        "--nofirststartwizard",
        "--convert-to",
        "pdf:calc_pdf_Export",
        "--outdir",
        outDir,
        inputFile,
      ],
      { windowsHide: true, stdio: "ignore" }
    );

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("LibreOffice conversion timed out."));
    }, CONVERT_TIMEOUT_MS);

    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", () => {
      clearTimeout(timer);
      // On Windows the launcher can exit before the worker writes the file, so
      // success is determined by the output file, not the exit code.
      resolve();
    });
  });
}

function remember(key: string, buffer: Buffer) {
  cache.set(key, { buffer, at: Date.now() });
  if (cache.size <= CACHE_MAX) return;
  const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
  if (oldest) cache.delete(oldest[0]);
}

/**
 * Conversions cost several seconds because LibreOffice starts a fresh process
 * each time. Keep finished PDFs on disk as well as in memory so repeated
 * previews stay instant across requests, route re-renders and server
 * restarts. The key is the SHA-256 of the workbook, so a changed record always
 * produces a new file.
 */
const DISK_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function diskCachePath(key: string) {
  return path.join(os.tmpdir(), "pgso-pdf-cache", `${key}.pdf`);
}

async function readDiskCache(key: string): Promise<Buffer | null> {
  const file = diskCachePath(key);
  try {
    const info = await stat(file);
    if (Date.now() - info.mtimeMs > DISK_CACHE_TTL_MS) return null;
    const buffer = await readFile(file);
    return buffer.length > 0 ? buffer : null;
  } catch {
    return null;
  }
}

async function writeDiskCache(key: string, buffer: Buffer) {
  try {
    const dir = path.join(os.tmpdir(), "pgso-pdf-cache");
    await mkdir(dir, { recursive: true });
    await writeFile(diskCachePath(key), buffer);
  } catch {
    // The disk cache is an optimisation only; never fail a preview over it.
  }
}


/** Convert a filled `.xlsx` buffer to a single document's PDF buffer. */
export async function convertXlsxToPdf(
  xlsx: Buffer,
  signature?: string
): Promise<Buffer> {
  // Prefer the caller's stable content signature: the workbook bytes embed zip
  // timestamps, so hashing them would re-convert the same document every time.
  // Bump RENDER_VERSION when the template or layout changes.
  const key = crypto
    .createHash("sha256")
    .update(signature ? `${PDF_LAYOUT_VERSION}|${signature}` : xlsx)
    .digest("hex");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.buffer;

  const fromDisk = await readDiskCache(key);
  if (fromDisk) {
    remember(key, fromDisk);
    return fromDisk;
  }

  const binary = await resolveSoffice();
  if (!binary) throw new PdfUnavailableError();

  return enqueue(async () => {
    const fresh = cache.get(key);
    if (fresh && Date.now() - fresh.at < CACHE_TTL_MS) return fresh.buffer;

    const queuedOnDisk = await readDiskCache(key);
    if (queuedOnDisk) {
      remember(key, queuedOnDisk);
      return queuedOnDisk;
    }

    const dir = await mkdtemp(path.join(os.tmpdir(), "pgso-pdf-"));
    const inputFile = path.join(dir, "document.xlsx");
    const outputFile = path.join(dir, "document.pdf");
    const profileDir = await getSharedProfileDir();
    try {
      await writeFile(inputFile, xlsx);
      await runSoffice(binary, profileDir, dir, inputFile);
      const buffer = await waitForFile(outputFile, CONVERT_TIMEOUT_MS);
      remember(key, buffer);
      await writeDiskCache(key, buffer);
      return buffer;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
