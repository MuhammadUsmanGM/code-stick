#!/usr/bin/env node
// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861
// End-to-end smoke test for code-stick on Linux. Run inside the Dockerfile at
// scripts/smoke.Dockerfile, or directly on a Linux host with network access.
// Install builds the CLI, stages a host-only stick, and checks its layout.
// Verify runs doctor, boots the installed Ollama, checks version and model tags,
// and requests a real response through the installed OpenCode (JSON events).
// Split install/verify phases let CI run verification with --network none.
// No user-supplied directory is ever recursively deleted by this runner.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "./smoke-runner.mjs";

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(fileURLToPath(new URL("../", import.meta.url))).catch((err) => { console.error(`[smoke] FAIL: ${err.stack || err}`); process.exitCode = 1; });
}
