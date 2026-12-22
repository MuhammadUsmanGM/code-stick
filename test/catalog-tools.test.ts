// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
import { describe, expect, it } from "vitest";
import { readCatalogAssets } from "../scripts/catalog-assets.mjs";
import { OLLAMA } from "../src/catalog/ollama.js";
import { OPENCODE, LEGACY_OPENCODE_VERSION, opencodeArtifactsFor } from "../src/catalog/opencode.js";

describe("hash script catalog resolution", () => {
  it("resolves the actual five Ollama and six OpenCode release assets", async () => {
    const groups = await readCatalogAssets();
    expect(groups.ollama).toHaveLength(5);
    expect(groups.opencode).toHaveLength(6);
    expect(groups.ollama).toEqual([...new Map(Object.values(OLLAMA).map(a => [a.url, a])).values()]);
    expect(groups.opencode).toEqual(Object.values(OPENCODE));
    for (const artifact of [...groups.ollama, ...groups.opencode]) {
      expect(artifact.url).not.toContain("${");
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("uses the catalog layout for version overrides and rejects malformed tags", async () => {
    const groups = await readCatalogAssets(LEGACY_OPENCODE_VERSION);
    expect(groups.opencode).toEqual(Object.values(opencodeArtifactsFor(LEGACY_OPENCODE_VERSION)));
    await expect(readCatalogAssets("../invalid")).rejects.toThrow(/Invalid --opencode-version/);
  });
});
