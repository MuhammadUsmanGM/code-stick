#!/usr/bin/env node
// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
// End-to-end smoke test for code-stick on Linux. Run inside the Dockerfile at
// scripts/smoke.Dockerfile, or directly on a Linux host with network access.
// Install builds the CLI, stages a host-only stick, and checks its layout.
// Verify runs doctor, boots the installed Ollama, checks version and model tags,
// and requests a real response through the installed OpenCode (JSON events).
// Split install/verify phases let CI run verification with --network none.
// No user-supplied directory is ever recursively deleted by this runner.

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MARKER = ".code-stick-smoke";
const DEFAULT_MODEL = "qwen25-coder-7b";
const PORT = 11434; // Production config and launchers use this port.
const log = (msg) => console.log(`[smoke] ${msg}`);

export function prepareSmokeTarget(phase, requested, tempRoot = os.tmpdir()) {
  if (!["all", "install", "verify"].includes(phase)) throw new Error(`Invalid SMOKE_PHASE: ${phase}`);
  if (!requested && phase !== "all") throw new Error("Split phases require an explicit SMOKE_USB directory.");
  if (!requested) return { usb: fs.mkdtempSync(path.join(tempRoot, "code-stick-smoke-")), owned: true };
  const usb = path.resolve(requested);
  if (usb === path.parse(usb).root) throw new Error("SMOKE_USB cannot be a filesystem root.");
  if (phase !== "verify" && !fs.existsSync(usb)) fs.mkdirSync(usb, { recursive: true });
  const stat = fs.lstatSync(usb);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("SMOKE_USB must be a real directory, not a symlink.");
  if (phase === "verify") {
    const marker = path.join(usb, MARKER);
    if (!fs.existsSync(marker) || !fs.lstatSync(marker).isFile() || fs.readFileSync(marker, "utf8") !== "ready\n") {
      throw new Error("SMOKE_USB was not prepared by a successful smoke install.");
    }
  } else if (fs.readdirSync(usb).length !== 0) {
    throw new Error("SMOKE_USB must be empty; refusing to change an existing installation or other files.");
  }
  return { usb, owned: false };
}

export function assertOfflineInterfaces(interfaces = os.networkInterfaces()) {
  const external = Object.values(interfaces).flat().filter((entry) => entry && !entry.internal);
  if (external.length) throw new Error("Offline verification requires network isolation (Docker --network none).");
}

export function readSmokeManifest(usb, arch, model) {
  const manifest = JSON.parse(fs.readFileSync(path.join(usb, "code-stick.json"), "utf8"));
  if (manifest.version !== "2" || !Array.isArray(manifest.targets) || manifest.targets.length !== 1 || manifest.targets[0] !== arch) {
    throw new Error(`Expected a host-only v2 manifest for ${arch}.`);
  }
  const selected = manifest.models?.find((m) => m.id === manifest.defaultModelId);
  if (!selected?.tag || selected.id !== model) throw new Error(`Expected installed default model ${model}.`);
  if (!manifest.ollamaVersions?.linux || !manifest.opencodeVersion) throw new Error("Missing recorded engine versions.");
  for (const rel of ["start-linux.sh", `engine/${arch}/bin/ollama`, `opencode/${arch}/opencode`, "data", "config/opencode/opencode.json"]) {
    if (!fs.existsSync(path.join(usb, rel))) throw new Error(`Missing expected path: ${rel}`);
  }
  const config = JSON.parse(fs.readFileSync(path.join(usb, "config/opencode/opencode.json"), "utf8"));
  if (config.model !== `ollama/${selected.tag}` || config.provider?.ollama?.options?.baseURL !== `http://127.0.0.1:${PORT}/v1`) {
    throw new Error("Installed OpenCode configuration does not match the model and local endpoint.");
  }
  return { manifest, tag: selected.tag };
}

