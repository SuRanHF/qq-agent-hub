import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Shared SQLite long-term memory database across all bots in a hub.
 * Supports `family` (hub-wide visible) and `whisper`/`private` (bot-specific) visibility.
 */
export class FamilyMemory {
  constructor({ hubDataDir, bots = [], ownerTitle = "主人", log } = {}) {
    this.dbFile = hubDataDir ? join(hubDataDir, "family-memory.db") : ":memory:";
    this.bots = bots;
    this.ownerTitle = ownerTitle;
    this.log = log;
    if (this.dbFile !== ":memory:") mkdirSync(dirname(this.dbFile), { recursive: true });
    this.db = new DatabaseSync(this.dbFile);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS family_memory (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        scope_label TEXT NOT NULL DEFAULT '',
        bot_id TEXT NOT NULL,
        visibility TEXT NOT NULL DEFAULT 'family',
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_fm_scope ON family_memory(scope, created_at);
    `);
  }

  botDisplayName(botId) {
    const hit = this.bots.find((b) => String(b.id) === String(botId));
    return hit?.displayName || String(botId || "bot");
  }

  add({ scope = "global", scopeLabel = "", botId = "bot1", visibility = "family", text = "" } = {}) {
    const clean = String(text ?? "").trim().replace(/\s+/g, " ");
    if (!clean) return null;
    const vis = visibility === "whisper" || visibility === "private" ? "whisper" : "family";
    const info = this.db
      .prepare("INSERT INTO family_memory (scope, scope_label, bot_id, visibility, text, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(String(scope || "global"), String(scopeLabel || ""), String(botId || "bot1"), vis, clean.slice(0, 1000), Date.now());
    return { id: Number(info.lastInsertRowid), scope, scopeLabel, botId, visibility: vis, text: clean };
  }

  list({ scope = "", botId = "", visibility = "", q = "", limit = 100 } = {}) {
    const where = [];
    const args = [];
    if (scope) { where.push("scope = ?"); args.push(String(scope)); }
    if (botId) { where.push("bot_id = ?"); args.push(String(botId)); }
    if (visibility) {
      const v = visibility === "private" ? "whisper" : visibility;
      where.push("visibility = ?");
      args.push(v);
    }
    if (q) {
      where.push("(text LIKE ? OR scope LIKE ? OR scope_label LIKE ?)");
      const pat = `%${q}%`;
      args.push(pat, pat, pat);
    }
    const sql = `SELECT id, scope, scope_label, bot_id, visibility, text, created_at FROM family_memory${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...args, Math.max(1, Math.min(500, Number(limit) || 100)));
    const total = this.db.prepare("SELECT COUNT(*) AS n FROM family_memory").get().n;
    return {
      total,
      items: rows.map((r) => ({ ...r, scopeLabel: r.scope_label || r.scope })),
      scopes: this.scopes(),
    };
  }

  scopes() {
    return this.db
      .prepare("SELECT scope, MAX(scope_label) AS label, COUNT(*) AS count FROM family_memory GROUP BY scope ORDER BY count DESC")
      .all()
      .map((r) => ({ scope: r.scope, label: r.label || r.scope, count: r.count }));
  }

  remove(id) {
    const n = Number(id);
    if (!Number.isFinite(n) || n <= 0) return false;
    return this.db.prepare("DELETE FROM family_memory WHERE id = ?").run(n).changes > 0;
  }

  formatForPrompt({ scope = "", botId = "", limit = 8 } = {}) {
    const rows = this.db
      .prepare(
        "SELECT bot_id, visibility, text FROM family_memory WHERE (scope = ? OR scope = 'global') AND (visibility = 'family' OR bot_id = ?) ORDER BY id DESC LIMIT ?"
      )
      .all(String(scope || ""), String(botId || ""), Math.max(1, Math.min(20, Number(limit) || 8)));
    if (!rows.length) return "";
    const lines = rows.reverse().map((r) => {
      const who = this.botDisplayName(r.bot_id);
      const tag = r.visibility === "family" ? "共享" : "私密";
      return `- [${tag}/${who}] ${r.text}`;
    });
    return "【跨机器人共享记忆】\n" + lines.join("\n");
  }

  close() {
    try { this.db.close(); } catch {}
  }
}
