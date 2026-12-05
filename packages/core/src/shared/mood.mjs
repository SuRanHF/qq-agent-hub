import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MID = 50;
const DEFAULT_DECAY_H = 4;

/** Persistent mood state machine with exponential decay toward neutral (50). */
export class Mood {
  constructor({ dataDir, decayHours = DEFAULT_DECAY_H } = {}, log) {
    this.dir = dataDir ? join(dataDir, "mood") : null;
    if (this.dir) mkdirSync(this.dir, { recursive: true });
    this.mem = new Map();
    this.decayHours = Number(decayHours) || DEFAULT_DECAY_H;
    this.log = log;
  }

  #file(key) {
    if (!this.dir) return null;
    return join(this.dir, String(key ?? "unknown").replace(/[:\\/]/g, "_") + ".json");
  }

  read(key) {
    const f = this.#file(key);
    let rec = f ? { value: MID, at: Date.now(), reason: "" } : (this.mem.get(key) ?? { value: MID, at: Date.now(), reason: "" });
    try {
      if (f && existsSync(f)) {
        const j = JSON.parse(readFileSync(f, "utf8"));
        if (typeof j?.value === "number") rec = { ...rec, ...j };
      }
    } catch {}
    const hours = Math.max(0, (Date.now() - Number(rec.at ?? Date.now())) / 3600_000);
    if (hours > 0.05) {
      const factor = Math.pow(0.5, hours / this.decayHours);
      rec.value = MID + (rec.value - MID) * factor;
      rec.at = Date.now();
      this.#save(key, rec);
    }
    return rec;
  }

  #save(key, rec) {
    const clean = { value: Math.round(rec.value), at: rec.at, reason: rec.reason ?? "" };
    if (!this.dir) { this.mem.set(key, clean); return; }
    try {
      writeFileSync(this.#file(key), JSON.stringify(clean), "utf8");
    } catch (err) {
      this.log?.warn?.("mood save failed", String(err?.message ?? err).slice(0, 120));
    }
  }

  bump(key, delta, reason = "") {
    const rec = this.read(key);
    const d = Math.max(-10, Math.min(10, Number(delta) || 0));
    rec.value = Math.max(0, Math.min(100, rec.value + d));
    rec.at = Date.now();
    if (reason) rec.reason = String(reason).slice(0, 60);
    this.#save(key, rec);
    this.log?.info?.(`mood ${key} ${d >= 0 ? "+" : ""}${d} -> ${Math.round(rec.value)}${reason ? " (" + reason + ")" : ""}`);
    return Math.round(rec.value);
  }

  set(key, value, reason = "") {
    const rec = this.read(key);
    rec.value = Math.max(0, Math.min(100, Number(value) || MID));
    rec.at = Date.now();
    rec.reason = reason ? String(reason).slice(0, 60) : "";
    this.#save(key, rec);
    return Math.round(rec.value);
  }

  reset(key, reason = "手动重置") {
    return this.set(key, MID, reason);
  }

  label(v) {
    const n = Number(v) || MID;
    if (n <= 20) return "很难受";
    if (n <= 40) return "有点低落";
    if (n <= 60) return "平常";
    if (n <= 80) return "挺高兴";
    return "特别好";
  }

  describe(key, scene = "owner") {
    if (scene !== "owner") return "";
    const rec = this.read(key);
    const lab = this.label(rec.value);
    if (lab === "平常") return "";
    return rec.reason ? `你此刻的心情：${lab}（因为${rec.reason}）` : `你此刻的心情：${lab}`;
  }
}

export function takeMoodMark(text) {
  let delta = null;
  const out = String(text ?? "").replace(/\[心情\s*[:：]\s*([+-]?\d{1,2})\]/g, (_m, n) => {
    delta = Number(n);
    return "";
  });
  return { text: out.replace(/[ \t]{2,}/g, " ").trim(), delta };
}
