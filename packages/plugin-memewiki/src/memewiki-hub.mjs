import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const ASK_RE = /(?:是)?(?:什么梗|啥梗|什么来头|什么来历|什么出处|什么意思|啥意思|怎么用|怎么接|怎么玩|如何用)(?:啊|呀|呢|的|啊这是)?[？?。！!~～]*$/;
const BARE_RE = /^[\u4e00-\u9fa5A-Za-z0-9·]{2,10}$/;
const STOP_WORDS = new Set(["在吗", "在不在", "哈哈", "哈哈哈", "笑死", "好的", "好吧", "晚安", "早安", "睡觉", "吃饭", "干嘛", "没事", "收到", "谢谢", "好耶", "我是谁", "错了", "刚才"]);
const NON_MEME_RE = /怎么样|怎么|多少|为什么|能不能|是不是|什么|了吗|了没|一下|你说|要不要|有没有/;
const BANTER_LEVEL = {};

export function resolveMemeDbPath(hubDataDir, home = homedir()) {
  const envDb = String(process.env.DSH_MEMEWIKI_DB ?? "").trim();
  if (envDb && existsSync(envDb)) return { dbFile: envDb, usingDshDesktopDb: false };
  const candidates = [
    join(home, ".dsh", "profiles", "desktop", "node_modules", "dsh-memewiki", "data", "memes.db"),
    join(home, ".dsh", "plugins", "dsh-memewiki", "data", "memes.db"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return { dbFile: p, usingDshDesktopDb: true };
  }
  return { dbFile: join(resolve(hubDataDir), "memes.db"), usingDshDesktopDb: false };
}

export function extractMemeQuery(text) {
  const t = String(text ?? "").replace(/^(@\S+\s*)+/, "").trim();
  if (!t) return null;
  const m = ASK_RE.exec(t);
  if (m) {
    const head = t.slice(0, m.index).replace(/^[是 ，,。.！!？?]+|[这个那个梗到底究竟 ，,。.！!？?]+$/g, "").trim();
    if (head.length > 1 && head.length <= 12 && !/^(这|那|它|他|她)/.test(head)) return head;
    return null;
  }
  if (BARE_RE.test(t) && !STOP_WORDS.has(t) && !NON_MEME_RE.test(t)) return t;
  return null;
}

/**
 * 离线梗百科检索中枢：
 *   1. Hub 内所有机器人共享离线 SQLite 查词（精确 -> 别名 -> 前缀 -> 反查）
 *   2. 自动避开 SlangDb /slang block 拉黑的词条
 */
export class MemeWikiHub {
  constructor({ hubDataDir, slangDb = null, log, dbFile } = {}) {
    this.slangDb = slangDb;
    this.log = log;
    const resolved = dbFile ? { dbFile: resolve(dbFile), usingDshDesktopDb: false } : resolveMemeDbPath(hubDataDir);
    this.dbFile = resolved.dbFile;
    this.usingDshDesktopDb = resolved.usingDshDesktopDb;
    this.syncChild = null;
    mkdirSync(dirname(this.dbFile), { recursive: true });
    this.db = this.usingDshDesktopDb ? new DatabaseSync(this.dbFile, { readOnly: true }) : new DatabaseSync(this.dbFile);
    if (!this.usingDshDesktopDb) {
      this.db.exec(`CREATE TABLE IF NOT EXISTS memes (
        title TEXT PRIMARY KEY, slug TEXT, tags TEXT, usage TEXT, origin TEXT, other TEXT, summary TEXT, aliases TEXT
      );`);
    }
  }

  count() {
    try { return Number(this.db.prepare("SELECT COUNT(*) AS n FROM memes").get()?.n ?? 0); } catch { return 0; }
  }

  lookup(query) {
    const q = String(query ?? "").trim();
    if (!q) return null;
    try {
      const hit = this.db.prepare("SELECT * FROM memes WHERE title = ?").get(q)
        || this.db.prepare("SELECT * FROM memes WHERE aliases IS NOT NULL AND instr(',' || lower(aliases) || ',', ',' || lower(?) || ',') > 0 LIMIT 1").get(q)
        || this.db.prepare("SELECT * FROM memes WHERE lower(title) LIKE lower(?) || '%' ORDER BY length(title) ASC LIMIT 1").get(q)
        || this.db.prepare("SELECT * FROM memes WHERE length(title) >= 2 AND instr(?, title) > 0 ORDER BY length(title) DESC LIMIT 1").get(q)
        || ((q.length >= 3 || (q.length >= 2 && /^[0-9a-z]+$/i.test(q))) ? this.db.prepare("SELECT * FROM memes WHERE instr(title, ?) > 0 ORDER BY length(title) ASC LIMIT 1").get(q) : null);
      if (!hit || this.slangDb?.isBlocked?.(hit.title)) return null;
      return hit;
    } catch { return null; }
  }

  searchList(q = "", limit = 30) {
    const kw = String(q ?? "").trim();
    try {
      if (!kw) return this.db.prepare("SELECT title, tags, usage, summary, origin, aliases FROM memes ORDER BY title LIMIT ?").all(limit);
      const pat = `%${kw}%`;
      return this.db.prepare("SELECT title, tags, usage, summary, origin, aliases FROM memes WHERE title LIKE ? OR aliases LIKE ? OR tags LIKE ? OR summary LIKE ? ORDER BY title LIMIT ?")
        .all(pat, pat, pat, pat, limit);
    } catch { return []; }
  }

  upsert({ title, slug = "", tags = "", usage = "", origin = "", other = "", summary = "", aliases = "" }) {
    if (this.usingDshDesktopDb) throw new Error("read-only desktop memewiki db");
    const t = String(title ?? "").trim();
    if (!t) return false;
    this.db.prepare("INSERT OR REPLACE INTO memes(title, slug, tags, usage, origin, other, summary, aliases) VALUES (?,?,?,?,?,?,?,?)")
      .run(t, slug || t, tags, usage, origin, other, summary, aliases);
    return true;
  }

  formatEntry(row) {
    if (!row) return "";
    const cut = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };
    const out = [`[梗百科]「${row.title}」`];
    if (row.tags) out.push(`标签：${cut(row.tags, 80)}`);
    if (row.usage) out.push(`怎么用 / 怎么接：${cut(row.usage, 420)}`);
    const exp = cut(row.summary || row.origin, 320);
    if (exp) out.push(`出处与含义：${exp}`);
    return out.join("\n");
  }

  precheckPrompt(text, botName, { skipIfDshDesktopPlugin = false, banterScore = 45, banterHint = "适度自然接梗" } = {}) {
    if (skipIfDshDesktopPlugin) return "";
    const q = extractMemeQuery(text);
    const hit = q ? this.lookup(q) : null;
    if (!hit) return "";
    const scale = BANTER_LEVEL[botName] ?? { score: banterScore, hint: banterHint };
    return [
      `[梗百科·内置用法（${botName || "Bot"} 玩梗尺度 ${scale.score}/100 · ${scale.hint}）]`,
      "1. 优先照「怎么用/怎么接」顺嘴接一句，像原本就知道；只有对方真问什么梗时再用 1~2 句简短点破出处，禁念百科全文。",
      "2. 命中这条没涵盖或不知怎么接时，老实说不知道，绝不硬编或把两个梗混着瞎拼。",
      this.formatEntry(hit),
    ].join("\n");
  }

  syncFromCnMeme(bridgeRoot) {
    if (this.syncChild) return { started: false, reason: "同步已经在跑了" };
    const script = join(resolve(bridgeRoot), "scripts", "sync-cnmeme.mjs");
    if (!existsSync(script)) return { started: false, reason: "缺少 scripts/sync-cnmeme.mjs" };
    this.syncChild = spawn(process.execPath, ["--use-env-proxy", script, "--no-existing"], {
      cwd: resolve(bridgeRoot), env: { ...process.env, DSH_MEMEWIKI_DB: this.dbFile }, windowsHide: true, stdio: "ignore",
    });
    this.syncChild.on("close", () => { this.syncChild = null; });
    this.syncChild.unref?.();
    return { started: true };
  }

  close() { try { this.db?.close(); } catch {} }
}
