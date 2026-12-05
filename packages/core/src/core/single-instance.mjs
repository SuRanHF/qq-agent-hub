import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/** Claim a PID file lock to prevent duplicate hub/bot instances in the same data directory. */
export function claimInstance(lockDir, log, filename = "hub.pid") {
  mkdirSync(lockDir, { recursive: true });
  const file = join(lockDir, filename);
  if (existsSync(file)) {
    const prev = Number(readFileSync(file, "utf8").trim());
    if (alive(prev)) {
      throw new Error(`instance already running with pid ${prev} (${file})`);
    }
    log?.info?.("clearing stale pidfile", prev, filename);
  }
  writeFileSync(file, String(process.pid), "utf8");
  const release = () => {
    try {
      if (Number(readFileSync(file, "utf8").trim()) === process.pid) rmSync(file, { force: true });
    } catch {}
  };
  process.on("exit", release);
  return release;
}
