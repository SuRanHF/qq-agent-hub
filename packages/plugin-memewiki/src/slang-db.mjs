/**
 * 共享梗库：Hub 内多机器人共用 SQLite（听懂是共享能力）。
 * 表：
 *   slang_entries        梗条目（slang 口头梗 / topic 短期热事）
 *   slang_group_cooldown 群内 6 小时同词冷却（防连续复读）
 *   slang_blacklist      管理员一票拉黑
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const TTL_TOPIC_H = 24 * 4;      // 热榜热事 4 天过期
const DECAY_SLANG_D = 60;       // 口头梗 60 天不用降权
const PURGE_SLANG_D = 120;      // 120 天彻底清除
const COOLDOWN_H = 6;           // 群内同词冷却 6 小时

// P1-6：入库前的通用拦截（脏话、违禁、涉政涉黄涉赌）。主人手动拉黑之外的第二道闸。
// P1-5：语气垃圾词——可以「听懂」，但不参与主动抽签（否则满嘴网感）
const WEAK_WORDS = ["绝绝子","yyds","无语子","跺脚","awsl","xswl","好家伙","离谱他妈","爷青结","泪目","笑不活了","蚌埠住了","栓Q","thank you","尊嘟假嘟","泰裤辣","666","999","哈哈哈哈"];
export function isWeakWord(word) {
  const w = String(word ?? "").toLowerCase();
  return WEAK_WORDS.some((x) => w.includes(String(x).toLowerCase()));
}

const BAD_WORDS = ["傻逼","傻b","煞笔","沙比","智障","弱智","脑残","废物","垃圾人","尼玛","你妈","他妈","妈的","滚你","去死","自杀","强奸","轮奸","约炮","卖淫","嫖娼","毒品","冰毒","摇头丸","赌博","洗钱","跑分","黑户","四件套","砍人","开枪","炸药","枪支","支那","贱民","母狗","舔狗","女拳","屌丝"];
export function isUnsafeWord(word, meaning = "") {
  const s = (String(word ?? "") + " " + String(meaning ?? "")).toLowerCase();
  return BAD_WORDS.some((w) => s.includes(String(w).toLowerCase()));
}


export class SlangDb {
  constructor({ file, log }) {
    this.log = log ?? { info() {}, warn() {} };
    this.file = file;
    if (file) mkdirSync(dirname(file), { recursive: true });
    this.db = file ? new DatabaseSync(file) : new DatabaseSync(":memory:");
    const init = () => {
      try { this.db.exec("PRAGMA journal_mode=WAL"); } catch {}
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS slang_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          word TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL DEFAULT 'slang',
          meaning TEXT,
          example TEXT,
          vibe TEXT,
          source TEXT,
          confidence REAL DEFAULT 0.5,
          uses INTEGER DEFAULT 0,
          last_used_at INTEGER,
          expires_at INTEGER,
          created_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS slang_group_cooldown (
          group_id TEXT NOT NULL,
          word TEXT NOT NULL,
          used_at INTEGER,
          bot_name TEXT,
          PRIMARY KEY (group_id, word)
        );
        CREATE TABLE IF NOT EXISTS slang_blacklist (
          word TEXT PRIMARY KEY,
          at INTEGER,
          by TEXT
        );
        CREATE TABLE IF NOT EXISTS slang_meta (
          k TEXT PRIMARY KEY,
          v TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_slang_kind ON slang_entries(kind, created_at DESC);
      `);
    };
    try { init(); } catch (err) { this.log.warn?.("slang db init failed", String(err?.message ?? err).slice(0, 120)); }
  }

  /** 主人一票拉黑：写黑名单 + 从词库删掉。 */
  block(word, by = "owner") {
    const w = String(word ?? "").trim();
    if (!w) return false;
    this.db.prepare("INSERT OR REPLACE INTO slang_blacklist(word, at, by) VALUES (?,?,?)").run(w, Date.now(), by);
    this.db.prepare("DELETE FROM slang_entries WHERE word = ?").run(w);
    this.db.prepare("DELETE FROM slang_group_cooldown WHERE word = ?").run(w);
    return true;
  }

  isBlocked(word) {
    const w = String(word ?? "").trim();
    if (!w) return true;
    const row = this.db.prepare("SELECT word FROM slang_blacklist WHERE word = ?").get(w);
    return Boolean(row);
  }

  /** 学一条。已存在则按置信度覆盖（高的赢）。 */
  learn({ word, meaning, example, vibe, kind = "slang", source = "owner", confidence = 1 }) {
    const w = String(word ?? "").trim();
    if (!w || w.length > 20) return false;
    if (this.isBlocked(w)) return false;
    // P1-6：脏话/违禁一律不收，哪个来源都不行
    if (isUnsafeWord(w, meaning)) {
      this.log?.info?.("slang rejected as unsafe", w);
      return false;
    }
    const now = Date.now();
    const exp = kind === "topic" ? now + TTL_TOPIC_H * 3600_000 : null;
    const old = this.db.prepare("SELECT confidence FROM slang_entries WHERE word = ?").get(w);
    if (old && Number(old.confidence) > Number(confidence)) {
      // 已有更可信的释义，只刷新时间
      this.db.prepare("UPDATE slang_entries SET created_at = ? WHERE word = ?").run(now, w);
      return true;
    }
    const vibeTag = isWeakWord(w) ? ((vibe ? vibe + " " : "") + "[weak]") : (vibe ?? null);
    this.db.prepare(`
      INSERT INTO slang_entries(word, kind, meaning, example, vibe, source, confidence, uses, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?,0,?,?)
      ON CONFLICT(word) DO UPDATE SET
        meaning = excluded.meaning, example = excluded.example, vibe = excluded.vibe,
        kind = excluded.kind, source = excluded.source, confidence = excluded.confidence,
        created_at = excluded.created_at, expires_at = excluded.expires_at
    `).run(w, kind, meaning ?? null, example ?? null, vibeTag, source, confidence, now, exp);
    return true;
  }

  /** 拿到当前可用的词（过期的 topic 自动清）。 */
  list(kind = null) {
    this.purge();   // 内部有 10 分钟节流
    const sql = kind
      ? "SELECT * FROM slang_entries WHERE kind = ? ORDER BY confidence DESC, created_at DESC"
      : "SELECT * FROM slang_entries ORDER BY kind, confidence DESC, created_at DESC";
    return kind ? this.db.prepare(sql).all(kind) : this.db.prepare(sql).all();
  }

  /** 文本里出现了哪些已学的词（被动听懂用）。 */
  matchIn(text, limit = 4) {
    const s = String(text ?? "");
    if (!s) return [];
    const hits = [];
    for (const row of this.list()) {
      const w = String(row.word ?? "").trim();
      if (!w) continue;
      let matched = false;
      if (/^[A-Za-z0-9]+$/.test(w)) {
        const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        matched = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i").test(s);
      } else {
        matched = s.includes(w);
      }
      if (matched) hits.push(row);
      if (hits.length >= limit) break;
    }
    return hits;
  }

  /** 群内 6 小时冷却：这个群里刚有人用过这个词吗。 */
  cooledDown(groupId, word) {
    const since = Date.now() - COOLDOWN_H * 3600_000;
    const row = this.db.prepare("SELECT used_at FROM slang_group_cooldown WHERE group_id = ? AND word = ?").get(String(groupId), String(word));
    return Boolean(row && Number(row.used_at) > since);
  }

  markUsed({ groupId, word, botName }) {
    const now = Date.now();
    this.db.prepare("UPDATE slang_entries SET uses = uses + 1, last_used_at = ? WHERE word = ?").run(now, String(word));
    if (groupId) {
      this.db.prepare("INSERT OR REPLACE INTO slang_group_cooldown(group_id, word, used_at, bot_name) VALUES (?,?,?,?)")
        .run(String(groupId), String(word), now, String(botName ?? ""));
    }
  }

  /** 淘汰：topic 到期删除；slang 长期不用降权、超期删除。 */
  purge({ force = false } = {}) {
    const now = Date.now();
    // 节流状态存进数据库，跨进程共享。
    if (!force) {
      let last = 0;
      try { last = Number(this.db.prepare("SELECT v FROM slang_meta WHERE k = 'last_purged_at'").get()?.v ?? 0); } catch { last = 0; }
      if (now - last < 10 * 60_000) return;
      try {
        this.db.prepare("INSERT OR REPLACE INTO slang_meta(k, v) VALUES ('last_purged_at', ?)").run(String(now));
      } catch { /* 写不进就下次再试 */ }
    }
    try {
      this.db.prepare("DELETE FROM slang_entries WHERE kind = 'topic' AND expires_at IS NOT NULL AND expires_at < ?").run(now);
      const decayBefore = now - DECAY_SLANG_D * 86400_000;
      this.db.prepare("UPDATE slang_entries SET confidence = MAX(0.2, confidence * 0.8) WHERE kind = 'slang' AND (last_used_at IS NULL OR last_used_at < ?) AND created_at < ?").run(decayBefore, decayBefore);
      const purgeBefore = now - PURGE_SLANG_D * 86400_000;
      this.db.prepare("DELETE FROM slang_entries WHERE kind = 'slang' AND (last_used_at IS NULL OR last_used_at < ?) AND created_at < ? AND source != 'owner'").run(purgeBefore, purgeBefore);
    } catch (err) { this.log.warn?.("slang purge failed", String(err?.message ?? err).slice(0, 80)); }
  }

  /** /slang clear：清空（黑名单保留）。 */
  clear() {
    this.db.exec("DELETE FROM slang_entries");
    this.db.exec("DELETE FROM slang_group_cooldown");
  }

  drop(word) {
    this.db.prepare("DELETE FROM slang_entries WHERE word = ?").run(String(word));
    return true;
  }

  stats() {
    const total = this.db.prepare("SELECT COUNT(*) c FROM slang_entries").get()?.c ?? 0;
    const topics = this.db.prepare("SELECT COUNT(*) c FROM slang_entries WHERE kind = 'topic'").get()?.c ?? 0;
    const blocked = this.db.prepare("SELECT COUNT(*) c FROM slang_blacklist").get()?.c ?? 0;
    return { total, topics, blocked };
  }


  /** 读一个 meta 值（字符串），没有返回 null。 */
  getMeta(k) {
    try {
      const row = this.db.prepare("SELECT v FROM slang_meta WHERE k = ?").get(String(k));
      return row ? String(row.v) : null;
    } catch { return null; }
  }

  /** 写一个 meta 值。 */
  setMeta(k, v) {
    try {
      this.db.prepare("INSERT OR REPLACE INTO slang_meta(k, v) VALUES (?,?)").run(String(k), String(v));
      return true;
    } catch { return false; }
  }

  delMeta(k) {
    try { this.db.prepare("DELETE FROM slang_meta WHERE k = ?").run(String(k)); return true; } catch { return false; }
  }

  /**
   * 跨进程原子认领（多机器人共享一份库）。
   * 返回 true = 抢到了，可以跑；false = 别人在跑或还没到期。
   */
  claimOnce(key, ttlMs) {
    const k = String(key);
    const now = Date.now();
    try {
      this.db.exec("BEGIN IMMEDIATE");
      const row = this.db.prepare("SELECT v FROM slang_meta WHERE k = ?").get(k);
      const last = row ? Number(row.v) : 0;
      if (last && now - last < Number(ttlMs)) {
        this.db.exec("COMMIT");
        return false;
      }
      this.db.prepare("INSERT OR REPLACE INTO slang_meta(k, v) VALUES (?,?)").run(k, String(now));
      this.db.exec("COMMIT");
      return true;
    } catch {
      try { this.db.exec("ROLLBACK"); } catch { /* 已经回滚过 */ }
      return false;
    }
  }

  /** 认领后失败要能放锁，否则当晚名额被占死。 */
  releaseOnce(key) {
    return this.delMeta(key);
  }

  close() { try { this.db.close(); } catch {} }
}

/** 默认路径：<dataDir>/slang.db */
export function slangDbPath(dataDir, explicit) {
  if (explicit) return String(explicit);
  if (!dataDir) return null;
  return join(dataDir, "slang.db");
}
