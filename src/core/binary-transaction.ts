// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-c8a1-9e3d
// Build origin: Muhammad Usman | 0x4D756861
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ALL_TARGETS, type Target } from "../catalog/targets.js";
import { ollamaBinaryRel } from "../catalog/ollama.js";
import { opencodeBinaryRel } from "../catalog/opencode.js";
import { log } from "../utils/logger.js";

const JOURNAL = ".code-stick-engine-transaction.json";
const KINDS = ["engine", "opencode"] as const;
const METADATA = [
  "code-stick.json", "config/opencode/opencode.json",
  "start-windows.bat", "start-mac.command", "start-linux.sh",
] as const;
type Kind = typeof KINDS[number];
type Entry = { kind: Kind; target: Target | null; hadLive: boolean };
type Snapshot = { data: string; mode: number } | null;
interface Journal {
  version: 1;
  phase: "prepared" | "committed";
  entries: Entry[];
  metadata: Snapshot[];
}

function exists(file: string): boolean {
  try { fs.lstatSync(file); return true; }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

function paths(root: string, kind: Kind, target: Target | null) {
  return target === null
    ? { live: path.join(root, kind), staging: path.join(root, `.${kind}.new`), backup: path.join(root, `.${kind}.old`) }
    : { live: path.join(root, kind, target), staging: path.join(root, `.${kind}.new`, target), backup: path.join(root, kind, `.${target}.old`) };
}

// Best-effort directory flush for POSIX filesystems. FAT/Windows may not
// support directory fsync; a physically disconnected drive cannot be flushed.
function syncDir(dir: string): void {
  try {
    const fd = fs.openSync(dir, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* unsupported directory flush */ }
}

function writeAtomic(file: string, data: string | Buffer, mode = 0o600): void {
  const temp = `${file}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = fs.openSync(temp, "wx", mode);
    try {
      fs.writeFileSync(fd, data);
      try { fs.fsyncSync(fd); } catch (err) {
        if (!["EINVAL", "ENOTSUP", "ENOSYS"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
      }
    }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    syncDir(path.dirname(file));
  } finally {
    if (exists(temp)) fs.rmSync(temp, { force: true });
  }
}

function writeJournal(root: string, journal: Journal): void {
  writeAtomic(path.join(root, JOURNAL), JSON.stringify(journal));
}

function readJournal(root: string): Journal | null {
  const file = path.join(root, JOURNAL);
  if (!exists(file)) return null;
  const j = JSON.parse(fs.readFileSync(file, "utf8")) as Journal;
  if (j.version !== 1 || !["prepared", "committed"].includes(j.phase) ||
      !Array.isArray(j.entries) || !j.entries.length || !Array.isArray(j.metadata) ||
      j.metadata.length !== METADATA.length ||
      j.entries.some((e) => !e || !KINDS.includes(e.kind) ||
        (e.target !== null && !ALL_TARGETS.includes(e.target)) || typeof e.hadLive !== "boolean") ||
      j.metadata.some((m) => m !== null && (!m || typeof m.data !== "string" || (!Number.isInteger(m.mode) || m.mode < 0 || m.mode > 0o777)))) {
    throw new Error("Invalid engine recovery journal. Leave the journal and backups intact and inspect this installation before retrying.");
  }
  const keys = new Set(j.entries.map(e => `${e.kind}:${e.target}`));
  if (keys.size !== j.entries.length ||
      KINDS.some(kind => j.entries.some(e => e.kind === kind && e.target === null) &&
        j.entries.some(e => e.kind === kind && e.target !== null))) {
    throw new Error("Invalid engine recovery journal entries. Backups have been left intact.");
  }
  return j;
}

function remove(file: string): void {
  fs.rmSync(file, { recursive: true, force: true });
  syncDir(path.dirname(file));
}

function move(from: string, to: string): void {
  fs.renameSync(from, to);
  syncDir(path.dirname(from));
  if (path.dirname(from) !== path.dirname(to)) syncDir(path.dirname(to));
}

/** Recover legacy (.old) backups that predate the transaction journal. */
export function recoverLegacyBackups(root: string): void {
  for (const kind of KINDS) {
    for (const target of [null, ...ALL_TARGETS]) {
      const { live, backup } = paths(root, kind, target);
      if (exists(backup) && !exists(live)) {
        move(backup, live);
        log.warn(`Restored interrupted engine upgrade backup: ${live}`);
      }
    }
  }
}

/** Validate the staged executable for every selected target, including host copies. */
export function validateStagedBinaries(root: string, targets: readonly Target[]): void {
  for (const target of targets) {
    for (const [kind, binary] of [["engine", ollamaBinaryRel(target)], ["opencode", opencodeBinaryRel(target)]] as const) {
      const file = path.join(root, `.${kind}.new`, target, binary);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size === 0) throw new Error(`Staged binary missing or empty: ${file}. Existing binaries have not been replaced.`);
    }
  }
}

/**
 * Swap both engine trees as one recoverable operation. The journal is written
 * before the first rename and retained until command metadata is committed.
 * All paths are derived from known kinds and target IDs, never from journal
 * paths. A crash after any rename can be rolled back on the next CLI run.
 */
export function beginBinaryTransaction(root: string, targets: readonly Target[]): void {
  if (readJournal(root)) throw new Error("An engine recovery journal already exists. Recover before staging.");
  if (!targets.length || new Set(targets).size !== targets.length || targets.some(t => !ALL_TARGETS.includes(t))) {
    throw new Error("Invalid binary transaction targets.");
  }
  validateStagedBinaries(root, targets);
  recoverLegacyBackups(root);
  const full = targets.length === ALL_TARGETS.length;
  const entries: Entry[] = [];
  for (const kind of KINDS) {
    for (const target of full ? [null] : targets) {
      const { live, backup } = paths(root, kind, target);
      fs.mkdirSync(path.dirname(live), { recursive: true });
      // A legacy backup is now safe to clear only if its live tree exists.
      if (exists(backup)) {
        if (!exists(live)) throw new Error(`Unrecovered backup: ${backup}`);
        remove(backup);
      }
      entries.push({ kind, target, hadLive: exists(live) });
    }
  }
  const metadata = METADATA.map(rel => {
    const file = path.join(root, rel);
    return exists(file) ? { data: fs.readFileSync(file).toString("base64"), mode: fs.statSync(file).mode & 0o777 } : null;
  });
  writeJournal(root, { version: 1, phase: "prepared", entries, metadata });
  try {
    for (const e of entries) {
      const { live, staging, backup } = paths(root, e.kind, e.target);
      if (e.hadLive) move(live, backup);
      move(staging, live);
    }
  } catch (err) {
    // If rollback cannot finish (USB unplugged), leave the journal for retry.
    try { recoverBinaryTransaction(root); }
    catch (recovery) { log.warn(`Engine recovery pending: ${(recovery as Error).message}`); }
    throw err;
  }
}

export function commitBinaryTransaction(root: string): void {
  const journal = readJournal(root);
  if (!journal || journal.phase !== "prepared") throw new Error("No prepared engine transaction to commit.");
  writeJournal(root, { ...journal, phase: "committed" });
  // The durable committed phase is the decision point. A cleanup failure
  // must not turn a successful install back into the previous version.
  try { recoverBinaryTransaction(root); }
  catch (err) { log.warn(`Engine upgrade committed; backup cleanup pending: ${(err as Error).message}`); }
}

/** Idempotent: repeated recovery after another interruption is safe. */
export function recoverBinaryTransaction(root: string, includeLegacy = true): void {
  const journal = readJournal(root);
  if (!journal) { if (includeLegacy) recoverLegacyBackups(root); return; }
  if (journal.phase === "prepared") {
    log.warn("Recovering an interrupted engine operation; restoring previous binaries and metadata.");
    for (const e of [...journal.entries].reverse()) {
      const { live, backup } = paths(root, e.kind, e.target);
      if (e.hadLive) {
        if (exists(backup)) {
          if (exists(live)) remove(live);
          move(backup, live);
        } else if (!exists(live)) {
          throw new Error(`Cannot recover missing binary tree: ${live}. Backup absent; recovery journal retained.`);
        }
      } else if (exists(live)) {
        // This target did not exist before the operation.
        remove(live);
      }
    }
    for (const [i, rel] of METADATA.entries()) {
      const file = path.join(root, rel);
      const snapshot = journal.metadata[i]!;
      if (snapshot === null) {
        if (exists(file)) fs.unlinkSync(file);
      } else {
        writeAtomic(file, Buffer.from(snapshot.data, "base64"), snapshot.mode);
        try { fs.chmodSync(file, snapshot.mode); } catch { /* FAT/exFAT */ }
      }
    }
  } else {
    for (const e of journal.entries) {
      const { live, backup } = paths(root, e.kind, e.target);
      if (!exists(live)) throw new Error(`Committed binary tree missing: ${live}. Retaining recovery backup.`);
      if (exists(backup)) remove(backup);
    }
  }
  for (const kind of KINDS) {
    const staging = path.join(root, `.${kind}.new`);
    if (exists(staging)) remove(staging);
  }
  fs.unlinkSync(path.join(root, JOURNAL));
  syncDir(root);
}
