import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { coordOf, sideCode } from "./gomoku-engine.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_RAPFI_DIR = resolve(HERE, "..", "bin", "rapfi");

let configuredRapfiDir = DEFAULT_RAPFI_DIR;

export function configureRapfiDir(dir) {
  if (dir) configuredRapfiDir = resolve(String(dir));
}

function collectExes(dir, out = []) {
  if (!dir || !existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) collectExes(p, out);
    else if (ent.isFile() && (/\.exe$/i.test(ent.name) || /^pbrain-rapfi|^rapfi/i.test(ent.name))) {
      if (!/\.(zip|tar|gz|lz4|7z|md|txt|toml|cfg)$/i.test(ent.name)) out.push(p);
    }
  }
  return out;
}

function rankExe(filePath) {
  const n = filePath.toLowerCase();
  if (/avx512/.test(n)) return -1;
  let score = 40;
  if (/avxvnni|vnni/.test(n)) score = 110;
  else if (/avx2/.test(n)) score = 100;
  else if (/bmi2/.test(n)) score = 80;
  else if (/sse/.test(n)) score = 60;
  if (/no-?nnue/.test(n)) score -= 20;
  return score;
}

/** Find CPU-compatible Rapfi binary if installed (cross-platform via RAPFI_EXE or configured dir). */
export function findRapfiExe(baseDir = configuredRapfiDir) {
  const envExe = String(process.env.RAPFI_EXE ?? "").trim();
  if (envExe && existsSync(envExe)) return resolve(envExe);
  const exes = collectExes(baseDir)
    .map((p) => ({ p, s: rankExe(p) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s);
  return exes[0]?.p ?? null;
}

export function isRapfiAvailable(baseDir = configuredRapfiDir) {
  return Boolean(findRapfiExe(baseDir));
}

class RapfiWorker {
  constructor() {
    this.exe = null;
    this.child = null;
    this.rl = null;
    this.ready = false;
    this.waiter = null;
    this.queue = Promise.resolve();
  }

  #setIoRef(active) {
    const fn = active ? "ref" : "unref";
    try { this.child?.[fn]?.(); } catch {}
    try { this.child?.stdin?.[fn]?.(); } catch {}
    try { this.child?.stdout?.[fn]?.(); } catch {}
    try { this.child?.stderr?.[fn]?.(); } catch {}
  }

  #cleanupChild() {
    this.ready = false;
    try { this.rl?.close(); } catch {}
    this.rl = null;
    const ch = this.child;
    this.child = null;
    if (ch && !ch.killed) {
      try { ch.stdin?.end?.("END\n"); } catch {}
      try { ch.kill(); } catch {}
    }
    if (this.waiter) {
      const rej = this.waiter.reject;
      this.waiter = null;
      rej?.(new Error("rapfi worker closed"));
    }
  }

  async #ensureStarted() {
    const exe = findRapfiExe();
    if (!exe) throw new Error("rapfi exe not found");
    if (this.child && !this.child.killed && this.ready && this.exe === exe) {
      this.#setIoRef(true);
      return;
    }
    this.#cleanupChild();
    this.exe = exe;
    this.child = spawn(exe, [], { cwd: dirname(exe), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.#setIoRef(true);
    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on("line", (raw) => this.#onLine(raw));
    this.child.on("close", () => { this.#cleanupChild(); });
    this.child.on("error", () => { this.#cleanupChild(); });

    await new Promise((resolveStart, rejectStart) => {
      const timer = setTimeout(() => {
        if (this.waiter?.kind === "start") this.waiter = null;
        this.#cleanupChild();
        rejectStart(new Error("rapfi start timeout"));
      }, 4_500);
      timer.unref?.();
      this.waiter = {
        kind: "start",
        resolve: () => { clearTimeout(timer); this.ready = true; resolveStart(); },
        reject: (err) => { clearTimeout(timer); rejectStart(err); },
      };
      this.child.stdin.write("START 15\n");
    });
  }

  #onLine(raw) {
    const line = String(raw ?? "").trim();
    if (!line || !this.waiter) return;

    if (this.waiter.kind === "start") {
      if (/^OK\b/i.test(line)) {
        const res = this.waiter.resolve;
        this.waiter = null;
        res();
      } else if (/^ERROR\b/i.test(line)) {
        const rej = this.waiter.reject;
        this.waiter = null;
        rej(new Error(line));
      }
      return;
    }

    if (this.waiter.kind === "move") {
      if (/^(?:MESSAGE|DEBUG)\b/i.test(line)) {
        const dm = line.match(/depth\s+([0-9-]+)/i);
        const ev = line.match(/\b(?:ev|eval)\s+([+-]?\d+|[+-]?M[+-]?\d+|M[+-]?\d+)/i);
        if (dm) this.waiter.meta.depthText = dm[1];
        if (ev) this.waiter.meta.evalText = ev[1];
        return;
      }
      if (/^ERROR\b/i.test(line)) {
        const rej = this.waiter.reject;
        this.waiter = null;
        rej(new Error(line));
        return;
      }
      const cm = line.match(/^(\d+)\s*,\s*(\d+)$/);
      if (cm) {
        const x = Number(cm[1]), y = Number(cm[2]);
        const res = this.waiter.resolve;
        const meta = this.waiter.meta;
        this.waiter = null;
        res({ x, y, ...meta });
      }
    }
  }

  solve({ board, side, timeoutMs = 2_200, rule = 0 } = {}) {
    const runTask = async () => {
      const code = sideCode(side);
      if (!code || !board) return null;
      if (board.every((v) => v === 0)) {
        return { coord: "H8", depthText: "0", evalText: "+0", isWin: false, source: "rapfi-book" };
      }
      const opp = 3 - code;
      const turnMs = Math.max(400, Math.min(8_000, Number(timeoutMs) || 2_200));
      await this.#ensureStarted();

      const lines = [`INFO timeout_turn ${turnMs}`, "INFO timeout_match 180000", `INFO rule ${Number(rule) || 0}`, "BOARD"];
      for (let i = 0; i < board.length; i++) {
        const cell = board[i];
        if (cell === code) lines.push(`${i % 15},${Math.floor(i / 15)},1`);
        else if (cell === opp) lines.push(`${i % 15},${Math.floor(i / 15)},2`);
      }
      lines.push("DONE");

      const res = await new Promise((resolveMove, rejectMove) => {
        const timer = setTimeout(() => {
          if (this.waiter?.kind === "move") this.waiter = null;
          this.#cleanupChild();
          rejectMove(new Error("rapfi move timeout"));
        }, turnMs + 2_800);
        timer.unref?.();
        this.waiter = {
          kind: "move",
          meta: { depthText: "", evalText: "" },
          resolve: (val) => { clearTimeout(timer); resolveMove(val); },
          reject: (err) => { clearTimeout(timer); rejectMove(err); },
        };
        this.child.stdin.write(lines.join("\n") + "\n");
      }).finally(() => {
        this.#setIoRef(false);
      });

      const idx = res.y * 15 + res.x;
      const coord = coordOf(idx);
      if (!coord || board[idx]) return null;
      const isWin = /^(?:\+?M|WIN$)/i.test(String(res.evalText || "")) && !/^-M/i.test(String(res.evalText || ""));
      return { coord, depthText: res.depthText, evalText: res.evalText, isWin, source: "rapfi" };
    };

    const next = this.queue.then(runTask, runTask);
    this.queue = next.catch(() => {});
    return next;
  }

  shutdown() {
    this.#cleanupChild();
  }
}

const sharedWorker = new RapfiWorker();
process.on("exit", () => { try { sharedWorker.shutdown(); } catch {} });

export async function queryRapfiMove({ board, side, timeoutMs = 2_200, rule = 0 } = {}) {
  if (!isRapfiAvailable()) return null;
  try {
    return await sharedWorker.solve({ board, side, timeoutMs, rule });
  } catch {
    return null;
  }
}

export function shutdownRapfi() {
  sharedWorker.shutdown();
}
