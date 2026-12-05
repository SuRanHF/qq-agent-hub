import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, renameSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const FLOOR_DEFAULTS = {
  maxMessages: 6,
  perBot: 2,
  waitMs: 20000,
  runWaitMs: 60000,
  roundTtlMs: 10 * 60_000,
  transcriptSize: 12,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const blocker = new Int32Array(new SharedArrayBuffer(4));
const blockFor = (ms) => Atomics.wait(blocker, 0, 0, ms);

function hash(str) {
  let h = 2166136261;
  for (const ch of String(str)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function speakingOrder(uins, seed) {
  const list = [...uins].map(String).sort();
  let s = hash(seed) || 1;
  for (let i = list.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = s % (i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Multi-bot group member recognition, addressing resolution, and recent transcript tracker. */
export class GroupFloor {
  constructor({ config = {}, log, familyFile, dir, transport } = {}) {
    const b = config.behavior ?? {};
    this.opts = { ...FLOOR_DEFAULTS, ...(b.discuss ?? {}) };
    this.enabled = b.discuss?.enabled !== false;
    this.log = log ?? { info() {}, warn() {}, error() {} };
    this.familyFile = familyFile ?? config.paths?.familyFile ?? "";
    this.dir = dir ?? b.discuss?.dir ?? join(tmpdir(), "qq-agent-hub-floor");
    this.transport = transport;
    this.extraSiblings = (config.policy?.siblingBots ?? []).map(String);
    this.family = { members: [] };
    this.familyMtime = -1;
    this.recent = new Map();
    this.senders = new Map();
    this.outsideRound = new Map();
    this.waiters = new Set();
  }

  members() {
    if (!this.familyFile) return this.family.members;
    try {
      const st = statSync(this.familyFile);
      if (st.mtimeMs !== this.familyMtime) {
        const parsed = JSON.parse(readFileSync(this.familyFile, "utf8"));
        this.family = { members: (parsed.members ?? []).map((m) => ({ ...m, uin: String(m.uin), aliases: m.aliases ?? [] })) };
        this.familyMtime = st.mtimeMs;
      }
    } catch {}
    return this.family.members;
  }

  member(uin) { return this.members().find((m) => m.uin === String(uin)) ?? null; }
  botUins() {
    const fromFamily = this.members().filter((m) => m.bot).map((m) => m.uin);
    return [...new Set([...fromFamily, ...this.extraSiblings])];
  }
  isBot(uin) { return this.botUins().includes(String(uin)); }

  label(uin, nick, selfId, opts = {}) {
    const m = this.member(uin);
    if (selfId && String(uin) === String(selfId)) return m ? `你（${m.name}）` : "你";
    if (m) return m.name;
    const raw = String(nick || String(uin));
    return opts.tagOutsider ? `群友·${raw.replace(/^群友[·:：\s]*/, "")}` : raw;
  }

  namesCalled(text) {
    const t = String(text ?? "").trim();
    if (!t) return [];
    const hit = [];
    for (const m of this.members()) {
      const names = [m.name, ...m.aliases].filter(Boolean).sort((a, b) => b.length - a.length);
      for (const n of names) {
        const e = escapeRe(n);
        const start = new RegExp(`^${e}(?:[\\s,，:：!！~～。.、]|你|呀|啊|呢|$)`);
        const youAfter = new RegExp(`${e}[，,\\s]?你`);
        const end = new RegExp(`(?:^|[\\s,，、。!！?？~～吧呢啊呀嘛])${e}[\\s?？!！。.~～]*$`);
        if (start.test(t) || youAfter.test(t) || end.test(t)) {
          hit.push(m.uin);
          break;
        }
      }
    }
    return hit;
  }

  leadingName(text) {
    const t = String(text ?? "").trim();
    let best = null;
    for (const m of this.members()) {
      for (const n of [m.name, ...m.aliases].filter(Boolean)) {
        if (t.startsWith(n) && (!best || n.length > best.len)) best = { uin: m.uin, len: n.length };
      }
    }
    if (!best) return null;
    const rest = t.slice(best.len).replace(/^[\s,，:：、~～!！。.]+/, "");
    return rest ? { uin: best.uin, rest } : null;
  }

  noteSender(gid, msgId, uin) {
    if (msgId === undefined || msgId === null) return;
    this.senders.set(`${gid}:${msgId}`, String(uin));
    if (this.senders.size > 2000) this.senders.delete(this.senders.keys().next().value);
  }

  async senderOf(gid, msgId) {
    const k = `${gid}:${msgId}`;
    if (this.senders.has(k)) return this.senders.get(k);
    if (!this.transport?.sendAction) return null;
    try {
      const res = await Promise.race([
        this.transport.sendAction("get_msg", { message_id: msgId }),
        sleep(3000).then(() => null),
      ]);
      const uin = res?.data?.sender?.user_id ?? res?.data?.user_id;
      if (uin) { this.noteSender(gid, msgId, uin); return String(uin); }
    } catch {}
    return null;
  }

  async addressing(gid, parsed, selfId, senderUin, extra = {}) {
    const me = String(selfId ?? "");
    const sUin = String(senderUin ?? "");
    const targets = new Set();
    const explicitAtTargets = new Set();
    let atAll = false;
    for (const qq of parsed.mentions ?? []) {
      const q = String(qq);
      if (q === "all") atAll = true;
      else if (q && q !== sUin) { explicitAtTargets.add(q); targets.add(q); }
    }
    let replyToUin = "";
    if (parsed.replyId !== undefined && parsed.replyId !== null) {
      let who = await this.senderOf(gid, parsed.replyId);
      if (!who && extra?.groupHistory) {
        const rec = extra.groupHistory.lookupMessage?.(gid, parsed.replyId);
        if (rec?.uin) who = String(rec.uin);
      }
      if (who && String(who) !== sUin) { replyToUin = String(who); targets.add(replyToUin); }
    }
    const explicitAtHasBot = [...explicitAtTargets].some((u) => this.isBot(u));
    if (explicitAtTargets.size === 0 || explicitAtHasBot) {
      for (const uin of this.namesCalled(parsed.text)) targets.add(uin);
    }
    targets.delete(sUin);
    const toMe = me !== "" && targets.has(me);
    const toOthers = [...targets].filter((u) => u !== me);
    const botTargets = [...targets].filter((u) => this.isBot(u));
    let humanOnly = targets.size > 0 && botTargets.length === 0;
    let externalNamedTarget = "";
    if (targets.size === 0 && !atAll) {
      const t = String(parsed.text ?? "").trim();
      const botNames = this.members().filter((m) => m.bot).flatMap((m) => [m.name, ...(m.aliases ?? [])]).filter(Boolean);
      const isMyBotName = (nm) => botNames.some((bn) => bn === nm || (nm.length >= 2 && (bn.includes(nm) || nm.includes(bn))));
      const atLead = t.match(/^@([^\s,，:：!！?？]{1,20})/u);
      if (atLead && !isMyBotName(atLead[1])) {
        externalNamedTarget = atLead[1];
        humanOnly = true;
      } else if (extra?.groupHistory?.recentNonBotMembers) {
        const peers = extra.groupHistory.recentNonBotMembers(gid, 30);
        for (const p of peers) {
          const nm = String(p?.name ?? "").trim();
          if (nm.length < 2 || String(p.uin) === sUin || isMyBotName(nm)) continue;
          const e = escapeRe(nm);
          if (new RegExp(`^${e}(?:[\\s,，:：!！~～]|你)`).test(t)) {
            externalNamedTarget = nm;
            humanOnly = true;
            break;
          }
        }
      }
    }
    return { toMe, toOthers, atAll, addressed: targets.size > 0 || Boolean(externalNamedTarget), botTargets, humanOnly, replyToUin, externalNamedTarget };
  }

  recentFile(gid) { return join(this.dir, `recent-${gid}.json`); }
  _normText(t) { return String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 160); }

  _readRecentDisk(gid) {
    const cutoff = Date.now() - 2 * 3600_000;
    for (let i = 0; i < 4; i++) {
      try {
        const arr = JSON.parse(readFileSync(this.recentFile(gid), "utf8"));
        if (!Array.isArray(arr)) return [];
        return arr.filter((e) => e && Number(e.at ?? 0) >= cutoff);
      } catch (err) {
        if (err?.code === "ENOENT" && i >= 1) return [];
        blockFor(5);
      }
    }
    return [];
  }

  _writeRecentDisk(gid, list) {
    try {
      mkdirSync(this.dir, { recursive: true });
      list = list.filter((entry) => this.isVisibleSender?.(gid, entry.uin) !== false);
      const f = this.recentFile(gid);
      const tmp = `${f}.${process.pid}.tmp`;
      const keep = this.opts.transcriptSize * 2;
      writeFileSync(tmp, JSON.stringify(list.slice(-keep)), "utf8");
      for (let i = 0; i < 20; i++) {
        try { renameSync(tmp, f); return; }
        catch (err) { if (!["EPERM", "EBUSY", "EACCES"].includes(err?.code)) break; blockFor(5); }
      }
      writeFileSync(f, JSON.stringify(list.slice(-keep)), "utf8");
      try { rmSync(tmp, { force: true }); } catch {}
    } catch {}
  }

  _mergeRecent(rawList) {
    const cutoff = Date.now() - 2 * 3600_000;
    const out = [];
    const mergeMeta = (target, item) => {
      target.at = Math.min(Number(target.at ?? item.at), item.at);
      if (String(item.text ?? "").length > String(target.text ?? "").length) target.text = item.text;
      if (!target.nick && item.nick) target.nick = item.nick;
      if (item.to.length) target.to = [...new Set([...(target.to ?? []), ...item.to])];
    };
    for (const raw of rawList) {
      if (!raw) continue;
      const at = Number(raw.at ?? Date.now());
      if (at < cutoff) continue;
      const item = { ...raw, uin: String(raw.uin ?? ""), to: Array.isArray(raw.to) ? raw.to.map(String) : [], at };
      const nText = this._normText(item.text);
      if (item.id !== undefined && item.id !== null) {
        const byId = out.find((e) => e.id !== undefined && e.id !== null && String(e.id) === String(item.id));
        if (byId) { mergeMeta(byId, item); continue; }
        const upgrade = out.find((e) => {
          if (e.id !== undefined && e.id !== null) return false;
          if (String(e.uin) !== item.uin || Math.abs(Number(e.at ?? 0) - item.at) >= 20_000) return false;
          const en = this._normText(e.text);
          return Boolean(en && nText && (en === nText || en.includes(nText) || nText.includes(en)));
        });
        if (upgrade) { upgrade.id = item.id; mergeMeta(upgrade, item); continue; }
      } else {
        const dup = out.find((e) => {
          if (String(e.uin) !== item.uin || Math.abs(Number(e.at ?? 0) - item.at) >= 20_000) return false;
          const en = this._normText(e.text);
          return (en === nText) || Boolean(en && nText && (en.includes(nText) || nText.includes(en)));
        });
        if (dup) { mergeMeta(dup, item); continue; }
      }
      out.push(item);
    }
    out.sort((a, b) => {
      const dt = (a.at ?? 0) - (b.at ?? 0);
      if (Math.abs(dt) > 50) return dt;
      const na = Number(a.id), nb = Number(b.id);
      if (a.id != null && b.id != null && Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
      return dt;
    });
    const keep = this.opts.transcriptSize * 2;
    return out.length > keep ? out.slice(-keep) : out;
  }

  _syncRecent(gid) {
    const g = String(gid);
    const mem = this.recent.get(g) ?? [];
    const disk = this.enabled ? this._readRecentDisk(g) : [];
    const merged = this._mergeRecent([...disk, ...mem].filter((entry) => this.isVisibleSender?.(g, entry.uin) !== false));
    this.recent.set(g, merged);
    return merged;
  }

  forgetSender(sender, scope = "global") {
    const uin = String(sender);
    for (const [gid, entries] of this.recent) {
      if (scope === "global" || String(scope) === gid) {
        this.recent.set(gid, entries.filter((entry) => String(entry.uin) !== uin));
      }
    }
  }

  remember(gid, entry) {
    if (!gid || !entry || this.isVisibleSender?.(gid, entry.uin) === false) return;
    if (/^\s*\/[a-zA-Z\u4e00-\u9fa5]/.test(String(entry.text ?? ""))) return;
    const g = String(gid);
    const cur = this._syncRecent(g);
    const next = { ...entry, at: entry.at ?? Date.now() };
    const merged = this._mergeRecent([...cur, next]);
    this.recent.set(g, merged);
    if (this.enabled) this._writeRecentDisk(g, merged);
    if (next.id !== undefined && next.id !== null && next.uin) this.noteSender(g, next.id, next.uin);
  }

  countSince(gid, msgId, selfId) {
    const list = this._syncRecent(gid);
    const i = list.findIndex((e) => e.id !== undefined && String(e.id) === String(msgId));
    if (i < 0) return 0;
    return list.slice(i + 1).filter((e) => String(e.uin) !== String(selfId ?? "")).length;
  }

  formatLine(e, selfId) {
    const who = this.label(e.uin, e.nick, selfId, { tagOutsider: true });
    const to = (e.to ?? []).length ? `（对${e.to.map((u) => this.label(u, "", selfId).replace(/^你（.*）$/, "你")).join("、")}说）` : "";
    return `${who}${to}：${String(e.text ?? "").replace(/\s+/g, " ").slice(0, 200)}`;
  }

  transcript(gid, selfId, excludeId) {
    const hasEx = excludeId !== undefined && excludeId !== null;
    const list = this._syncRecent(gid).filter((e) => !hasEx || e.id === undefined || e.id === null || String(e.id) !== String(excludeId));
    const rows = list.slice(-this.opts.transcriptSize).filter((e) => Date.now() - e.at < 2 * 3600_000);
    if (!rows.length) return "";
    const lines = rows.map((e) => this.formatLine(e, selfId));
    return "【群里最近（按时间，最后一条最新；「你」是你自己说过的话；标「群友·…」的是外人）】\n" + lines.join("\n");
  }

  file(gid) { return join(this.dir, `${gid}.json`); }

  async withLock(gid, fn) {
    mkdirSync(this.dir, { recursive: true });
    const lock = join(this.dir, `${gid}.lock`);
    const until = Date.now() + 3000;
    for (;;) {
      try { mkdirSync(lock); break; }
      catch {
        try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { recursive: true, force: true }); } catch {}
        if (Date.now() > until) break;
        await sleep(20 + Math.random() * 30);
      }
    }
    try { return fn(); }
    finally { try { rmSync(lock, { recursive: true, force: true }); } catch {} }
  }

  read(gid) {
    for (let i = 0; i < 5; i++) {
      try {
        const s = JSON.parse(readFileSync(this.file(gid), "utf8"));
        if (Date.now() - (s.at ?? 0) > this.opts.roundTtlMs) return null;
        return s;
      } catch (err) {
        if (err?.code === "ENOENT" && i >= 1) return null;
        blockFor(15);
      }
    }
    return null;
  }

  write(gid, state) {
    const f = this.file(gid);
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), "utf8");
    for (let i = 0; i < 40; i++) {
      try { renameSync(tmp, f); return; }
      catch (err) { if (!["EPERM", "EBUSY", "EACCES"].includes(err?.code)) throw err; blockFor(10); }
    }
    writeFileSync(f, JSON.stringify(state), "utf8");
    try { rmSync(tmp, { force: true }); } catch {}
  }

  async openRound(gid, msgId, priorityUins = []) {
    return this.withLock(gid, () => {
      const cur = this.read(gid);
      if (cur && String(cur.id) === String(msgId)) return cur;
      const prio = [...new Set((priorityUins ?? []).map(String).filter((u) => this.botUins().includes(u)))];
      if (!prio.length) {
        if (cur && (cur.merged ?? []).includes(String(msgId))) return cur;
        if (cur && !cur.closed && (cur.order ?? []).length && !this.firstPassDone(cur)) {
          cur.merged = [...(cur.merged ?? []), String(msgId)].slice(-20);
          this.write(gid, cur);
          return cur;
        }
      }
      const rest = speakingOrder(this.botUins().filter((u) => !prio.includes(u)), `${gid}:${msgId}`);
      const state = {
        id: String(msgId), at: Date.now(), order: [...prio, ...rest],
        turns: {}, spoke: {}, total: 0, lastSpeaker: null, closed: false,
        ...(prio.length ? { priority: prio } : {}),
      };
      this.write(gid, state);
      return state;
    });
  }

  async forceCloseRound(gid) {
    return this.withLock(gid, () => {
      const cur = this.read(gid);
      if (!cur) return;
      cur.closed = true;
      cur.chainClosed = true;
      this.write(gid, cur);
    });
  }

  isGroupAckLeader(gid, selfId) {
    const bots = this.botUins();
    const me = String(selfId ?? "");
    if (!me || bots.length <= 1) return true;
    return bots[0] === me;
  }

  firstPassDone(state) {
    if (!state) return true;
    const order = state.order ?? [];
    if (order.every((u) => state.firstDone?.[u])) return true;
    const limit = this.opts.waitMs * order.length + this.opts.runWaitMs;
    return Date.now() - (state.at ?? 0) > limit;
  }

  cmdOutFile(gid) { return join(this.dir, `cmd-out-${gid}.json`); }

  _cmdDigest(text) {
    const clean = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    return clean ? createHash("sha1").update(clean).digest("hex").slice(0, 16) : "";
  }

  _readCmdOut(gid) {
    try {
      const arr = JSON.parse(readFileSync(this.cmdOutFile(gid), "utf8"));
      if (!Array.isArray(arr)) return [];
      const cutoff = Date.now() - 30_000;
      return arr.filter((e) => Number(e?.t ?? 0) >= cutoff);
    } catch { return []; }
  }

  _writeCmdOut(gid, list) {
    try {
      mkdirSync(this.dir, { recursive: true });
      const f = this.cmdOutFile(gid);
      const tmp = `${f}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(list.slice(-30)), "utf8");
      for (let i = 0; i < 20; i++) {
        try { renameSync(tmp, f); return; }
        catch (err) { if (!["EPERM", "EBUSY", "EACCES"].includes(err?.code)) break; blockFor(5); }
      }
      writeFileSync(f, JSON.stringify(list.slice(-30)), "utf8");
      try { rmSync(tmp, { force: true }); } catch {}
    } catch {}
  }

  markCommandOut(gid, text) {
    if (!this.enabled || !gid) return;
    const h = this._cmdDigest(text);
    const list = this._readCmdOut(String(gid));
    list.push({ t: Date.now(), h, id: "" });
    this._writeCmdOut(String(gid), list);
  }

  noteCommandReply(gid, msgId) {
    if (!this.enabled || !gid || msgId === undefined || msgId === null) return;
    const list = this._readCmdOut(String(gid));
    list.push({ t: Date.now(), h: "", id: String(msgId) });
    this._writeCmdOut(String(gid), list);
  }

  isCommandOutput(gid, msgId, text) {
    const raw = String(text ?? "").trim();
    if (!this.enabled || !gid) return false;
    if (/^(?:📖\s*可用指令|🗣️\s*口语快捷语大全|群规则现状：)/.test(raw)) return true;
    const list = this._readCmdOut(String(gid));
    if (!list.length) return false;
    const sid = msgId !== undefined && msgId !== null ? String(msgId) : "";
    const h = this._cmdDigest(raw);
    return list.some((e) => (sid && e.id && e.id === sid) || (h && e.h && e.h === h));
  }
}
