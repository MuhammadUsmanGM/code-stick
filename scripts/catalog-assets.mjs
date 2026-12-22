// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
// Load the actual TypeScript catalogs rather than guessing their URL templates.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

async function loadCatalog(name) {
  const file = fileURLToPath(new URL(`../src/catalog/${name}.ts`, import.meta.url));
  const source = readFileSync(file, "utf8");
  // Catalogs have type-only imports and no runtime dependencies.
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
}

function uniqueArtifacts(record) {
  const assets = new Map();
  for (const art of Object.values(record)) {
    const existing = assets.get(art.url);
    if (existing && (existing.sha256 !== art.sha256 || existing.filename !== art.filename)) {
      throw new Error(`Conflicting catalog entries for ${art.url}`);
    }
    assets.set(art.url, art);
  }
  if (Object.keys(record).length !== 6) throw new Error("Expected six catalog targets");
  return [...assets.values()];
}

export async function readCatalogAssets(opencodeVersion) {
  const ollama = await loadCatalog("ollama");
  const opencode = await loadCatalog("opencode");
  return {
    ollama: uniqueArtifacts(ollama.OLLAMA),
    opencode: uniqueArtifacts(opencode.opencodeArtifactsFor(opencodeVersion === undefined
      ? opencode.OPENCODE_VERSION : opencode.validateOpencodeVersion(opencodeVersion))),
  };
}
