import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const OFFICIAL_BOT_RE = /^(?:2854|3889)\d{5,8}$/;
const NICK_HINT_RE = /(?:\bbot\b|机器人|智能体|ai助手)/i;
const INTRO_AI_RE = /(?:我的|我搭的|他家的|别人的|挂的)\s*(?:AI|ai|机器人|bot|智能体)|你们(?:俩|两个)\s*(?:AI|ai|机器人)/;
const FW_LEAK_RE = /\[AstrBot\]|\b(?:AstrBot|NoneBot|Koishi|LangBot)\b|429 Too Many Requests|context_length_exceeded|API Error|模型调用失败|已重置(?:当前)?会话/i;
const AI_CLICHE_RE = /作为一(?:名|个)?\s*(?:AI|人工智能|语言模型)|我的知识(?:库|截止)|抱歉，我无法(?:提供|回答)/;
const RP_ACT_RE = /^\s*[（(*][^)）*\n]{2,14}[)）*]/;
const FRIEND_INTRO_SCORE = 65;

const protectList = (v) => (typeof v === "function" ? v() : v) ?? [];
const cleanForLen = (s) => String(s ?? "").replace(/https?:\/\/\S+/gi, "").replace(/\[(?:卡片|分享链接[^\]]*)\]/g, "").replace(/\s+/g, "").trim();

