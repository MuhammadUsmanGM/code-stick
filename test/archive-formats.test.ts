// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | 0x4D756861
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { createHash, randomBytes } from "node:crypto";
import * as tar from "tar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractTarFile, extractZipFile, hostCanSymlink } from "../src/core/extract.js";
import { postInstallCleanup } from "../src/core/cleanup.js";
import { runArchiveStagingPipeline, buildArchiveWorkUnits, bindArchiveDestDirs } from "../src/core/archive-staging.js";
import { OPENCODE_VERSION, opencodeArtifactsFor } from "../src/catalog/opencode.js";

// Actual tar headers rather than filesystem links make these fixtures usable
// on Windows even when Developer Mode is disabled.
function entry(name: string, payload: Buffer, type: "File" | "SymbolicLink" | "Link" = "File", linkpath?: string): Buffer {
  const header = new tar.Header({
    path: name, type, linkpath, mode: 0o755, uid: 0, gid: 0,
    size: payload.length, mtime: new Date(0),
  });
  const block = Buffer.alloc(512);
  header.encode(block);
  return Buffer.concat([block, payload, Buffer.alloc((512 - payload.length % 512) % 512)]);
}
function archive(...entries: Buffer[]): Buffer {
  return Buffer.concat([...entries, Buffer.alloc(1024)]);
}

vi.mock("../src/core/downloader.js", () => ({ download: vi.fn() }));

