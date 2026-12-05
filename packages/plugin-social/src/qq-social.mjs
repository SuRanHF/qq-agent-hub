import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const APPROVAL_PHRASE_RE = /^(同意|通过|批准|拒绝|拒了|不加|拒绝申请)\s*(?:#?(\d+))?(?:\s*(好友|群|加群))?[。！!~～\s]*$/i;

/**
 * Pure OneBot v11 Social Request & Friend/Group Manager.
 * Zero dependency on any private protocol RPC or kernel packet injection.
 */
export class SocialManager {
  constructor({
    dbFile,
    bots = [],
    familyFile = "",
    ownerUin = "",
    ownerTitle = "主人",
    salon = null,
    approveDelayMs = 1_500,
    clock = Date.now,
    log = null,
  } = {}) {
    this.dbFile = dbFile || ":memory:";
    this.bots = bots;
    this.familyFile = familyFile;
    this.ownerUin = String(ownerUin ?? "");
    this.ownerTitle = ownerTitle || "主人";
    this.salon = salon;
    this.approveDelayMs = Number(approveDelayMs ?? 1_500);
    this.clock = clock;
    this.log = log;
    this.lastPollAt = 0;
    this.closed = false;

    if (this.dbFile !== ":memory:") mkdirSync(dirname(this.dbFile), { recursive: true });
    this.db = new DatabaseSync(this.dbFile);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS social_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id TEXT NOT NULL,
        bot_name TEXT NOT NULL,
        req_kind TEXT NOT NULL,
        flag TEXT NOT NULL,
        sub_type TEXT NOT NULL DEFAULT '',
        user_id TEXT NOT NULL,
        user_nick TEXT NOT NULL DEFAULT '',
        group_id TEXT NOT NULL DEFAULT '',
        group_name TEXT NOT NULL DEFAULT '',
        comment TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS social_settings (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_soc_dedup ON social_requests(bot_id, req_kind, flag);
    `);
  }

  getPolicy() {
    try {
      const row = this.db.prepare("SELECT v FROM social_settings WHERE k = 'friend_policy'").get();
      if (row && ["trusted_auto", "ask_all", "all_auto"].includes(row.v)) return row.v;
    } catch {}
    return "trusted_auto";
  }

  setPolicy(policy) {
    const v = ["trusted_auto", "ask_all", "all_auto"].includes(policy) ? policy : "trusted_auto";
    this.db.prepare("INSERT OR REPLACE INTO social_settings(k, v) VALUES ('friend_policy', ?)").run(v);
    return v;
  }

  #readFamilyMembers() {
    try {
      if (!this.familyFile || !existsSync(this.familyFile)) return [];
      const j = JSON.parse(readFileSync(this.familyFile, "utf8").replace(/^\uFEFF/, ""));
      return Array.isArray(j?.members) ? j.members : [];
    } catch {
      return [];
    }
  }

  isTrustedUser(bot, userId) {
    const uid = String(userId ?? "").trim();
    if (!uid) return { trusted: false, label: "" };
    const owner = String(bot?.config?.policy?.owner || this.ownerUin || "");
    if (owner && uid === owner) return { trusted: true, label: this.ownerTitle };
    const peer = this.bots.find((b) => String(b.selfId || "") === uid);
    if (peer) return { trusted: true, label: peer.displayName || peer.id };
    const fam = this.#readFamilyMembers().find((m) => String(m?.uin || "") === uid);
    if (fam) return { trusted: true, label: fam.name || fam.role || "" };
    const allow = Array.isArray(bot?.config?.policy?.allowUsers) ? bot.config.policy.allowUsers.map(String) : [];
    if (allow.includes(uid)) return { trusted: true, label: "" };
    return { trusted: false, label: "" };
  }

  async #resolveNames(bot, userId, groupId) {
    let nick = "", gname = "";
    const uid = String(userId ?? "").trim();
    const gid = String(groupId ?? "").trim();
    if (uid && bot?.transport?.sendAction) {
      try {
        const sr = await bot.transport.sendAction("get_stranger_info", { user_id: Number(uid) });
        nick = String(sr?.data?.nick || sr?.data?.nickname || "").trim();
      } catch {}
    }
    if (gid && bot?.transport?.sendAction) {
      try {
        const gr = await bot.transport.sendAction("get_group_info", { group_id: Number(gid) });
        gname = String(gr?.data?.group_name || "").trim();
      } catch {}
    }
    return { nick, gname };
  }

  async handleRequestEvent(bot, evt) {
    if (this.closed || !bot || evt?.post_type !== "request") return false;
    const reqKind = evt.request_type === "group" ? "group" : evt.request_type === "friend" ? "friend" : "";
    if (!reqKind || !evt.flag) return false;
    return this.#ingestRequest(bot, {
      reqKind,
      flag: String(evt.flag),
      subType: String(evt.sub_type || (reqKind === "group" ? "invite" : "")),
      userId: String(evt.user_id || ""),
      groupId: evt.group_id ? String(evt.group_id) : "",
      comment: String(evt.comment || "").trim(),
      presetNick: "",
    });
  }

  async #ingestRequest(bot, { reqKind, flag, subType, userId, groupId, comment, presetNick }) {
    const existing = this.db.prepare("SELECT id, status FROM social_requests WHERE bot_id = ? AND req_kind = ? AND flag = ?")
      .get(bot.id, reqKind, flag);
    if (existing) return false;

    const { trusted, label } = this.isTrustedUser(bot, userId);
    const resolved = await this.#resolveNames(bot, presetNick ? "" : userId, groupId);
    const userNick = label || presetNick || resolved.nick || userId;
    const groupName = resolved.gname || groupId;
    const now = this.clock();

    const ins = this.db.prepare(`
      INSERT INTO social_requests(bot_id, bot_name, req_kind, flag, sub_type, user_id, user_nick, group_id, group_name, comment, status, decided_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', '', ?, ?)
    `).run(bot.id, bot.displayName || bot.id, reqKind, flag, subType, userId, userNick, groupId, groupName, comment, now, now);
    const reqId = Number(ins.lastInsertRowid);

    const policy = this.getPolicy();
    const canAutoGroup = reqKind === "group" && subType === "invite" && trusted;
    const canAutoFriend = (reqKind === "friend" || reqKind === "doubt_friend") && trusted;
    const shouldAuto = policy === "all_auto" || (policy === "trusted_auto" && (canAutoGroup || canAutoFriend));

    if (shouldAuto) {
      if (this.approveDelayMs > 0) await new Promise((r) => setTimeout(r, this.approveDelayMs));
      await this.decideRequest(reqId, true, trusted ? "auto-trusted" : "auto-all");
      return true;
    }

    const owner = String(bot?.config?.policy?.owner || this.ownerUin || "");
    if (owner && bot.sender?.sendText) {
      const kindText = reqKind === "group"
        ? (subType === "invite" ? `邀请我进群「${groupName}」（群号：${groupId}）` : `申请加入群「${groupName}」（群号：${groupId}）`)
        : (reqKind === "doubt_friend" ? "好友申请（过滤箱）" : "好友申请");
      const msg = [
        `${this.ownerTitle}，有人发来${kindText}（#${reqId}）`,
        `· 对方：${userNick}（QQ：${userId}）`,
        comment ? `· 验证留言：${comment}` : "",
        `回复「同意 #${reqId}」或「拒绝 #${reqId}」即可处理`,
      ].filter(Boolean).join("\n");
      await bot.sender.sendText({ user_id: Number(owner) }, "private", msg).catch(() => {});
    }
    return true;
  }

  async decideRequest(id, approve = true, decidedBy = "owner") {
    const row = this.db.prepare("SELECT * FROM social_requests WHERE id = ?").get(Number(id));
    if (!row) return { ok: false, error: "未找到该申请编号" };
    if (row.status !== "pending") return { ok: true, already: row.status, row };

    const bot = this.bots.find((b) => b.id === row.bot_id);
    if (!bot?.transport?.sendAction) return { ok: false, error: `${row.bot_name} 当前未连接` };

    if (row.req_kind === "outbound_friend" || row.req_kind === "outbound_group") {
      if (!approve) {
        this.db.prepare("UPDATE social_requests SET status = 'rejected', decided_by = ?, updated_at = ? WHERE id = ?")
          .run(decidedBy, this.clock(), row.id);
        return { ok: true, status: "rejected", row: { ...row, status: "rejected" } };
      }
      const owner = String(bot?.config?.policy?.owner || this.ownerUin || "");
      if (row.req_kind === "outbound_friend" && owner && bot.sender?.sendMessage) {
        await bot.sender.sendText?.({ user_id: Number(owner) }, "private", `标准 OneBot v11 不直接主动发起加好友请求，已发送「${row.user_nick || row.user_id}」的推荐名片卡：`).catch(() => {});
        const cr = await bot.sender.sendMessage({ user_id: Number(owner) }, "private", [{ type: "contact", data: { type: "qq", id: String(row.user_id) } }]).catch(() => null);
        const sentCard = Boolean(cr && cr.status !== "failed" && (cr.retcode ?? 0) === 0);
        const st = sentCard ? "card_sent" : "failed";
        this.db.prepare("UPDATE social_requests SET status = ?, decided_by = ?, updated_at = ? WHERE id = ?").run(st, decidedBy, this.clock(), row.id);
        return { ok: sentCard, status: st, fallbackCardSent: sentCard, error: sentCard ? "已发送推荐名片卡供客户端添加" : "发送名片失败" };
      }
      this.db.prepare("UPDATE social_requests SET status = 'failed', decided_by = ?, updated_at = ? WHERE id = ?").run(decidedBy, this.clock(), row.id);
      return { ok: false, status: "failed", error: "标准 OneBot v11 协议不支持主动发加群包，请在客户端处理" };
    }

    let res;
    if (row.req_kind === "friend") {
      res = await bot.transport.sendAction("set_friend_add_request", { flag: row.flag, approve: Boolean(approve) }).catch((e) => ({ status: "failed", wording: e.message }));
    } else if (row.req_kind === "doubt_friend") {
      res = await bot.transport.sendAction("set_doubt_friends_add_request", { flag: row.flag, approve: Boolean(approve) }).catch((e) => ({ status: "failed", wording: e.message }));
      if (res?.status === "failed" || (res?.retcode ?? 0) !== 0) {
        const fb = await bot.transport.sendAction("set_friend_add_request", { flag: row.flag, approve: Boolean(approve) }).catch(() => null);
        if (fb && fb.status !== "failed" && (fb.retcode ?? 0) === 0) res = fb;
      }
    } else if (row.req_kind === "group") {
      res = await bot.transport.sendAction("set_group_add_request", {
        flag: row.flag, sub_type: row.sub_type || "invite", approve: Boolean(approve), reason: approve ? "" : "暂不通过",
      }).catch((e) => ({ status: "failed", wording: e.message }));
    }

    const ok = res?.status !== "failed" && (res?.retcode ?? 0) === 0;
    if (!ok) {
      if (row.req_kind === "doubt_friend") {
        const archStatus = approve ? "expired" : "rejected";
        this.db.prepare("UPDATE social_requests SET status = ?, decided_by = ?, updated_at = ? WHERE id = ?").run(archStatus, decidedBy, this.clock(), row.id);
        if (!approve) return { ok: true, status: "rejected", localArchived: true, row: { ...row, status: "rejected" } };
        return { ok: false, expired: true, error: "该过滤箱申请已过期失效，已自动归档" };
      }
      return { ok: false, error: String(res?.wording || res?.message || "OneBot 返回失败") };
    }

    const nextStatus = approve ? "approved" : "rejected";
    this.db.prepare("UPDATE social_requests SET status = ?, decided_by = ?, updated_at = ? WHERE id = ?").run(nextStatus, decidedBy, this.clock(), row.id);

    if (approve) {
      if ((row.req_kind === "friend" || row.req_kind === "doubt_friend") && row.user_id) {
        const { label } = this.isTrustedUser(bot, row.user_id);
        if (label) await bot.transport.sendAction("set_friend_remark", { user_id: Number(row.user_id), remark: label }).catch(() => {});
      }
      this.salon?.refreshTopology?.({ force: true }).catch(() => {});
    }
    this.log?.info?.(`social request #${row.id} (${row.bot_id} ${row.req_kind}) -> ${nextStatus}`);
    return { ok: true, status: nextStatus, row: { ...row, status: nextStatus } };
  }

  /** 发送所有在线机器人的标准 OneBot 推荐名片卡，方便手机端互加好友。 */
  async sendBotContactCards({ groupId = "" } = {}) {
    const connected = this.bots.filter((b) => b?.transport?.connected && b?.selfId && b?.sender?.sendMessage);
    if (!connected.length) return { ok: false, error: "当前没有在线的机器人" };

    const gid = String(groupId ?? "").trim();
    const owner = String(this.ownerUin || connected[0]?.config?.policy?.owner || "");
    if (!gid && !owner) return { ok: false, error: `未配置${this.ownerTitle} QQ 号或目标群号` };

    const senderBot = connected[0];
    const kind = gid ? "group" : "private";
    const target = gid ? { group_id: Number(gid) } : { user_id: Number(owner) };

    await senderBot.sender.sendText?.(target, kind, "已发送在线机器人的推荐名片卡，点开即可一键加好友：").catch(() => {});

    let sentCount = 0;
    for (const b of connected) {
      try {
        const res = await senderBot.sender.sendMessage(target, kind, [{ type: "contact", data: { type: "qq", id: String(b.selfId) } }]);
        if (res?.status !== "failed" && (res?.retcode ?? 0) === 0) sentCount += 1;
      } catch {}
    }
    return { ok: sentCount > 0, sentCount, targetKind: kind };
  }

  async sendSisterContactCards(opts = {}) {
    return this.sendBotContactCards(opts);
  }

  async handleOwnerApprovalText(bot, rawText, ctx) {
    if (!ctx?.perm?.isOwner || ctx?.kind !== "private") return false;
    const cleanText = String(rawText ?? "").trim();
    if (/^(?:发互加名片|发名片|机器人名片)[。！!~～]*$/.test(cleanText)) {
      const r = await this.sendBotContactCards();
      if (!r.ok) await bot.sender.sendText(ctx.target, ctx.kind, `发送名片失败：${r.error || "未知错误"}`);
      return true;
    }
    const m = cleanText.match(APPROVAL_PHRASE_RE);
    if (!m) return false;
    const approve = !/^(?:拒绝|拒了|不加|拒绝申请)$/i.test(m[1]);
    const idArg = m[2] ? Number(m[2]) : null;
    let targetRow = null;
    if (idArg) {
      targetRow = this.db.prepare("SELECT * FROM social_requests WHERE id = ?").get(idArg);
    } else {
      const kindFilter = m[3] ? (m[3].includes("群") ? "AND req_kind = 'group'" : "AND req_kind IN ('friend','doubt_friend')") : "";
      targetRow = this.db.prepare(`SELECT * FROM social_requests WHERE status = 'pending' AND bot_id = ? ${kindFilter} ORDER BY id DESC LIMIT 1`).get(bot.id)
        ?? this.db.prepare(`SELECT * FROM social_requests WHERE status = 'pending' ${kindFilter} ORDER BY id DESC LIMIT 1`).get();
    }
    if (!targetRow) return false;
    const res = await this.decideRequest(targetRow.id, approve, "owner-chat");
    const tip = res.ok
      ? `好，已${approve ? "通过" : "拒绝"} #${targetRow.id}（${targetRow.user_nick || targetRow.user_id}）${res.localArchived ? "（已归档）" : ""}。`
      : `处理 #${targetRow.id} 失败：${res.error}`;
    await bot.sender.sendText(ctx.target, ctx.kind, tip);
    return true;
  }

  async pollDoubtFriends(now = this.clock()) {
    if (this.closed) return 0;
    if (now - this.lastPollAt < 120_000) return 0;
    return this.pollDoubtFriendsNow();
  }

  async pollDoubtFriendsNow({ maxAgeDays = 7 } = {}) {
    this.lastPollAt = this.clock();
    const nowSec = Math.floor(this.lastPollAt / 1000);
    let count = 0;
    for (const bot of this.bots) {
      if (!bot?.transport?.connected || !bot?.transport?.sendAction) continue;
      try {
        const res = await bot.transport.sendAction("get_doubt_friends_add_request", { count: 20 });
        const list = Array.isArray(res?.data) ? res.data : [];
        for (const item of list) {
          if (!item?.uid || !item?.user_id) continue;
          const reqTs = Number(item.reqTime || 0);
          if (reqTs > 0 && (nowSec - reqTs) > maxAgeDays * 86_400) continue;
          const added = await this.#ingestRequest(bot, {
            reqKind: "doubt_friend",
            flag: String(item.uid),
            subType: String(item.source || ""),
            userId: String(item.user_id),
            groupId: "",
            comment: String(item.reason || item.source || "").trim(),
            presetNick: String(item.nick || "").trim(),
          });
          if (added) count += 1;
        }
      } catch {}
    }
    return count;
  }

  listRequests(limit = 30) {
    return this.db.prepare("SELECT * FROM social_requests ORDER BY (CASE WHEN status='pending' THEN 0 ELSE 1 END), id DESC LIMIT ?")
      .all(Math.max(1, Math.min(100, Number(limit) || 30)));
  }

  close() { this.closed = true; try { this.db.close(); } catch {} }
}
