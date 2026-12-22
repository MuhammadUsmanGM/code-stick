// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
// Ollama release binaries for every target the USB needs to support. We bundle
// all of them so a single stick boots on any host. Downloader gates each file
// on its sha256 — populate via scripts/compute-hashes.mjs before publish.

import type { Target } from "./targets.js";
import type { ArchiveType } from "./archive-types.js";

export interface OllamaArtifact {
  url: string;
  mirrors?: string[];
  filename: string;
  /** Archive encoding; release layout and versions are configured per target. */
  type: ArchiveType;
  sha256?: string;
}

// Win/macOS previously shipped v0.21.2; Linux stayed on v0.13.0 while
// .tar.zst was unsupported. Keep the historical pins for add-targets on
// existing sticks. New installs use the same verified release on all six.
export const OLLAMA_VERSION = "v0.40.25";
export const OLLAMA_VERSIONS = { host: OLLAMA_VERSION, linux: OLLAMA_VERSION } as const;
const BASE = `https://github.com/ollama/ollama/releases/download/${OLLAMA_VERSION}`;
const LEGACY_BASE_HOST = "https://github.com/ollama/ollama/releases/download/v0.21.2";
const LEGACY_BASE_LINUX = "https://github.com/ollama/ollama/releases/download/v0.13.0";

// SHA-256 digests from GitHub release asset metadata for v0.40.25.
export const OLLAMA: Record<Target, OllamaArtifact> = {
  "windows-x64": {
    url: `${BASE}/ollama-windows-amd64.zip`,
    filename: "ollama-windows-amd64.zip",
    type: "zip",
    sha256: "200af8fb0c11526e1f35fff6302edd18908e571da77d30a228eeed49a73b0ec1",
  },
  "windows-arm64": {
    url: `${BASE}/ollama-windows-arm64.zip`,
    filename: "ollama-windows-arm64.zip",
    type: "zip",
    sha256: "52b7b14809a96b14f982600a73dac4d23b9d53bdda49ead6018ea0fdb8570d3a",
  },
  "darwin-arm64": {
    // CLI binary tarball (Ollama-darwin.zip is the GUI app).
    url: `${BASE}/ollama-darwin.tgz`,
    filename: "ollama-darwin.tgz",
    type: "tgz",
    sha256: "156f23311c9c6fe4c103f9f8dcbb9333856993d670991ab77205cfe23eadd988",
  },
  "darwin-x64": {
    url: `${BASE}/ollama-darwin.tgz`,
    filename: "ollama-darwin.tgz",
    type: "tgz",
    sha256: "156f23311c9c6fe4c103f9f8dcbb9333856993d670991ab77205cfe23eadd988",
  },
  "linux-x64": {
    url: `${BASE}/ollama-linux-amd64.tar.zst`,
    filename: "ollama-linux-amd64.tar.zst",
    type: "zstd",
    sha256: "48dae470e2cf4a5d42d36dcf8a9364facef4bd277bf2a7a5e7518a9991d4ef99",
  },
  "linux-arm64": {
    url: `${BASE}/ollama-linux-arm64.tar.zst`,
    filename: "ollama-linux-arm64.tar.zst",
    type: "zstd",
    sha256: "cdc2e8b70f6550fc42979eafc2dc1b8d1d2ed9343f430660696bb0a81027c373",
  },
};

const LEGACY_OLLAMA: Record<Target, OllamaArtifact> = {
  "windows-x64": {
    url: `${LEGACY_BASE_HOST}/ollama-windows-amd64.zip`,
    filename: "ollama-windows-amd64.zip",
    type: "zip",
    sha256: "624caabca19a27168dd2b165ac538a0c6f2c6bcc94098439944fa351ff7b11e2",
  },
  "windows-arm64": {
    url: `${LEGACY_BASE_HOST}/ollama-windows-arm64.zip`,
    filename: "ollama-windows-arm64.zip",
    type: "zip",
    sha256: "ce61fc1b9bb3c60bfe1acd61782f8206b83dcbadfebbdd6dff4b29cdc81cdd48",
  },
  "darwin-arm64": {
    // CLI binary tarball (Ollama-darwin.zip is the GUI app).
    url: `${LEGACY_BASE_HOST}/ollama-darwin.tgz`,
    filename: "ollama-darwin.tgz",
    type: "tgz",
    sha256: "f14bb761dc3ef251a68081b4888920c187abe3ed53483db813ee8fb9c0a1af3e",
  },
  "darwin-x64": {
    url: `${LEGACY_BASE_HOST}/ollama-darwin.tgz`,
    filename: "ollama-darwin.tgz",
    type: "tgz",
    sha256: "f14bb761dc3ef251a68081b4888920c187abe3ed53483db813ee8fb9c0a1af3e",
  },
  "linux-x64": {
    url: `${LEGACY_BASE_LINUX}/ollama-linux-amd64.tgz`,
    filename: "ollama-linux-amd64.tgz",
    type: "tgz",
    sha256: "c5e5b4840008d9c9bf955ec32c32b03afc57c986ac1c382d44c89c9f7dd2cc30",
  },
  "linux-arm64": {
    url: `${LEGACY_BASE_LINUX}/ollama-linux-arm64.tgz`,
    filename: "ollama-linux-arm64.tgz",
    type: "tgz",
    sha256: "b1747f3f9aefead61a918b49372028faa68dd0b9f141b7f25b05afb327a3551d",
  },
};

/** Select the existing stick's pinned release when adding a missing target. */
export function ollamaArtifactFor(target: Target, versions: { host: string; linux: string }): OllamaArtifact {
  const linux = target.startsWith("linux-");
  const installed = linux ? versions.linux : versions.host;
  if (installed === OLLAMA_VERSION) return OLLAMA[target];
  if (installed === (linux ? "v0.13.0" : "v0.21.2")) return LEGACY_OLLAMA[target];
  throw new Error(`No SHA-pinned Ollama archive for ${target} at ${installed || "unknown version"}. Run code-stick upgrade-engine before adding targets.`);
}

/** Path of the ollama executable INSIDE the extracted archive (relative). */
export function ollamaBinaryRel(target: Target): string {
  if (target === "windows-x64" || target === "windows-arm64") return "ollama.exe";
  if (target === "linux-x64" || target === "linux-arm64") return "bin/ollama";
  return "ollama";
}
