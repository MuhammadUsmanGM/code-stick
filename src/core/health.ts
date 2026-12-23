// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
import fs from "node:fs";
import path from "node:path";

export interface InstallHealth {
  hasModelData: boolean;
  hasManifest: boolean;
  hasBlobs: boolean;
}

export interface OllamaDataSize {
  totalBytes: number;
  manifestsBytes: number;
  blobsBytes: number;
}

export function inspectOllamaData(dataDir: string): InstallHealth {
  const manifests = path.join(dataDir, "manifests");
  const manifestsV2 = path.join(dataDir, "manifests-v2");
  const blobs = path.join(dataDir, "blobs");
  const hasManifest = hasAnyFile(manifests) ||
    hasAnyFile(manifestsV2, (file) => isV2ManifestFile(dataDir, file));
  const hasBlobs = hasAnyFile(blobs);
  return { hasModelData: hasManifest && hasBlobs, hasManifest, hasBlobs };
}

export async function inspectOllamaDataSizes(dataDir: string): Promise<OllamaDataSize> {
  const manifests = path.join(dataDir, "manifests");
  const manifestsV2 = path.join(dataDir, "manifests-v2");
  const blobs = path.join(dataDir, "blobs");
  const [legacyBytes, v2Bytes, blobsBytes] = await Promise.all([
    directorySizeBytes(manifests),
    directorySizeBytes(manifestsV2),
    directorySizeBytes(blobs),
  ]);
  // V2 symlinks point into blobs/, already counted there. Count only copied
  // manifest files here, so the store total does not double-count blob bytes.
  const manifestsBytes = legacyBytes + v2Bytes;
  return { manifestsBytes, blobsBytes, totalBytes: manifestsBytes + blobsBytes };
}

export async function directorySizeBytes(root: string): Promise<number> {
  if (!fs.existsSync(root)) return 0;
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      total += await directorySizeBytes(full);
    } else if (entry.isFile()) {
      try {
        total += (await fs.promises.stat(full)).size;
      } catch {
        // ignore unreadable file
      }
    }
  }
  return total;
}

function hasAnyFile(root: string, acceptFile?: (file: string) => boolean): boolean {
  if (!fs.existsSync(root)) return false;
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); }
    catch { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (acceptFile ? acceptFile(full) : e.isFile()) return true;
    }
  }
  return false;
}

/** Ollama v0.40.25 stores named manifests in manifests-v2/ as either regular
 * files (Windows and filesystems without symlinks) or links to SHA-256 blobs.
 * Accept only existing links to real files in this stick's own blob directory. */
function isV2ManifestFile(dataDir: string, file: string): boolean {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile()) return true;
    if (!stat.isSymbolicLink()) return false;
    const resolved = fs.realpathSync.native(file);
    const blobName = path.basename(resolved);
    if (!/^sha256-[a-f0-9]{64}$/i.test(blobName)) return false;
    const expected = path.join(fs.realpathSync.native(dataDir), "blobs", blobName);
    return path.relative(expected, resolved) === "" && fs.lstatSync(expected).isFile();
  } catch { return false; }
}

/**
 * Resolve the ollama manifest path for a given tag (e.g. "qwen2.5-coder:7b").
 * Ollama stores library models under
 *   <data>/manifests/registry.ollama.ai/library/<model>/<tag>
 * and namespaced models under
 *   <data>/manifests/registry.ollama.ai/<namespace>/<model>/<tag>.
 */
export function ollamaTagManifestPath(dataDir: string, tag: string): string {
  const [name, version = "latest"] = tag.split(":");
  const slashes = name.split("/");
  const namespace = slashes.length > 1 ? slashes[0] : "library";
  const model = slashes.length > 1 ? slashes.slice(1).join("/") : name;
  return path.join(
    dataDir, "manifests", "registry.ollama.ai", namespace, model, version,
  );
}

/**
 * True when ollama has the manifest for `tag` on disk. Doesn't validate the
 * referenced blobs — `inspectOllamaData` already covers global blob presence,
 * and a manifest-without-blobs is exotic enough that we'd rather fail at pull
 * time with ollama's own error than reimplement its blob walker here.
 */
export function hasOllamaTagManifest(dataDir: string, tag: string): boolean {
  // Keep the legacy resolution for existing sticks. The current engine
  // canonicalizes the public registry hostname to ollama.com in v2.
  const legacyRoot = path.join(dataDir, "manifests", "registry.ollama.ai");
  const legacyPath = ollamaTagManifestPath(dataDir, tag);
  const relative = path.relative(legacyRoot, legacyPath);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return false;
  if (isV2ManifestFile(dataDir, path.join(dataDir, "manifests-v2", "ollama.com", relative))) return true;
  try {
    return fs.statSync(legacyPath).isFile();
  } catch {
    return false;
  }
}
