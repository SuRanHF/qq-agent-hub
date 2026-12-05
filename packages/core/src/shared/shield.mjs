import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MINUTE = 60_000;
const COOLDOWN = 10 * MINUTE;
const DEDUP_TTL = 24 * 60 * MINUTE;
const GLOBAL = "global";
const CONDITION_TYPES = new Set(["is_protocol_bot", "fast_reply_to_bot", "bot_menu_template", "burst_rate", "name_hint"]);
const STRONG_CONDITIONS = new Set(["is_protocol_bot", "fast_reply_to_bot", "burst_rate"]);
const DEFAULT_RULES = [
  { ruleId: "R1", enabled: true, logic: "AND", conditions: [{ type: "is_protocol_bot" }], action: "observe", scope: GLOBAL, ttlHours: 24, note: "协议标记机器人" },
  { ruleId: "R2", enabled: true, logic: "AND", conditions: [{ type: "fast_reply_to_bot", count: 3 }], action: "cool_10m", scope: GLOBAL, ttlHours: 24, note: "连续快速接机器人长文" },
  { ruleId: "R3", enabled: true, logic: "AND", conditions: [{ type: "bot_menu_template" }, { type: "burst_rate", category: "menu", count: 4 }], action: "cool_10m", scope: GLOBAL, ttlHours: 24, note: "短时间重复机器菜单或卡片" },
  { ruleId: "R4", enabled: true, logic: "AND", conditions: [{ type: "burst_rate", count: 8 }], action: "observe", scope: GLOBAL, ttlHours: 24, note: "短时间高频发送或重复文本" },
];
const REASONS = {
  is_protocol_bot: "协议标记",
  fast_reply_to_bot: "连续快速回复",
  bot_menu_template: "菜单或卡片模板",
  burst_rate: "短时重复或高频",
  name_hint: "名称辅助特征",
};

function id(value) {
  const s = String(value ?? "").trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : "";
}

function subjectKey(uin) {
  return createHash("sha256").update("qq-hub-shield\0").update(uin).digest("hex");
}

function protectedIds(get) {
  return (typeof get === "function" ? get() : get) ?? [];
}

function smallInt(value, fallback, max) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= max ? n : fallback;
}

function safeNamePattern(value) {
  if (typeof value !== "string" || !value || value.length > 120 || /[()]|\\[1-9k]/.test(value)) return null;
  if ((value.match(/[*+?]|\{\d+(?:,\d*)?\}/g) ?? []).length > 2) return null;
  try { return new RegExp(value, "iu"); } catch { return null; }
}

export function validateShieldRule(rule, { allowCustomRegex = false } = {}) {
  if (!rule || !id(rule.ruleId) || !["AND", "OR"].includes(rule.logic) || !["observe", "cool_10m"].includes(rule.action)) return false;
  if (!id(rule.scope ?? GLOBAL) || !Array.isArray(rule.conditions) || !rule.conditions.length || rule.conditions.length > 8) return false;
  if (rule.conditions.some((c) => !CONDITION_TYPES.has(c?.type))) return false;
  const names = rule.conditions.filter((c) => c.type === "name_hint");
  if (names.length) {
    if (rule.logic !== "AND" || !rule.conditions.some((c) => STRONG_CONDITIONS.has(c.type))) return false;
    if (names.some((c) => {
      if (c.regex != null) return !allowCustomRegex || !safeNamePattern(c.regex);
      return !Array.isArray(c.words) || !c.words.some((w) => typeof w === "string" && w.length && w.length <= 120);
    })) return false;
  }
  return true;
}

const COMMANDS = /^(?:\/(屏蔽|取消屏蔽|白名单|屏蔽列表|疑似鱼|屏蔽规则|屏蔽试判|撤销屏蔽)(?=\s|$)|(拉黑|解封)(?=\s|$)|(看看最近有谁像机器人)(?=$))/;

export function isShieldCommand(text) {
  return COMMANDS.test(String(text ?? "").trim());
}

