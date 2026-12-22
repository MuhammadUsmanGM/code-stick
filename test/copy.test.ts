// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
import { describe, it, expect } from "vitest";
import { estimateFastHostTempGB } from "../src/core/copy.js";

describe("estimateFastHostTempGB", () => {
  it("adds binary headroom for full portable fast install", () => {
    expect(estimateFastHostTempGB(4.7, true)).toBeGreaterThanOrEqual(14);
    expect(estimateFastHostTempGB(4.7, false)).toBeLessThan(estimateFastHostTempGB(4.7, true));
  });

  it("scales with model size", () => {
    expect(estimateFastHostTempGB(20, true)).toBeGreaterThan(estimateFastHostTempGB(4.7, true));
  });
});

// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { copyDirWithProgress } from "../src/core/copy.js";
import { hostCanSymlink } from "../src/core/extract.js";

describe("portable staging copy", () => {
  it("copies safe shared-library aliases as regular files", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-copy-links-"));
    try {
      const source = path.join(root, "src");
      const dest = path.join(root, "dest");
      if (!hostCanSymlink(source)) return;
      fs.writeFileSync(path.join(source, "lib.so.1"), "library");
      fs.symlinkSync("lib.so.1", path.join(source, "lib.so"));
      await copyDirWithProgress(source, dest, "fixture");
      expect(fs.lstatSync(path.join(dest, "lib.so")).isFile()).toBe(true);
      expect(fs.readFileSync(path.join(dest, "lib.so"), "utf8")).toBe("library");
      fs.writeFileSync(path.join(root, "outside"), "private");
      fs.symlinkSync("../outside", path.join(source, "escape"));
      await expect(copyDirWithProgress(source, dest, "fixture")).rejects.toThrow(/unsafe/);
      expect(fs.existsSync(path.join(dest, "escape"))).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
