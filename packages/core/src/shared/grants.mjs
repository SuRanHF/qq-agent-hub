import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

export const PRESETS = {
  none: [],
  media: ["mcp__memory__*", "mcp__sing__*", "mcp__image__*", "mcp__memewiki__*"],
  full: ["*"],
};

export const PRESET_LABEL = { none: "无", media: "媒体与记忆工具", full: "全开" };

function normalizePreset(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "full" || v === "all" || v === "全开") return "full";
  if (v === "none" || v === "off" || v === "无") return "none";
  if (v in PRESETS) return v;
  return "media";
}

/** Temporary and config-level per-scope tool grants with audit trail. */
export class ToolGrants {
  constructor({ cfg, dataDir, log }) {
    this.cfg = cfg ?? {};
    this.dir = dataDir ?? null;
    this.log = log;
    this.file = dataDir ? join(dataDir, "tool-grants.json") : null;
    this.auditDir = dataDir ? join(dataDir, "audit") : null;
    this.cache = null;
    this.cacheMs = 0;
    this.calls = new Map();
  }

  #empty() { return { grants: {}, pending: null }; }

  #read() {
    if (!this.file) return this.#empty();
    try {
      if (!existsSync(this.file)) return this.#empty();
      const st = statSync(this.file);
      if (this.cache && st.mtimeMs === this.cacheMs) return this.cache;
      const j = JSON.parse(readFileSync(this.file, "utf8"));
      const out = { grants: (j && typeof j.grants === "object" && j.grants) || {}, pending: j?.pending ?? null };
      this.cache = out;
      this.cacheMs = st.mtimeMs;
      return out;
    } catch (err) {
      this.log?.warn?.("tool-grants read failed", String(err?.message ?? err).slice(0, 120));
      return this.#empty();
    }
  }

  #write(obj) {
    if (!this.file) return false;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(this.file, JSON.stringify(obj, null, 2) + "\n", "utf8");
      this.cache = obj;
      this.cacheMs = statSync(this.file).mtimeMs;
      return true;
    } catch (err) {
      this.log?.warn?.("tool-grants write failed", String(err?.message ?? err).slice(0, 120));
      return false;
    }
  }

  resolve(scope) {
    if (!scope) return null;
    const rt = this.#read();
    const temp = rt.grants?.[scope];
    if (temp?.preset) return { preset: normalizePreset(temp.preset), source: "口令", at: temp.at ?? null };
    const baked = this.cfg.toolGrants?.[scope];
    if (baked) return { preset: normalizePreset(baked), source: "配置", at: null };
    return null;
  }

  tools(scope) {
    const g = this.resolve(scope);
    if (!g) return null;
    return PRESETS[g.preset] ?? PRESETS.media;
  }

  set(scope, preset) {
    const rt = this.#read();
    rt.grants = rt.grants ?? {};
    rt.grants[scope] = { preset: normalizePreset(preset), at: new Date().toISOString() };
    delete rt.pending;
    return this.#write(rt);
  }

  remove(scope) {
    const rt = this.#read();
    if (!rt.grants?.[scope]) return false;
    delete rt.grants[scope];
    return this.#write(rt);
  }

  clear() {
    return this.#write(this.#empty());
  }

  list() {
    const rt = this.#read();
    const rows = [];
    for (const [scope, v] of Object.entries(this.cfg.toolGrants ?? {})) {
      rows.push({ scope, preset: normalizePreset(v), source: "配置" });
    }
    for (const [scope, v] of Object.entries(rt.grants ?? {})) {
      const hit = rows.findIndex((r) => r.scope === scope);
      const row = { scope, preset: normalizePreset(v?.preset), source: "口令", at: v?.at ?? null };
      if (hit >= 0) rows[hit] = row; else rows.push(row);
    }
    return rows;
  }

  setPending(scope, preset) {
    const rt = this.#read();
    rt.pending = { scope, preset: normalizePreset(preset), at: Date.now() };
    return this.#write(rt);
  }

  takePending() {
    const rt = this.#read();
    const p = rt.pending;
    if (!p) return null;
    delete rt.pending;
    this.#write(rt);
    if (Date.now() - Number(p.at ?? 0) > 120000) return null;
    return p;
  }

  peekPending() {
    const p = this.#read().pending;
    if (!p) return null;
    return Date.now() - Number(p.at ?? 0) > 120000 ? null : p;
  }

  overQuota(scope) {
    const limit = Number(this.cfg.toolGrantLimits?.perHour ?? 0);
    if (!limit) return false;
    const hour = Math.floor(Date.now() / 3600000);
    const rec = this.calls.get(scope);
    if (!rec || rec.hour !== hour) return false;
    return rec.count >= limit;
  }

  bump(scope) {
    const hour = Math.floor(Date.now() / 3600000);
    const rec = this.calls.get(scope);
    if (!rec || rec.hour !== hour) this.calls.set(scope, { hour, count: 1 });
    else rec.count += 1;
  }

  audit({ scope, preset, tools, notes }) {
    if (!this.auditDir) return;
    try {
      mkdirSync(this.auditDir, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      const line = JSON.stringify({
        at: new Date().toISOString(),
        scope, preset,
        tools: (tools ?? []).slice(0, 20),
        ...(notes ? { notes: String(notes).slice(0, 120) } : {}),
      });
      appendFileSync(join(this.auditDir, `tools-${day}.jsonl`), line + "\n", "utf8");
    } catch (err) {
      this.log?.warn?.("tool audit failed", String(err?.message ?? err).slice(0, 120));
    }
  }
}