describe("archive extraction compatibility", () => {
  let root: string;
  const payload = Buffer.from("hello archive");
  const plain = archive(entry("bin/payload.txt", payload));
  const make = (name: string, content: Buffer) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, content);
    return file;
  };

  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-archive-formats-")); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

  it.each([
    ["archive.tar", plain],
    ["archive.tgz", gzipSync(plain)],
    ["archive.tar.gz", gzipSync(plain)],
    ["archive.tar.zst", zstdCompressSync(plain)],
    ["archive.tzst", zstdCompressSync(plain)],
  ])("extracts %s", async (name, bytes) => {
    const dest = path.join(root, "out");
    await extractTarFile(make(name, bytes), dest);
    expect(fs.readFileSync(path.join(dest, "bin", "payload.txt"))).toEqual(payload);
  });

  it("extracts a larger Zstandard payload spanning multiple compression blocks", async () => {
    const data = randomBytes(2 * 1024 * 1024);
    const compressed = zstdCompressSync(archive(entry("large.bin", data)));
    const dest = path.join(root, "out");
    await extractTarFile(make("large.tar.zst", compressed), dest);
    expect(fs.readFileSync(path.join(dest, "large.bin")).equals(data)).toBe(true);
  });

  it("still extracts a ZIP archive", async () => {
    // One deflated bin/payload.txt entry with a central directory (13 bytes).
    const zip = Buffer.from("UEsDBBQAAAAIAMACll1pGlxIDwAAAA0AAAAPAAAAYmluL3BheWxvYWQudHh0y0jNyclXSCxKzsgsSwUAUEsBAhQDFAAAAAgAwAKWXWkaXEgPAAAADQAAAA8AAAAAAAAAAAAAAIABAAAAAGJpbi9wYXlsb2FkLnR4dFBLBQYAAAAAAQABAD0AAAA8AAAAAAA=", "base64");
    const dest = path.join(root, "out");
    await extractZipFile(make("archive.zip", zip), dest);
    expect(fs.readFileSync(path.join(dest, "bin", "payload.txt"))).toEqual(payload);
  });

  it.each([plain, gzipSync(plain), Buffer.from("not an archive")])(
    "rejects mislabeled Zstandard archives before extraction",
    async (bytes) => {
      const dest = path.join(root, "out");
      await expect(extractTarFile(make("bad.tar.zst", bytes), dest)).rejects.toThrow(/Invalid Zstandard archive header/);
      expect(fs.existsSync(dest)).toBe(false);
    },
  );

  it("rejects a damaged Zstandard frame with valid magic", async () => {
    const valid = zstdCompressSync(plain);
    const truncated = valid.subarray(0, Math.floor(valid.length / 2));
    await expect(extractTarFile(make("broken.tar.zst", truncated), path.join(root, "out"))).rejects.toThrow();
  });

  it("retains traversal rejection and does not write outside the destination", async () => {
    const sentinel = make("outside.txt", Buffer.from("untouched"));
    const malicious = archive(entry("../outside.txt", Buffer.from("overwrite")));
    await expect(extractTarFile(make("unsafe.tar.zst", zstdCompressSync(malicious)), path.join(root, "out"))).rejects.toThrow();
    expect(fs.readFileSync(sentinel, "utf8")).toBe("untouched");
  });

  it("materializes safe links and skips escaping ones if symlinks are unavailable", async () => {
    const linked = archive(
      entry("lib/real.so", payload),
      entry("lib/alias.so", Buffer.alloc(0), "SymbolicLink", "real.so"),
      entry("hard.so", Buffer.alloc(0), "Link", "lib/real.so"),
      entry("escape.so", Buffer.alloc(0), "SymbolicLink", "../outside.txt"),
    );
    const sentinel = make("outside.txt", Buffer.from("untouched"));
    const dest = path.join(root, "out");
    vi.spyOn(fs, "symlinkSync").mockImplementation(() => { throw Object.assign(new Error("no symlinks"), { code: "EPERM" }); });
    await extractTarFile(make("links.tar.zst", zstdCompressSync(linked)), dest);
    for (const name of ["lib/real.so", "lib/alias.so", "hard.so"]) {
      const file = path.join(dest, name);
      expect(fs.lstatSync(file).isFile()).toBe(true);
      expect(fs.readFileSync(file)).toEqual(payload);
    }
    expect(fs.existsSync(path.join(dest, "escape.so"))).toBe(false);
    expect(fs.readFileSync(sentinel, "utf8")).toBe("untouched");
  });

  it.each([false, true])("resolves forward and chained library links (copy fallback: %s)", async (fallback) => {
    // GNU tar can ship a chain of versioned library aliases. Recent node-tar
    // rejects a link to an earlier symlink unless links are deferred.
    const linked = archive(
      entry("lib/libfoo.so", Buffer.alloc(0), "SymbolicLink", "libfoo.so.1"),
      entry("lib/libfoo.so.1", Buffer.alloc(0), "SymbolicLink", "libfoo.so.1.2"),
      entry("lib/libfoo.so.1.2", payload),
      entry("lib/extra.so", Buffer.alloc(0), "SymbolicLink", "libfoo.so"),
      entry("lib/hard.so", Buffer.alloc(0), "Link", "lib/libfoo.so"),
      entry("lib/after-links.bin", payload),
    );
    const dest = path.join(root, "out");
    const nativeLinks = !fallback && hostCanSymlink(dest);
    if (fallback) vi.spyOn(fs, "symlinkSync").mockImplementation(() => { throw Object.assign(new Error("no symlinks"), { code: "EPERM" }); });
    await extractTarFile(make("chain.tar.zst", zstdCompressSync(linked)), dest);
    for (const name of ["libfoo.so", "libfoo.so.1", "libfoo.so.1.2", "extra.so", "hard.so", "after-links.bin"]) {
      const file = path.join(dest, "lib", name);
      expect(fs.readFileSync(file)).toEqual(payload);
      const alias = ["libfoo.so", "libfoo.so.1", "extra.so"].includes(name);
      const stat = fs.lstatSync(file);
      // Native extraction must not duplicate potentially multi-GB library aliases.
      expect(stat.isSymbolicLink(), name).toBe(nativeLinks && alias);
      expect(stat.isFile(), name).toBe(!nativeLinks || !alias);
    }
  });

  it("does not create a symlink over extracted content or write outside the staging tree", async () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "keep.txt"), "untouched");
    const linked = archive(
      entry("escape", Buffer.alloc(0), "SymbolicLink", "../outside"),
      entry("escape/keep.txt", Buffer.from("inside only")),
      entry("lib/real.so", payload),
      entry("alias", Buffer.alloc(0), "SymbolicLink", "lib/real.so"),
      entry("alias", Buffer.from("conflicting regular entry")),
    );
    const dest = path.join(root, "out");
    await expect(extractTarFile(make("conflict.tar.zst", zstdCompressSync(linked)), dest)).rejects.toThrow(/Conflicting archive link/);
    expect(fs.readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("untouched");
    expect(fs.readFileSync(path.join(dest, "escape", "keep.txt"), "utf8")).toBe("inside only");
    expect(fs.lstatSync(path.join(dest, "alias")).isFile()).toBe(true);
  });

  it("stages a catalog Zstandard asset and removes the archive only after extraction", async () => {
    const { download } = await import("../src/core/downloader.js");
    const bytes = zstdCompressSync(archive(entry("opencode", Buffer.alloc(32 * 1024, 3))));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const arts = opencodeArtifactsFor(OPENCODE_VERSION);
    arts["linux-x64"] = {
      filename: "opencode-linux-x64.tar.zst", type: "zstd", sha256,
      url: "https://example.invalid/opencode-linux-x64.tar.zst",
    };
    const units = buildArchiveWorkUnits([], ["linux-x64"], arts);
    const stage = path.join(root, "opencode.new");
    bindArchiveDestDirs(units, path.join(root, "engine.new"), stage, [], ["linux-x64"]);
    vi.mocked(download).mockImplementationOnce(async ({ dest }) => fs.writeFileSync(dest, bytes));
    await runArchiveStagingPipeline(root, units, 1);
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ expectedHash: sha256 }));
    expect(fs.readFileSync(path.join(stage, "linux-x64", "opencode"))).toEqual(Buffer.alloc(32 * 1024, 3));
    expect(fs.existsSync(path.join(root, arts["linux-x64"].filename))).toBe(false);
  });

  it("retains the archive on failed extraction", async () => {
    const { download } = await import("../src/core/downloader.js");
    const arts = opencodeArtifactsFor(OPENCODE_VERSION);
    arts["linux-x64"] = {
      filename: "broken.tar.zst", type: "zstd",
      url: "https://example.invalid/broken.tar.zst",
    };
    const units = buildArchiveWorkUnits([], ["linux-x64"], arts);
    bindArchiveDestDirs(units, path.join(root, "engine.new"), path.join(root, "opencode.new"), [], ["linux-x64"]);
    vi.mocked(download).mockImplementationOnce(async ({ dest }) => fs.writeFileSync(dest, Buffer.from("damaged")));
    await expect(runArchiveStagingPipeline(root, units, 1)).rejects.toThrow(/Invalid Zstandard archive header/);
    expect(fs.existsSync(path.join(root, "broken.tar.zst"))).toBe(true);
  });

  it("cleans up Zstandard archives only in code-stick-owned directories", () => {
    const own = path.join(root, "engine", "linux-x64");
    fs.mkdirSync(own, { recursive: true });
    for (const name of ["bundle.tar.zst", "bundle.tzst", "bundle.tgz", "ollama"]) {
      fs.writeFileSync(path.join(own, name), "content");
    }
    const unrelated = make("personal.tar.zst", Buffer.from("keep"));
    postInstallCleanup(root, path.join(root, ".code-stick-tmp"));
    expect(fs.readdirSync(own)).toEqual(["ollama"]);
    expect(fs.readFileSync(unrelated, "utf8")).toBe("keep");
  });
});
