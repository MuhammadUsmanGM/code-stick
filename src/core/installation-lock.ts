// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-c8a1-9e3d
// Build origin: Muhammad Usman | 0x4D756861
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { recoverBinaryTransaction } from "./binary-transaction.js";
import { log } from "../utils/logger.js";

const LOCK = ".code-stick-operation.lock";
type Owner = { pid: number; host: string; token: string };

function readOwner(file: string): Owner | null {
  try {
    const owner = JSON.parse(fs.readFileSync(file, "utf8")) as Owner;
    return Number.isSafeInteger(owner.pid) && owner.pid > 0 && typeof owner.host === "string" &&
      typeof owner.token === "string" ? owner : null;
  } catch { return null; }
}
function abandoned(owner: Owner | null): boolean {
  if (!owner || owner.host !== os.hostname()) return false;
  try { process.kill(owner.pid, 0); return false; }
  catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
}
function busy(file: string): Error {
  const owner = readOwner(file);
  return new Error(`Installation is locked by another code-stick operation${owner ? ` (PID ${owner.pid} on ${owner.host})` : ""}. Close it and retry. If the USB was disconnected, verify no operation is running before removing ${file} manually.`);
}

/** Exclusive lock across CLI writers and CLI start. Never age out a live
 * process: model downloads can legitimately take hours. Only reclaim a
 * demonstrably dead same-host PID; foreign/invalid locks fail safely. */
export function acquireInstallationLock(root: string): () => void {
  const file = path.join(root, LOCK);
  const owner: Owner = { pid: process.pid, host: os.hostname(), token: randomUUID() };
  const take = () => {
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(owner));
      try { fs.fsyncSync(fd); } catch (err) {
        if (!["EINVAL", "ENOTSUP", "ENOSYS"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
      }
    } catch (err) {
      try { fs.closeSync(fd); } finally { try { fs.unlinkSync(file); } catch { /* preserve original failure */ } }
      throw err;
    }
    fs.closeSync(fd);
  };
  try { take(); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    if (!abandoned(readOwner(file))) throw busy(file);
    // Serialize stale-lock reclamation; a concurrent contender may acquire the
    // primary lock after unlink, but the exclusive create can never overwrite it.
    const reclaim = `${file}.reclaim`;
    try { fs.mkdirSync(reclaim); }
    catch { throw busy(file); }
    try {
      if (!abandoned(readOwner(file))) throw busy(file);
      fs.unlinkSync(file);
      try { take(); }
      catch (retry) {
        if ((retry as NodeJS.ErrnoException).code === "EEXIST") throw busy(file);
        throw retry;
      }
    } finally { fs.rmdirSync(reclaim); }
  }
  let released = false;
  const clear = () => {
    if (released) return;
    released = true;
    process.removeListener("exit", onExit);
    if (readOwner(file)?.token === owner.token) fs.unlinkSync(file);
  };
  const onExit = () => { try { clear(); } catch { /* next run can reclaim */ } };
  process.once("exit", onExit);
  try { recoverBinaryTransaction(root); }
  catch (err) { try { clear(); } catch { /* preserve original error */ } throw err; }
  return () => {
    if (released) return;
    try { recoverBinaryTransaction(root, false); }
    finally {
      try { clear(); }
      catch (err) { log.warn(`Could not release installation lock: ${(err as Error).message}`); }
    }
  };
}
