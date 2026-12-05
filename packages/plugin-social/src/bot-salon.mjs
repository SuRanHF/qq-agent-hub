import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { humanizeBubbleText, splitHumanBubbles } from "@qq-agent-hub/core/human-chat-format";

export const TRIGGER_LABELS = {
  idle: "日常闲聊",
  manual: "手动发起",
  peer_dm: "好友私聊",
  gomoku_end: "棋局复盘",
  sing_cover: "听歌点评",
  late_night_owner: "深夜惦记",
  external_ai: "围观野生AI",
};

export function triggerLabelOf(kind) {
  return TRIGGER_LABELS[String(kind || "")] || "日常互动";
}

const IDLE_TOPICS = [
  "顺嘴问问对方在忙什么，随便聊聊各自今天的心情",
  "聊聊群里刚才发生的好笑事或吐槽两句日常",
  "互相打听一下夜宵或下午茶准备吃点啥",
  "聊聊最近有没有什么好玩的新工具或新话题",
];

function cleanRealBubbles(raw, botName = "", max = 3) {
  let s = String(raw ?? "");
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, " ");
  s = s.replace(/\[(?:PASS|疑似AI|终止五子棋|停止五子棋|结束五子棋|语音|文字|拍一拍|点赞|群签到|打卡|贴表情\s*[:：][^\]]*|心情\s*[:：][^\]]*|file\s*[:：][^\]]*|贴图\s*[:：][^\]]*|唱歌\s*[:：][^\]]*)\]/gi, " ");
  s = s.replace(/\r/g, "").trim();
  if (botName) {
    const escaped = String(botName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`^(?:${escaped})\\s*[:：]\\s*`, "im"), "");
  }
  s = s.replace(/^["'「『（(]+|["'」』）)]+$/g, "").trim();
  if (!s || /^pass$/i.test(s) || /^(?:Claude 出错|API Error|Error:)/i.test(s)) return [];
  const bubbles = splitHumanBubbles(s, { max, turnMode: "casual" })
    .map((line) => humanizeBubbleText(line).slice(0, 120).trim())
    .filter((line) => line && !/^pass$/i.test(line));
  return bubbles;
}

function sleepMs(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

/**
 * 多机器人真实 QQ 社交互动调度器（100% 走标准 OneBot v11 `send_private_msg` / `send_group_msg`）：
 *   - 自动扫描互加了 QQ 好友或共同所在的小群，发起限轮次的真实互动
 *   - 严格遵守群/私聊静音限制与轮次封顶，防止死循环刷屏
 */
export class BotSalon {
  constructor({ dbFile, bots = [], director = null, groupHistory = null, pluginManager = null, ownerTitle = "主人", clock = Date.now, random = Math.random, stepDelayMs = 2_400, dmTurns = 4, log = null } = {}) {
    this.dbFile = dbFile || ":memory:";
    this.bots = bots;
    this.director = director;
    this.groupHistory = groupHistory;
    this.pluginManager = pluginManager;
    this.ownerTitle = ownerTitle;
    this.clock = clock;
    this.random = random;
    this.stepDelayMs = Number(stepDelayMs);
    this.dmTurns = Number(dmTurns ?? 4);
    this.log = log;
    if (this.dbFile !== ":memory:") mkdirSync(dirname(this.dbFile), { recursive: true });
    this.db = new DatabaseSync(this.dbFile);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS salon_real_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_type TEXT NOT NULL,
        trigger_kind TEXT NOT NULL,
        trigger_label TEXT NOT NULL,
        group_id TEXT NOT NULL DEFAULT '',
        group_name TEXT NOT NULL DEFAULT '',
        participants_json TEXT NOT NULL DEFAULT '[]',
        topic TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS salon_real_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL,
        bot_id TEXT NOT NULL,
        bot_name TEXT NOT NULL,
        bot_uin TEXT NOT NULL DEFAULT '',
        target_label TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        qq_message_id TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS salon_group_prefs (
        group_id TEXT PRIMARY KEY,
        group_name TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_real_msg_sid ON salon_real_messages(session_id, id ASC);
    `);

    this.pendingEvents = [];
    this.recentEventKeys = new Map();
    this.activePairExchange = new Map();
    this.pairCooldown = new Map();
    this.lastSessionAt = this.#readLatestCreatedAt();
    this.nextIdleAt = this.clock() + Math.round((12 + this.random() * 13) * 60_000);
    this.topologyCache = null;
    this.topologyAt = 0;
    this.groupNameMap = new Map();
    this.friendNameMap = new Map();
    this.running = false;
    this.activeGroupId = "";
    this.lastGroupEndAt = new Map();
    this._activeRun = null;
    this.closed = false;
  }

  isRecentGroup(gid, now = this.clock()) {
    const at = this.lastGroupEndAt.get(String(gid ?? "")) ?? 0;
    return at > 0 && now - at < 5_000;
  }

  #readLatestCreatedAt() {
    try { return Number(this.db.prepare("SELECT MAX(created_at) AS at FROM salon_real_sessions").get()?.at ?? 0); }
    catch { return 0; }
  }

  #countTodayAuto(now) {
    const d = new Date(now);
    const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    try {
      return Number(this.db.prepare("SELECT COUNT(*) AS n FROM salon_real_sessions WHERE created_at >= ? AND trigger_kind != 'manual'").get(startOfDay)?.n ?? 0);
    } catch { return 0; }
  }

  /** 拉取真实 OneBot 好友与群列表，识别哪些 Bot 可私聊或共享同群。 */
  async refreshTopology({ force = false } = {}) {
    const now = this.clock();
    if (!force && this.topologyCache && now - this.topologyAt < 180_000) return this.topologyCache;

    const botSnapshots = [];
    const prefRows = this.db.prepare("SELECT group_id, enabled FROM salon_group_prefs").all();
    const prefMap = new Map(prefRows.map((r) => [String(r.group_id), Boolean(r.enabled)]));

    for (const bot of this.bots) {
      if (!bot?.transport?.connected || !bot?.transport?.sendAction) continue;
      let uin = String(bot.selfId || bot.transport?.selfId || "");
      if (!uin) {
        try { const li = await bot.transport.sendAction("get_login_info", {}); uin = String(li?.data?.user_id || ""); } catch {}
      }
      if (!uin) continue;
      let friends = [], groups = [];
      try { const fr = await bot.transport.sendAction("get_friend_list", {}); friends = Array.isArray(fr?.data) ? fr.data : []; } catch {}
      try { const gr = await bot.transport.sendAction("get_group_list", {}); groups = Array.isArray(gr?.data) ? gr.data : []; } catch {}

      for (const f of friends) {
        const uid = String(f?.user_id || "");
        const nick = String(f?.remark || f?.nickname || "").trim();
        if (uid && nick) this.friendNameMap.set(uid, nick);
      }
      for (const g of groups) {
        const gid = String(g?.group_id || "");
        const gname = String(g?.group_name || "").trim();
        if (gid && gname) this.groupNameMap.set(gid, gname);
      }
      botSnapshots.push({
        bot,
        id: bot.id,
        displayName: bot.displayName || bot.id,
        uin,
        friendSet: new Set(friends.map((f) => String(f?.user_id || ""))),
        groups,
      });
    }

    const groupMap = new Map();
    for (const snap of botSnapshots) {
      for (const g of snap.groups) {
        const gid = String(g?.group_id || "");
        if (!gid) continue;
        const cur = groupMap.get(gid) ?? {
          groupId: gid,
          groupName: String(g?.group_name || gid),
          memberCount: Number(g?.member_count || 0),
          bots: [],
        };
        cur.bots.push({ id: snap.id, displayName: snap.displayName, uin: snap.uin });
        if (Number(g?.member_count || 0) > cur.memberCount) cur.memberCount = Number(g.member_count);
        groupMap.set(gid, cur);
      }
    }

    const sharedGroups = [...groupMap.values()]
      .filter((g) => g.bots.length >= 2)
      .map((g) => {
        const hasPref = prefMap.has(g.groupId);
        // 未手动勾选的大群默认关闭（防误刷百人群）；仅伙伴+主人专属小群自动默认开启
        const enabled = hasPref ? prefMap.get(g.groupId) : (g.memberCount > 0 && g.memberCount <= g.bots.length + 1);
        return { ...g, botNames: g.bots.map((x) => x.displayName), enabled };
      })
      .sort((a, b) => (Number(b.enabled) - Number(a.enabled)) || (a.memberCount - b.memberCount));

    const friendPairs = [];
    for (let i = 0; i < botSnapshots.length; i++) {
      for (let j = i + 1; j < botSnapshots.length; j++) {
        const a = botSnapshots[i], b = botSnapshots[j];
        if (a.friendSet.has(b.uin) && b.friendSet.has(a.uin)) {
          const key = [a.id, b.id].sort().join(":");
          friendPairs.push({
            key,
            label: `${a.displayName} ↔ ${b.displayName}`,
            botA: { id: a.id, displayName: a.displayName, uin: a.uin },
            botB: { id: b.id, displayName: b.displayName, uin: b.uin },
          });
        }
      }
    }

    const unpairedBots = botSnapshots.map((a) => {
      const missing = botSnapshots.filter((b) => b.uin !== a.uin && (!a.friendSet.has(b.uin) || !b.friendSet.has(a.uin))).map((b) => b.displayName);
      return { id: a.id, displayName: a.displayName, uin: a.uin, missing };
    }).filter((x) => x.missing.length > 0);

    this.topologyCache = { groups: sharedGroups, friendPairs, unpairedBots, refreshedAt: now };
    this.topologyAt = now;
    return this.topologyCache;
  }

  setGroupEnabled(groupId, enabled, groupName = "") {
    const gid = String(groupId ?? "").trim();
    if (!gid) return false;
    const gname = groupName || this.groupNameMap.get(gid) || gid;
    this.db.prepare("INSERT OR REPLACE INTO salon_group_prefs(group_id, group_name, enabled, updated_at) VALUES (?,?,?,?)")
      .run(gid, gname, enabled ? 1 : 0, this.clock());
    if (this.topologyCache) {
      const hit = this.topologyCache.groups.find((g) => g.groupId === gid);
      if (hit) hit.enabled = Boolean(enabled);
    }
    return true;
  }

  noteActivity({ kind = "", isOwner = false, aiSuspect = false, gid = "" } = {}) {
    const now = this.clock();
    const hr = new Date(now).getHours();
    if (isOwner && hr >= 0 && hr < 5) {
      this.noteEvent({ type: "late_night_owner", dedupeKey: `night:${new Date(now).toISOString().slice(0, 10)}` });
    }
  }

  noteEvent(ev = {}) {
    if (this.closed || !ev?.type) return;
    const now = this.clock();
    const dedupeKey = String(ev.dedupeKey || ev.type);
    if (now - (this.recentEventKeys.get(dedupeKey) || 0) < 15 * 60_000) return;
    this.recentEventKeys.set(dedupeKey, now);

    let topic = "";
    let preferredBots = [];
    const groupId = ev.gid ? String(ev.gid) : "";
    if (ev.type === "gomoku_end") {
      const bName = ev.seats?.black?.name || "黑方", wName = ev.seats?.white?.name || "白方";
      topic = `刚才那盘 ${Number(ev.movesCount || 0)} 手五子棋（${bName} vs ${wName}）刚收官`;
      preferredBots = this.bots.filter((b) => b.displayName === bName || b.displayName === wName).map((b) => b.id);
    } else if (ev.type === "sing_cover") {
      topic = `刚才${ev.botName || "伙伴"}翻唱完了一首《${ev.song || ev.title || "歌"}》`;
      const others = this.bots.filter((b) => b.id !== ev.botId).map((b) => b.id);
      preferredBots = others.length ? [others[Math.floor(this.random() * others.length)], ev.botId].filter(Boolean) : [ev.botId];
    } else if (ev.type === "external_ai") {
      topic = "群里刚遇到一个说话很有机器味的家伙";
    } else if (ev.type === "late_night_owner") {
      topic = `${this.ownerTitle}这么晚还没睡，刚刚还在冒泡呢`;
    } else if (ev.topic) {
      topic = String(ev.topic);
    }
    if (!topic) return;

    this.pendingEvents.push({
      triggerKind: ev.type,
      topic,
      groupId,
      preferredBots,
      dueAt: now + 45_000 + Math.floor(this.random() * 75_000),
    });
    if (this.pendingEvents.length > 4) this.pendingEvents.shift();
  }

  #botById(id) { return this.bots.find((b) => b.id === id); }

  #isGroupBusyWithActivity(gid) {
    const g = String(gid ?? "");
    if (!g || !this.pluginManager) return false;
    return this.bots.some((b) => !this.pluginManager.canProactiveSpeak(b.id, { key: `g:${g}` }));
  }

  async #runDmPair({ pair, triggerKind, topic, initiatorId = "" }) {
    const botA = this.#botById(initiatorId && (initiatorId === pair.botB.id) ? pair.botB.id : pair.botA.id);
    const botB = botA?.id === pair.botA.id ? this.#botById(pair.botB.id) : this.#botById(pair.botA.id);
    if (!botA?.runner?.run || !botB || !botA.transport?.connected || !botB.transport?.connected) return null;
    const keyA = `p:${botB.selfId}`, keyB = `p:${botA.selfId}`;
    if (botA.store?.isMuted?.(keyA) || botB.store?.isMuted?.(keyB)) return null;

    const now = this.clock();
    const parts = [
      { id: botA.id, name: botA.displayName, uin: String(botA.selfId) },
      { id: botB.id, name: botB.displayName, uin: String(botB.selfId) },
    ];
    const ins = this.db.prepare(
      "INSERT INTO salon_real_sessions(channel_type, trigger_kind, trigger_label, group_id, group_name, participants_json, topic, created_at) VALUES (?,?,?,?,?,?,?,?)"
    ).run("private", triggerKind, triggerLabelOf(triggerKind), "", "", JSON.stringify(parts), topic, now);
    const sessionId = Number(ins.lastInsertRowid);

    this.activePairExchange.set(pair.key, { sessionId, turnsLeft: this.dmTurns, expiresAt: now + 10 * 60_000 });
    const prompt = [
      `你正用你真实的 QQ 号私聊给同在中枢的伙伴「${botB.displayName}」（QQ：${botB.selfId}）发消息。`,
      `你现在想主动找对方聊几句的话题：${topic}`,
      `按「${botA.displayName}」的真实性格像真人朋友一样发一句自然口语短话（少打标点，句内停顿用空格，不要写名字前缀）。`,
    ].join("\n\n");

    const res = await botA.runner.run({
      sessionId: botA.store?.getEngineSessionId?.(keyA),
      profile: botA.config?.engine?.chatProfile || botA.config?.engine?.profile,
      tier: "chat_only", scope: keyA, effortOverride: "high", timeoutMs: 120_000, prompt,
    });
    if (res?.sessionId) botA.store?.set?.(keyA, { sessionId: res.sessionId });
    const bubbles = cleanRealBubbles(res?.finalText, botA.displayName, 3);
    if (!bubbles.length || botA.store?.isMuted?.(keyA)) return { id: sessionId, messages: [] };

    try { await botA.transport.sendAction?.("set_input_status", { user_id: Number(botB.selfId), event_type: 1 }); } catch {}
    const outMsgs = [];
    for (let bi = 0; bi < bubbles.length; bi++) {
      if (bi > 0 && this.stepDelayMs > 0) await sleepMs(Math.min(1_200, Math.max(400, Math.round(this.stepDelayMs * 0.4))));
      const line = bubbles[bi];
      const sendRes = await botA.sender.sendText({ user_id: Number(botB.selfId) }, "private", line);
      const msgId = String(sendRes?.data?.message_id ?? "");
      this.db.prepare(
        "INSERT INTO salon_real_messages(session_id, bot_id, bot_name, bot_uin, target_label, text, qq_message_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).run(sessionId, botA.id, botA.displayName, String(botA.selfId), `私聊 → ${botB.displayName}(${botB.selfId})`, line, msgId, this.clock());
      outMsgs.push({ botId: botA.id, botName: botA.displayName, text: line, qqMessageId: msgId });
    }
    return { id: sessionId, channelType: "private", messages: outMsgs };
  }

  /** 收到同行机器人发来的 QQ 私聊事件时，限量回复 1~2 句并彻底终止，防死循环。 */
  async handleIncomingBotDm(receiverBot, evt, parsed) {
    if (this.closed || !receiverBot?.runner?.run || !receiverBot?.transport?.connected) return false;
    const senderUin = String(evt?.user_id ?? "");
    const senderBot = this.bots.find((b) => String(b.selfId) === senderUin);
    if (!senderBot) return false;

    const text = String(parsed?.text || "").trim();
    if (!text) return false;
    const key = `p:${senderUin}`;
    if (evt.message_id != null) {
      receiverBot.transport?.sendAction?.("mark_private_msg_as_read", { user_id: Number(senderUin), message_id: evt.message_id }).catch(() => {});
    }
    if (receiverBot.store?.isMuted?.(key)) {
      receiverBot.store?.appendMuteInbox?.(key, `${senderBot.displayName}: ${text}`, true);
      return true;
    }

    const pairKey = [senderBot.id, receiverBot.id].sort().join(":");
    const now = this.clock();
    let ex = this.activePairExchange.get(pairKey);
    if (!ex || now > ex.expiresAt) {
      if (now - (this.pairCooldown.get(pairKey) || 0) < 4 * 60_000) return true;
      const parts = [
        { id: senderBot.id, name: senderBot.displayName, uin: senderUin },
        { id: receiverBot.id, name: receiverBot.displayName, uin: String(receiverBot.selfId) },
      ];
      const ins = this.db.prepare(
        "INSERT INTO salon_real_sessions(channel_type, trigger_kind, trigger_label, group_id, group_name, participants_json, topic, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).run("private", "peer_dm", triggerLabelOf("peer_dm"), "", "", JSON.stringify(parts), text.slice(0, 32), now);
      ex = { sessionId: Number(ins.lastInsertRowid), turnsLeft: this.dmTurns, expiresAt: now + 10 * 60_000 };
      this.activePairExchange.set(pairKey, ex);
      this.db.prepare(
        "INSERT INTO salon_real_messages(session_id, bot_id, bot_name, bot_uin, target_label, text, qq_message_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).run(ex.sessionId, senderBot.id, senderBot.displayName, senderUin, `私聊 → ${receiverBot.displayName}(${receiverBot.selfId})`, text, String(evt.message_id ?? ""), now);
    }

    if (ex.turnsLeft <= 0) {
      this.activePairExchange.delete(pairKey);
      this.pairCooldown.set(pairKey, now);
      return true;
    }
    ex.turnsLeft -= 1;

    try { await receiverBot.transport?.sendAction?.("set_input_status", { user_id: Number(senderUin), event_type: 1 }); } catch {}
    if (this.stepDelayMs > 0) await sleepMs(this.stepDelayMs + Math.floor(this.random() * 1_200));

    const prompt = [
      `同行伙伴「${senderBot.displayName}」（QQ：${senderUin}）刚刚在真实 QQ 私聊里给你发消息：「${text}」`,
      ex.turnsLeft === 0
        ? "按你的性格自然回这一句收尾短话（少打标点，停顿用空格），说完就各忙各的。"
        : `按你「${receiverBot.displayName}」的真实性格像熟人一样自然回一句口语短话。`,
    ].join("\n\n");

    const res = await receiverBot.runner.run({
      sessionId: receiverBot.store?.getEngineSessionId?.(key),
      profile: receiverBot.config?.engine?.chatProfile || receiverBot.config?.engine?.profile,
      tier: "chat_only", scope: key, effortOverride: "high", timeoutMs: 120_000, prompt,
    });
    if (res?.sessionId) receiverBot.store?.set?.(key, { sessionId: res.sessionId });
    const bubbles = cleanRealBubbles(res?.finalText, receiverBot.displayName, 3);
    if (!bubbles.length || receiverBot.store?.isMuted?.(key)) return true;

    for (let bi = 0; bi < bubbles.length; bi++) {
      if (bi > 0 && this.stepDelayMs > 0) await sleepMs(Math.min(1_200, Math.max(400, Math.round(this.stepDelayMs * 0.4))));
      const line = bubbles[bi];
      const sendRes = await receiverBot.sender.sendText({ user_id: Number(senderUin) }, "private", line);
      const msgId = String(sendRes?.data?.message_id ?? "");
      this.db.prepare(
        "INSERT INTO salon_real_messages(session_id, bot_id, bot_name, bot_uin, target_label, text, qq_message_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
      ).run(ex.sessionId, receiverBot.id, receiverBot.displayName, String(receiverBot.selfId), `私聊 → ${senderBot.displayName}(${senderUin})`, line, msgId, this.clock());
    }
    if (ex.turnsLeft <= 0) { this.activePairExchange.delete(pairKey); this.pairCooldown.set(pairKey, this.clock()); }
    return true;
  }

  async #runGroupChat({ group, triggerKind, topic, initiatorId = "" }) {
    if (this.#isGroupBusyWithActivity(group.groupId)) return null;
    const scopeKey = `g:${group.groupId}`;
    const unmuted = group.bots.map((x) => this.#botById(x.id)).filter((b) => b?.runner?.run && b?.transport?.connected && !b.store?.isMuted?.(scopeKey));
    if (unmuted.length < 2) return null;

    if (initiatorId) {
      const idx = unmuted.findIndex((b) => b.id === initiatorId);
      if (idx > 0) { const [first] = unmuted.splice(idx, 1); unmuted.unshift(first); }
    } else {
      for (let i = unmuted.length - 1; i > 0; i--) { const j = Math.floor(this.random() * (i + 1)); [unmuted[i], unmuted[j]] = [unmuted[j], unmuted[i]]; }
    }

    const actors = unmuted;
    const now = this.clock();
    const parts = actors.map((b) => ({ id: b.id, name: b.displayName, uin: String(b.selfId) }));
    const ins = this.db.prepare(
      "INSERT INTO salon_real_sessions(channel_type, trigger_kind, trigger_label, group_id, group_name, participants_json, topic, created_at) VALUES (?,?,?,?,?,?,?,?)"
    ).run("group", triggerKind, triggerLabelOf(triggerKind), group.groupId, group.groupName, JSON.stringify(parts), topic, now);
    const sessionId = Number(ins.lastInsertRowid);

    const msgs = [];
    this.activeGroupId = String(group.groupId);
    try {
      for (let i = 0; i < actors.length; i++) {
        const b = actors[i];
        if (b.store?.isMuted?.(scopeKey)) break;
        const win = this.groupHistory?.getPromptWindow?.({ gid: group.groupId, botId: b.id, selfName: b.displayName })?.text || "";
        const prompt = [
          `你正在 QQ 群「${group.groupName}」（群号：${group.groupId}）里跟同伴聊天。`,
          win,
          msgs.length
            ? `刚才同伴在群里说：\n${msgs.map((m) => `${m.botName}：${m.text}`).join("\n")}\n顺着对方的话用你「${b.displayName}」的口吻自然接一句（不要写名字前缀${i >= 2 ? "；觉得不需要插嘴就只回复 [PASS]" : ""}）。`
            : `你想在群里随口提起的话题：${topic}\n按你「${b.displayName}」的真实性格像真人一样先在群里说一句口语短话（不要写名字前缀）。`,
        ].filter(Boolean).join("\n\n");

        const res = await b.runner.run({
          sessionId: b.store?.getEngineSessionId?.(scopeKey),
          profile: b.config?.engine?.groupProfile || b.config?.engine?.profile,
          tier: "chat_only", scope: scopeKey, effortOverride: "high", timeoutMs: 120_000, prompt,
        });
        if (res?.sessionId) b.store?.set?.(scopeKey, { sessionId: res.sessionId });
        const bubbles = cleanRealBubbles(res?.finalText, b.displayName, 3);
        if (!bubbles.length || b.store?.isMuted?.(scopeKey)) continue;

        for (let bi = 0; bi < bubbles.length; bi++) {
          if (bi > 0 && this.stepDelayMs > 0) await sleepMs(Math.min(1_200, Math.max(400, Math.round(this.stepDelayMs * 0.4))));
          const line = bubbles[bi];
          const sendRes = await b.sender.sendText({ group_id: Number(group.groupId) }, "group", line);
          const msgId = String(sendRes?.data?.message_id ?? "");
          if (msgId) this.director?.markSalonMessage?.(msgId);
          this.director?.rememberMessage?.(group.groupId, { id: sendRes?.data?.message_id, uin: b.selfId, name: b.displayName, text: line });
          b.floor?.remember?.(group.groupId, { id: sendRes?.data?.message_id, uin: b.selfId, nick: b.displayName, to: [], text: line });
          (this.groupHistory ?? b.groupHistory)?.record?.({ gid: group.groupId, msgId, uin: b.selfId, name: b.displayName, text: line, isBot: true });
          this.db.prepare(
            "INSERT INTO salon_real_messages(session_id, bot_id, bot_name, bot_uin, target_label, text, qq_message_id, created_at) VALUES (?,?,?,?,?,?,?,?)"
          ).run(sessionId, b.id, b.displayName, String(b.selfId), `群聊 ${group.groupName}(${group.groupId})`, line, msgId, this.clock());
          msgs.push({ botId: b.id, botName: b.displayName, text: line, qqMessageId: msgId });
        }

        if (i < actors.length - 1 && this.stepDelayMs > 0) await sleepMs(this.stepDelayMs + Math.floor(this.random() * 1_500));
      }
    } finally {
      this.activeGroupId = "";
      this.lastGroupEndAt.set(String(group.groupId), this.clock());
    }
    return { id: sessionId, channelType: "group", groupId: group.groupId, groupName: group.groupName, messages: msgs };
  }

  async runSession({ triggerKind = "idle", targetType = "auto", groupId = "", pairKey = "", initiator = "", topic = "" } = {}) {
    if (this.closed || this.running) return null;
    this.running = true;
    try {
      const topo = await this.refreshTopology();
      const useTopic = String(topic || "").trim() || IDLE_TOPICS[Math.floor(this.random() * IDLE_TOPICS.length) % IDLE_TOPICS.length];
      let out = null;

      if (targetType === "group" || groupId) {
        const grp = topo.groups.find((g) => g.groupId === String(groupId)) || topo.groups.find((g) => g.enabled);
        if (grp) out = await this.#runGroupChat({ group: grp, triggerKind, topic: useTopic, initiatorId: initiator });
      } else if (targetType === "private" || pairKey) {
        const pair = topo.friendPairs.find((p) => p.key === pairKey) || topo.friendPairs[Math.floor(this.random() * topo.friendPairs.length)];
        if (pair) out = await this.#runDmPair({ pair, triggerKind, topic: useTopic, initiatorId: initiator });
      } else {
        const enabledGroups = topo.groups.filter((g) => g.enabled && !this.#isGroupBusyWithActivity(g.groupId));
        if (enabledGroups.length && (!topo.friendPairs.length || this.random() < 0.5)) {
          const grp = enabledGroups[Math.floor(this.random() * enabledGroups.length)];
          out = await this.#runGroupChat({ group: grp, triggerKind, topic: useTopic, initiatorId: initiator });
        } else if (topo.friendPairs.length) {
          const pair = topo.friendPairs[Math.floor(this.random() * topo.friendPairs.length)];
          out = await this.#runDmPair({ pair, triggerKind, topic: useTopic, initiatorId: initiator });
        }
      }
      if (out) this.lastSessionAt = this.clock();
      return out;
    } finally {
      this.running = false;
    }
  }

  triggerNow(opts = {}) {
    if (this.closed) return { ok: false, started: false, running: false };
    if (this.running) return { ok: true, started: false, running: true };
    this._activeRun = this.runSession({ triggerKind: "manual", ...opts })
      .catch((e) => { this.log?.warn?.("real-salon trigger failed:", String(e?.message ?? e).slice(0, 120)); return null; });
    return { ok: true, started: true, running: true };
  }

  async awaitRun() { return this._activeRun ? await this._activeRun : null; }

  async tick(now = this.clock()) {
    if (this.closed || this.running) return { ran: false, reason: "busy" };
    if (this.bots.some((b) => (b?.lanes?.running?.size ?? 0) > 0)) return { ran: false, reason: "lanes-active" };
    if (this.lastSessionAt && now - this.lastSessionAt < 8 * 60_000) return { ran: false, reason: "cooldown" };

    const readyIdx = this.pendingEvents.findIndex((e) => now >= e.dueAt);
    if (readyIdx >= 0) {
      const ev = this.pendingEvents.splice(readyIdx, 1)[0];
      const topo = await this.refreshTopology();
      const hitGrp = ev.groupId ? topo.groups.find((g) => g.groupId === ev.groupId && g.enabled) : null;
      const res = await this.runSession({ triggerKind: ev.triggerKind, groupId: hitGrp?.groupId || "", initiator: ev.preferredBots?.[0] || "", topic: ev.topic });
      return { ran: Boolean(res), reason: ev.triggerKind, session: res };
    }

    const dt = new Date(now);
    const mins = dt.getHours() * 60 + dt.getMinutes();
    if (mins >= 90 && mins < 9 * 60 + 30) return { ran: false, reason: "sleeping-hours" };
    if (this.#countTodayAuto(now) >= 40) return { ran: false, reason: "daily-cap" };
    if (now < this.nextIdleAt) return { ran: false, reason: "waiting-idle" };

    this.nextIdleAt = now + Math.round((20 + this.random() * 15) * 60_000);
    const res = await this.runSession({ triggerKind: "idle" });
    return { ran: Boolean(res), reason: "idle", session: res };
  }

  listSessions(limit = 15) {
    const lim = Math.max(1, Math.min(50, Number(limit) || 15));
    const rows = this.db.prepare("SELECT * FROM salon_real_sessions ORDER BY id DESC LIMIT ?").all(lim);
    const msgStmt = this.db.prepare("SELECT * FROM salon_real_messages WHERE session_id = ? ORDER BY id ASC");
    return rows.map((r) => {
      let participants = [];
      try { participants = JSON.parse(r.participants_json || "[]"); } catch {}
      return {
        id: Number(r.id),
        channelType: r.channel_type,
        triggerKind: r.trigger_kind,
        triggerLabel: r.trigger_label || triggerLabelOf(r.trigger_kind),
        groupId: r.group_id,
        groupName: r.group_name,
        participants,
        topic: r.topic,
        createdAt: Number(r.created_at),
        messages: msgStmt.all(r.id).map((m) => ({
          id: Number(m.id), botId: m.bot_id, botName: m.bot_name, botUin: m.bot_uin,
          targetLabel: m.target_label, text: m.text, qqMessageId: m.qq_message_id, createdAt: Number(m.created_at),
        })),
      };
    });
  }

  status() {
    const total = Number(this.db.prepare("SELECT COUNT(*) AS n FROM salon_real_sessions").get()?.n ?? 0);
    return { running: this.running, totalSessions: total, pendingEvents: this.pendingEvents.length, lastSessionAt: this.lastSessionAt, nextIdleAt: this.nextIdleAt };
  }

  close() { this.closed = true; try { this.db.close(); } catch {} }
}

BotSalon.prototype.handleIncomingSisterDm = BotSalon.prototype.handleIncomingBotDm;
export { BotSalon as SisterSalon };
