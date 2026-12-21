// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-c8a1-9e3d
// Build origin: Muhammad Usman | 0x4D756861
import fs from "node:fs";
import path from "node:path";
import type { Target } from "../catalog/targets.js";
import { toLongPath } from "../utils/paths.js";
import { log } from "../utils/logger.js";

/**
 * Per-target on-disk footprint after extraction (GB, conservative ceiling).
 * Windows + Linux x64 ship the heaviest Ollama bundles because they include
 * full CUDA / ROCm runtime libraries (~1.5 GB each). ARM64 + macOS targets
 * skip those libs and land much smaller. opencode adds ~0.1–0.2 GB on top per
 * target. Numbers tracked in docs/STORAGE.md — keep both in sync.
 */
const FOOTPRINT_GB: Record<Target, number> = {
  "windows-x64": 1.6, "windows-arm64": 0.5,
  "darwin-arm64": 0.4, "darwin-x64": 0.5,
  "linux-x64": 1.6, "linux-arm64": 0.5,
};

/**
 * Realistic binary footprint for the selected target subset. Default
 * --targets all lands ~5–7 GB; --targets host on a typical x64 host is
 * ~1.5–2 GB. Replaces the old flat BINARY_FOOTPRINT_GB = 1.5 which silently
 * under-counted and ENOSPC'd users mid-install on small sticks.
 */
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
  if (host !== null && host < (estimate + 2) * 1e9) {
    log.warn(`Host temp space (~${(host / 1e9).toFixed(1)} GB) may be insufficient for archive extraction (~${estimate + 2} GB estimated).`);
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
      else if (entry.isFile()) required += fs.statSync(toLongPath(full)).size;
    }
  };
  stagedRoots.forEach(visit);
  if (required > available) {
    throw new Error(`Not enough USB space to stage replacement binaries: need ${(required / 1e9).toFixed(2)} GB, have ${(available / 1e9).toFixed(2)} GB. Free space and retry. Existing binaries have not been replaced.`);
  }
}
