import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

function formatClock(ms) {
  const d = new Date(Number(ms) || Date.now());
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function normalizeCmp(s) {
  return String(s ?? "").replace(/\s+/g, "").toLowerCase();
}

export function combineParsedText(parsed) {
  const txt = String(parsed?.text ?? "").trim();
  const ext = String(parsed?.extras ?? "").trim();
  if (!txt) return ext;
  if (!ext) return txt;
  const parts = ext.split(/\s+/).filter((p) => p && !txt.includes(p));
  return parts.length ? `${parts.join(" ")} ${txt}` : txt;
}

/** Shared persistent local group chat log (SQLite WAL) with per-bot incremental cursors. */
export class GroupHistory {
  constructor(dbFile = ":memory:", log = null) {
    this.dbFile = dbFile || ":memory:";
    this.log = log;
    this.warmedGroups = new Set();
    if (this.dbFile !== ":memory:") mkdirSync(dirname(this.dbFile), { recursive: true });
    this.db = new DatabaseSync(this.dbFile, { timeout: 3000 });
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS group_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        gid TEXT NOT NULL,
        msg_id TEXT NOT NULL DEFAULT '',
        uin TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL DEFAULT '',
        reply_to_id TEXT NOT NULL DEFAULT '',
        mentions_json TEXT NOT NULL DEFAULT '[]',
        is_bot INTEGER NOT NULL DEFAULT 0,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_gh_gid_seq ON group_messages(gid, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_gh_gid_mid ON group_messages(gid, msg_id);
      CREATE TABLE IF NOT EXISTS bot_group_cursors (
        bot_id TEXT NOT NULL,
        gid TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(bot_id, gid)
      );
    `);
  }

  record({ gid, msgId = "", uin = "", name = "", text = "", replyToId = "", mentions = [], isBot = false, at = Date.now() } = {}) {
    const g = String(gid ?? "").trim();
    const cleanText = String(text ?? "").trim();
    if (!g || !cleanText) return 0;

    const mid = msgId != null && String(msgId).trim() !== "" ? String(msgId).trim() : "";
    const u = String(uin ?? "").trim();
    const n = String(name ?? "").trim() || u;
    const rid = replyToId != null && String(replyToId).trim() !== "" ? String(replyToId).trim() : "";
    const mJson = JSON.stringify(Array.isArray(mentions) ? mentions.map(String) : []);
    const ts = Number(at) || Date.now();

    if (mid) {
      const existing = this.db.prepare("SELECT seq, text, name, reply_to_id FROM group_messages WHERE gid = ? AND msg_id = ? LIMIT 1").get(g, mid);
      if (existing) {
        const nextText = cleanText.length > String(existing.text ?? "").length ? cleanText : existing.text;
        const nextName = existing.name || n;
        const nextReply = existing.reply_to_id || rid;
        if (nextText !== existing.text || nextName !== existing.name || nextReply !== existing.reply_to_id) {
          this.db.prepare("UPDATE group_messages SET text = ?, name = ?, reply_to_id = ? WHERE seq = ?").run(nextText, nextName, nextReply, existing.seq);
        }
        return Number(existing.seq);
      }
    } else if (u) {
      const recentSame = this.db.prepare("SELECT seq, text FROM group_messages WHERE gid = ? AND uin = ? AND at >= ? ORDER BY seq DESC LIMIT 5").all(g, u, ts - 15_000);
      const cmp = normalizeCmp(cleanText);
      const hit = recentSame.find((r) => normalizeCmp(r.text) === cmp);
      if (hit) return Number(hit.seq);
    }

    const res = this.db.prepare(
      "INSERT INTO group_messages(gid, msg_id, uin, name, text, reply_to_id, mentions_json, is_bot, at) VALUES (?,?,?,?,?,?,?,?,?)"
    ).run(g, mid, u, n, cleanText.slice(0, 1500), rid, mJson, isBot ? 1 : 0, ts);
    const seq = Number(res.lastInsertRowid);

    const cnt = Number(this.db.prepare("SELECT COUNT(*) AS c FROM group_messages WHERE gid = ?").get(g)?.c ?? 0);
    if (cnt > 3000) {
      this.db.prepare("DELETE FROM group_messages WHERE gid = ? AND seq <= (SELECT seq FROM group_messages WHERE gid = ? ORDER BY seq DESC LIMIT 1 OFFSET 3000)").run(g, g);
    }
    return seq;
  }

  recordIncomingEvent(evt, parsed, { floor, director, selfId = "", shield } = {}) {
    if (!evt?.group_id) return 0;
    const g = String(evt.group_id);
    const uin = String(evt.user_id ?? "");
    if (uin && shield?.checkSender?.(uin, g)?.blocked) return 0;

    const text = combineParsedText(parsed);
    if (!text) return 0;

    const fam = floor?.member?.(uin);
    const name = fam?.name || String(evt?.sender?.card || evt?.sender?.nickname || uin || "群友").trim();
    const isBot = Boolean(fam?.bot || (selfId && uin === String(selfId)) || director?.isSiblingUin?.(uin, selfId));
    const ts = evt.time ? (Number(evt.time) < 1e12 ? Number(evt.time) * 1000 : Number(evt.time)) : Date.now();
    return this.record({
      gid: g, msgId: evt.message_id, uin, name, text,
      replyToId: parsed?.replyId, mentions: parsed?.mentions ?? [], isBot, at: ts,
    });
  }

  enrichEvent(gid, msgId, voiceTranscripts = [], imageDescs = []) {
    const g = String(gid ?? "").trim();
    const mid = msgId != null ? String(msgId).trim() : "";
    if (!g || !mid) return false;
    const row = this.db.prepare("SELECT seq, text FROM group_messages WHERE gid = ? AND msg_id = ? LIMIT 1").get(g, mid);
    if (!row) return false;
    let cur = String(row.text ?? "");
    const additions = [];
    for (const vt of voiceTranscripts ?? []) {
      const clean = String(vt ?? "").trim();
      if (clean && !cur.includes(clean)) additions.push(`[语音转文字] ${clean}`);
    }
    for (const desc of imageDescs ?? []) {
      const clean = String(desc ?? "").trim();
      if (clean && !cur.includes(clean)) additions.push(`[图里] ${clean}`);
    }
    if (!additions.length) return false;
    cur = `${cur} ${additions.join(" ")}`.trim().slice(0, 1500);
    this.db.prepare("UPDATE group_messages SET text = ? WHERE seq = ?").run(cur, row.seq);
    return true;
  }

  lookupMessage(gid, msgId) {
    const g = String(gid ?? "").trim(), mid = msgId != null ? String(msgId).trim() : "";
    if (!g || !mid) return null;
    return this.db.prepare("SELECT uin, name, text FROM group_messages WHERE gid = ? AND msg_id = ? LIMIT 1").get(g, mid) ?? null;
  }

  resolveName(gid, uin) {
    const g = String(gid ?? "").trim(), u = String(uin ?? "").trim();
    if (!g || !u) return "";
    const row = this.db.prepare("SELECT name FROM group_messages WHERE gid = ? AND uin = ? AND name != '' ORDER BY seq DESC LIMIT 1").get(g, u);
    return String(row?.name ?? "").trim();
  }

  recentNonBotMembers(gid, limit = 30) {
    const g = String(gid ?? "").trim();
    if (!g) return [];
    const rows = this.db.prepare(
      "SELECT uin, MAX(name) AS name FROM group_messages WHERE gid = ? AND is_bot = 0 AND name != '' GROUP BY uin ORDER BY MAX(seq) DESC LIMIT ?"
    ).all(g, Math.max(1, Math.min(80, Number(limit) || 30)));
    return rows.map((r) => ({ uin: String(r.uin), name: String(r.name).trim() })).filter((x) => x.name);
  }

  #resolveReplySnippet(gid, replyToId) {
    if (!replyToId) return "";
    const hit = this.lookupMessage(gid, replyToId);
    if (!hit) return "";
    const snip = String(hit.text ?? "").replace(/\s+/g, " ").trim().slice(0, 18);
    return snip ? `（回复${hit.name || "对方"}：「${snip}」）` : "";
  }

  #formatMentions(gid, mentionsJson, nameResolver = null) {
    let arr = [];
    try { arr = JSON.parse(mentionsJson || "[]"); } catch {}
    if (!Array.isArray(arr) || !arr.length) return "";
    const labels = [];
    for (const raw of arr.slice(0, 4)) {
      const u = String(raw ?? "").trim();
      if (!u) continue;
      if (u === "all") { labels.push("全体成员"); continue; }
      const nm = String(nameResolver?.(u) || this.resolveName(gid, u) || "").trim();
      labels.push(nm || `尾号${u.slice(-4)}`);
    }
    return labels.length ? `（@${labels.join("、@")}）` : "";
  }

  #formatRow(row, selfName = "", nameResolver = null) {
    const who = selfName && row.name === selfName ? selfName : (row.name || row.uin || "群友");
    const atTag = this.#formatMentions(row.gid, row.mentions_json, nameResolver);
    const replyTag = row.reply_to_id ? this.#resolveReplySnippet(row.gid, row.reply_to_id) : "";
    const clean = String(row.text ?? "").replace(/\s+/g, " ").trim().slice(0, 220);
    return `[${formatClock(row.at)}] ${who}${atTag}${replyTag}: ${clean}`;
  }

  getPromptWindow({ gid, botId = "", selfName = "", hasEngineSession = false, maxDelta = 25, maxCold = 25, overlap = 3, excludeMsgId = "", nameResolver = null } = {}) {
    const g = String(gid ?? "").trim();
    if (!g) return { text: "", latestSeq: 0, count: 0, mode: "empty" };
    const bId = String(botId ?? "").trim();
    const maxSeqRow = this.db.prepare("SELECT MAX(seq) AS m FROM group_messages WHERE gid = ?").get(g);
    const latestSeq = Number(maxSeqRow?.m ?? 0);
    if (!latestSeq) return { text: "", latestSeq: 0, count: 0, mode: "empty" };

    const exId = excludeMsgId != null ? String(excludeMsgId).trim() : "";
    const cursor = bId ? Number(this.db.prepare("SELECT last_seq FROM bot_group_cursors WHERE bot_id = ? AND gid = ?").get(bId, g)?.last_seq ?? 0) : 0;
    const isDelta = Boolean(hasEngineSession && cursor > 0);

    let rows = [];
    let headerNote = "";
    if (isDelta) {
      const fresh = this.db.prepare("SELECT * FROM group_messages WHERE gid = ? AND seq > ? AND msg_id != ? ORDER BY seq DESC LIMIT ?")
        .all(g, cursor, exId, maxDelta).reverse();
      const needOverlap = Math.min(overlap, Math.max(0, maxDelta - fresh.length));
      const head = needOverlap > 0
        ? this.db.prepare("SELECT * FROM group_messages WHERE gid = ? AND seq <= ? AND msg_id != ? ORDER BY seq DESC LIMIT ?")
          .all(g, cursor, exId, needOverlap).reverse()
        : [];
      rows = [...head, ...fresh];
      headerNote = fresh.length
        ? `（仅补齐你上次之后新增的 ${fresh.length} 条群聊，前面少量衔接）`
        : "（近几条轻衔接；更早记录可用 group_history_recent / group_history_search 查）";
    } else {
      rows = this.db.prepare("SELECT * FROM group_messages WHERE gid = ? AND msg_id != ? ORDER BY seq DESC LIMIT ?")
        .all(g, exId, maxCold).reverse();
      headerNote = `（最近 ${rows.length} 条本地群聊记录）`;
    }

    if (!rows.length) return { text: "", latestSeq, count: 0, mode: isDelta ? "delta" : "cold" };
    const lines = rows.map((r) => this.#formatRow(r, selfName, nameResolver));
    const whoMark = selfName || "你";
    return {
      text: `【群里最近对话${headerNote} · 标有「${whoMark}」的是你说的，其余是别人说的】\n${lines.join("\n")}`,
      latestSeq,
      count: rows.length,
      mode: isDelta ? "delta" : "cold",
    };
  }

  markCursor(botId, gid, seq) {
    const bId = String(botId ?? "").trim(), g = String(gid ?? "").trim(), s = Number(seq ?? 0);
    if (!bId || !g || !Number.isFinite(s) || s <= 0) return;
    this.db.prepare(`
      INSERT INTO bot_group_cursors(bot_id, gid, last_seq, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(bot_id, gid) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq), updated_at = excluded.updated_at
    `).run(bId, g, s, Date.now());
  }

  resetCursor(botId, gid) {
    const bId = String(botId ?? "").trim(), g = String(gid ?? "").trim();
    if (!bId || !g) return;
    this.db.prepare("DELETE FROM bot_group_cursors WHERE bot_id = ? AND gid = ?").run(bId, g);
  }

  recent(gid, limit = 25) {
    const g = String(gid ?? "").trim();
    const lim = Math.max(1, Math.min(50, Number(limit) || 25));
    if (!g) return [];
    const rows = this.db.prepare("SELECT * FROM group_messages WHERE gid = ? ORDER BY seq DESC LIMIT ?").all(g, lim).reverse();
    return rows.map((r) => ({ ...r, line: this.#formatRow(r) }));
  }

  search(gid, { query = "", speaker = "", limit = 15 } = {}) {
    const g = String(gid ?? "").trim();
    const lim = Math.max(1, Math.min(30, Number(limit) || 15));
    if (!g) return [];
    const q = String(query ?? "").trim();
    const sp = String(speaker ?? "").trim();
    if (!q && !sp) return this.recent(g, lim);

    let sql = "SELECT * FROM group_messages WHERE gid = ?";
    const args = [g];
    if (q) { sql += " AND text LIKE ?"; args.push(`%${q}%`); }
    if (sp) { sql += " AND name LIKE ?"; args.push(`%${sp}%`); }
    sql += " ORDER BY seq DESC LIMIT ?";
    args.push(lim);
    return this.db.prepare(sql).all(...args).reverse().map((r) => ({ ...r, line: this.#formatRow(r) }));
  }

  async warmUpForBot(bot, parseMessageFn) {
    if (!bot?.transport?.connected || !bot?.transport?.sendAction) return 0;
    const pol = bot.config?.policy ?? {};
    const candidates = new Set([
      ...Object.keys(pol.groups ?? {}),
      ...(Array.isArray(pol.allowGroups) ? pol.allowGroups : []),
      ...(Array.isArray(pol.openGroups) ? pol.openGroups : []),
    ].map(String).filter((g) => /^\d{4,}$/.test(g)));

    let imported = 0;
    for (const gid of candidates) {
      if (this.warmedGroups.has(gid)) continue;
      this.warmedGroups.add(gid);
      try {
        const res = await bot.transport.sendAction("get_group_msg_history", { group_id: Number(gid), count: 35 });
        const msgs = Array.isArray(res?.data?.messages) ? res.data.messages : (Array.isArray(res?.data) ? res.data : []);
        for (const m of msgs) {
          const evt = { ...m, group_id: m.group_id ?? gid };
          const parsed = typeof parseMessageFn === "function"
            ? parseMessageFn(evt, bot.selfId)
            : { text: String(m.raw_message ?? ""), extras: "", mentions: [], replyId: null };
          const seq = this.recordIncomingEvent(evt, parsed, { floor: bot.floor, director: bot.hub?.director, selfId: bot.selfId, shield: bot.hub?.shield });
          if (seq > 0) imported += 1;
        }
      } catch {}
    }
    if (imported > 0) this.log?.info?.(`group-history warmed ${imported} messages`);
    return imported;
  }

  close() { try { this.db.close(); } catch {} }
}
