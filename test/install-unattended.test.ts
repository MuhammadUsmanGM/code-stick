// Author: Muhammad Usman | GitHub MuhammadUsmanGM | Sig: MUGM-b2e4-7f1a
// Build origin: 0x4D756861
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installCommand } from "../src/commands/install.js";
import { checkDiskSpace, getFreeSpaceGB, sameDevice } from "../src/core/usb.js";
import { promptWithEsc } from "../src/utils/prompt.js";
import { stageAndSwapBinaries } from "../src/core/engine-staging.js";
import { saveManifest } from "../src/state/manifest.js";
import { OPENCODE_VERSION } from "../src/catalog/opencode.js";

const { reachedStaging, listDrives, release } = vi.hoisted(() => ({
  reachedStaging: new Error("Reached staging (fixture stops before any downloads)"),
  listDrives: vi.fn(),
  release: vi.fn(),
}));
vi.mock("drivelist", () => ({ default: { list: listDrives } }));
vi.mock("../src/utils/prompt.js", () => ({
  promptWithEsc: vi.fn(async () => { throw new Error("Unexpected prompt"); }),
}));
vi.mock("../src/core/usb.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/core/usb.js")>(),
  getFreeSpaceGB: vi.fn(() => 100),
  checkDiskSpace: vi.fn(async () => true),
  sameDevice: vi.fn(() => false),
}));
vi.mock("../src/core/engine-staging.js", () => ({
  stageAndSwapBinaries: vi.fn(async () => { throw reachedStaging; }),
}));
vi.mock("../src/core/installation-lock.js", () => ({
  acquireInstallationLock: vi.fn(() => release),
}));
vi.mock("../src/utils/install-log.js", () => ({
  openInstallLog: vi.fn(), closeInstallLog: vi.fn(), logToInstall: vi.fn(),
}));
vi.mock("../src/core/process-manager.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/core/process-manager.js")>(),
  setupShutdownHooks: vi.fn(), registerCleanup: vi.fn(),
}));
vi.mock("../src/core/preflight.js", () => ({
  preflightFilesystem: vi.fn(() => ({ raw: "ext4", isFat32: false, isExfat: false })),
  reportSymlinkCapability: vi.fn(), warnIfLosesExecBit: vi.fn(), winPathPreflight: vi.fn(),
}));

