// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-c8a1-9e3d
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
import fs from "node:fs";
import path from "node:path";
import { ALL_TARGETS, type Target } from "../catalog/targets.js";
import { type OllamaArtifact } from "../catalog/ollama.js";
import { OPENCODE_VERSION, opencodeArtifactsFor } from "../catalog/opencode.js";
import { stripQuarantineIfMac } from "./macos.js";
import { registerCleanup } from "./process-manager.js";
import { log } from "../utils/logger.js";
import { copyDirWithProgress } from "./copy.js";
import { beginBinaryTransaction, recoverBinaryTransaction } from "./binary-transaction.js";
import { assertCopySpace } from "./binary-space.js";
import {
  bindArchiveDestDirs,
  buildArchiveWorkUnits,
  runArchiveStagingPipeline,
} from "./archive-staging.js";

export interface StageBinariesOptions {
  /**
   * Download/extract engine + opencode on the host, then copy trees to the USB
   * staging dirs. Avoids millions of small writes during zip/tgz extract on
   * slow sticks (Fast install).
   */
  extractOnHost?: boolean;
  /** Host temp root; required when extractOnHost is true. */
  hostStageRoot?: string;
  /** Parallelism for host → USB copy (see copyDirWithProgress). */
  copyConcurrency?: number;
  /** Use the installed release when adding targets to an older stick. */
  ollamaArtifacts?: Partial<Record<Target, OllamaArtifact>>;
}

/**
 * Download + extract Ollama and opencode for every target into hidden staging
 * directories on the same filesystem as the live trees, then atomically swap
 * them into `<USB>/engine` and `<USB>/opencode`. Used by both fresh install
 * and `upgrade-engine`.
 *
 * Crucially does NOT touch `<USB>/data` (model store), `<USB>/cache`, or
 * `<USB>/config`. That keeps engine refresh decoupled from the multi-GB model
 * store — re-pulling a 5GB model just because Ollama bumped a patch version is
 * not the user's idea of fun.
 */
/**
 * Stage + atomically swap engine/opencode for `targets`.
 *
 * IMPORTANT: when `targets` is a strict subset of ALL_TARGETS we MERGE the
 * staged subset into any existing live tree instead of nuking unrelated
 * targets. This lets `add-targets` add windows/linux to a stick that was
 * originally installed `--targets host` on macOS without redownloading the
 * mac binaries the user already has on the stick.
 *
 * When `targets` equals ALL_TARGETS (default install) behavior is unchanged:
 * the full live tree is replaced atomically.
 */
