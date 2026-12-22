// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
import { describe, expect, it } from "vitest";
import { ALL_TARGETS } from "../src/catalog/targets.js";
import { OLLAMA, OLLAMA_VERSION, OLLAMA_VERSIONS, ollamaArtifactFor } from "../src/catalog/ollama.js";
import { OPENCODE } from "../src/catalog/opencode.js";
import { buildArchiveWorkUnits } from "../src/core/archive-staging.js";
import { estimateBinaryFootprintGB } from "../src/core/binary-space.js";

describe("Ollama release catalog", () => {
  it("pins the same verified release across six targets", () => {
    expect(OLLAMA_VERSIONS).toEqual({ host: OLLAMA_VERSION, linux: OLLAMA_VERSION });
    for (const target of ALL_TARGETS) {
      const artifact = ollamaArtifactFor(target, OLLAMA_VERSIONS);
      expect(artifact).toEqual(OLLAMA[target]);
      expect(artifact.url).toContain(`/releases/download/${OLLAMA_VERSION}/`);
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
      if (target.startsWith("linux-")) {
        expect(artifact.type).toBe("zstd");
        expect(artifact.filename).toMatch(/\.tar\.zst$/);
      }
    }
    expect(OLLAMA["darwin-arm64"]).toEqual(OLLAMA["darwin-x64"]);
    expect(buildArchiveWorkUnits(ALL_TARGETS, ALL_TARGETS, OPENCODE)).toHaveLength(11);
  });

  it("adds targets to existing sticks without silently mixing release families", () => {
    const legacy = { host: "v0.21.2", linux: "v0.13.0" };
    const linux = ollamaArtifactFor("linux-arm64", legacy);
    const windows = ollamaArtifactFor("windows-arm64", legacy);
    expect(linux.type).toBe("tgz");
    expect(linux.url).toContain("/v0.13.0/");
    expect(windows.url).toContain("/v0.21.2/");
    const units = buildArchiveWorkUnits(["linux-arm64"], [], OPENCODE, { "linux-arm64": linux });
    expect(units[0]?.archive).toMatchObject({ url: linux.url, type: "tgz", sha256: linux.sha256 });
    expect(() => ollamaArtifactFor("linux-x64", { host: "v0.21.2", linux: "unknown" })).toThrow(/upgrade-engine/);
  });

  it("budgets for heavier Linux ARM64 and Windows x64 archives", () => {
    expect(estimateBinaryFootprintGB(["linux-arm64"])).toBeGreaterThanOrEqual(4);
    expect(estimateBinaryFootprintGB(["windows-x64"])).toBeGreaterThanOrEqual(4);
    expect(estimateBinaryFootprintGB(ALL_TARGETS)).toBe(17);
  });
});
