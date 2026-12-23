// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "../utils/logger.js";
import { promptWithEsc } from "../utils/prompt.js";
import {
  pickInstallDrive, assertDriveReady, checkDiskSpace,
  getFreeSpaceGB, sameDevice,
} from "../core/usb.js";
import { usbPaths } from "../utils/paths.js";
import {
  ALL_TARGETS,
  isFullPortability,
  parseTargetsFlag,
  type Target,
} from "../catalog/targets.js";
import { estimateFastHostTempGB } from "../core/copy.js";
import { MODELS, findModel, type CodingModel } from "../catalog/models.js";
import { renderLaunchers } from "../core/launcher-gen.js";
import { saveManifest, loadManifest, type Manifest } from "../state/manifest.js";
import {
  preflightFilesystem,
  reportSymlinkCapability,
  warnIfLosesExecBit,
  winPathPreflight,
} from "../core/preflight.js";
import { postInstallCleanup } from "../core/cleanup.js";
import { setupShutdownHooks, stopAll, registerCleanup } from "../core/process-manager.js";
import { pullModelTag } from "../core/model-pull.js";
import { writeOpencodeConfig } from "../core/opencode-config.js";
import { copyDirWithProgress } from "../core/copy.js";
import { prestageOpencodeProviders } from "../core/opencode-prestage.js";
import { acquireInstallationLock } from "../core/installation-lock.js";
import { ARCHIVE_HEADROOM_GB, estimateBinaryFootprintGB } from "../core/binary-space.js";
import { commitBinaryTransaction } from "../core/binary-transaction.js";
import { stageAndSwapBinaries } from "../core/engine-staging.js";
import { OLLAMA_VERSIONS } from "../catalog/ollama.js";
import { OPENCODE_VERSION, isPinnedOpencodeVersion, validateOpencodeVersion } from "../catalog/opencode.js";
import { openInstallLog, closeInstallLog } from "../utils/install-log.js";

interface InstallOptions {
  target?: string;
  model?: string;
  yes?: boolean;
  mode?: string;
  allowNonUsb?: boolean;
  reinstall?: boolean;
  // Commander's --no-cleanup flag flips this to false; default (omitted) is true.
  cleanup?: boolean;
  /**
   * Raw value of --targets. Undefined when the flag was omitted (meaning
   * "all targets, fully portable"). Parsed by parseTargetsFlag(); see that
   * function for accepted tokens.
   */
  targets?: string;
  /**
   * Raw value of --opencode-version. Undefined uses the bundled default
   * (`OPENCODE_VERSION`). Any other value must pass `validateOpencodeVersion`;
   * archives for versions without catalog pins are NOT SHA-pinned, so the user has to
   * additionally set `CODE_STICK_ALLOW_UNVERIFIED=1` for the download to proceed.
   */
  opencodeVersion?: string;
}

type InstallMode = "fast" | "slow";

function failInstallInput(message: string): never {
  process.env.CODE_STICK_NO_REPORT = "1";
  throw new Error(message);
}