export function assertOpenCodeOutput(stdout) {
  const events = stdout.split(/\r?\n/).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  if (events.some((event) => event?.type === "error" || (event?.type === "tool_use" && event.part?.state?.status === "error"))) {
    throw new Error("OpenCode emitted an error event.");
  }
  if (!events.some((event) => event?.type === "text" && typeof event.part?.text === "string" && event.part.text.trim()) || !events.some((event) => event?.type === "step_finish")) {
    throw new Error("OpenCode did not emit a completed response with non-empty assistant text.");
  }
}

function isolatedEnv(scratch) {
  const env = { ...process.env };
  // Ignore user's engine/provider configuration; test the installed stick.
  for (const key of Object.keys(env)) if (/^(?:OPENCODE_|OLLAMA_|XDG_)/i.test(key)) delete env[key];
  const home = path.join(scratch, "home");
  fs.mkdirSync(home);
  return { ...env, HOME: home, XDG_CONFIG_HOME: path.join(home, "config"), XDG_CACHE_HOME: path.join(home, "cache"), XDG_DATA_HOME: path.join(home, "data"), XDG_STATE_HOME: path.join(home, "state"), TMPDIR: scratch, TMP: scratch, TEMP: scratch, CODE_STICK_ALLOW_UNVERIFIED: "0", CODE_STICK_NO_REPORT: "1" };
}

// Use direct, bounded loopback requests (never a host's configured proxy).
function requestJson(endpoint, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: "127.0.0.1", port: PORT, path: endpoint, timeout }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; if (body.length > 1024 * 1024) req.destroy(new Error("Oversized API response")); });
      res.on("error", reject);
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} at ${endpoint}`));
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error(`Timeout at ${endpoint}`)));
  });
}

// Linux-only process groups keep the runtime/runner children from lingering on
// failures, timeouts or signals. Never signal an unrelated existing server.
function launch(command, args, { env, cwd = ROOT, capture = false, input } = {}) {
  log(`$ ${command} ${args.join(" ")}`);
  const child = spawn(command, args, { cwd, env, detached: true, stdio: [input === undefined ? "ignore" : "pipe", capture ? "pipe" : "inherit", "inherit"] });
  if (input !== undefined) { child.stdin.on("error", () => { /* child may exit before reading */ }); child.stdin.end(input); }
  let stdout = "";
  let error;
  let exited = false;
  if (capture) child.stdout.on("data", (chunk) => { process.stdout.write(chunk); stdout += chunk; });
  const done = new Promise((resolve) => {
    child.once("error", (err) => { error = err; });
    child.once("close", (code, signal) => { exited = true; resolve({ code, signal, error, stdout }); });
  });
  const kill = (signal) => { if (child.pid) { try { process.kill(-child.pid, signal); } catch (err) { if (err.code !== "ESRCH") throw err; } } };
  return { child, done, kill, get exited() { return exited; } };
}

async function stop(proc) {
  // Kill the entire group even if its original leader already exited.
  proc.kill("SIGTERM");
  await Promise.race([proc.done, delay(2000)]);
  proc.kill("SIGKILL");
  await proc.done;
}

export async function runSmokeCommand(command, args, options, timeoutMs, signal) {
  signal.throwIfAborted();
  const proc = launch(command, args, options);
  const cancel = () => proc.kill("SIGKILL");
  signal.addEventListener("abort", cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
  try {
    const result = await proc.done;
    signal.throwIfAborted();
    if (timedOut) throw new Error(`${command} timed out after ${timeoutMs} ms`);
    if (result.error || result.code !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.signal ?? result.code}`);
    return result.stdout;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    await stop(proc);
  }
}

function normalizedVersion(version) { return String(version).trim().replace(/^v/, ""); }

