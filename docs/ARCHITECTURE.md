# Architecture

How code-stick lays out a USB and what runs at launch time.

## Stick layout

```
<USB>/
├── code-stick.json          manifest (v2: multi-model)
├── start-windows.bat        launcher → engine/windows-{x64,arm64}/ollama.exe + opencode
├── start-mac.command        launcher → engine/darwin-{arm64,x64}/...
├── start-linux.sh           launcher → engine/linux-{x64,arm64}/...
├── engine/<target>/         ollama binary per target
├── opencode/<target>/       opencode binary per target
├── data/                    OLLAMA_MODELS — model blobs (OS-agnostic)
└── config/opencode/         opencode.json (XDG_CONFIG_HOME / APPDATA redirect)
```

- `engine/` and `opencode/` hold per-target binaries — six trees on a
  fully portable stick (windows-x64, windows-arm64, darwin-arm64,
  darwin-x64, linux-x64, linux-arm64). Each tree is independent; a stick
  trimmed with `--targets host` only contains one. `start-windows.bat`
  picks between `engine/windows-x64/` and `engine/windows-arm64/` at
  launch time based on `PROCESSOR_ARCHITECTURE`, falling back to x64 via
  Prism emulation on ARM64 hosts if only x64 is staged.
- `data/` is the Ollama model store. Format is OS-agnostic (sha256 blob
  files + JSON manifests), so the same blobs serve Windows, macOS, and
  Linux launches without re-downloading.
- `config/opencode/opencode.json` is opencode's normal config file —
  launchers redirect `XDG_CONFIG_HOME` (POSIX) and `APPDATA` (Windows) to
  `<USB>/config` so opencode reads it from the stick instead of the host.

## Archive formats

The installer stages ZIP, plain tar, gzip-compressed tar (`.tgz` and
`.tar.gz`), and Zstandard-compressed tar (`.tar.zst` and `.tzst`).
Zstandard uses node-tar's native Node.js-backed decompressor; no additional
system tool or runtime package is necessary. Zstandard-declared assets must
have a standard Zstandard frame header. The common tar extraction filter,
link-materialization fallback, downloader integrity checks, and
transactional binary staging still apply. Engine versions and catalog
hashes are independent of archive support.

## Engine upgrade recovery

The CLI stages both engine trees in hidden sibling directories and verifies
the expected executables before installing either tree. The replacement is
a recoverable transaction, not a single filesystem-wide atomic rename:
`.code-stick-engine-transaction.json` records the selected targets and the
previous manifest, generated configuration, and launcher files. Old binary
trees remain in their `.old` directories until the updated manifest has
been saved and the transaction committed.

If a rename fails or the drive is disconnected, the next locked CLI
operation (including `code-stick start`) restores the previous binaries and
metadata, or finishes cleaning up an already committed upgrade. Unrelated
targets, model blobs, and session data are not part of an engine replacement.
An explicitly confirmed **reinstall** still intentionally replaces its
model store and caches; it now defers that removal until binaries have
successfully staged. Engine recovery is not a backup of a deliberately
deleted model store.

A per-installation `.code-stick-operation.lock` protects CLI writes and
`code-stick start` from concurrent operations. Dead same-host process locks
can be reclaimed automatically. For an interrupted installation moved to a
different host, verify no other operation is running before manually
removing that lock; a foreign-host lock cannot safely be classified as dead.
The standalone USB launchers do not participate in this lock, so close
them before installing or upgrading. Read-only status/diagnostic commands
remain available. On filesystems that cannot guarantee durable directory
renames, this is best-effort crash recovery, not a substitute for backups.

## Runtime behavior

Each launcher does the same four things in order:

1. **Spawn `ollama serve`** from `<USB>/engine/<target>/ollama[.exe]`
   with `OLLAMA_MODELS=<USB>/data` and `OLLAMA_HOST=127.0.0.1:11434`. The
   server binds only to loopback — no exposure to the network.
2. **Wait for Ollama** to respond on `/api/version` (45 s health-check
   window).
3. **Redirect opencode's config dir** at `<USB>/config` via the env vars
   above, then run opencode in the foreground.
4. **On exit, kill only the Ollama process the launcher spawned** — by
   PID, never `taskkill /IM ollama.exe`. A host-installed Ollama is
   untouched.

The launcher tracks its child by PID. If it crashes, a stale `ollama
serve` can survive on port 11434 — `code-stick doctor` detects this and
prints the PID to kill manually.

## Why a temp Ollama during install / add-model

`code-stick install`, `code-stick add-model`, and `code-stick
upgrade-engine` all need to interact with Ollama (pull blobs, bake
`num_ctx`, list models) but the launcher's Ollama process isn't running
yet. They each spin up a **temporary Ollama server** pointed at the
stick's `data/` directory, run the needed subcommands, and tear it down
when finished. Same loopback-only safety as the launcher.

The temp server is registered with the process manager so SIGINT /
unexpected exit tears it down via tree-kill + grace period — orphaned
`ollama serve` processes never outlive the installer.

## Process isolation guarantees

- **Network:** Ollama binds only to `127.0.0.1:11434`. No outbound
  connections after install (model pulls happen at install time, not at
  run time).
- **Host filesystem:** opencode and Ollama read/write only within
  `<USB>/`. They never touch `~/.ollama` or the host's opencode config.
- **Exit:** The launcher kills only the Ollama PID it spawned. A
  host-installed Ollama on a different port stays running.
- **Residue:** Nothing is written to the host after exit. Pull the stick
  and the host has no record code-stick ever ran.

See [SECURITY.md](SECURITY.md) for the full trust model and threat
boundaries.

<!-- Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-c8a1-9e3d | 0x4D756861 -->
