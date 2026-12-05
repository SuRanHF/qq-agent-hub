import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** SQLite-backed per-bot memory DB using Node 22+ built-in `node:sqlite`. */
export function openMemoryDb(file) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      layer TEXT NOT NULL,
      text TEXT NOT NULL,
      source TEXT,
      visibility TEXT NOT NULL DEFAULT 'shared',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memory_scope ON memory(scope, layer);
    CREATE INDEX IF NOT EXISTS idx_memory_time ON memory(created_at DESC);
  `);
  try {
    const cols = db.prepare("PRAGMA table_info(memory)").all().map((c) => c.name);
    if (!cols.includes("visibility")) db.exec("ALTER TABLE memory ADD COLUMN visibility TEXT NOT NULL DEFAULT 'shared'");
    if (!cols.includes("type")) db.exec("ALTER TABLE memory ADD COLUMN type TEXT NOT NULL DEFAULT 'fact'");
    if (!cols.includes("evidence")) db.exec("ALTER TABLE memory ADD COLUMN evidence TEXT");
  } catch {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_memory_vis ON memory(visibility, scope)"); } catch {}
  try { db.exec("CREATE INDEX IF NOT EXISTS idx_memory_type ON memory(type, created_at DESC)"); } catch {}

  const ins = db.prepare("INSERT INTO memory (scope, layer, text, source, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?)");
  const has = db.prepare("SELECT 1 FROM memory WHERE scope = ? AND layer = ? AND text = ? LIMIT 1");
  return {
    add(scope, layer, text, source = "", visibility = "shared", extra = {}) {
      const t = String(text).trim();
      if (!t) return false;
      if (has.get(scope, layer, t)) return false;
      ins.run(scope, layer, t, source, visibility === "private" ? "private" : "shared", Date.now());
      try {
        const type = String(extra?.type ?? "fact");
        const evidence = extra?.evidence ? String(extra.evidence).slice(0, 400) : null;
        db.prepare("UPDATE memory SET type = ?, evidence = ? WHERE scope = ? AND layer = ? AND text = ?").run(type, evidence, scope, layer, t);
      } catch {}
      return true;
    },
    recent(scope, layer, limit = 8) {
      return db.prepare("SELECT text, created_at FROM memory WHERE scope = ? AND layer = ? ORDER BY created_at DESC LIMIT ?").all(scope, layer, limit);
    },
    search(scope, q, limit = 6) {
      const like = "%" + String(q).replace(/[%_]/g, "") + "%";
      const rows = db.prepare(
        "SELECT id, text, layer, scope, visibility, created_at, type FROM memory " +
        "WHERE text LIKE ? AND (visibility = 'shared' OR scope = ?) ORDER BY created_at DESC LIMIT ?"
      ).all(like, scope, Math.max(limit * 4, 24));
      const halfLife = { rule: Infinity, preference: 180, fact: 90, episode: 30 };
      const now = Date.now();
      return rows.map((r) => {
        const type = String(r.type ?? "fact");
        const hl = halfLife[type] ?? 90;
        const days = Math.max(0, (now - Number(r.created_at ?? now)) / 86400_000);
        const decay = hl === Infinity ? 1 : Math.pow(0.5, days / hl);
        const weight = (type === "rule" ? 2 : type === "preference" ? 1.3 : 1) * decay;
        return { ...r, _w: weight };
      }).sort((a, b) => b._w - a._w).slice(0, limit);
    },
    listAll(scope, limit = 60) {
      return db.prepare("SELECT id, text, layer, scope, visibility, created_at FROM memory WHERE visibility = 'shared' OR scope = ? ORDER BY created_at DESC LIMIT ?").all(scope, limit);
    },
    removeById(id, scope) {
      const row = db.prepare("SELECT id, text FROM memory WHERE id = ? AND (scope = ? OR visibility = 'shared')").get(id, scope);
      if (!row) return null;
      db.prepare("DELETE FROM memory WHERE id = ?").run(row.id);
      return row;
    },
    removeLatest(scope) {
      const row = db.prepare("SELECT id, text FROM memory WHERE scope = ? ORDER BY id DESC LIMIT 1").get(scope);
      if (!row) return null;
      db.prepare("DELETE FROM memory WHERE id = ?").run(row.id);
      return row;
    },
    removeByKeyword(scope, q, limit = 5) {
      const like = "%" + String(q ?? "").replace(/[%_]/g, "") + "%";
      if (like === "%%") return [];
      const rows = db.prepare("SELECT id, text FROM memory WHERE text LIKE ? AND (scope = ? OR visibility = 'shared') ORDER BY id DESC LIMIT ?").all(like, scope, limit);
      for (const r of rows) db.prepare("DELETE FROM memory WHERE id = ?").run(r.id);
      return rows;
    },
    clearScope(scope) { return db.prepare("DELETE FROM memory WHERE scope = ?").run(scope).changes; },
    setVisibility(id, v) { return db.prepare("UPDATE memory SET visibility = ? WHERE id = ?").run(v === "shared" ? "shared" : "private", id).changes; },
    count() { return db.prepare("SELECT COUNT(*) AS n FROM memory").get().n; },
    stats() { return db.prepare("SELECT scope, layer, COUNT(*) AS n FROM memory GROUP BY scope, layer").all(); },
    close() { db.close(); },
  };
}
