#!/usr/bin/env node
// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
//
// Catalog drift detector + auto-bumper.
//
// Reads src/catalog/ollama.ts and src/catalog/opencode.ts, fetches the currently bundled default release URLs
// they expose, recomputes the sha256, and compares against the pinned
// values. Any drift is printed as a unified diff. Exits non-zero on drift so
// CI can gate on it.
//
//   node scripts/check-catalog-hashes.mjs            # check + report drift
//   node scripts/check-catalog-hashes.mjs --write    # rewrite catalog files
//                                                    # in-place with fresh hashes
//
// Why this exists: the per-target sha256 hashes pinned in the catalog rot
// silently when GitHub re-cuts a release with the same tag (rare but real),
// or when we bump the upstream version manually and forget to refresh the
// hashes. A check-only run is cheap; an auto-bump avoids hand-pasting 11
// hex strings on every version bump.

import { createHash } from "node:crypto";
import { mkdtempSync, createWriteStream, statSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { readCatalogAssets } from "./catalog-assets.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const CATALOG_FILES = [
  resolve(REPO_ROOT, "src/catalog/ollama.ts"),
  resolve(REPO_ROOT, "src/catalog/opencode.ts"),
];

const args = new Set(process.argv.slice(2));
const WRITE = args.has("--write");

async function fetchAndHash(url, dir) {
  const filename = url.split("/").pop();
  const dest = join(dir, filename);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const hash = createHash("sha256");
  const out = createWriteStream(dest);
  const tee = new TransformStream({
    transform(chunk, controller) { hash.update(chunk); controller.enqueue(chunk); },
  });
  await pipeline(res.body.pipeThrough(tee), out);
  const sz = (statSync(dest).size / 1e6).toFixed(1);
  rmSync(dest, { force: true });
  return { filename, digest: hash.digest("hex"), sizeMB: sz };
}

/** Update all aliases of the same pinned digest (e.g. the universal macOS archive). */
function rewriteSha(source, oldSha, newSha) {
  if (!source.includes(`"${oldSha}"`)) return null;
  return source.replaceAll(`"${oldSha}"`, `"${newSha}"`);
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "code-stick-catalog-check-"));
  let drift = 0;
  let checked = 0;

  try {
    const groups = await readCatalogAssets();
    for (const [index, filePath] of CATALOG_FILES.entries()) {
      let source = readFileSync(filePath, "utf-8");
      const artifacts = index === 0 ? groups.ollama : groups.opencode;
      if (!artifacts.length || artifacts.some(art => !/^[0-9a-f]{64}$/.test(art.sha256 ?? ""))) {
        throw new Error(`Missing pinned release hashes in ${filePath}`);
      }
      process.stderr.write(`\n${filePath}: ${artifacts.length} artefact(s)\n`);

      for (const art of artifacts) {
        process.stderr.write(`  -> ${art.filename} ... `);
        try {
          const { digest, sizeMB } = await fetchAndHash(art.url, dir);
          checked++;
          if (digest === art.sha256) {
            process.stderr.write(`OK (${sizeMB} MB)\n`);
          } else {
            drift++;
            process.stderr.write(`DRIFT\n`);
            process.stderr.write(`     pinned: ${art.sha256}\n`);
            process.stderr.write(`     actual: ${digest}\n`);
            if (WRITE) {
              const rewritten = rewriteSha(source, art.sha256, digest);
              if (rewritten) {
                source = rewritten;
                process.stderr.write(`     rewrote in-place\n`);
              } else {
                process.stderr.write(`     COULD NOT LOCATE sha in source — fix manually\n`);
              }
            }
          }
        } catch (err) {
          process.stderr.write(`ERROR: ${err.message}\n`);
          drift++;
        }
      }

      if (WRITE && source !== readFileSync(filePath, "utf-8")) {
        writeFileSync(filePath, source, "utf-8");
        process.stderr.write(`  ! wrote updated ${filePath}\n`);
      }
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  process.stderr.write(`\nChecked ${checked} artefact(s); ${drift} drift.\n`);
  if (drift > 0 && !WRITE) {
    process.stderr.write(`Run with --write to update the catalog in-place.\n`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(2);
});
