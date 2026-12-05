/**
 * 多个机器人共享的转写缓存。
 *
 * 群里一条语音多个机器人会收到事件：谁先抢到锁谁做转写，其他机器人直接读结果，
 * 既省算力，也能互相听懂彼此发出的语音。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class AsrCache {
  constructor({ dir, ttlMs = 3600_000 }, log) {
    this.dir = dir;
    this.ttlMs = ttlMs;
    this.log = log;
    mkdirSync(dir, { recursive: true });
  }

  #key(seed) {
    return createHash("sha1").update(String(seed)).digest("hex").slice(0, 24);
  }

  #paths(seed) {
    const k = this.#key(seed);
    return { json: join(this.dir, k + ".json"), lock: join(this.dir, k + ".lock") };
  }

  get(seed) {
    const { json } = this.#paths(seed);
    try {
      if (!existsSync(json)) return null;
      const st = statSync(json);
      if (Date.now() - st.mtimeMs > this.ttlMs) return null;
      return JSON.parse(readFileSync(json, "utf8"));
    } catch {
      return null;
    }
  }

  set(seed, value) {
    try {
      writeFileSync(this.#paths(seed).json, JSON.stringify(value), "utf8");
    } catch (err) {
      this.log?.warn?.("asr cache write failed", String(err?.message ?? err).slice(0, 120));
    }
  }

  /** 抢锁：抢到返回 true，说明这一条由我做转写。 */
  acquire(seed, { staleMs = 30000 } = {}) {
    const { lock } = this.#paths(seed);
    try {
      mkdirSync(lock);
      return true;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > staleMs) {
          rmSync(lock, { recursive: true, force: true });
          mkdirSync(lock);
          return true;
        }
      } catch { /* 抢不到就算了 */ }
      return false;
    }
  }

  release(seed) {
    try { rmSync(this.#paths(seed).lock, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