export async function stageAndSwapBinaries(
  drivePath: string,
  archiveTempDir: string,
  targets: readonly Target[] = ALL_TARGETS,
  opencodeVersion: string = OPENCODE_VERSION,
  options?: StageBinariesOptions,
): Promise<void> {
  if (targets.length === 0) {
    throw new Error("Internal: stageAndSwapBinaries called with empty targets list.");
  }
  const extractOnHost = options?.extractOnHost === true;
  if (extractOnHost && !options?.hostStageRoot) {
    throw new Error("Internal: extractOnHost requires hostStageRoot.");
  }

  const engineStaging = path.join(drivePath, ".engine.new");
  const opencodeStaging = path.join(drivePath, ".opencode.new");

  // Scrub any leftover staging from a previous aborted run before starting.
  // Restore recovery backups before deleting any staging directories.
  recoverBinaryTransaction(drivePath);
  for (const stale of [engineStaging, opencodeStaging]) {
    try { fs.rmSync(stale, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  fs.mkdirSync(engineStaging, { recursive: true });
  fs.mkdirSync(opencodeStaging, { recursive: true });

  // Mid-flight Ctrl-C: nuke half-extracted staging trees. The OLD engine/opencode
  // are untouched until the swap below.
  const clearStaging = () => {
    try { fs.rmSync(engineStaging, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(opencodeStaging, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  const unregisterStaging = registerCleanup(clearStaging);
  let unregisterHost: (() => void) | undefined;
  let clearHost: (() => void) | undefined;
  try {

  const hostEngine = extractOnHost ? path.join(options!.hostStageRoot!, ".engine.new") : engineStaging;
  const hostOpencode = extractOnHost ? path.join(options!.hostStageRoot!, ".opencode.new") : opencodeStaging;
  if (extractOnHost) {
    fs.mkdirSync(hostEngine, { recursive: true });
    fs.mkdirSync(hostOpencode, { recursive: true });
    clearHost = () => {
      try { fs.rmSync(hostEngine, { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.rmSync(hostOpencode, { recursive: true, force: true }); } catch { /* ignore */ }
    };
    unregisterHost = registerCleanup(clearHost);
  }

  const opencodeArtifacts = opencodeArtifactsFor(opencodeVersion);
  const units = buildArchiveWorkUnits(targets, targets, opencodeArtifacts, options?.ollamaArtifacts);
  bindArchiveDestDirs(units, hostEngine, hostOpencode, targets, targets);

  const extractWhere = extractOnHost ? "host SSD" : "USB";
  log.info(
    `Staging ${targets.length} target(s) on ${extractWhere} ` +
    `(${units.length} unique archive${units.length === 1 ? "" : "s"}, pipelined download + extract)...`,
  );
  await runArchiveStagingPipeline(archiveTempDir, units);

  const copyConcurrency = options?.copyConcurrency ?? (extractOnHost ? 4 : 1);
  if (extractOnHost) {
    assertCopySpace(drivePath, [hostEngine, hostOpencode]);
    log.info("Copying staged binaries to USB...");
    await copyDirWithProgress(hostEngine, engineStaging, "Copying engine to USB", {
      fileConcurrency: copyConcurrency,
    });
    await copyDirWithProgress(hostOpencode, opencodeStaging, "Copying opencode to USB", {
      fileConcurrency: copyConcurrency,
    });
  }

  // Partial install: graft staged targets into existing live tree so
  // unrelated targets already on the stick survive the swap. Full install:
  // straight atomic replace (existing behavior).
  // Keep both sets of backups until the caller has saved its manifest.
  beginBinaryTransaction(drivePath, targets);

  stripQuarantineIfMac(path.join(drivePath, "engine"), path.join(drivePath, "opencode"));
  } finally {
    // Do not leave callbacks that can delete another operation's staging
    // directories after this command has released its installation lock.
    unregisterStaging();
    unregisterHost?.();
    clearStaging();
    clearHost?.();
  }
}

/**
 * Atomically swap `staging/` → `live/`, parking any existing `live/` at
 * `backup/` so a failure between the two renames is recoverable.
 *
 * Crash windows:
 *   - between rename(live → backup) and rename(staging → live): on next run
 *     the user has neither live nor staging-as-live; backup still holds the
 *     previous tree. Operator can `mv backup live` to recover.
 *   - between rename(staging → live) and rmSync(backup): backup lingers, live
 *     is the new tree. Harmless, swept by the next reinstall.
 */
export function swapDir(live: string, staging: string, backup: string): void {
  if (!fs.existsSync(staging)) {
    throw new Error(`Internal: staging dir missing at swap time: ${staging}`);
  }
  if (fs.existsSync(backup) && !fs.existsSync(live)) fs.renameSync(backup, live);
  try { fs.rmSync(backup, { recursive: true, force: true }); } catch { /* ignore */ }
  if (fs.existsSync(live)) {
    fs.renameSync(live, backup);
  }
  try {
    fs.renameSync(staging, live);
  } catch (err) {
    if (fs.existsSync(backup)) {
      try { fs.renameSync(backup, live); } catch { /* user is stuck — surface the original error */ }
    }
    throw err;
  }
  try { fs.rmSync(backup, { recursive: true, force: true }); } catch { /* harmless leftover */ }
}
