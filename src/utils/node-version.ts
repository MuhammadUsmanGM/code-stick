// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | 0x4D756861
import type { Command } from "commander";

// Keep this policy in sync with package.json engines.node and CI.
// npm only warns about incompatible engines by default, so the CLI also
// checks the runtime before executing any operational command or touching an
// installation. Commander help/version have no operational action.
export const MINIMUM_NODE_VERSIONS = ["22.24.0", "24.24.0", "26.15.1"] as const;

export function isSupportedNodeVersion(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false; // Prereleases and unsupported formats are not LTS.
  const [major, minor, patch] = match.slice(1).map(Number);
  return MINIMUM_NODE_VERSIONS.some((minimum) => {
    const [requiredMajor, requiredMinor, requiredPatch] = minimum.split(".").map(Number);
    return major === requiredMajor &&
      (minor > requiredMinor || (minor === requiredMinor && patch >= requiredPatch));
  });
}

export function checkCommandRuntime(version: string): void {
  if (isSupportedNodeVersion(version)) return;
  process.env.CODE_STICK_NO_REPORT = "1";
  throw new Error(
    `Unsupported Node.js ${version}. Install a patched LTS (${MINIMUM_NODE_VERSIONS.join(", ")} or newer within those majors) from https://nodejs.org/ or your version manager, then check node --version and retry. Help and version remain available.`,
  );
}

/** Guard command actions, not Commander-generated help/version output. */
export function guardCommandRuntime(program: Command, version = process.versions.node): void {
  program.hook("preAction", () => checkCommandRuntime(version));
}
