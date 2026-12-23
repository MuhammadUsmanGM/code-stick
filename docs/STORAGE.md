# Storage and download sizing

code-stick writes three big things onto the USB: **engine binaries** (Ollama +
opencode, per OS/arch), **model weights** (`data/`), and a small **config**
tree. This guide is about planning free space before you run
`code-stick install`.

For flag syntax, see [COMMANDS.md](COMMANDS.md#trimming-the-stick-with---targets).
For model sizes, see [MODELS.md](MODELS.md).

## What the default install downloads

With **no** `--targets` flag, the installer stages **all six** platform
trees so the same stick boots on Windows (x64 + ARM64), macOS (Apple Silicon +
Intel), and Linux (x64 + ARM64):

| Target | Planning budget (extracted Ollama + OpenCode) |
| ------ | --------------------------------------------- |
| Windows x64 | ~4.5 GB |
| Windows ARM64 | ~1.5 GB |
| macOS Apple Silicon | ~1 GB |
| macOS Intel | ~1 GB |
| Linux x64 | ~4.5 GB |
| Linux ARM64 | ~4.5 GB |
| **All six** | **~17 GB** (rounded up) |

These are conservative estimates, not measured extracted sizes. The official
Ollama v0.40.25 archives alone total about 6.05 GB of unique downloads; OpenCode
adds more. The large Windows/Linux bundles ship GPU runtime libraries, and
portable copies may expand library aliases into regular files. The optional
upstream ROCm/MLX/JetPack add-on archives are not included.

On top of binaries you need:

- **Model blob(s)** — see the Size column in [MODELS.md](MODELS.md) (~2.2 GB
  for Phi-3 Mini up to ~20 GB for 32B tiers).
- **~1 GB headroom** — manifest, launchers, opencode config, temp files during
  install, and filesystem overhead.

## USB size cheat sheet

Formatted capacity is always less than the label (an “8 GB” stick is usually
**~7.2–7.5 GB** usable). Plan on the **usable** number, not the marketing size.

| USB label | Default install (all 6 targets) | Recommended approach |
| --------- | --------------------------------- | -------------------- |
| **8 GB** | **Does not fit** for a usable stick | **`--targets host`** + smallest model (`phi3-mini`, ~2.2 GB). See below. |
| **16 GB** | Below the full-portable planning budget | Use `--targets host` and a model that fits. |
| **32 GB** | Comfortable default | Full portable + **Qwen2.5-Coder 7B** (recommended default). |
| **64 GB+** | Room for medium tiers or multiple models | Full portable + 14B/16B class models; see [MODELS.md](MODELS.md). |

## 8 GB sticks: use `--targets host`

An 8 GB USB **cannot** hold a useful code-stick if you install the default
**all-target** engine set:

```
~17 GB   binaries (6× Ollama + 6× opencode)
+ ~2 GB  smallest model (phi3-mini)
+ ~1 GB  headroom
≈ 20 GB  → over capacity before you finish
```

The install may start, but you will run out of space during download or model
pull, or you will have almost no free space left for updates and extra models.

**Try this instead** on 8 GB (subject to the installer space check):

```bash
code-stick install --targets host --model phi3-mini
```

`host` stages **only** the OS + CPU architecture you are installing from
(for example `windows-x64` on a typical Windows laptop). That cuts the binary
footprint to roughly **one** Ollama tree and **one** opencode tree (~1–5 GB
total, depending on platform) instead of six.

Trade-off: the stick **only boots on that OS/arch**. Plugging it into another
machine (Mac, Linux, 32-bit Windows, ARM64 Surface without the ARM64 tree,
etc.) will not work until you add targets:

```bash
code-stick add-targets all          # restore full portability later (needs free space)
code-stick add-targets darwin-arm64 # add one family at a time
```

You will get a confirmation prompt when `--targets` is not `all` (unless you
pass `--yes`).

## Examples by scenario

**Single Windows PC (16 GB recommended):**

```bash
code-stick install --target E:\ --targets host --model phi3-mini --yes
```

**Full portability on 32 GB (default product behavior):**

```bash
code-stick install --target E:\ --model qwen25-coder-7b
```

**Two OS families, not all six arches (saves space vs `all`):**

```bash
code-stick install --targets windows,mac --model phi3-mini
```

## Other space gotchas

**Installer model picker.** The UI now reserves a **target-aware** binary
budget when greying out models — roughly **~1–5 GB** for `--targets host`,
and **~17 GB** for all six targets. The picker prints the number for your
selection. Actual usage depends on archive and filesystem layout.

**Fast install mode** needs extra **temporary** space on the **install
machine** (the larger of ~2× model size plus scratch or the selected
binary budget plus archive headroom in the system temp directory). The free
space reported is for that directory's filesystem, which may be separate from
the main disk (for example, a RAM-backed `/tmp` on Linux). It does not change how much
ends up on the USB. **Direct** uses host temp for Ollama pull scratch and
deletes each engine archive from the stick right after extract; allow extra
USB room for up to two archives during staging. See
[COMMANDS.md](COMMANDS.md#fast-vs-direct-install).

**FAT32** is rejected for models above ~4 GB (single-file limit). Use **exFAT**
or **NTFS**. See [README.md](../README.md#requirements).

**Adding models later** — each `code-stick add-model` adds another full model
blob under `data/`. `code-stick remove-model` frees that space.

**Upgrading engines** — `code-stick upgrade-engine` re-downloads only the
targets already on the stick; it does not silently add missing OS trees.

## Quick reference

| Goal | Command |
| ---- | ------- |
| Minimum binary footprint | `code-stick install --targets host` |
| Default (fully portable) | `code-stick install` (no `--targets`) |
| Add portability later | `code-stick add-targets all` |
| Check what is on the stick | `code-stick status` / `code-stick doctor` |

<!-- Author: Muhammad Usman | GitHub MuhammadUsmanGM | 0x4D756861 | MUGM-b2e4-7f1a -->
