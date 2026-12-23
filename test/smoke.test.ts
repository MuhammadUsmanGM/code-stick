// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareSmokeTarget, readSmokeManifest, assertOfflineInterfaces, assertOpenCodeOutput, runSmokeCommand } from "../scripts/smoke-runner.mjs";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-smoke-test-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const usb = path.join(root, "usb");
  const model = { id: "qwen25-coder-7b", tag: "qwen2.5-coder:7b" };
  const manifest = { version: "2", targets: ["linux-x64"], models: [model], defaultModelId: model.id, ollamaVersions: { linux: "v0.40.25" }, opencodeVersion: "v1.19.6" };
  for (const rel of ["engine/linux-x64/bin", "opencode/linux-x64", "data", "config/opencode"]) fs.mkdirSync(path.join(usb, rel), { recursive: true });
  for (const rel of ["start-linux.sh", "engine/linux-x64/bin/ollama", "opencode/linux-x64/opencode"]) fs.writeFileSync(path.join(usb, rel), "fixture");
  fs.writeFileSync(path.join(usb, "code-stick.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(usb, "config/opencode/opencode.json"), JSON.stringify({ model: `ollama/${model.tag}`, provider: { ollama: { options: { baseURL: "http://127.0.0.1:11434/v1" } } } }));
  return { usb, model, manifest };
}

describe("smoke directory safety", () => {
  it("uses a unique owned directory when no path is supplied", () => {
    const a = prepareSmokeTarget("all", undefined, root);
    const b = prepareSmokeTarget("all", undefined, root);
    expect(a.owned).toBe(true);
    expect(a.usb).not.toBe(b.usb);
    expect(fs.readdirSync(a.usb)).toEqual([]);
  });

  it("rejects existing user files without deleting or changing them", () => {
    const sentinel = path.join(root, "important.txt");
    fs.writeFileSync(sentinel, "preserve me");
    expect(() => prepareSmokeTarget("install", root)).toThrow(/must be empty/);
    expect(fs.readFileSync(sentinel, "utf8")).toBe("preserve me");
  });

  it("never claims ownership of caller-created directories", () => {
    expect(prepareSmokeTarget("install", path.join(root, "new"))).toEqual({ usb: path.join(root, "new"), owned: false });
    expect(prepareSmokeTarget("all", root + path.sep + "new").owned).toBe(false);
  });

  it("rejects filesystem roots, unknown phases, and missing split-phase paths", () => {
    expect(() => prepareSmokeTarget("all", path.parse(root).root)).toThrow(/filesystem root/);
    expect(() => prepareSmokeTarget("oops", root)).toThrow(/Invalid SMOKE_PHASE/);
    expect(() => prepareSmokeTarget("install", undefined)).toThrow(/explicit/);
    expect(() => prepareSmokeTarget("verify", undefined)).toThrow(/explicit/);
  });

  it("rejects symlinks and requires a successful install marker for verification", () => {
    const target = path.join(root, "target");
    fs.mkdirSync(target);
    const link = path.join(root, "linked");
    fs.symlinkSync(target, link, "junction");
    expect(() => prepareSmokeTarget("all", link)).toThrow(/not a symlink/);
    expect(() => prepareSmokeTarget("verify", target)).toThrow(/successful smoke install/);
    fs.writeFileSync(path.join(target, ".code-stick-smoke"), "ready\n");
    expect(prepareSmokeTarget("verify", target)).toEqual({ usb: target, owned: false });
  });

  it.skipIf(process.platform !== "linux")("actual runner refuses an unsafe target before invoking the installer", () => {
    const sentinel = path.join(root, "important.txt");
    fs.writeFileSync(sentinel, "retain");
    const result = spawnSync(process.execPath, ["scripts/smoke.mjs"], { env: { ...process.env, SMOKE_PHASE: "install", SMOKE_USB: root, SMOKE_REQUIRE_OFFLINE: "0" }, encoding: "utf8", timeout: 10_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must be empty");
    expect(fs.readFileSync(sentinel, "utf8")).toBe("retain");
  });
});

describe("smoke install and offline response assertions", () => {
  it("accepts the current Linux executable layout and matching configuration", () => {
    const { usb, model, manifest } = fixture();
    expect(readSmokeManifest(usb, "linux-x64", model.id)).toEqual({ manifest, tag: model.tag });
  });

  it("rejects old executable layout, missing target, and stale model selection", () => {
    const { usb, model } = fixture();
    expect(() => readSmokeManifest(usb, "linux-arm64", model.id)).toThrow(/host-only/);
    expect(() => readSmokeManifest(usb, "linux-x64", "wrong-model")).toThrow(/default model/);
    fs.renameSync(path.join(usb, "engine/linux-x64/bin/ollama"), path.join(usb, "engine/linux-x64/ollama"));
    expect(() => readSmokeManifest(usb, "linux-x64", model.id)).toThrow(/bin\/ollama/);
  });

  it("rejects a configuration pointed away from the installed local endpoint", () => {
    const { usb, model } = fixture();
    fs.writeFileSync(path.join(usb, "config/opencode/opencode.json"), JSON.stringify({ model: `ollama/${model.tag}` }));
    expect(() => readSmokeManifest(usb, "linux-x64", model.id)).toThrow(/local endpoint/);
  });

  it("rejects external network interfaces when offline enforcement is requested", () => {
    expect(() => assertOfflineInterfaces({ lo: [{ internal: true }] })).not.toThrow();
    expect(() => assertOfflineInterfaces({ lo: [{ internal: true }], eth0: [{ internal: false }] })).toThrow(/network isolation/);
  });

  const reply = '{"type":"text","part":{"text":"2 + 3"}}\n{"type":"step_finish","part":{}}';
  it("accepts completed assistant text even with non-JSON startup logs", () => {
    expect(() => assertOpenCodeOutput("startup info\n" + reply)).not.toThrow();
  });
  it.each(["", '{"type":"step_finish"}', '{"type":"text","part":{"text":"   "}}', '{"type":"text","part":{"text":"partial"}}'])
    ("rejects empty or incomplete responses: %s", (stdout) => expect(() => assertOpenCodeOutput(stdout)).toThrow(/completed response/));
  it("rejects errors even when text and completion were emitted", () => {
    expect(() => assertOpenCodeOutput(reply + '\n{"type":"error"}')).toThrow(/error event/);
    expect(() => assertOpenCodeOutput(reply + '\n{"type":"tool_use","part":{"state":{"status":"error"}}}')).toThrow(/error event/);
  });
});

// Test real local subprocess handling without invoking the engine or network.
describe.skipIf(process.platform !== "linux")("smoke subprocess lifecycle", () => {
  it("captures successful output and rejects non-zero exits", async () => {
    const signal = new AbortController().signal;
    expect(await runSmokeCommand(process.execPath, ["-e", "console.log('fixture')"], { capture: true }, 3000, signal)).toContain("fixture");
    await expect(runSmokeCommand(process.execPath, ["-e", "process.exit(7)"], {}, 3000, signal)).rejects.toThrow(/failed: 7/);
  });
  it("terminates a timed-out or cancelled child", async () => {
    const args = ["-e", "setInterval(() => {}, 1000)"];
    await expect(runSmokeCommand(process.execPath, args, {}, 150, new AbortController().signal)).rejects.toThrow(/timed out/);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("cancelled fixture")), 150);
    try { await expect(runSmokeCommand(process.execPath, args, {}, 3000, controller.signal)).rejects.toThrow(/cancelled fixture/); }
    finally { clearTimeout(timer); }
  });
});
