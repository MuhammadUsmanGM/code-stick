// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-c8a1-9e3d
// Build origin: Muhammad Usman | 0x4D756861
import fs from "node:fs";
import path from "node:path";
import type { Target } from "../catalog/targets.js";
import { toLongPath } from "../utils/paths.js";
import { log } from "../utils/logger.js";

/**
 * Per-target on-disk planning budget after extraction (decimal GB).
 * Based on v0.40.25 release archive sizes, with extra room for decompression,
 * file aliases on exFAT, and OpenCode. These are estimates, not measured sizes.
 * Numbers tracked in docs/STORAGE.md — keep both in sync.
 */
const FOOTPRINT_GB: Record<Target, number> = {
  "windows-x64": 4.5, "windows-arm64": 1.5,
  "darwin-arm64": 1, "darwin-x64": 1,
  "linux-x64": 4.5, "linux-arm64": 4.5,
};

/** Allow two large compressed archives to coexist during pipelined staging. */
export const ARCHIVE_HEADROOM_GB = 4;

/** Target-aware planning budget; the staging copy checks actual sizes. */
export function estimateBinaryFootprintGB(targets: readonly Target[]): number {
  return Math.ceil(targets.reduce((n, t) => n + FOOTPRINT_GB[t], 0));
}

function freeBytes(root: string): number | null {
  try {
    const stats = fs.statfsSync(root);
    return stats.bsize > 0 && stats.bavail >= 0 ? stats.bsize * stats.bavail : null;
  } catch { return null; }
}

/** Catalog sizes are estimates; warn early but don't reject an actual fit. */
export function warnBinaryStagingSpace(root: string, targets: readonly Target[], hostTemp: string): void {
  const estimate = estimateBinaryFootprintGB(targets);
  const usb = freeBytes(root);
  const host = freeBytes(hostTemp);
  if (usb !== null && usb < estimate * 1e9) {
    log.warn(`USB free space (~${(usb / 1e9).toFixed(1)} GB) is below the estimated ${estimate} GB staging budget; existing binaries will not be removed to make room.`);
  }
  if (host !== null && host < (estimate + ARCHIVE_HEADROOM_GB) * 1e9) {
    log.warn(`Host temp space (~${(host / 1e9).toFixed(1)} GB) may be insufficient for archive extraction (~${estimate + ARCHIVE_HEADROOM_GB} GB estimated).`);
  }
}

/** Before the copy, use real extracted sizes rather than catalog estimates.
 * Count files just like the copy pipeline. Unknown filesystem statistics are
 * non-fatal, and any later ENOSPC still leaves the live trees untouched. */
export function assertCopySpace(root: string, stagedRoots: readonly string[]): void {
  const available = freeBytes(root);
  if (available === null) return;
  let required = 0;
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(toLongPath(dir), { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() || entry.isSymbolicLink()) required += fs.statSync(toLongPath(full)).size;
    }
  };
  stagedRoots.forEach(visit);
  if (required > available) {
    throw new Error(`Not enough USB space to stage replacement binaries: need ${(required / 1e9).toFixed(2)} GB, have ${(available / 1e9).toFixed(2)} GB. Free space and retry. Existing binaries have not been replaced.`);
  }
}
