// Author: Muhammad Usman | GitHub MuhammadUsmanGM | Sig: MUGM-b2e4-7f1a
// Build origin: 0x4D756861
import { afterEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { doctorCommand } from "../src/commands/doctor.js";
import { hostTarget } from "../src/utils/platform.js";
import { ollamaBinaryRel } from "../src/catalog/ollama.js";
import { opencodeBinaryRel, OPENCODE_VERSION } from "../src/catalog/opencode.js";
import { saveManifest } from "../src/state/manifest.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawn: vi.fn(() => { throw new Error("Unexpected live subprocess"); }),
}));
vi.mock("../src/core/usb.js", () => ({
  pickDrive: vi.fn(async (target: string) => target),
  getFreeSpaceGB: vi.fn(() => 100),
}));
vi.mock("../src/core/preflight.js", () => ({
  classifyFilesystem: vi.fn(() => ({ raw: "ext4", isFat32: false, isExfat: false })),
}));
vi.mock("../src/core/process-manager.js", () => ({
  isPortInUse: vi.fn(async () => false),
  checkPortFree: vi.fn(),
  registerProcess: vi.fn(),
  killProcess: vi.fn(),
  waitForOllama: vi.fn(),
}));

describe("doctor --no-probe", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("audits a v2 store without launching either engine", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-doctor-"));
    const originalExitCode = process.exitCode;
    const target = hostTarget();
    const write = (relative: string, contents: string, mode = 0o644) => {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, contents, { mode });
    };
    try {
      process.exitCode = undefined;
      saveManifest(root, {
        version: "2", installedAt: "2026-12-23T00:00:00.000Z",
        models: [{ id: "qwen25-coder-7b", tag: "qwen2.5-coder:7b", addedAt: "2026-12-23T00:00:00.000Z" }],
        defaultModelId: "qwen25-coder-7b", targets: [target],
        ollamaVersions: { host: "v0.40.25", linux: "v0.40.25" },
        opencodeVersion: OPENCODE_VERSION,
      });
      write(path.join("engine", target, ollamaBinaryRel(target)), "fixture", 0o755);
      write(path.join("opencode", target, opencodeBinaryRel(target)), "fixture", 0o755);
      write("data/blobs/sha256-" + "a".repeat(64), "{}");
      write("data/manifests-v2/ollama.com/library/qwen2.5-coder/7b", "{}");

      const command = new Command().option("--no-probe").option("--target <path>");
      command.parse(["--no-probe", "--target", root], { from: "user" });
      await doctorCommand(command.opts());
      expect(spawn).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    } finally {
      process.exitCode = originalExitCode;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
