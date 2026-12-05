import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export class GomokuStore {
  constructor(file) {
    this.file = file && file !== ":memory:" ? resolve(file) : ":memory:";
    if (this.file !== ":memory:") mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.file);
    this.db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS gomoku_game (
        scope TEXT PRIMARY KEY, room TEXT UNIQUE, body TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gomoku_lock (
        scope TEXT PRIMARY KEY, token TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gomoku_seen (
        event TEXT PRIMARY KEY, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gomoku_group (
        gid TEXT PRIMARY KEY, allow_guest INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gomoku_cooldown (
        uin TEXT PRIMARY KEY, until INTEGER NOT NULL
      );
    `);
  }

  read(scope) {
    const row = this.db.prepare("SELECT body FROM gomoku_game WHERE scope=?").get(scope);
    if (row) return JSON.parse(row.body);
    if (/^g:\d+$/.test(String(scope ?? ""))) {
      const sub = this.db.prepare("SELECT body FROM gomoku_game WHERE scope LIKE ? ORDER BY rowid ASC LIMIT 1").get(`${scope}:%`);
      if (sub) return JSON.parse(sub.body);
    }
    return null;
  }

  room(id) {
    return this.db.prepare("SELECT scope FROM gomoku_game WHERE room=?").get(id)?.scope ?? null;
  }

  list() {
    return this.db.prepare("SELECT body FROM gomoku_game").all().map(({ body }) => JSON.parse(body));
  }

  listGroup(gid) {
    const g = String(gid ?? "");
    if (!g) return [];
    return this.db.prepare("SELECT body FROM gomoku_game WHERE scope=? OR scope LIKE ?")
      .all(`g:${g}`, `g:${g}:%`)
      .map(({ body }) => JSON.parse(body))
      .filter((m) => m && !m.ended);
  }

  save(match, token) {
    const result = this.db.prepare(`
      INSERT INTO gomoku_game(scope,room,body)
      SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM gomoku_lock WHERE scope=? AND token=?)
      ON CONFLICT(scope) DO UPDATE SET room=excluded.room, body=excluded.body
    `).run(match.scope, match.roomId || null, JSON.stringify(match), match.scope, token);
    return result.changes !== 0;
  }

  clear(scope, token) {
    return this.db.prepare(`
      DELETE FROM gomoku_game WHERE scope=? AND EXISTS (SELECT 1 FROM gomoku_lock WHERE scope=? AND token=?)
    `).run(scope, scope, token).changes !== 0;
  }

  lock(scope, now) {
    const token = randomUUID();
    const result = this.db.prepare(`
      INSERT INTO gomoku_lock(scope,token,expires) VALUES (?,?,?)
      ON CONFLICT(scope) DO UPDATE SET token=excluded.token,expires=excluded.expires
      WHERE gomoku_lock.expires<=?
    `).run(scope, token, now + 120_000, now);
    return result.changes ? token : null;
  }

  unlock(scope, token) { this.db.prepare("DELETE FROM gomoku_lock WHERE scope=? AND token=?").run(scope, token); }

  markEvent(event, now) {
    if (!event) return true;
    return this.db.prepare(`
      INSERT INTO gomoku_seen(event,expires) VALUES (?,?)
      ON CONFLICT(event) DO UPDATE SET expires=excluded.expires WHERE gomoku_seen.expires<=?
    `).run(event, now + 86_400_000, now).changes > 0;
  }

  allowGuests(gid) { return this.db.prepare("SELECT allow_guest FROM gomoku_group WHERE gid=?").get(gid)?.allow_guest !== 0; }

  setGuests(gid, allowed) {
    this.db.prepare("INSERT INTO gomoku_group(gid,allow_guest) VALUES (?,?) ON CONFLICT(gid) DO UPDATE SET allow_guest=excluded.allow_guest")
      .run(gid, Number(allowed));
  }

  cooldown(uin) { return this.db.prepare("SELECT until FROM gomoku_cooldown WHERE uin=?").get(uin)?.until ?? 0; }

  clearCooldown(uin) { this.db.prepare("DELETE FROM gomoku_cooldown WHERE uin=?").run(String(uin)); }

  setCooldown(uin, until) {
    this.db.prepare("INSERT INTO gomoku_cooldown(uin,until) VALUES (?,?) ON CONFLICT(uin) DO UPDATE SET until=excluded.until").run(uin, until);
  }

  trim(now) {
    this.db.prepare("DELETE FROM gomoku_seen WHERE expires<=?").run(now);
    this.db.prepare("DELETE FROM gomoku_cooldown WHERE until<=?").run(now);
  }

  close() { this.db.close(); }
}