function isMenu(text, evt) {
  if (Array.isArray(evt?.message) && evt.message.some((s) => ["json", "xml"].includes(s?.type))) return true;
  if (/\[(?:卡片|分享链接[：:])/u.test(text)) return true;
  const lines = text.split(/\r?\n/);
  const bars = lines.filter((line) => /^[\s━─═=—┄┈┏┓┗┛┌┐└┘╔╗╚╝*_-]{4,}$/u.test(line)).length;
  const items = lines.filter((line) => /^\s*(?:[0-9]{1,2}[.、)）]|[•◆▸]|\/[\p{L}\p{N}_-]+)\s*/u.test(line)).length;
  return bars >= 2 || items >= 4;
}

function signature(text) {
  const chars = [...String(text).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")].slice(0, 180);
  if (chars.length < 6) return "";
  const weights = new Int16Array(32);
  for (let i = 0; i <= chars.length - 3; i++) {
    const h = createHash("sha256").update(chars.slice(i, i + 3).join("")).digest().readUInt32BE(0);
    for (let bit = 0; bit < 32; bit++) weights[bit] += h & (1 << bit) ? 1 : -1;
  }
  return weights.reduce((n, weight, bit) => weight >= 0 ? n | (1 << bit) : n, 0) >>> 0;
}

function similar(a, b) {
  if (a === "" || b === "" || a == null || b == null) return false;
  let xor = (a ^ b) >>> 0;
  for (let bits = 0; xor; bits++) {
    if (bits === 4) return false;
    xor &= xor - 1;
  }
  return true;
}

/** Anti-spam / bot-loop Shield backed by SQLite WAL. */
export class Shield {
  constructor({ file, owner, exemptUins = [], botUins = [], log, recentDir, onBlock, now = Date.now, allowCustomRegex = false } = {}) {
    this.file = file ?? ":memory:";
    this.owner = id(owner);
    this.exemptUins = exemptUins;
    this.botUins = botUins;
    this.log = log;
    this.recentDir = recentDir;
    this.onBlock = onBlock;
    this.now = now;
    this.allowCustomRegex = allowCustomRegex;
    this.hard = { version: -1, allowed: new Set(), blocked: new Map() };
    this.retryAt = 0;
    this.warnAt = -Infinity;
    this.purgedAt = -Infinity;
    this.connect();
    this.refresh();
  }

  connect() {
    if (this.db || this.now() < this.retryAt) return;
    try {
      const fresh = this.file !== ":memory:" && !existsSync(this.file);
      if (fresh && this.hard.version >= 0) {
        this.suspend();
        return;
      }
      if (this.file !== ":memory:") mkdirSync(dirname(this.file), { recursive: true });
      this.db = new DatabaseSync(this.file, { timeout: 120 });
      this.db.exec("PRAGMA busy_timeout=120; PRAGMA journal_mode=WAL;");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS allowlist (uin TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS blocklist (uin TEXT NOT NULL, scope TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', PRIMARY KEY(uin,scope));
        CREATE TABLE IF NOT EXISTS rules (rule_id TEXT PRIMARY KEY, definition TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS suspect_hits (scope TEXT NOT NULL, subject TEXT NOT NULL, rule_id TEXT NOT NULL,
          hits INTEGER NOT NULL, reason TEXT NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
          PRIMARY KEY(scope,subject,rule_id));
        CREATE TABLE IF NOT EXISTS event_dedup (event_key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, uin TEXT NOT NULL,
          action TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS shield_presence (scope TEXT PRIMARY KEY, last_bot_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS shield_activity (scope TEXT NOT NULL, subject TEXT NOT NULL, at INTEGER NOT NULL,
          after_bot INTEGER NOT NULL, is_menu INTEGER NOT NULL, signature INTEGER);
        CREATE TABLE IF NOT EXISTS shield_cooldown (scope TEXT NOT NULL, subject TEXT NOT NULL,
          until INTEGER NOT NULL, PRIMARY KEY(scope,subject));
        CREATE INDEX IF NOT EXISTS shield_activity_scope ON shield_activity(scope,subject,at);
        INSERT OR IGNORE INTO meta VALUES('version',0);
      `);
      const seed = this.db.prepare("INSERT OR IGNORE INTO rules VALUES(?,?)");
      for (const rule of DEFAULT_RULES) seed.run(rule.ruleId, JSON.stringify(rule));
      if (fresh) this.log?.info?.("shield database initialized");
    } catch { this.suspend(); }
  }

  suspend() {
    try { this.db?.close(); } catch {}
    this.db = null;
    const now = this.now();
    this.retryAt = now + 2_000;
    if (now - this.warnAt >= MINUTE) {
      this.warnAt = now;
      this.log?.warn?.("shield database unavailable; retaining last snapshot");
    }
  }

  close() {
    this.db?.close();
    this.db = null;
    this.retryAt = Infinity;
  }

  transaction(fn, mode = "IMMEDIATE") {
    const db = this.db;
    db.exec(`BEGIN ${mode}`);
    try {
      const value = fn(db);
      db.exec("COMMIT");
      return value;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  refresh() {
    this.connect();
    if (!this.db) return;
    try {
      const sql = "SELECT value FROM meta WHERE key='version'";
      const version = this.db.prepare(sql).get()?.value;
      if (version === this.hard.version) return;
      this.hard = this.transaction((db) => {
        const current = db.prepare(sql).get()?.value;
        if (current == null) throw new Error("missing shield version");
        const allowed = new Set(db.prepare("SELECT uin FROM allowlist").all().map((r) => r.uin));
        const blocked = new Map();
        for (const row of db.prepare("SELECT uin,scope FROM blocklist").all()) {
          if (!blocked.has(row.uin)) blocked.set(row.uin, new Set());
          blocked.get(row.uin).add(row.scope);
        }
        return { version: current, allowed, blocked };
      }, "DEFERRED");
    } catch { this.suspend(); }
  }

  staticExempt(uin, bots = protectedIds(this.botUins)) {
    return Boolean(uin) && (uin === this.owner || bots.some((x) => id(x) === uin) || protectedIds(this.exemptUins).some((x) => id(x) === uin));
  }

  checkSender(senderUin, gid = "") {
    const uin = id(senderUin), scope = id(gid);
    const result = { exempt: false, blocked: false, softCooled: false };
    if (!uin) return result;
    if (this.staticExempt(uin)) return { ...result, exempt: true };
    this.refresh();
    if (this.hard.allowed.has(uin)) return { ...result, exempt: true };
    const scopes = this.hard.blocked.get(uin);
    result.blocked = scopes?.has(GLOBAL) === true || Boolean(scope && scopes?.has(scope));
    if (!result.blocked && scope && this.db) {
      try {
        const until = this.db.prepare("SELECT until FROM shield_cooldown WHERE scope=? AND subject=?").get(scope, subjectKey(uin))?.until ?? 0;
        result.softCooled = until > this.now();
      } catch { this.suspend(); }
    }
    return result;
  }

  checkIncoming(evt) {
    return this.checkSender(evt?.user_id, evt?.message_type === "group" ? evt.group_id : "");
  }

  observe(evt, { text = "", receivedAt } = {}) {
    const baseline = this.checkIncoming(evt);
    const result = { ...baseline, rules: [] };
    const scope = evt?.message_type === "group" ? id(evt.group_id) : "";
    const uin = id(evt?.user_id), messageId = id(evt?.message_id);
    const bot = protectedIds(this.botUins).some((x) => id(x) === uin);
    if (!scope || !uin || !messageId || baseline.blocked || (baseline.exempt && !bot) || !this.db) return result;
    this.purge();
    if (!this.db) return result;
    const now = this.now();
    const at = Number.isFinite(receivedAt) ? Math.min(now, Math.max(now - MINUTE, receivedAt)) : now;
    const sample = String(text).slice(0, 1500);
    try {
      return this.transaction((db) => {
        if (!bot && db.prepare("SELECT 1 FROM allowlist WHERE uin=?").get(uin)) return { ...result, exempt: true, blocked: false, softCooled: false };
        if (!bot && db.prepare("SELECT 1 FROM blocklist WHERE uin=? AND scope IN ('global',?)").get(uin, scope)) return { ...result, blocked: true, softCooled: false };
        const eventKey = `${scope}:${messageId}`;
        const inserted = db.prepare("INSERT OR IGNORE INTO event_dedup VALUES(?,?)").run(eventKey, now + DEDUP_TTL).changes;
        if (!inserted) {
          const until = !bot ? db.prepare("SELECT until FROM shield_cooldown WHERE scope=? AND subject=?").get(scope, subjectKey(uin))?.until ?? 0 : 0;
          return { ...result, softCooled: until > now };
        }
        if (bot) {
          db.prepare("INSERT INTO shield_presence VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET last_bot_at=max(last_bot_at,excluded.last_bot_at)").run(scope, at);
          return result;
        }
        const subject = subjectKey(uin);
        const lastBot = db.prepare("SELECT last_bot_at FROM shield_presence WHERE scope=?").get(scope)?.last_bot_at ?? -Infinity;
        const fast = [...sample.trim()].length >= 25 && at >= lastBot && at - lastBot < 1_200;
        const menu = isMenu(sample, evt);
        const fingerprint = signature(sample);
        db.prepare("INSERT INTO shield_activity VALUES(?,?,?,?,?,?)").run(scope, subject, at, Number(fast), Number(menu), fingerprint === "" ? null : fingerprint);
        const activity = db.prepare("SELECT after_bot,is_menu,signature FROM shield_activity WHERE scope=? AND subject=? AND at>=? ORDER BY at DESC LIMIT 100").all(scope, subject, at - MINUTE);
        const hits = this.matchRules({ evt, text: sample, scope, activity, fast, menu, fingerprint }, db);
        if (!hits.length) return result;
        const selected = hits.find((rule) => rule.action === "cool_10m") ?? hits[0];
        const reason = selected.conditions.map((c) => REASONS[c.type]).join("、");
        db.prepare(`INSERT INTO suspect_hits VALUES(?,?,?,1,?,?,?)
          ON CONFLICT(scope,subject,rule_id) DO UPDATE SET hits=CASE WHEN expires_at<=excluded.updated_at THEN 1 ELSE hits+1 END,
          updated_at=excluded.updated_at,expires_at=excluded.expires_at`).run(scope, subject, selected.ruleId, reason, now,
          now + smallInt(selected.ttlHours, 24, 168) * 60 * MINUTE);
        if (selected.action === "cool_10m") {
          db.prepare(`INSERT INTO shield_cooldown VALUES(?,?,?) ON CONFLICT(scope,subject) DO UPDATE SET until=excluded.until
            WHERE shield_cooldown.until<=?`).run(scope, subject, now + COOLDOWN, now);
        }
        return { ...result, softCooled: result.softCooled || selected.action === "cool_10m", rules: hits.map((r) => r.ruleId) };
      });
    } catch { this.suspend(); return result; }
  }

  matchRules({ evt, scope, activity = [], fast = false, menu = false, fingerprint = "" }, db = this.db) {
    const nickname = String(evt?.sender?.card || evt?.sender?.nickname || "").slice(0, 128);
    const protocol = [evt?.is_bot, evt?.bot, evt?.sender?.is_bot, evt?.sender?.bot].some((v) => v === true || v === 1) || evt?.sender?.role === "bot";
    const condition = (c) => {
      const count = smallInt(c.count, c.type === "fast_reply_to_bot" ? 3 : 8, 100);
      switch (c.type) {
        case "is_protocol_bot": return protocol;
        case "fast_reply_to_bot": return fast && activity.filter((e) => e.after_bot).length >= count;
        case "bot_menu_template": return menu;
        case "burst_rate": {
          if (c.category === "menu") return activity.filter((e) => e.is_menu).length >= count;
          return activity.length >= count || activity.filter((e) => similar(e.signature, fingerprint)).length >= smallInt(c.similarCount, 3, 100);
        }
        case "name_hint":
          if (c.regex != null) return this.allowCustomRegex && Boolean(safeNamePattern(c.regex)?.test(nickname));
          return c.words.some((w) => typeof w === "string" && w.length && w.length <= 120 && nickname.toLowerCase().includes(w.toLowerCase()));
        default: return false;
      }
    };
    return this.listRules(db).filter((r) => r.enabled && (r.scope === GLOBAL || r.scope === scope) &&
      (r.logic === "AND" ? r.conditions.every(condition) : r.conditions.some(condition)));
  }

  listRules(db = this.db) {
    if (!db) return [];
    return db.prepare("SELECT definition FROM rules ORDER BY rule_id").all().map(({ definition }) => {
      try { return JSON.parse(definition); } catch { return null; }
    }).filter((rule) => validateShieldRule(rule, { allowCustomRegex: this.allowCustomRegex }));
  }

  stateOf(db, uin) {
    return {
      allowed: db.prepare("SELECT note FROM allowlist WHERE uin=?").get(uin)?.note ?? null,
      blocked: db.prepare("SELECT scope,note FROM blocklist WHERE uin=? ORDER BY scope").all(uin),
    };
  }

  clearSubject(db, uin, scope) {
    const subject = subjectKey(uin);
    for (const table of ["suspect_hits", "shield_activity", "shield_cooldown"]) {
      if (scope && scope !== GLOBAL) db.prepare(`DELETE FROM ${table} WHERE subject=? AND scope=?`).run(subject, scope);
      else db.prepare(`DELETE FROM ${table} WHERE subject=?`).run(subject);
    }
  }

  changeHard(uin, action, update) {
    this.refresh();
    if (!this.db || !uin) return null;
    try {
      const result = this.transaction((db) => {
        const before = this.stateOf(db, uin);
        if (update(db) === false) return null;
        const after = this.stateOf(db, uin);
        db.prepare("UPDATE meta SET value=value+1 WHERE key='version'").run();
        const row = db.prepare("INSERT INTO audit_log(uin,action,before_state,after_state,at) VALUES(?,?,?,?,?)")
          .run(uin, action, JSON.stringify(before), JSON.stringify(after), this.now());
        return { auditId: Number(row.lastInsertRowid) };
      });
      this.refresh();
      return result;
    } catch { this.suspend(); return null; }
  }

  block(target, scope = GLOBAL, note = "") {
    const uin = id(target), group = id(scope);
    if (!group || this.staticExempt(uin)) return null;
    const changed = this.changeHard(uin, "block", (db) => {
      if (db.prepare("SELECT 1 FROM allowlist WHERE uin=?").get(uin)) return false;
      db.prepare("INSERT OR REPLACE INTO blocklist VALUES(?,?,?)").run(uin, group, String(note).slice(0, 120));
      this.clearSubject(db, uin, group);
    });
    if (changed) this.afterBlock(uin, group);
    return changed;
  }

  unblock(target, scope = "") {
    const uin = id(target), group = scope ? id(scope) : "";
    if (scope && !group) return null;
    return this.changeHard(uin, "unblock", (db) => {
      if (group) db.prepare("DELETE FROM blocklist WHERE uin=? AND scope=?").run(uin, group);
      else db.prepare("DELETE FROM blocklist WHERE uin=?").run(uin);
      this.clearSubject(db, uin, group);
    });
  }

  allow(target, note = "") {
    const uin = id(target);
    return this.changeHard(uin, "allow", (db) => {
      db.prepare("INSERT OR REPLACE INTO allowlist VALUES(?,?)").run(uin, String(note).slice(0, 120));
      this.clearSubject(db, uin);
    });
  }

  undo(auditId) {
    this.refresh();
    if (!this.db || !Number.isSafeInteger(auditId) || auditId <= 0) return null;
    try {
      const entry = this.db.prepare("SELECT * FROM audit_log WHERE id=?").get(auditId);
      if (!entry) return null;
      const before = JSON.parse(entry.before_state);
      const restored = this.changeHard(entry.uin, `undo:${auditId}`, (db) => {
        const latest = db.prepare("SELECT id FROM audit_log WHERE uin=? ORDER BY id DESC LIMIT 1").get(entry.uin)?.id;
        if (latest !== auditId) return false;
        db.prepare("DELETE FROM allowlist WHERE uin=?").run(entry.uin);
        db.prepare("DELETE FROM blocklist WHERE uin=?").run(entry.uin);
        if (before.allowed !== null) db.prepare("INSERT INTO allowlist VALUES(?,?)").run(entry.uin, before.allowed);
        const insert = db.prepare("INSERT INTO blocklist VALUES(?,?,?)");
        for (const row of before.blocked) insert.run(entry.uin, row.scope, row.note);
      });
      if (restored && before.allowed === null && !this.staticExempt(entry.uin)) for (const row of before.blocked) this.afterBlock(entry.uin, row.scope);
      return restored;
    } catch { this.suspend(); return null; }
  }

  afterBlock(uin, scope) {
    this.clearRecent(uin, scope);
    try { this.onBlock?.({ uin, scope }); } catch { this.log?.warn?.("shield could not clear local queued state"); }
  }

  clearRecent(uin, scope) {
    if (!this.recentDir) return;
    let files;
    try {
      files = scope === GLOBAL
        ? readdirSync(this.recentDir).filter((name) => /^recent-[A-Za-z0-9_-]{1,64}\.json$/.test(name))
        : [`recent-${scope}.json`];
    } catch (err) {
      if (err?.code !== "ENOENT") this.log?.warn?.("shield could not inspect recent files");
      return;
    }
    for (const name of files) {
      try {
        const file = join(this.recentDir, name);
        if (!existsSync(file)) continue;
        const items = JSON.parse(readFileSync(file, "utf8"));
        if (!Array.isArray(items)) continue;
        const kept = items.filter((item) => id(item?.uin) !== uin);
        if (items.length === kept.length) continue;
        const tmp = `${file}.${randomUUID()}.tmp`;
        try {
          writeFileSync(tmp, JSON.stringify(kept), { encoding: "utf8", flag: "wx" });
          renameSync(tmp, file);
        } finally { rmSync(tmp, { force: true }); }
      } catch {}
    }
  }

  setRule(rule) {
    if (!validateShieldRule(rule, { allowCustomRegex: this.allowCustomRegex })) return false;
    this.refresh();
    if (!this.db) return false;
    try {
      const data = { ...rule, ruleId: id(rule.ruleId), scope: id(rule.scope ?? GLOBAL), enabled: rule.enabled !== false };
      this.db.prepare("INSERT OR REPLACE INTO rules VALUES(?,?)").run(data.ruleId, JSON.stringify(data));
      return true;
    } catch { this.suspend(); return false; }
  }

  purge() {
    if (!this.db || this.now() - this.purgedAt < MINUTE) return;
    const now = this.now();
    try {
      this.transaction((db) => {
        db.prepare("DELETE FROM suspect_hits WHERE expires_at<=?").run(now);
        db.prepare("DELETE FROM event_dedup WHERE expires_at<=?").run(now);
        db.prepare("DELETE FROM shield_activity WHERE at<?").run(now - 2 * MINUTE);
        db.prepare("DELETE FROM shield_presence WHERE last_bot_at<?").run(now - 2 * MINUTE);
        db.prepare("DELETE FROM shield_cooldown WHERE until<=?").run(now);
      });
      this.purgedAt = now;
    } catch { this.suspend(); }
  }

  handleCommand(text, { evt, resolveTarget, resolveGroup } = {}) {
    const raw = String(text ?? "").trim();
    const match = raw.match(COMMANDS);
    if (!match) return null;
    const reply = (s) => ({ handled: true, reply: s });
    if (!this.owner || evt?.message_type !== "private" || id(evt.user_id) !== this.owner) return reply("");
    this.refresh();
    if (!this.db) return reply("屏蔽库暂不可用，现有屏蔽继续生效。稍后再试。");
    const op = match[1] ?? ({ 拉黑: "屏蔽", 解封: "取消屏蔽" }[match[2]]) ?? "疑似鱼";
    const args = raw.slice(match[0].length).trim();
    const [first = "", second = "", ...rest] = args.split(/\s+/);
    const uin = () => id(resolveTarget?.(first, evt) ?? (/^(?:[0-9]+|u[-_][A-Za-z0-9_-]+)$/.test(first) ? first : ""));
    const edited = (r) => reply(r ? `已更新屏蔽设置。审计 #${r.auditId}，可用 /撤销屏蔽 ${r.auditId} 撤销。` : "没有修改。请核对目标、免检名单或屏蔽库状态。");
    try {
      if (op === "屏蔽" && first === "撤销") return edited(this.undo(Number(second)));
      if (op === "撤销屏蔽") return edited(this.undo(Number(first)));
      if (op === "取消屏蔽") return edited(this.unblock(uin()));
      if (op === "白名单") return edited(this.allow(uin(), [second, ...rest].join(" ")));
      if (op === "屏蔽") {
        const explicitGroup = resolveGroup?.(second, evt) ?? (/^g[:_-][A-Za-z0-9_-]+$/.test(second) ? second.slice(2) : /^\d+$/.test(second) ? second : "");
        if (second === "本群" && !explicitGroup) return reply("私聊没有当前群。请指定群标记或使用全局屏蔽。");
        const scope = explicitGroup || GLOBAL;
        const note = explicitGroup || second === "全局" ? rest.join(" ") : [second, ...rest].join(" ");
        return edited(this.block(uin(), scope, note));
      }
      if (op === "屏蔽列表") {
        const rows = this.db.prepare("SELECT uin,scope FROM blocklist ORDER BY scope,uin LIMIT 50").all();
        const allow = this.db.prepare("SELECT uin FROM allowlist ORDER BY uin LIMIT 50").all();
        const who = (value) => `账号#${subjectKey(value).slice(0, 8)}`;
        const lines = rows.map((r) => `· ${who(r.uin)}：${r.scope === GLOBAL ? "全局" : "指定群"}`);
        lines.push(...allow.map((r) => `· ${who(r.uin)}：免检`));
        return reply(lines.length ? lines.join("\n") : "屏蔽与手动免检名单为空。");
      }
      if (op === "疑似鱼") {
        if (first === "清空") {
          this.transaction((db) => db.exec("DELETE FROM suspect_hits; DELETE FROM shield_activity; DELETE FROM shield_cooldown;"));
          return reply("已清空观察池和软冷却。硬屏蔽保持原样。");
        }
        const now = this.now();
        const rows = this.db.prepare(`SELECT h.*, c.until FROM suspect_hits h LEFT JOIN shield_cooldown c
          ON h.scope=c.scope AND h.subject=c.subject WHERE h.expires_at>? ORDER BY coalesce(c.until,0)>? DESC,h.updated_at DESC LIMIT 30`).all(now, now);
        const lines = rows.map((r) => `· 账号#${r.subject.slice(0, 8)} ${r.rule_id} ×${r.hits}（${r.reason}）${r.until > now ? "，软冷却中" : ""}`);
        return reply(lines.length ? lines.join("\n") : "观察池为空。");
      }
      if (op === "屏蔽规则") {
        const rules = this.listRules();
        if (["启用", "停用"].includes(first)) {
          const rule = rules.find((r) => r.ruleId === second);
          return reply(rule && this.setRule({ ...rule, enabled: first === "启用" }) ? `规则 ${rule.ruleId} 已${first}。` : "未修改规则，请核对规则号。");
        }
        return reply(rules.map((r) => `${r.ruleId} ${r.enabled ? "启用" : "停用"} · ${r.conditions.map((c) => REASONS[c.type]).join(r.logic === "AND" ? " 且 " : " 或 ")}`).join("\n"));
      }
      if (op === "屏蔽试判") {
        const sample = args.slice(0, 1500);
        const hits = this.matchRules({ evt: {}, scope: GLOBAL, menu: isMenu(sample, {}), fingerprint: signature(sample) });
        return reply(`试判（无实时事件历史）：${hits.map((r) => r.ruleId).join("、") || "暂无规则命中"}。`);
      }
    } catch { this.suspend(); return reply("屏蔽库暂不可用，操作未完成。"); }
    return reply("");
  }
}
