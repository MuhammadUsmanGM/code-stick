#!/usr/bin/env node
// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a | MUGM-d3c1-ocv2
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
//
// Fetch every Ollama + opencode release asset code-stick depends on and emit
// the sha256 hashes. Run before publishing to npm so the catalog files no
// longer contain "PENDING-*" placeholders.
//
//   node scripts/compute-hashes.mjs                                  # all
//   node scripts/compute-hashes.mjs --only=ollama
//   node scripts/compute-hashes.mjs --only=opencode
//   node scripts/compute-hashes.mjs --opencode-version=v0.4.20       # hash a new release
//
// OPENCODE_VERSION is sourced from src/catalog/opencode.ts so the script can't
// drift from the catalog. Pass --opencode-version to hash a different release
// (useful when prepping a catalog bump).
//
// Output is a JSON map { "<filename>": "<sha256>", ... } printed to stdout.
// Paste each value into the matching catalog entry's `sha256` field.

import { createHash } from "node:crypto";
import { mkdtempSync, createWriteStream, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { readCatalogAssets } from "./catalog-assets.mjs";

const opencodeOverride = process.argv.find((a) => a.startsWith("--opencode-version="));
const ASSETS = await readCatalogAssets(opencodeOverride?.slice("--opencode-version=".length));

const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const only = onlyArg ? onlyArg.slice("--only=".length) : null;

async function fetchAndHash(url, dir) {
  const filename = url.split("/").pop();
  const dest = join(dir, filename);

  process.stderr.write(`-> ${filename} ... `);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }

  const hash = createHash("sha256");
  const out = createWriteStream(dest);

  const tee = new TransformStream({
    transform(chunk, controller) {
      hash.update(chunk);
      controller.enqueue(chunk);
    },
  });

  await pipeline(res.body.pipeThrough(tee), out);
  const sz = (statSync(dest).size / 1e6).toFixed(1);
  const digest = hash.digest("hex");
  process.stderr.write(`${sz} MB  ${digest}\n`);
  rmSync(dest, { force: true });
  return [filename, digest];
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "code-stick-hash-"));
  const out = {};
  try {
    const groups = only ? [only] : Object.keys(ASSETS);
    for (const g of groups) {
      const list = ASSETS[g];
      if (!list) {
        console.error(`Unknown group: ${g} (use ollama or opencode)`);
        process.exit(2);
      }
      for (const art of list) {
        const [name, digest] = await fetchAndHash(art.url, dir);
        out[name] = digest;
      }
    }
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