describe("scripted installation", () => {
  let root: string;
  let target: string;
  const model = "phi3-mini";
  const targetArgs = () => ({ target, model, yes: true, targets: "host" });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CODE_STICK_NO_REPORT", "");
    root = fs.mkdtempSync(path.join(process.cwd(), ".cs-install-test-"));
    target = path.join(root, "stick");
    fs.mkdirSync(target);
    vi.spyOn(os, "tmpdir").mockReturnValue(root);
    listDrives.mockResolvedValue([]);
    vi.mocked(getFreeSpaceGB).mockReturnValue(100);
    vi.mocked(checkDiskSpace).mockResolvedValue(true);
    vi.mocked(sameDevice).mockReturnValue(false);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([{ model }, { target: "ignored" }, {}])("requires a target and model with --yes", async (opts) => {
    await expect(installCommand({ yes: true, ...opts })).rejects.toThrow(/requires both --target/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("rejects an unknown mode before touching the target", async () => {
    await expect(installCommand({ ...targetArgs(), mode: "turbo" })).rejects.toThrow(/Invalid --mode/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
  });

  it("defaults to Direct on a removable target without any prompt", async () => {
    listDrives.mockResolvedValue([{ isRemovable: true, mountpoints: [{ path: target }], size: 32e9 }]);
    await expect(installCommand(targetArgs())).rejects.toBe(reachedStaging);
    expect(stageAndSwapBinaries).toHaveBeenCalledWith(target, path.join(target, ".code-stick-tmp"), expect.any(Array), OPENCODE_VERSION, expect.objectContaining({ extractOnHost: false }));
    expect(promptWithEsc).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it("requires explicit non-USB consent, then accepts Direct without prompts", async () => {
    await expect(installCommand(targetArgs())).rejects.toThrow(/--allow-non-usb/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
    await expect(installCommand({ ...targetArgs(), allowNonUsb: true, mode: "direct" })).rejects.toBe(reachedStaging);
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("does not allow system roots even with non-USB consent", async () => {
    const protectedRoot = process.platform === "win32" ? path.parse(process.env.SystemRoot || "C:\\Windows").root : "/";
    await expect(installCommand({ ...targetArgs(), target: protectedRoot, allowNonUsb: true })).rejects.toThrow(/Refusing to install/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("rejects an alias to a protected system root", async () => {
    const alias = path.join(root, "system-alias");
    fs.symlinkSync("/", alias, "dir");
    await expect(installCommand({ ...targetArgs(), target: alias, allowNonUsb: true })).rejects.toThrow(/Refusing to install/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("refuses a reinstall unless separately approved and preserves existing data before staging", async () => {
    saveManifest(target, {
      version: "2", installedAt: "2026-12-23T00:00:00.000Z",
      models: [{ id: model, tag: "phi3:mini", addedAt: "2026-12-23T00:00:00.000Z" }],
      defaultModelId: model, targets: ["linux-x64"],
      ollamaVersions: { host: "v0.40.25", linux: "v0.40.25" }, opencodeVersion: OPENCODE_VERSION,
    });
    const data = path.join(target, "data");
    fs.mkdirSync(data);
    const sentinel = path.join(data, "keep");
    fs.writeFileSync(sentinel, "existing model");
    await expect(installCommand({ ...targetArgs(), allowNonUsb: true })).rejects.toThrow(/--reinstall/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
    await expect(installCommand({ ...targetArgs(), allowNonUsb: true, reinstall: true })).rejects.toBe(reachedStaging);
    expect(fs.readFileSync(sentinel, "utf8")).toBe("existing model");
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("honors Fast mode on a separate filesystem", async () => {
    await expect(installCommand({ ...targetArgs(), allowNonUsb: true, mode: "fast" })).rejects.toBe(reachedStaging);
    expect(stageAndSwapBinaries).toHaveBeenCalledWith(target, expect.any(String), expect.any(Array), OPENCODE_VERSION, expect.objectContaining({ extractOnHost: true }));
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("preserves automatic Direct selection on the same filesystem", async () => {
    vi.mocked(sameDevice).mockReturnValue(true);
    await expect(installCommand({ ...targetArgs(), allowNonUsb: true, mode: "fast" })).rejects.toBe(reachedStaging);
    expect(stageAndSwapBinaries).toHaveBeenCalledWith(target, expect.any(String), expect.any(Array), OPENCODE_VERSION, expect.objectContaining({ extractOnHost: false }));
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("fails instead of prompting when Fast temp space is insufficient", async () => {
    vi.mocked(getFreeSpaceGB).mockReturnValue(0.5);
    await expect(installCommand({ ...targetArgs(), allowNonUsb: true, mode: "fast" })).rejects.toThrow(/Not enough temporary space/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("fails instead of prompting when target free space is insufficient", async () => {
    vi.mocked(checkDiskSpace).mockResolvedValue(false);
    await expect(installCommand({ ...targetArgs(), allowNonUsb: true })).rejects.toThrow(/Not enough target space/);
    expect(stageAndSwapBinaries).not.toHaveBeenCalled();
    expect(promptWithEsc).not.toHaveBeenCalled();
  });

  it("preserves the interactive target and Direct confirmation prompts", async () => {
    vi.mocked(promptWithEsc).mockResolvedValueOnce({ proceed: true })
      .mockResolvedValueOnce({ mode: "slow" }).mockResolvedValueOnce({ proceed: true });
    await expect(installCommand({ target, model, targets: "all" })).rejects.toBe(reachedStaging);
    expect(promptWithEsc).toHaveBeenCalledTimes(3);
  });
});