export async function installCommand(opts: InstallOptions): Promise<void> {
  // A scripted install must never guess a destination or model, or prompt
  // for missing decisions. Validate before acquiring locks or writing files.
  if (opts.yes && (!opts.target || !opts.model)) {
    failInstallInput("Non-interactive installation requires both --target <path> and --model <id>.");
  }
  if (opts.mode !== undefined && opts.mode !== "fast" && opts.mode !== "direct") {
    failInstallInput('Invalid --mode: use "fast" or "direct".');
  }
  const requestedMode: InstallMode | undefined = opts.mode === "fast" ? "fast"
    : opts.mode === "direct" || opts.yes ? "slow" : undefined;
  if (opts.model && !findModel(opts.model)) {
    failInstallInput(`Unknown --model "${opts.model}". Available: ${MODELS.map((m) => m.id).join(", ")}`);
  }
  setupShutdownHooks();
  log.banner("Installer");
  if (!opts.yes) log.dim("(Press Esc at any step to go back)");

  // Parse --targets up front so a typo surfaces before we touch any USB.
  // Default (flag omitted or "all") gives the full ALL_TARGETS set — that's
  // the product's core promise and must remain the default forever.
  let selectedTargets: Target[];
  try {
    selectedTargets = parseTargetsFlag(opts.targets);
  } catch (err) {
    // Mark this as a domain error so cli.ts skips the bug-report path.
    process.env.CODE_STICK_NO_REPORT = "1";
    throw err;
  }

  // Resolve + validate --opencode-version before any I/O. A malformed value
  // here is a user-input error (domain), not a bug.
  let opencodeVersion: string;
  try {
    opencodeVersion = opts.opencodeVersion ? validateOpencodeVersion(opts.opencodeVersion) : OPENCODE_VERSION;
  } catch (err) {
    process.env.CODE_STICK_NO_REPORT = "1";
    throw err;
  }
  const usingNonDefaultOpencode = !isPinnedOpencodeVersion(opencodeVersion);
  if (usingNonDefaultOpencode) {
    log.blank();
    log.warn(`⚠  Using opencode ${opencodeVersion} (not the bundled default ${OPENCODE_VERSION}).`);
    log.dim("Archives for this version are not SHA-pinned in this code-stick release.");
    log.dim("The downloader will refuse to proceed unless CODE_STICK_ALLOW_UNVERIFIED=1 is set.");
    log.dim("Track upstream fixes at https://github.com/anomalyco/opencode/releases.");
    log.blank();
    if (!opts.yes) {
      const ans = await promptWithEsc<{ proceed: boolean }>([
        {
          type: "confirm", name: "proceed",
          message: `Continue with opencode ${opencodeVersion}?`,
          default: false,
        },
      ]);
      if (!ans || !ans.proceed) {
        log.info("Cancelled.");
        return;
      }
    }
  }
  const fullPortability = isFullPortability(selectedTargets);
  if (!fullPortability) {
    log.blank();
    log.warn("⚠  Reduced-portability install");
    log.dim(`This stick will only boot on: ${selectedTargets.join(", ")}`);
    log.dim("Other OSes will be missing binaries. To make it fully portable later, run:");
    log.dim("  code-stick add-targets all");
    log.dim("Or re-install without --targets to stage every OS in one pass.");
    log.blank();
    if (!opts.yes) {
      const ans = await promptWithEsc<{ proceed: boolean }>([
        {
          type: "confirm", name: "proceed",
          message: "Continue with this reduced subset?",
          default: false,
        },
      ]);
      if (!ans || !ans.proceed) {
        log.info("Cancelled.");
        return;
      }
    }
  }

  // Step machine — Esc at any step rewinds to the previous one.
  type Step = "drive" | "model" | "speed" | "space" | "done";
  let step: Step = "drive";

  let drivePath = "";
  let model: CodingModel | undefined;
  let installMode: InstallMode = "slow";
  let isReinstall = false;
  let logOpen = false;
  let releaseInstallation: (() => void) | undefined;

  try {
  while (step !== "done") {
    if (step === "drive") {
      if (logOpen) { closeInstallLog(); logOpen = false; }
      if (releaseInstallation) { releaseInstallation(); releaseInstallation = undefined; }
      isReinstall = false;
      const picked = await pickInstallDrive(opts.target, {
        nonInteractive: opts.yes,
        allowNonUsb: opts.allowNonUsb,
      });
      if (picked === null) { log.info("Cancelled."); return; }
      drivePath = picked;
      assertDriveReady(drivePath);
      releaseInstallation = acquireInstallationLock(drivePath);

      // Open install log as soon as drivePath is known. From here on, every
      // log.info/warn/error tees into <USB>/state/install.log automatically.
      if (!logOpen) { openInstallLog(drivePath, "install"); logOpen = true; }

      const existing = loadManifest(drivePath);
      if (existing) {
        if (opts.reinstall) {
          log.warn("Existing installation will be replaced as explicitly requested with --reinstall.");
          isReinstall = true;
          step = "model";
          continue;
        }
        if (opts.yes) {
          failInstallInput("Existing installation found. Refusing to replace it with --yes alone; use --reinstall only if you intend to replace its models and config.");
        }
        const ans = await promptWithEsc<{ proceed: boolean }>([
          {
            type: "confirm", name: "proceed",
            message: `Found existing installation (default: ${existing.defaultModelId}). Re-install?`,
            default: false,
          },
        ]);
        // With --target, Esc has no earlier step to rewind to (pickInstallDrive
        // would just auto-accept the same path again — infinite loop). Treat
        // Esc as cancel in that case.
        if (!ans) {
          if (opts.target) { log.info("Cancelled."); return; }
          continue; // re-open drive picker
        }
        if (!ans.proceed) { log.info("Cancelled."); return; }
        isReinstall = true;
      }
      step = "model";
      continue;
    }

    if (step === "model") {
      // Stat the USB once so we can grey out models that won't fit. Budget:
      // model blob + target-aware binary footprint + 1 GB scratch headroom
      // (matches the `space` step further down). We don't bail here — the
      // dedicated space step still gets the final word once a model is
      // selected. Per-target footprint matters: a full-portable 6-target
      // install needs a target-aware binary budget, not a flat 1.5 GB.
      const binaryFootprintGB = estimateBinaryFootprintGB(selectedTargets);
      const usbFreeGB = getFreeSpaceGB(drivePath);
      const usbBudgetGB = usbFreeGB !== null
        ? Math.max(0, usbFreeGB - binaryFootprintGB - 1)
        : null;

      if (opts.model) {
        const m = findModel(opts.model);
        if (!m) {
          const ids = MODELS.map((x) => x.id).join(", ");
          throw new Error(`Unknown --model "${opts.model}". Available: ${ids}`);
        }
        // Non-interactive path: still warn if --model picks something too
        // big for the USB. Don't refuse — user passed an explicit flag, the
        // dedicated `space` step will gate the actual install.
        if (usbBudgetGB !== null && m.sizeGB > usbBudgetGB) {
          log.warn(
            `${m.name} (~${m.sizeGB} GB) is larger than the ` +
            `~${usbBudgetGB.toFixed(1)} GB free space on ${drivePath} ` +
            `(after reserving ~${binaryFootprintGB + 1} GB for binaries + headroom).`,
          );
          log.dim("Free space, pick a smaller model, or pass a bigger USB.");
        }
        log.info(`Selected model: ${m.name}`);
        model = m;
        step = "speed";
        continue;
      }

      // Annotate each entry. Models that don't fit get a [needs X GB more]
      // suffix so the user understands why their dream model is missing.
      // We still SHOW them in the list (with disabled: true) instead of
      // hiding outright — hiding "Qwen 32B" on a small stick leaves the user
      // wondering whether we even support it.
      type Choice = { name: string; value: string; disabled?: string };
      const choices: Choice[] = MODELS.map((m) => {
        const tierTag = m.tier && m.tier !== "small" ? `  [${m.tier}]` : "";
        const base = `${m.name} — ${m.size}  ${m.bestFor}${tierTag}`;
        if (usbBudgetGB !== null && m.sizeGB > usbBudgetGB) {
          const shortBy = (m.sizeGB - usbBudgetGB).toFixed(1);
          return { name: base, value: m.id, disabled: `needs ~${shortBy} GB more` };
        }
        return { name: base, value: m.id };
      });
      const fittingDefault = MODELS.find(
        (m) => usbBudgetGB === null || m.sizeGB <= usbBudgetGB,
      ) ?? MODELS[0];

      if (usbBudgetGB !== null) {
        log.dim(
          `USB free space: ~${usbFreeGB!.toFixed(1)} GB ` +
          `(usable for the model: ~${usbBudgetGB.toFixed(1)} GB after ` +
          `~${binaryFootprintGB} GB binaries for ${selectedTargets.length} target(s) + 1 GB headroom)`,
        );
      }

      const ans = await promptWithEsc<{ id: string }>([
        {
          type: "list", name: "id",
          message: "Pick a coding model (you can add more later with `code-stick add-model`):",
          choices,
          default: fittingDefault.id,
          // Render the full list at once so up/down moves the cursor in a
          // static list instead of scrolling the visible window. Inquirer
          // defaults to pageSize=7 which makes 8+ entries feel jumpy.
          pageSize: Math.max(choices.length, 7),
          loop: false,
        },
      ]);
      if (!ans) { step = "drive"; continue; }
      model = findModel(ans.id);
      if (!model) { step = "drive"; continue; }
      step = "speed";
      continue;
    }

    if (step === "speed") {
      // Fast peak temp: model stage (~2×) and selected binaries extracted on host.
      const requiredHostGB = estimateFastHostTempGB(
        model!.sizeGB,
        true,
        selectedTargets,
      );
      const hostTempPath = os.tmpdir();
      const hostFreeGB = getFreeSpaceGB(hostTempPath);

      // Same filesystem device → Fast doubles disk usage with no copy-perf gain.
      const usbIsHostDrive = sameDevice(drivePath, hostTempPath) === true;
      if (usbIsHostDrive) {
        log.dim("Target and host temp directory share the same filesystem — using Direct-to-USB (Fast would double disk usage with no benefit).");
        installMode = "slow";
        step = "space";
        continue;
      }

      const hostMsg = hostFreeGB !== null ? `${hostFreeGB.toFixed(1)} GB available` : "available space unknown";
      log.dim(`Host temp filesystem: ${hostTempPath} (${hostMsg}).`);
      const ans = requestedMode ? { mode: requestedMode } : await promptWithEsc<{ mode: InstallMode }>([
        {
          type: "list", name: "mode",
          message: "Choose install method:",
          choices: [
            {
              name: `Fast — stage on your computer, then copy to USB ` +
                `(needs ~${requiredHostGB} GB temp space, auto-cleaned)`,
              value: "fast",
            },
            {
              name: "Direct — install straight to USB " +
                "(less host temp space, slower on cheap USB sticks)",
              value: "slow",
            },
          ],
          default: "fast",
        },
      ]);
      if (!ans) { step = "model"; continue; }

      if (ans.mode === "fast" && hostFreeGB !== null && hostFreeGB < requiredHostGB) {
        log.blank();
        log.warn(
          `Fast mode needs ~${requiredHostGB} GB of temp space, ` +
          `but only ${hostFreeGB.toFixed(1)} GB is available at ${hostTempPath}.`,
        );
        log.dim("The temp filesystem may be separate from your main disk.");
        log.dim(`Pick Direct-to-USB, free up temp space, or restart with ${process.platform === "win32" ? "TEMP/TMP" : "TMPDIR"} set to an existing writable directory with enough space.`);
        log.blank();
        if (requestedMode) failInstallInput("Not enough temporary space for --mode fast; free up space or use --mode direct.");
        continue; // re-prompt speed
      }

      if (ans.mode === "slow" && !requestedMode) {
        log.warn("Direct-to-USB is slower on cheap USB sticks.");
        const confirm = await promptWithEsc<{ proceed: boolean }>([
          { type: "confirm", name: "proceed", message: "Continue with Direct-to-USB?", default: true },
        ]);
        if (!confirm) { log.dim("Going back to install method picker..."); continue; }
        if (!confirm.proceed) { log.dim("Pick a different install method:"); continue; }
      }

      installMode = ans.mode;
      if (requestedMode) log.info(`Selected install method: ${installMode === "fast" ? "Fast" : "Direct"}.`);
      step = "space";
      continue;
    }

    if (step === "space") {
      const binaryGB = estimateBinaryFootprintGB(selectedTargets);
      // Direct stages compressed archives on the USB; model pull starts only
      // after archive staging finishes. Budget for the larger of those peaks.
      const requiredGB = Math.ceil(binaryGB + Math.max(model!.sizeGB + 1,
        installMode === "slow" ? ARCHIVE_HEADROOM_GB : 0));
      const ok = await checkDiskSpace(drivePath, requiredGB);
      if (!ok) {
        if (opts.yes) {
          failInstallInput(`Not enough target space for this non-interactive install (need ~${requiredGB} GB). Free space or select a smaller model/target set.`);
        }
        const ans = await promptWithEsc<{ force: boolean }>([
          { type: "confirm", name: "force", message: "Not enough space on USB. Continue anyway?", default: false },
        ]);
        if (!ans) { step = "speed"; continue; }
        if (!ans.force) { log.info("Cancelled."); return; }
      }
      step = "done";
      continue;
    }
  }

  // All confirmed — re-verify the USB is still mounted/writable.
  assertDriveReady(drivePath);
  const fsInfo = preflightFilesystem(drivePath, model!);
  // Win32 only: refuse to start if the USB mount path is so deep that the
  // pre-staged node_modules tree would overflow MAX_PATH (260). Surfaces a
  // remediation rather than letting the install fail mid-prestage.
  winPathPreflight(drivePath);
  // Tell the user up front whether tar extraction will use native symlinks
  // or fall back to copying bytes — important context on Windows non-admin
  // and FAT32/exFAT sticks where the extractor switches modes automatically.
  reportSymlinkCapability(drivePath);

  const p = usbPaths(drivePath);
  // Fast mode's whole point is "don't tax the slow USB". Putting the
  // 1.5 GB+ archive set on the USB defeats half the purpose. Stage on the
  // host's tmpdir in Fast mode; we already cleanup-callback'd the parent
  // stage dir below for SIGINT safety. In Direct mode keep the tmp on the
  // USB so a cancelled run can resume on the next plug-in without re-DLing.
  const tempDir = installMode === "fast"
    ? fs.mkdtempSync(path.join(os.tmpdir(), "code-stick-archives-"))
    : path.join(drivePath, ".code-stick-tmp");

  // Fast-mode archive dir is host-side and ephemeral — register a cleanup so
  // it doesn't survive a crash or Ctrl-C. Direct-mode tempDir lives on the
  // USB and is deleted by postInstallCleanup once everything succeeds.
  if (installMode === "fast") {
    const fastTempDir = tempDir;
    registerCleanup(() => {
      try { fs.rmSync(fastTempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    });
  }

  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(p.data, { recursive: true });
  fs.mkdirSync(p.config, { recursive: true });
  fs.mkdirSync(p.cache, { recursive: true });
  fs.mkdirSync(p.state, { recursive: true });

  let hostStageRoot: string | undefined;
  if (installMode === "fast") {
    hostStageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "code-stick-binaries-stage-"));
    registerCleanup(() => {
      try { fs.rmSync(hostStageRoot!, { recursive: true, force: true }); } catch { /* ignore */ }
    });
  }

  const totalSteps = 5;
  log.blank();
  log.step(1, totalSteps, `Staging binaries for ${selectedTargets.length} target(s)...`);
  log.step(2, totalSteps, "Atomic swap into <USB>/engine and <USB>/opencode...");
  await stageAndSwapBinaries(drivePath, tempDir, selectedTargets, opencodeVersion, {
    extractOnHost: installMode === "fast",
    hostStageRoot,
    copyConcurrency: installMode === "fast" ? 4 : 1,
  });
  if (hostStageRoot) {
    try {
      fs.rmSync(hostStageRoot, { recursive: true, force: true });
      log.dim("Freed host binary staging temp");
    } catch (err) {
      log.dim(`Could not remove host binary staging: ${(err as Error).message}`);
    }
  }

  // Re-install: model store and opencode provider cache MUST be wiped before
  // model pull so blobs from the previous default model don't linger forever
  // (the new manifest only references one model, so `code-stick remove-model`
  // can't reach them). Config is regenerated from scratch below.
  //
  // CRITICAL: binary trees (engine/, opencode/) were staged and validated
  // before any confirmed reinstall wipes model data. The old binaries are
  // still backed up until the manifest is committed. A failed download
  // therefore cannot erase a working installation's model store.
  if (isReinstall) {
    log.dim("Removing old model store, caches, and config before fresh install...");
    const wipeDirs = [
      p.data,
      p.cache,
      p.state,
      path.join(drivePath, "config", "opencode"),
    ];
    for (const dir of wipeDirs) {
      try { fs.rmSync(dir, { recursive: true, force: true }); }
      catch (err) {
        log.warn(`Could not remove ${dir}: ${(err as Error).message}`);
      }
    }
  }

  // Re-create the directories removed by the confirmed reinstall.
  fs.mkdirSync(p.data, { recursive: true });
  fs.mkdirSync(p.cache, { recursive: true });
  fs.mkdirSync(p.state, { recursive: true });

  log.step(3, totalSteps, `Pulling model ${model!.tag} (${installMode === "fast" ? "stage on host" : "direct to USB"})...`);
  try {
    if (installMode === "fast") {
      await pullModelFast(drivePath, model!, p.data);
    } else {
      await pullModelTag(drivePath, model!.tag, undefined, undefined, {
        hostPullScratch: true,
      });
    }
  } finally {
    await stopAll().catch(() => undefined);
  }

  const now = new Date().toISOString();
  const manifest: Manifest = {
    version: "2",
    installedAt: now,
    models: [{ id: model!.id, tag: model!.tag, addedAt: now }],
    defaultModelId: model!.id,
    targets: [...selectedTargets],
    ollamaVersions: { host: OLLAMA_VERSIONS.host, linux: OLLAMA_VERSIONS.linux },
    opencodeVersion,
  };

  log.step(4, totalSteps, "Writing opencode config + pre-staging providers + launchers...");
  writeOpencodeConfig(drivePath, manifest);
  // Pre-stage @ai-sdk/openai-compatible into <USB>/cache/opencode so the
  // standalone opencode binary doesn't reach out to npm on first launch.
  // Best-effort: if the host is missing npm, surface a warning but keep
  // going — the user can still install the package on first online launch.
  const prestage = prestageOpencodeProviders(p.opencodeCache);
  if (!prestage.ok) {
    log.warn(`Could not pre-stage opencode provider package: ${prestage.reason}`);
    log.dim("Offline launches will fail until the package is fetched from npm. " +
            "Run `code-stick install` again on a host with npm available, " +
            "or run opencode once on an online machine to populate the cache.");
  }
  renderLaunchers(drivePath, { modelTag: model!.tag, targets: selectedTargets });

  const skipCleanup = opts.cleanup === false;
  log.step(5, totalSteps, skipCleanup ? "Writing manifest (cleanup skipped)..." : "Writing manifest + cleanup...");
  saveManifest(drivePath, manifest);
  commitBinaryTransaction(drivePath);
  if (skipCleanup) {
    log.dim("Skipping cleanup (--no-cleanup) — installer archives + .code-stick-tmp left in place");
  } else {
    postInstallCleanup(drivePath, tempDir);
  }

  log.blank();
  log.success(`Installed code-stick on ${drivePath}`);
  warnIfLosesExecBit(fsInfo);
  log.info("Launch from the USB:");
  if (selectedTargets.some((t) => t === "windows-x64" || t === "windows-arm64")) {
    log.dim(`  Windows:  start-windows.bat`);
  }
  if (selectedTargets.some((t) => t === "darwin-arm64" || t === "darwin-x64")) {
    log.dim(`  macOS:    start-mac.command`);
  }
  if (selectedTargets.some((t) => t === "linux-x64" || t === "linux-arm64")) {
    log.dim(`  Linux:    ./start-linux.sh`);
  }
  log.dim("Or run: code-stick start");
  log.dim("Add another model later: code-stick add-model");
  if (!fullPortability) {
    log.dim("Add more OS targets later: code-stick add-targets <list>");
  }
  if (process.platform === "darwin") {
    log.blank();
    log.info("macOS first-launch tip:");
    log.dim("  Gatekeeper may quarantine unsigned binaries copied via external media.");
    log.dim("  If double-clicking start-mac.command bounces, right-click → Open → Open.");
    log.dim("  This ritual is one-time per launcher, per machine.");
  }
  } finally {
    try { if (logOpen) closeInstallLog(); }
    finally { releaseInstallation?.(); }
  }
}

