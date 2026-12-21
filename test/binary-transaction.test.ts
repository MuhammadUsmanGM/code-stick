// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-c8a1-9e3d
// Build origin: Muhammad Usman | 0x4D756861
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_TARGETS, type Target } from "../src/catalog/targets.js";
import { ollamaBinaryRel } from "../src/catalog/ollama.js";
import { opencodeBinaryRel } from "../src/catalog/opencode.js";
import { beginBinaryTransaction, commitBinaryTransaction, recoverBinaryTransaction } from "../src/core/binary-transaction.js";
import { acquireInstallationLock } from "../src/core/installation-lock.js";
import { assertCopySpace } from "../src/core/binary-space.js";

const JOURNAL = ".code-stick-engine-transaction.json";
const LOCK = ".code-stick-operation.lock";

describe("recoverable binary transactions", () => {
  let root: string;
  const file = (rel: string) => path.join(root, rel);
  const put = (rel: string, data: string) => {
    const target = file(rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  const read = (rel: string) => fs.readFileSync(file(rel), "utf8");
  const exists = (rel: string) => fs.existsSync(file(rel));
  const stage = (target: Target, data = "new") => {
    put(path.join(".engine.new", target, ollamaBinaryRel(target)), data);
    put(path.join(".opencode.new", target, opencodeBinaryRel(target)), data);
  };
  const live = (target: Target, data = "old") => {
    put(path.join("engine", target, ollamaBinaryRel(target)), data);
    put(path.join("opencode", target, opencodeBinaryRel(target)), data);
  };

  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-transaction-")); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

  it("keeps previous trees until commit, then removes backups", () => {
    for (const target of ALL_TARGETS) { live(target); stage(target); }
    put("data/blobs/sha256-model", "model");
    put("data/xdg/opencode/session", "chat");
    put("code-stick.json", "old manifest");
    beginBinaryTransaction(root, ALL_TARGETS);
    expect(read("engine/linux-x64/bin/ollama")).toBe("new");
    expect(read(".engine.old/linux-x64/bin/ollama")).toBe("old");
    expect(read(".opencode.old/windows-x64/opencode.exe")).toBe("old");
    put("code-stick.json", "new manifest");
    commitBinaryTransaction(root);
    expect(read("code-stick.json")).toBe("new manifest");
    expect(read("data/blobs/sha256-model")).toBe("model");
    expect(read("data/xdg/opencode/session")).toBe("chat");
    expect(exists(".engine.old")).toBe(false);
    expect(exists(".opencode.old")).toBe(false);
    expect(exists(JOURNAL)).toBe(false);
  });

  it("rolls back both trees and generated metadata after interruption", () => {
    live("linux-x64"); live("windows-x64", "other");
    stage("linux-x64"); stage("darwin-arm64");
    put("code-stick.json", "old manifest");
    put("config/opencode/opencode.json", "custom existing config");
    put("start-linux.sh", "old launcher");
    put("data/blobs/model", "preserved");
    beginBinaryTransaction(root, ["linux-x64", "darwin-arm64"]);
    put("code-stick.json", "new manifest");
    put("config/opencode/opencode.json", "new config");
    put("start-linux.sh", "new launcher");
    put("start-mac.command", "new launcher");
    recoverBinaryTransaction(root);
    recoverBinaryTransaction(root); // idempotent
    expect(read("engine/linux-x64/bin/ollama")).toBe("old");
    expect(read("opencode/linux-x64/opencode")).toBe("old");
    expect(read("engine/windows-x64/ollama.exe")).toBe("other");
    expect(exists("engine/darwin-arm64")).toBe(false);
    expect(exists("opencode/darwin-arm64")).toBe(false);
    expect(read("code-stick.json")).toBe("old manifest");
    expect(read("config/opencode/opencode.json")).toBe("custom existing config");
    expect(read("start-linux.sh")).toBe("old launcher");
    expect(exists("start-mac.command")).toBe(false);
    expect(read("data/blobs/model")).toBe("preserved");
  });

  it("does not replace any binary if staging is incomplete", () => {
    live("linux-x64");
    put(".engine.new/linux-x64/bin/ollama", "new");
    expect(() => beginBinaryTransaction(root, ["linux-x64"])).toThrow(/missing or empty/);
    expect(read("engine/linux-x64/bin/ollama")).toBe("old");
    expect(exists(JOURNAL)).toBe(false);
  });

  it("recovers both trees when the second replacement rename fails", () => {
    live("linux-x64"); stage("linux-x64");
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((src, dest) => {
      if (String(src) === file(".opencode.new/linux-x64")) throw new Error("simulated rename failure");
      return rename(src, dest);
    });
    expect(() => beginBinaryTransaction(root, ["linux-x64"])).toThrow("simulated rename failure");
    expect(read("engine/linux-x64/bin/ollama")).toBe("old");
    expect(read("opencode/linux-x64/opencode")).toBe("old");
    expect(exists(JOURNAL)).toBe(false);
  });

  it("recovers a crash after moving the old tree but before installing its replacement", () => {
    live("linux-x64"); stage("linux-x64");
    // Construct the exact durable prepared state from before the swaps.
    beginBinaryTransaction(root, ["linux-x64"]);
    fs.renameSync(file("opencode/linux-x64"), file(".opencode.new/linux-x64"));
    expect(exists("opencode/linux-x64")).toBe(false);
    recoverBinaryTransaction(root);
    expect(read("opencode/linux-x64/opencode")).toBe("old");
    expect(read("engine/linux-x64/bin/ollama")).toBe("old");
  });

  it("restores missing live trees from legacy root and per-target backups", () => {
    put(".engine.old/linux-x64/bin/ollama", "old");
    put("opencode/.linux-x64.old/opencode", "old");
    recoverBinaryTransaction(root);
    expect(read("engine/linux-x64/bin/ollama")).toBe("old");
    expect(read("opencode/linux-x64/opencode")).toBe("old");
  });

  it("does not roll back after commit if cleanup was interrupted", () => {
    live("linux-x64"); stage("linux-x64");
    beginBinaryTransaction(root, ["linux-x64"]);
    put("code-stick.json", "new manifest");
    const remove = fs.rmSync;
    vi.spyOn(fs, "rmSync").mockImplementation((p, opts) => {
      if (String(p) === file("engine/.linux-x64.old")) throw new Error("USB disconnected");
      return remove(p, opts);
    });
    commitBinaryTransaction(root);
    expect(exists(JOURNAL)).toBe(true);
    vi.restoreAllMocks();
    recoverBinaryTransaction(root);
    expect(read("engine/linux-x64/bin/ollama")).toBe("new");
    expect(read("code-stick.json")).toBe("new manifest");
    expect(exists(JOURNAL)).toBe(false);
  });

  it("rejects a corrupt journal rather than deleting backups", () => {
    live("linux-x64");
    put(JOURNAL, '{"version":1,"phase":"prepared","entries":[{"kind":"../outside","target":null,"hadLive":false}]}');
    expect(() => recoverBinaryTransaction(root)).toThrow();
    expect(read("engine/linux-x64/bin/ollama")).toBe("old");
    expect(exists(JOURNAL)).toBe(true);
  });

  it("preflights actual staged copy space before replacing any tree", () => {
    stage("linux-x64");
    vi.spyOn(fs, "statfsSync").mockReturnValue({ bsize: 1, bavail: 1 } as fs.StatsFs);
    expect(() => assertCopySpace(root, [file(".engine.new"), file(".opencode.new")])).toThrow(/Not enough USB space/);
  });

  it("prevents concurrent CLI operations and releases the lock normally", () => {
    const release = acquireInstallationLock(root);
    try { expect(() => acquireInstallationLock(root)).toThrow(/locked by another/); }
    finally { release(); }
    expect(exists(LOCK)).toBe(false);
    acquireInstallationLock(root)();
  });

  it("reclaims a dead same-host lock and automatically rolls back a pending transaction", () => {
    live("linux-x64"); stage("linux-x64");
    beginBinaryTransaction(root, ["linux-x64"]);
    put(LOCK, JSON.stringify({ pid: 123, host: os.hostname(), token: "abandoned" }));
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("dead"), { code: "ESRCH" }); });
    const release = acquireInstallationLock(root);
    try { expect(read("engine/linux-x64/bin/ollama")).toBe("old"); }
    finally { release(); }
    expect(exists(JOURNAL)).toBe(false);
  });

  it("does not steal a potentially live lock from another host", () => {
    const lock = JSON.stringify({ pid: 123, host: os.hostname() + "-other", token: "foreign" });
    put(LOCK, lock);
    expect(() => acquireInstallationLock(root)).toThrow(/locked by another/);
    expect(read(LOCK)).toBe(lock);
  });
});
