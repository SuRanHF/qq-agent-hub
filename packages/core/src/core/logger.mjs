import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_BYTES = 5 * 1024 * 1024;

function exists(p) {
  try { statSync(p); return true; } catch { return false; }
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}

/** Dual-output logger (console + rotating file + last 80 lines ring buffer). */
export function createLogger(logDir, name = "qq-hub.log", prefix = "") {
  if (logDir) mkdirSync(logDir, { recursive: true });
  const file = logDir ? join(logDir, name) : null;
  const recent = [];
  const write = (level, args) => {
    const rendered = args
      .map((a) => (typeof a === "string" ? a : a instanceof Error ? (a.stack ?? a.message) : safeJson(a)))
      .join(" ");
    const tag = prefix ? `[${prefix}] ` : "";
    const line = `${new Date().toISOString()} ${level} ${tag}${rendered}`;
    recent.push(line);
    if (recent.length > 80) recent.shift();
    (level === "ERROR" || level === "WARN" ? console.error : console.log)(line);
    if (!file) return;
    try {
      if (exists(file) && statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
      appendFileSync(file, line + "\n", "utf8");
    } catch {}
  };
  return {
    file,
    recent: () => [...recent],
    info: (...a) => write("INFO", a),
    warn: (...a) => write("WARN", a),
    error: (...a) => write("ERROR", a),
  };
}