function countMdHits(text) {
  let n = 0;
  if (/\*\*[^*\n]{2,40}\*\*/.test(text)) n += 1;
  if (/^#{1,4}\s+\S/m.test(text)) n += 1;
  if (/```/.test(text)) n += 1;
  if (/(?:^|\n)\s*1\.\s+\S[\s\S]{4,}\n\s*2\.\s+\S[\s\S]{4,}\n\s*3\.\s+\S/.test(text)) n += 1;
  return n;
}

/** 外部 AI 四层识别雷达：号段协议 + 超人打字/等距冒泡 + Markdown/框架泄露 + 群友/Bot标记 + 2 轮乒乓熔断。 */
export class AiRadar {
  constructor({ dbFile = ":memory:", ownerUin = "", botUins = [], isFriendlyGroup = null, now = Date.now, log } = {}) {
    this.ownerUin = String(ownerUin ?? "");
    this.botUins = botUins;
    this.isFriendlyGroup = isFriendlyGroup;
    this.now = now;
    this.log = log;
    this.lastBotAt = new Map();
    this.lastAtTarget = new Map();
    this.userTimes = new Map();
    this.streaks = new Map();
    if (dbFile !== ":memory:") mkdirSync(dirname(dbFile), { recursive: true });
    this.db = new DatabaseSync(dbFile);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_profiles (
        uin TEXT PRIMARY KEY,
        nick TEXT NOT NULL DEFAULT '',
        group_id TEXT NOT NULL DEFAULT '',
        score INTEGER NOT NULL DEFAULT 0,
        manual_state TEXT NOT NULL DEFAULT 'auto',
        reasons TEXT NOT NULL DEFAULT '[]',
        fast_cps_hits INTEGER NOT NULL DEFAULT 0,
        burst_even_hits INTEGER NOT NULL DEFAULT 0,
        md_hits INTEGER NOT NULL DEFAULT 0,
        rp_hits INTEGER NOT NULL DEFAULT 0,
        at_reflex_hits INTEGER NOT NULL DEFAULT 0,
        intro_hits INTEGER NOT NULL DEFAULT 0,
        sister_hits INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
    `);
    for (const col of ["intro_hits INTEGER NOT NULL DEFAULT 0", "sister_hits INTEGER NOT NULL DEFAULT 0"]) {
      try { this.db.exec(`ALTER TABLE ai_profiles ADD COLUMN ${col}`); } catch {}
    }
  }

  isProtected(uin) {
    const u = String(uin ?? "");
    return !u || u === this.ownerUin || protectList(this.botUins).map(String).includes(u);
  }

  noteBotSpoke(gid) {
    if (gid) this.lastBotAt.set(String(gid), this.now());
  }

  noteBotRepliedToAi(gid, uin) {
    if (!gid || !uin) return;
    const k = `${gid}:${uin}`;
    this.streaks.set(k, (this.streaks.get(k) ?? 0) + 1);
  }

  #resetGroupStreaks(gid) {
    const prefix = `${gid}:`;
    for (const k of this.streaks.keys()) if (k.startsWith(prefix)) this.streaks.delete(k);
  }

  resetGroupStreaks(gid) { this.#resetGroupStreaks(gid); }

  #readRow(uin) {
    return this.db.prepare("SELECT * FROM ai_profiles WHERE uin = ?").get(String(uin)) ?? {
      uin: String(uin), nick: "", group_id: "", score: 0, manual_state: "auto", reasons: "[]",
      fast_cps_hits: 0, burst_even_hits: 0, md_hits: 0, rp_hits: 0, at_reflex_hits: 0, intro_hits: 0, sister_hits: 0, updated_at: this.now(),
    };
  }

  #saveRow(r) {
    this.db.prepare(`
      INSERT INTO ai_profiles(uin, nick, group_id, score, manual_state, reasons, fast_cps_hits, burst_even_hits, md_hits, rp_hits, at_reflex_hits, intro_hits, sister_hits, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(uin) DO UPDATE SET
        nick=excluded.nick, group_id=excluded.group_id, score=excluded.score, manual_state=excluded.manual_state,
        reasons=excluded.reasons, fast_cps_hits=excluded.fast_cps_hits, burst_even_hits=excluded.burst_even_hits,
        md_hits=excluded.md_hits, rp_hits=excluded.rp_hits, at_reflex_hits=excluded.at_reflex_hits,
        intro_hits=excluded.intro_hits, sister_hits=excluded.sister_hits, updated_at=excluded.updated_at
    `).run(r.uin, r.nick, r.group_id, r.score, r.manual_state, r.reasons, r.fast_cps_hits, r.burst_even_hits, r.md_hits, r.rp_hits, r.at_reflex_hits, r.intro_hits ?? 0, r.sister_hits ?? 0, r.updated_at);
  }

  #parseReasons(raw) { try { const a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } }

  observeIncoming({ evt, parsed, kind, receivedAt } = {}) {
    const neutral = { uin: String(evt?.user_id ?? ""), nick: "", score: 0, manualState: "auto", reasons: [], isSuspect: false, isConfirmedAi: false, isFriendlyAi: false, isFriendBot: false, loopTripped: false };
    if (kind !== "group") return neutral;
    const gid = String(evt?.group_id ?? ""), uin = String(evt?.user_id ?? ""), at = receivedAt ?? this.now();
    if (!gid || !uin) return neutral;
    if (this.isProtected(uin)) {
      if (protectList(this.botUins).map(String).includes(uin)) this.noteBotSpoke(gid);
      else this.#resetGroupStreaks(gid);
      return neutral;
    }

    const text = String(parsed?.text ?? ""), nick = String(evt?.sender?.card || evt?.sender?.nickname || "").trim().slice(0, 32);
    const mentions = Array.isArray(parsed?.mentions) ? parsed.mentions.map(String) : [];
    for (const m of mentions) if (!this.isProtected(m)) this.lastAtTarget.set(`${gid}:${m}`, at);
    if (mentions.length && INTRO_AI_RE.test(text)) {
      for (const m of mentions) {
        if (this.isProtected(m)) continue;
        const mr = this.#readRow(m);
        if (mr.manual_state === "human") continue;
        const rs = [...new Set([...this.#parseReasons(mr.reasons), "群友明牌介绍AI"])].slice(0, 6);
        this.#saveRow({ ...mr, group_id: gid, intro_hits: (mr.intro_hits ?? 0) + 1, score: Math.max(mr.score, FRIEND_INTRO_SCORE), reasons: JSON.stringify(rs), updated_at: at });
      }
    }

    const row = this.#readRow(uin);
    if (row.manual_state === "human") {
      this.#resetGroupStreaks(gid);
      return { ...neutral, nick: nick || row.nick, manualState: "human", reasons: ["人工标为真人"] };
    }

    const clean = cleanForLen(text), cleanLen = [...clean].length;
    const reasons = new Set(this.#parseReasons(row.reasons));
    let instant = 0;

    if ([evt?.is_bot, evt?.bot, evt?.sender?.is_bot, evt?.sender?.bot].some((v) => v === true || v === 1) || evt?.sender?.role === "bot" || OFFICIAL_BOT_RE.test(uin)) {
      instant += 85; reasons.add("协议/官方Bot号段");
    }
    if (NICK_HINT_RE.test(nick)) { instant += 15; reasons.add("昵称含Bot/AI"); }

    const atKey = `${gid}:${uin}`, atAt = this.lastAtTarget.get(atKey) ?? 0;
    const refAt = Math.max(this.lastBotAt.get(gid) ?? 0, atAt), dt = at - refAt;
    let { fast_cps_hits: cpsHits, burst_even_hits: evenHits, md_hits: mdHits, rp_hits: rpHits, at_reflex_hits: reflexHits } = row;
    if (refAt > 0 && dt >= 1_200 && dt <= 11_000 && cleanLen >= 70 && cleanLen / (dt / 1000) >= 18) {
      cpsHits += 1; reasons.add("超人类码字速率");
    }
    if (atAt > 0 && at - atAt <= 15_000) {
      reflexHits += 1; this.lastAtTarget.delete(atKey);
      if (reflexHits >= 5) reasons.add("高频@秒回反射");
    }
    const times = [...(this.userTimes.get(atKey) ?? []), at].slice(-5);
    this.userTimes.set(atKey, times);
    if (times.length >= 3 && cleanLen >= 4) {
      const d1 = times.at(-1) - times.at(-2), d2 = times.at(-2) - times.at(-3);
      if (d1 >= 350 && d1 <= 1_300 && d2 >= 350 && d2 <= 1_300 && Math.abs(d1 - d2) <= 350) { evenHits += 1; reasons.add("等距分片气泡"); }
    }
    if (FW_LEAK_RE.test(text)) { instant += 80; reasons.add("框架/API报错特征"); }
    if (countMdHits(text) > 0) { mdHits += 1; reasons.add("Markdown排版残留"); }
    if (AI_CLICHE_RE.test(text)) { instant += 65; reasons.add("AI套话自白"); }
    if (RP_ACT_RE.test(text) && cleanLen >= 25) { rpHits += 1; if (rpHits >= 2) reasons.add("RP神态括号"); }

    const cum = (cpsHits >= 3 ? 60 : cpsHits === 2 ? 45 : cpsHits === 1 ? 25 : 0)
      + (evenHits >= 2 ? 40 : evenHits === 1 ? 25 : 0)
      + (mdHits >= 3 ? 50 : mdHits === 2 ? 35 : mdHits === 1 ? 20 : 0)
      + (rpHits >= 2 ? 25 : 0) + (reflexHits >= 5 ? 20 : 0)
      + ((row.intro_hits ?? 0) > 0 ? FRIEND_INTRO_SCORE : 0)
      + ((row.sister_hits ?? 0) >= 2 ? 55 : (row.sister_hits ?? 0) === 1 ? 35 : 0);
    const decay = Math.floor(Math.max(0, at - row.updated_at) / 86_400_000) * 10;
    const isFriendBot = row.manual_state === "friendly_ai";
    const isFriendlyAi = isFriendBot || Boolean(this.isFriendlyGroup?.(gid));
    const score = row.manual_state === "ai"
      ? 100
      : isFriendBot
        ? Math.min(100, Math.max(90, row.score, instant + cum))
        : Math.min(100, Math.max(Math.max(0, row.score - decay), instant + cum));

    this.#saveRow({
      uin, nick: nick || row.nick, group_id: gid, score, manual_state: row.manual_state, reasons: JSON.stringify([...reasons].slice(0, 6)),
      fast_cps_hits: cpsHits, burst_even_hits: evenHits, md_hits: mdHits, rp_hits: rpHits, at_reflex_hits: reflexHits,
      intro_hits: row.intro_hits ?? 0, sister_hits: row.sister_hits ?? 0, updated_at: at,
    });

    const isSuspect = score >= 50 || row.manual_state === "ai" || isFriendBot;
    if (!isSuspect) this.#resetGroupStreaks(gid);
    const streakLimit = isFriendlyAi ? 12 : 2;
    const loopTripped = isSuspect && (this.streaks.get(atKey) ?? 0) >= streakLimit;
    return { uin, nick: nick || row.nick, score, manualState: row.manual_state, reasons: [...reasons].slice(0, 6), isSuspect, isConfirmedAi: score >= 75 || row.manual_state === "ai" || isFriendBot, isFriendlyAi, isFriendBot, loopTripped };
  }

  flagFromSibling(uin, gid = "") {
    const u = String(uin ?? "");
    if (this.isProtected(u)) return false;
    const row = this.#readRow(u);
    if (row.manual_state === "human") return false;
    const sisterHits = (row.sister_hits ?? 0) + 1;
    const rs = [...new Set([...this.#parseReasons(row.reasons), "同行AI协同标记"])].slice(0, 6);
    const bump = sisterHits >= 2 ? 55 : 35;
    this.#saveRow({ ...row, group_id: String(gid || row.group_id), sister_hits: sisterHits, score: Math.min(100, Math.max(row.score, bump)), reasons: JSON.stringify(rs), updated_at: this.now() });
    return true;
  }

  flagFromSister(uin, gid = "") {
    return this.flagFromSibling(uin, gid);
  }

  setManualState(uin, state) {
    const u = String(uin ?? "").trim();
    if (!u) return false;
    if (state === "clear" || state === "auto") {
      this.db.prepare("DELETE FROM ai_profiles WHERE uin = ?").run(u);
      return true;
    }
    const row = this.#readRow(u);
    if (state === "friendly_ai") {
      for (const k of this.streaks.keys()) if (k.endsWith(`:${u}`)) this.streaks.delete(k);
      this.#saveRow({ ...row, manual_state: "friendly_ai", score: Math.max(row.score || 0, 90), updated_at: this.now() });
      return true;
    }
    const st = state === "human" ? "human" : "ai";
    this.#saveRow({ ...row, manual_state: st, score: st === "human" ? 0 : 100, updated_at: this.now() });
    return true;
  }

  listProfiles(limit = 30) {
    return this.db.prepare("SELECT uin, nick, group_id, score, manual_state, reasons, updated_at FROM ai_profiles WHERE score >= 25 OR manual_state != 'auto' ORDER BY score DESC, updated_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(100, Number(limit) || 30)))
      .map((r) => ({ ...r, maskedUin: `尾号${String(r.uin).slice(-4)}`, reasons: this.#parseReasons(r.reasons) }));
  }

  close() { try { this.db.close(); } catch {} }
}
