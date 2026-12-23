// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | 0x4D756861
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { guardCommandRuntime, isSupportedNodeVersion, MINIMUM_NODE_VERSIONS } from "../src/utils/node-version.js";

describe("Node.js runtime security policy", () => {
  it.each(["22.24.0", "22.24.1", "24.24.0", "24.25.0", "26.15.1", "26.16.0"])(
    "accepts supported LTS version %s",
    (version) => expect(isSupportedNodeVersion(version)).toBe(true),
  );

  it.each(["20.99.0", "22.23.4", "23.99.0", "24.23.0", "25.99.0", "26.15.0", "27.0.0", "26.15.1-rc.1", "invalid"])(
    "rejects unsupported runtime %s",
    (version) => expect(isSupportedNodeVersion(version)).toBe(false),
  );

  it("matches the published npm engine requirement", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(pkg.engines.node).toBe(MINIMUM_NODE_VERSIONS.map((v) => `^${v}`).join(" || "));
  });
});

describe("command security guard", () => {
  afterEach(() => vi.unstubAllEnvs());
  function fixture(version: string) {
    const action = vi.fn();
    const program = new Command().name("code-stick").version("0.4.0")
      .exitOverride().configureOutput({ writeOut: () => {}, writeErr: () => {} });
    guardCommandRuntime(program, version);
    program.command("install").action(action);
    return { program, action };
  }

  it.each([["--help", "commander.helpDisplayed"], ["--version", "commander.version"]])(
    "allows %s on an older runtime without running any action",
    async (arg, code) => {
      const { program, action } = fixture("24.22.1");
      await expect(program.parseAsync([arg], { from: "user" })).rejects.toMatchObject({ code });
      expect(action).not.toHaveBeenCalled();
    },
  );

  it("allows subcommand help on an older runtime", async () => {
    const { program, action } = fixture("24.22.1");
    await expect(program.parseAsync(["install", "--help"], { from: "user" })).rejects.toMatchObject({ code: "commander.helpDisplayed" });
    expect(action).not.toHaveBeenCalled();
  });

  it("still rejects operational commands before their action on an older runtime", async () => {
    vi.stubEnv("CODE_STICK_NO_REPORT", "");
    const { program, action } = fixture("24.22.1");
    await expect(program.parseAsync(["install"], { from: "user" })).rejects.toThrow(/Unsupported Node.js 24.22.1/);
    expect(action).not.toHaveBeenCalled();
  });

  it("executes commands on a patched runtime", async () => {
    const { program, action } = fixture("24.24.0");
    await program.parseAsync(["install"], { from: "user" });
    expect(action).toHaveBeenCalledOnce();
  });
});
