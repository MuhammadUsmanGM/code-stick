// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | 0x4D756861
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isSupportedNodeVersion, MINIMUM_NODE_VERSIONS } from "../src/utils/node-version.js";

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