async function verify(usb, arch, model, env, scratch, signal) {
  const { manifest, tag } = readSmokeManifest(usb, arch, model);
  log("Doctor (no live probe)");
  await runSmokeCommand(process.execPath, ["dist/cli.js", "doctor", "--no-probe", "--target", usb], { env }, 120_000, signal);
  const ollama = path.join(usb, "engine", arch, "bin", "ollama");
  const opencode = path.join(usb, "opencode", arch, "opencode");
  const runtimeEnv = { ...env, OLLAMA_MODELS: path.join(usb, "data"), OLLAMA_HOST: `127.0.0.1:${PORT}`,
    XDG_CONFIG_HOME: path.join(usb, "config"), XDG_CACHE_HOME: path.join(usb, "cache"), XDG_DATA_HOME: path.join(usb, "data", "xdg"), XDG_STATE_HOME: path.join(usb, "state"),
    APPDATA: path.join(usb, "config"), LOCALAPPDATA: path.join(usb, "cache"), OPENCODE_CONFIG: path.join(usb, "config", "opencode", "opencode.json"), OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_WATCHER: "1" };
  // doctor already checked the port is free; also reject a version mismatch
  // so a stray Ollama server cannot accidentally satisfy the readiness check.
  const child = launch(ollama, ["serve"], { env: runtimeEnv });
  const cancel = () => child.kill("SIGKILL");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    let info;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (child.exited) throw new Error("Installed Ollama exited before becoming ready.");
      try { info = await requestJson("/api/version"); break; } catch { await delay(500); }
    }
    if (!info || normalizedVersion(info.version) !== normalizedVersion(manifest.ollamaVersions.linux)) throw new Error(`Ollama version mismatch or startup timeout: ${JSON.stringify(info)}`);
    const tags = await requestJson("/api/tags");
    if (!tags.models?.some((m) => m.name === tag || m.model === tag)) throw new Error(`Installed Ollama did not list ${tag}.`);
    const version = await runSmokeCommand(opencode, ["--version"], { env: runtimeEnv, cwd: scratch, capture: true }, 60_000, signal);
    if (normalizedVersion(version) !== normalizedVersion(manifest.opencodeVersion)) throw new Error(`OpenCode version mismatch: ${version.trim()}`);
    const output = await runSmokeCommand(opencode, ["run", "--format", "json", "--model", `ollama/${tag}`, "Without using tools or modifying files, reply with a one-line JavaScript expression that adds 2 and 3."], { env: runtimeEnv, cwd: scratch, capture: true }, 600_000, signal);
    assertOpenCodeOutput(output);
  } finally {
    signal.removeEventListener("abort", cancel);
    await stop(child);
  }
}

async function main() {
  if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch)) throw new Error("Smoke runner supports Linux x64 and ARM64 only.");
  const phase = process.env.SMOKE_PHASE || "all";
  const model = process.env.SMOKE_MODEL || DEFAULT_MODEL;
  const arch = `linux-${process.arch}`;
  if (process.env.SMOKE_REQUIRE_OFFLINE === "1") {
    if (phase !== "verify") throw new Error("Offline enforcement is only valid for the verify phase.");
    assertOfflineInterfaces();
  }
  const { usb, owned } = prepareSmokeTarget(phase, process.env.SMOKE_USB);
  const controller = new AbortController();
  const onSignal = () => controller.abort(new Error("Smoke test interrupted"));
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  let scratch;
  try {
    // A scratch dir on the same filesystem ensures non-interactive Direct
    // install mode, including when the test stick is a Docker volume.
    scratch = fs.mkdtempSync(path.join(usb, ".smoke-run-"));
    const env = isolatedEnv(scratch);
    log(`Phase: ${phase}; target: ${usb}; model: ${model}; arch: ${arch}`);
    if (phase !== "verify") {
      await runSmokeCommand("npm", ["run", "build"], { env }, 120_000, controller.signal);
      // --yes does not bypass the real installer's fixed-disk confirmation.
      // Supply only that one answer; the target is already verified empty.
      await runSmokeCommand(process.execPath, ["dist/cli.js", "install", "--target", usb, "--targets", "host", "--model", model, "--yes"], { env, input: "y\n" }, 2_100_000, controller.signal);
      readSmokeManifest(usb, arch, model);
      fs.writeFileSync(path.join(usb, MARKER), "ready\n", { flag: "wx" });
    }
    if (phase !== "install") await verify(usb, arch, model, env, scratch, controller.signal);
    log("OK");
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    if (owned) fs.rmSync(usb, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`[smoke] FAIL: ${err.stack || err}`); process.exitCode = 1; });
}