/** Stage Ollama blobs on host SSD then copy to USB. Avoids USB read+write contention. */
async function pullModelFast(drivePath: string, model: CodingModel, finalData: string): Promise<void> {
  const requiredStageGB = estimateFastHostTempGB(model.sizeGB, false);
  const freeNow = getFreeSpaceGB(os.tmpdir());
  if (freeNow !== null && freeNow < requiredStageGB) {
    throw new Error(
      `Not enough temp space for fast model staging: need ~${requiredStageGB} GB, ` +
      `only ${freeNow.toFixed(1)} GB free at ${os.tmpdir()}. ` +
      `Free up temp space and re-run, use Direct-to-USB, or set ${process.platform === "win32" ? "TEMP/TMP" : "TMPDIR"} before restarting.`,
    );
  }

  // Create stage dir + register cleanup BEFORE any await so a SIGINT between
  // mkdtempSync and the first network call still removes the dir via stopAll.
  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "code-stick-stage-"));
  const cleanupStage = () => {
    try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  // Single SIGINT path — the global setupShutdownHooks calls stopAll() which
  // fires this callback after processes are killed. No competing process.exit.
  const unregister = registerCleanup(cleanupStage);

  try {
    const stagedData = path.join(stageRoot, "data");
    fs.mkdirSync(stagedData, { recursive: true });
    log.dim(`Staging blobs at ${stagedData}...`);
    await pullModelTag(drivePath, model.tag, stagedData);
    await copyDirWithProgress(stagedData, finalData, "Copying model to USB", {
      fileConcurrency: 4,
    });
  } catch (err) {
    if (isENOSPC(err)) {
      throw new Error(
        "Ran out of disk space during fast install. Re-run with Direct-to-USB instead.",
      );
    }
    throw err;
  } finally {
    unregister();
    cleanupStage();
  }
}

function isENOSPC(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (code === "ENOSPC") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /ENOSPC|no space left/i.test(msg);
}

