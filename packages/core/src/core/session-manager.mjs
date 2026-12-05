import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const UUID_PREFIX_RE = /^(?:codex-group|gemini-group):([0-9a-f-]{36})$/i;
const OVERRIDE_DEFAULTS = { minutes: 120, turns: 40 };

/**
 * Persistent single-session store per conversation scope (private `p:<uin>` or group `g:<gid>`).
 * Preserves engine session IDs, temporary model overrides, mute state, and mode settings.
 */
export class SessionManager {
  constructor(dataDir, log) {
    this.file = join(dataDir, "sessions.json");
    this.log = log;
    this.data = this.#load();
  }

  #load() {
    if (!existsSync(this.file)) return { version: 1, conversations: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8"));
      if (parsed && typeof parsed === "object" && parsed.conversations) return parsed;
    } catch (err) {
      this.log?.warn?.("sessions.json parse failed", String(err?.message ?? err));
    }
    return { version: 1, conversations: {} };
  }

  #flush() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + "\n", "utf8");
    renameSync(tmp, this.file);
  }

  get(key) { return this.data.conversations[key]; }
  all() { return Object.entries(this.data.conversations); }

  normalizeEngineSessionId(raw) {
    if (typeof raw !== "string" || !raw.trim()) return undefined;
    const s = raw.trim();
    const m = UUID_PREFIX_RE.exec(s);
    return m ? m[1] : s;
  }

  getEngineSessionId(key) { return this.normalizeEngineSessionId(this.get(key)?.sessionId); }

  set(key, patch) {
    const prev = this.data.conversations[key] ?? {};
    const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
    this.data.conversations[key] = next;
    this.#flush();
    return next;
  }

  resetEngineSession(key) {
    const prev = this.data.conversations[key];
    if (!prev) return;
    const next = { ...prev };
    delete next.sessionId;
    next.updatedAt = new Date().toISOString();
    this.data.conversations[key] = next;
    this.#flush();
  }

  syncModes(key) {
    const entry = this.get(key) ?? {};
    const now = Date.now();
    const patch = {};
    if (entry.voiceUntil && now >= Number(entry.voiceUntil)) { patch.voice = null; patch.voiceUntil = null; }
    if (entry.talkPaceUntil && now >= Number(entry.talkPaceUntil)) { patch.talkPace = null; patch.talkPaceUntil = null; }
    return Object.keys(patch).length ? this.set(key, patch) : entry;
  }

  isMuted(key) {
    const until = Number(this.get(key)?.muteUntil ?? 0);
    return Boolean(until && Date.now() < until);
  }

  voiceMode(entry = {}, fallback = "off") { return entry.voice || fallback || "off"; }
  talkPace(key) { return this.syncModes(key).talkPace ?? "default"; }
  dialectFor(entry = {}) { return entry.dialect === "sh" ? "sh" : "zh"; }

  currentOverride(key) {
    const o = this.get(key)?.modelOverride;
    if (!o?.model) return null;
    if ((Number(o.until ?? 0) > 0 && Date.now() > Number(o.until)) || Number(o.turnsLeft ?? 0) <= 0) {
      this.set(key, { modelOverride: null });
      return null;
    }
    return o;
  }

  applyModelOverride(key, cmd) {
    const minutes = Number(cmd.minutes ?? OVERRIDE_DEFAULTS.minutes);
    const turnsLeft = Number(cmd.turns ?? OVERRIDE_DEFAULTS.turns);
    const prev = cmd.oneShot ? this.currentOverride(key) : null;
    const cleanPrev = prev ? { model: prev.model, effort: prev.effort ?? null, label: prev.label, until: prev.until, turnsLeft: prev.turnsLeft } : null;
    return this.set(key, {
      modelOverride: {
        model: cmd.model, effort: cmd.effort ?? null, label: cmd.label ?? cmd.model,
        until: Date.now() + minutes * 60_000, turnsLeft, ...(cmd.oneShot ? { oneShot: true, prevOverride: cleanPrev } : {}),
      },
    });
  }

  consumeOverrideTurn(key) {
    const o = this.currentOverride(key);
    if (!o) return;
    const left = Number(o.turnsLeft ?? 0) - 1;
    if (left <= 0 && o.oneShot) {
      const prev = o.prevOverride;
      const valid = prev?.model && Number(prev.until ?? 0) > Date.now() && Number(prev.turnsLeft ?? 0) > 0;
      this.set(key, { modelOverride: valid ? prev : null });
      return;
    }
    this.set(key, { modelOverride: left <= 0 ? null : { ...o, turnsLeft: left } });
  }

  appendMuteInbox(key, line, isToMe = false) {
    const entry = this.get(key) ?? {};
    const box = Array.isArray(entry.muteInbox) ? entry.muteInbox.slice() : [];
    const toMe = Array.isArray(entry.muteToMe) ? entry.muteToMe.slice() : [];
    box.push(line); while (box.length > 30) box.shift();
    if (isToMe) { toMe.push(line); while (toMe.length > 15) toMe.shift(); }
    this.set(key, { muteInbox: box, muteToMe: toMe });
  }

  snapshotMuteInbox(key) {
    const entry = this.get(key) ?? {};
    const box = Array.isArray(entry.muteInbox) ? entry.muteInbox : [];
    const toMe = Array.isArray(entry.muteToMe) ? entry.muteToMe : [];
    if (!box.length && !toMe.length) return { text: "", consumeMeta: null };
    const parts = [];
    if (toMe.length) parts.push("【禁言期间专门叫过你/@你的人】\n" + toMe.join("\n"));
    if (box.length) parts.push("【你被禁言安静期间全程看到的聊天（按时间顺序）】\n" + box.join("\n"));
    return { text: parts.join("\n\n"), consumeMeta: { muteKey: key, boxCount: box.length, toMeCount: toMe.length } };
  }

  consumeMuteInbox(key, meta) {
    if (!meta || meta.muteKey !== key) return;
    const cur = this.get(key) ?? {};
    const box = Array.isArray(cur.muteInbox) ? cur.muteInbox : [];
    const toMe = Array.isArray(cur.muteToMe) ? cur.muteToMe : [];
    if (!box.length && !toMe.length) return;
    this.set(key, { muteInbox: box.slice(Math.max(0, Number(meta.boxCount ?? 0))), muteToMe: toMe.slice(Math.max(0, Number(meta.toMeCount ?? 0))) });
  }
}
