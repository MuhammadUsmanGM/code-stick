// Author: Muhammad Usman | GitHub MuhammadUsmanGM | Sig: MUGM-b2e4-7f1a
// Build origin: 0x4D756861
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  hasOllamaTagManifest,
  inspectOllamaData,
  inspectOllamaDataSizes,
} from "../src/core/health.js";
import { copyDirWithProgress } from "../src/core/copy.js";

describe("Ollama model store health", () => {
  let root: string;
  let data: string;
  const tag = "qwen2.5-coder:7b";
  const blobName = "sha256-" + "a".repeat(64);
  const payload = "{}";

  function write(rel: string, contents = payload): string {
    const file = path.join(data, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    return file;
  }

  function v2Path(): string {
    const file = path.join(data, "manifests-v2", "ollama.com", "library", "qwen2.5-coder", "7b");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return file;
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-health-"));
    data = path.join(root, "data");
    write("blobs/" + blobName, payload);
  });

  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it("continues to recognize legacy manifests", async () => {
    write("manifests/registry.ollama.ai/library/qwen2.5-coder/7b");
    expect(inspectOllamaData(data)).toEqual({ hasModelData: true, hasManifest: true, hasBlobs: true });
    expect(hasOllamaTagManifest(data, tag)).toBe(true);
    expect(hasOllamaTagManifest(data, "phi3:mini")).toBe(false);
    expect(await inspectOllamaDataSizes(data)).toEqual({ manifestsBytes: 2, blobsBytes: 2, totalBytes: 4 });
  });

  it("recognizes copied v2 manifests on non-symlink filesystems", async () => {
    fs.writeFileSync(v2Path(), payload);
    write("manifests-v2/ollama.com/some-user/custom/latest");
    expect(inspectOllamaData(data).hasModelData).toBe(true);
    expect(hasOllamaTagManifest(data, tag)).toBe(true);
    expect(hasOllamaTagManifest(data, "some-user/custom")).toBe(true);
    expect(hasOllamaTagManifest(data, "qwen2.5-coder:14b")).toBe(false);
    expect(await inspectOllamaDataSizes(data)).toEqual({ manifestsBytes: 4, blobsBytes: 2, totalBytes: 6 });
  });

  it("recognizes mixed legacy and v2 stores", () => {
    fs.writeFileSync(v2Path(), payload);
    write("manifests/registry.ollama.ai/library/phi3/mini");
    expect(hasOllamaTagManifest(data, tag)).toBe(true);
    expect(hasOllamaTagManifest(data, "phi3:mini")).toBe(true);
  });

  it("rejects a blob-only store and missing tags", () => {
    expect(inspectOllamaData(data)).toEqual({ hasModelData: false, hasManifest: false, hasBlobs: true });
    expect(hasOllamaTagManifest(data, tag)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("recognizes valid relative manifest links and preserves them during fast staging", async () => {
    const file = v2Path();
    const blob = path.join(data, "blobs", blobName);
    fs.symlinkSync(path.relative(path.dirname(file), blob), file);
    expect(inspectOllamaData(data).hasModelData).toBe(true);
    expect(hasOllamaTagManifest(data, tag)).toBe(true);
    expect(await inspectOllamaDataSizes(data)).toEqual({ manifestsBytes: 0, blobsBytes: 2, totalBytes: 2 });
    const dest = path.join(root, "copied");
    await copyDirWithProgress(data, dest, "fixture");
    expect(inspectOllamaData(dest).hasModelData).toBe(true);
    expect(hasOllamaTagManifest(dest, tag)).toBe(true);
  });

  it.skipIf(process.platform === "win32")("rejects dangling links and links outside the blob store", () => {
    const file = v2Path();
    const missing = path.join(data, "blobs", "sha256-" + "b".repeat(64));
    fs.symlinkSync(path.relative(path.dirname(file), missing), file);
    expect(inspectOllamaData(data).hasModelData).toBe(false);
    expect(hasOllamaTagManifest(data, tag)).toBe(false);
    fs.unlinkSync(file);
    const outside = path.join(root, blobName);
    fs.writeFileSync(outside, payload);
    fs.symlinkSync(outside, file);
    expect(inspectOllamaData(data).hasModelData).toBe(false);
    expect(hasOllamaTagManifest(data, tag)).toBe(false);
  });
});
