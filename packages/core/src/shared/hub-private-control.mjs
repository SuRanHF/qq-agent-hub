import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const VALID_TIERS = new Set(["default", "chat_only", "media_only", "owner_full"]);
const VALID_STRANGER = new Set(["ignore", "chat_only"]);

function localDate(ms = Date.now()) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function normalizeUin(raw) {
  const s = String(raw ?? "").trim();
  return /^\d{5,13}$/.test(s) ? s : "";
}

function normalizeTriBool(v) {
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  return null;
}

function normalizeTier(v) {
  const s = String(v ?? "default").trim();
  return VALID_TIERS.has(s) ? s : "default";
}

function readJsonSafe(file, fallback = {}) {
  try {
    if (!file || !existsSync(file)) return fallback;
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

function proactiveFamilyFileOf(bot) {
  const plug = (bot?.config?.plugins ?? []).find((p) => p?.name === "proactive");
  if (plug?.options?.familyFile) return plug.options.familyFile;
  if (bot?.config?.paths?.hubDataDir) return join(bot.config.paths.hubDataDir, "proactive-shared.json");
  return join(tmpdir(), "qq-agent-hub-proactive.json");
}

function proactiveTargetsOf(bot) {
  const plug = (bot?.config?.plugins ?? []).find((p) => p?.name === "proactive");
  if (!plug || plug.enabled === false) return new Set();
  const list = Array.isArray(plug.options?.targets) ? plug.options.targets : [];
  return new Set(list.map(String));
}

function cleanBotOverride(raw) {
  if (!raw || typeof raw !== "object") return null;
  const reply = normalizeTriBool(raw.reply);
  const tier = normalizeTier(raw.tier);
  const proactive = normalizeTriBool(raw.proactive);
  if (reply === null && tier === "default" && proactive === null) return null;
  return { reply, tier, proactive };
}

function isRuleEmpty(rule) {
  if (!rule) return true;
  const hasBot = rule.bots && Object.keys(rule.bots).length > 0;
  return !rule.pinned && !rule.note && rule.reply === null && rule.tier === "default" && rule.proactive === null && !hasBot;
}

/**
 * Hub-level private chat policy coordinator:
 *   - Persists overrides cleanly in hub data dir without mutating individual bot config files
 *   - Supports global per-user rules + per-bot overrides (reply, tier, proactive)
 *   - Supports global stranger default policy (ignore | chat_only)
 *   - Provides mute/unmute, proactive cooldown reset, and session reset across all or specific bots
 */
export class HubPrivateControl {
  constructor({ filePath, bots = [], familyFile = "", log = null } = {}) {
    this.filePath = filePath;
    this.bots = bots;
    this.familyFile = familyFile;
    this.log = log;
    this.state = { version: 1, strangerDefault: "ignore", users: {} };
    this.friendCache = { at: 0, byUin: new Map() };
    this.#load();
  }

  #load() {
    if (!this.filePath || !existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (!parsed || typeof parsed !== "object") return;
      const sd = VALID_STRANGER.has(parsed.strangerDefault) ? parsed.strangerDefault : "ignore";
      const users = {};
      for (const [k, v] of Object.entries(parsed.users ?? {})) {
        const uin = normalizeUin(k);
        if (!uin || !v || typeof v !== "object") continue;
        const bots = {};
        for (const [bid, bv] of Object.entries(v.bots ?? {})) {
          const cleaned = cleanBotOverride(bv);
          if (cleaned) bots[bid] = cleaned;
        }
        users[uin] = {
          pinned: Boolean(v.pinned),
          note: String(v.note ?? "").trim().slice(0, 40),
          reply: normalizeTriBool(v.reply),
          tier: normalizeTier(v.tier),
          proactive: normalizeTriBool(v.proactive),
          bots,
          updatedAt: Number(v.updatedAt ?? 0),
        };
      }
      this.state = { version: 1, strangerDefault: sd, users };
    } catch (err) {
      this.log?.warn?.("private-control load failed:", String(err?.message ?? err));
    }
  }

  #save() {
    if (!this.filePath) return;
    try {
      writeJsonAtomic(this.filePath, this.state);
    } catch (err) {
      this.log?.warn?.("private-control save failed:", String(err?.message ?? err));
    }
  }

  ownerUin() {
    for (const b of this.bots) {
      const o = b?.config?.policy?.owner;
      if (o) return String(o);
    }
    return "";
  }

  isOwner(uin) {
    const owner = this.ownerUin();
    return Boolean(owner) && String(uin ?? "") === owner;
  }

  botSelfIds() {
    return new Set(this.bots.map((b) => String(b.selfId || b.config?.policy?.selfId || "")).filter(Boolean));
  }

  getStrangerDefault() {
    return this.state.strangerDefault === "chat_only" ? "chat_only" : "ignore";
  }

  setStrangerDefault(mode) {
    if (!VALID_STRANGER.has(mode)) return { ok: false, error: "invalid strangerDefault" };
    this.state.strangerDefault = mode;
    this.#save();
    return { ok: true, strangerDefault: mode };
  }

  resolveReplyOverride(botId, uin) {
    const id = String(uin ?? "");
    if (!id || this.isOwner(id)) return null;
    const rule = this.state.users[id];
    if (!rule) return null;
    const botVal = botId ? rule.bots?.[botId]?.reply : undefined;
    if (typeof botVal === "boolean") return botVal;
    return typeof rule.reply === "boolean" ? rule.reply : null;
  }

  resolveTierOverride(botId, uin) {
    const id = String(uin ?? "");
    if (!id || this.isOwner(id)) return null;
    const rule = this.state.users[id];
    if (!rule) return null;
    const botTier = botId ? rule.bots?.[botId]?.tier : undefined;
    if (botTier && botTier !== "default") return botTier;
    return rule.tier && rule.tier !== "default" ? rule.tier : null;
  }

  resolveProactiveOverride(botId, uin) {
    const id = String(uin ?? "");
    if (!id) return null;
    const rule = this.state.users[id];
    if (!rule) return null;
    const botVal = botId ? rule.bots?.[botId]?.proactive : undefined;
    if (typeof botVal === "boolean") return botVal;
    return typeof rule.proactive === "boolean" ? rule.proactive : null;
  }

  isProactiveAllowed(botId, uin) {
    return this.resolveProactiveOverride(botId, uin);
  }

  extraProactiveTargets(botId) {
    const out = [];
    for (const uin of Object.keys(this.state.users)) {
      if (this.resolveProactiveOverride(botId, uin) === true) out.push(`p:${uin}`);
    }
    return out;
  }

  #readFamilyMembers() {
    const map = new Map();
    const botUins = new Set();
    const famPath = this.familyFile || this.bots[0]?.config?.paths?.familyFile || "";
    const parsed = readJsonSafe(famPath, {});
    for (const m of Array.isArray(parsed?.members) ? parsed.members : []) {
      const uin = normalizeUin(m?.uin);
      if (!uin) continue;
      if (m.bot === true) { botUins.add(uin); continue; }
      map.set(uin, { name: String(m.name ?? "").trim(), aliases: Array.isArray(m.aliases) ? m.aliases : [] });
    }
    return { map, botUins };
  }

  async #refreshFriends(force = false) {
    const now = Date.now();
    if (!force && now - this.friendCache.at < 60_000 && this.friendCache.byUin.size > 0) {
      return this.friendCache.byUin;
    }
    const byUin = new Map();
    const selfIds = this.botSelfIds();
    await Promise.all(this.bots.map(async (b) => {
      if (!b.transport?.connected) return;
      try {
        const res = await b.transport.sendAction?.("get_friend_list", {});
        const rows = Array.isArray(res?.data) ? res.data : [];
        for (const f of rows) {
          const uin = normalizeUin(f?.user_id);
          if (!uin || selfIds.has(uin)) continue;
          const prev = byUin.get(uin) ?? { uin, nickname: "", remark: "", botIds: new Set() };
          if (!prev.remark && f?.remark) prev.remark = String(f.remark).trim();
          if (!prev.nickname && f?.nickname) prev.nickname = String(f.nickname).trim();
          prev.botIds.add(b.id);
          byUin.set(uin, prev);
        }
      } catch {}
    }));
    if (byUin.size > 0 || force) this.friendCache = { at: now, byUin };
    return this.friendCache.byUin;
  }

  #readBotProactiveState(bot) {
    const dataDir = bot?.config?.paths?.dataDir;
    if (!dataDir) return {};
    return readJsonSafe(join(dataDir, "proactive", "state.json"), {});
  }

  #baseReplyAllowed(bot, uin) {
    if (this.isOwner(uin)) return true;
    const allow = Array.isArray(bot?.config?.policy?.allowUsers) ? bot.config.policy.allowUsers.map(String) : [];
    if (allow.includes("*") || allow.includes(uin)) return true;
    return this.getStrangerDefault() === "chat_only";
  }

  #baseTier(bot, uin) {
    if (this.isOwner(uin)) return "owner_full";
    const restricted = Array.isArray(bot?.config?.policy?.restrictedUsers) ? bot.config.policy.restrictedUsers.map(String) : [];
    if (restricted.includes(uin)) return "chat_only";
    const allow = Array.isArray(bot?.config?.policy?.allowUsers) ? bot.config.policy.allowUsers.map(String) : [];
    return (allow.includes("*") || allow.includes(uin)) ? "media_only" : "chat_only";
  }

  async listPrivate({ refresh = false } = {}) {
    const friends = await this.#refreshFriends(refresh);
    const { map: familyMap, botUins: familyBotUins } = this.#readFamilyMembers();
    const selfIds = new Set([...this.botSelfIds(), ...familyBotUins]);
    const owner = this.ownerUin();
    const allUins = new Set();
    if (owner && !selfIds.has(owner)) allUins.add(owner);
    for (const uin of familyMap.keys()) if (!selfIds.has(uin)) allUins.add(uin);
    for (const uin of friends.keys()) if (!selfIds.has(uin)) allUins.add(uin);
    for (const uin of Object.keys(this.state.users)) if (!selfIds.has(uin)) allUins.add(uin);

    for (const b of this.bots) {
      for (const raw of Array.isArray(b.config?.policy?.allowUsers) ? b.config.policy.allowUsers : []) {
        const clean = normalizeUin(raw);
        if (clean && !selfIds.has(clean)) allUins.add(clean);
      }
      for (const [key] of b.store?.all?.() ?? []) {
        if (String(key).startsWith("p:")) {
          const clean = normalizeUin(String(key).slice(2));
          if (clean && !selfIds.has(clean)) allUins.add(clean);
        }
      }
    }

    const now = Date.now();
    const today = localDate(now);
    const botProStates = new Map(this.bots.map((b) => [b.id, this.#readBotProactiveState(b)]));
    const botTargets = new Map(this.bots.map((b) => [b.id, proactiveTargetsOf(b)]));
    const sharedPausedMap = new Map(this.bots.map((b) => [b.id, readJsonSafe(proactiveFamilyFileOf(b), {})?.paused ?? {}]));

    const items = [];
    for (const uin of allUins) {
      const key = `p:${uin}`;
      const isOwner = Boolean(owner) && uin === owner;
      const rule = this.state.users[uin] ?? { pinned: false, note: "", reply: null, tier: "default", proactive: null, bots: {}, updatedAt: 0 };
      const fr = friends.get(uin);
      const fam = familyMap.get(uin);
      const displayName = rule.note || fam?.name || fr?.remark || fr?.nickname || (isOwner ? "主人" : `QQ ${uin}`);
      const friendBotIds = fr ? [...fr.botIds] : [];
      const friendBotNames = this.bots.filter((b) => friendBotIds.includes(b.id)).map((b) => b.displayName || b.id);

      let anySession = false;
      let anyMuted = false;
      let sentTodayTotal = 0;
      const botStates = this.bots.map((b) => {
        const ov = rule.bots?.[b.id] ?? { reply: null, tier: "default", proactive: null };
        const baseReply = this.#baseReplyAllowed(b, uin);
        const effReplyOverride = this.resolveReplyOverride(b.id, uin);
        const effectiveReply = isOwner ? true : (effReplyOverride === null ? baseReply : effReplyOverride);

        const baseTier = this.#baseTier(b, uin);
        const effTierOverride = this.resolveTierOverride(b.id, uin);
        const effectiveTier = isOwner ? "owner_full" : (effTierOverride ?? baseTier);

        const baseProactive = botTargets.get(b.id)?.has(key) ?? false;
        const effProOverride = this.resolveProactiveOverride(b.id, uin);
        const effectiveProactive = effProOverride === null ? baseProactive : effProOverride;

        const sess = b.store?.get?.(key) ?? {};
        const hasSession = Boolean(sess.sessionId);
        if (hasSession) anySession = true;
        const muteUntil = Number(sess.muteUntil ?? 0);
        const muted = muteUntil > now;
        if (muted) anyMuted = true;
        const muteLeftMin = muted ? Math.max(1, Math.ceil((muteUntil - now) / 60_000)) : 0;

        const localPause = Number(sess.proactivePauseUntil ?? 0);
        const sharedPause = Number(sharedPausedMap.get(b.id)?.[key] ?? 0);
        const pauseUntil = Math.max(localPause, sharedPause);
        const proactivePaused = pauseUntil > now;

        const ps = botProStates.get(b.id)?.[key] ?? {};
        const sentToday = ps.date === today ? Number(ps.sent ?? 0) : 0;
        sentTodayTotal += sentToday;
        return {
          botId: b.id,
          displayName: b.displayName || b.id,
          connected: Boolean(b.transport?.connected),
          isFriend: friendBotIds.includes(b.id),
          override: ov,
          effectiveReply,
          effectiveTier,
          effectiveProactive,
          proactivePaused,
          pauseLeftMin: proactivePaused ? Math.max(1, Math.ceil((pauseUntil - now) / 60_000)) : 0,
          hasSession,
          muted,
          muteLeftMin,
          sentToday,
          unanswered: Number(ps.unanswered ?? 0),
          passStreak: Number(ps.passStreak ?? 0),
          lastSentAt: Number(ps.lastSentAt ?? 0),
          lastUserAt: Number(ps.lastUserAt ?? 0),
        };
      });

      const hasCustomRule = Boolean(this.state.users[uin] && !isRuleEmpty(this.state.users[uin]));
      const allReplyOn = botStates.length ? botStates.every((x) => x.effectiveReply) : true;
      const anyReplyOn = botStates.some((x) => x.effectiveReply);
      const allProactiveOn = botStates.length ? botStates.every((x) => x.effectiveProactive) : false;
      const anyProactiveOn = botStates.some((x) => x.effectiveProactive);

      items.push({
        uin,
        displayName,
        note: rule.note || "",
        qqNick: fr?.remark || fr?.nickname || fam?.name || "",
        isOwner,
        isFamily: Boolean(fam),
        friendBotIds,
        friendBotNames,
        hasSession: anySession,
        hasCustomRule,
        anyMuted,
        sentTodayTotal,
        rule: { reply: rule.reply, tier: rule.tier, proactive: rule.proactive },
        summary: {
          reply: allReplyOn ? "on" : (anyReplyOn ? "mixed" : "off"),
          proactive: allProactiveOn ? "on" : (anyProactiveOn ? "mixed" : "off"),
        },
        bots: botStates,
      });
    }

    items.sort((a, b) => {
      if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
      if (a.hasCustomRule !== b.hasCustomRule) return a.hasCustomRule ? -1 : 1;
      if (a.isFamily !== b.isFamily) return a.isFamily ? -1 : 1;
      if (a.hasSession !== b.hasSession) return a.hasSession ? -1 : 1;
      if (a.friendBotIds.length !== b.friendBotIds.length) return b.friendBotIds.length - a.friendBotIds.length;
      return a.displayName.localeCompare(b.displayName, "zh-CN");
    });

    return {
      strangerDefault: this.getStrangerDefault(),
      ownerUin: owner,
      bots: this.bots.map((b) => ({ id: b.id, displayName: b.displayName || b.id, connected: Boolean(b.transport?.connected) })),
      items,
    };
  }

  #ensureUser(uin) {
    if (!this.state.users[uin]) {
      this.state.users[uin] = { pinned: false, note: "", reply: null, tier: "default", proactive: null, bots: {}, updatedAt: Date.now() };
    }
    return this.state.users[uin];
  }

  #pruneUser(uin) {
    const rule = this.state.users[uin];
    if (rule && isRuleEmpty(rule)) delete this.state.users[uin];
  }

  #targetBots(botId) {
    if (!botId) return this.bots;
    return this.bots.filter((b) => b.id === String(botId));
  }

  updateUser(body = {}) {
    const uin = normalizeUin(body.uin);
    if (!uin) return { ok: false, error: "QQ 号格式无效（需 5~13 位数字）" };
    if (this.botSelfIds().has(uin)) return { ok: false, error: "不能把机器人自身账号加入私聊管控" };
    const owner = this.isOwner(uin);
    const botId = String(body.botId ?? "").trim();
    const rule = this.#ensureUser(uin);
    let warning = "";

    if (body.action === "add_user" || body.pinned === true) rule.pinned = true;
    if (body.note !== undefined) rule.note = String(body.note ?? "").trim().slice(0, 40);

    if (botId) {
      const prev = rule.bots[botId] ?? { reply: null, tier: "default", proactive: null };
      if (body.reply !== undefined) {
        const val = normalizeTriBool(body.reply);
        if (owner && val === false) warning = "主人账号受防误锁保护，不能关闭私聊回复";
        else prev.reply = val;
      }
      if (body.tier !== undefined) {
        const val = normalizeTier(body.tier);
        if (owner && val !== "default" && val !== "owner_full") warning = "主人账号受防误锁保护，权限保持全权限";
        else prev.tier = val;
      }
      if (body.proactive !== undefined) prev.proactive = normalizeTriBool(body.proactive);
      const cleaned = cleanBotOverride(prev);
      if (cleaned) rule.bots[botId] = cleaned;
      else delete rule.bots[botId];
    } else {
      if (body.reply !== undefined) {
        const val = normalizeTriBool(body.reply);
        if (owner && val === false) warning = "主人账号受防误锁保护，不能关闭私聊回复";
        else {
          rule.reply = val;
          if (body.clearBotOverrides) {
            for (const k of Object.keys(rule.bots)) {
              rule.bots[k].reply = null;
              if (!cleanBotOverride(rule.bots[k])) delete rule.bots[k];
            }
          }
        }
      }
      if (body.tier !== undefined) {
        const val = normalizeTier(body.tier);
        if (owner && val !== "default" && val !== "owner_full") warning = "主人账号受防误锁保护，权限保持全权限";
        else {
          rule.tier = val;
          if (body.clearBotOverrides) {
            for (const k of Object.keys(rule.bots)) {
              rule.bots[k].tier = "default";
              if (!cleanBotOverride(rule.bots[k])) delete rule.bots[k];
            }
          }
        }
      }
      if (body.proactive !== undefined) {
        rule.proactive = normalizeTriBool(body.proactive);
        if (body.clearBotOverrides) {
          for (const k of Object.keys(rule.bots)) {
            rule.bots[k].proactive = null;
            if (!cleanBotOverride(rule.bots[k])) delete rule.bots[k];
          }
        }
      }
    }

    rule.updatedAt = Date.now();
    this.#pruneUser(uin);
    this.#save();
    return { ok: true, uin, ...(warning ? { warning } : {}) };
  }

  removeRule(uinRaw) {
    const uin = normalizeUin(uinRaw);
    if (!uin) return { ok: false, error: "QQ 号格式无效" };
    delete this.state.users[uin];
    this.#save();
    return { ok: true, uin };
  }

  muteUser({ uin: uinRaw, botId = "", minutes = 60 } = {}) {
    const uin = normalizeUin(uinRaw);
    if (!uin) return { ok: false, error: "QQ 号格式无效" };
    const targets = this.#targetBots(botId);
    if (!targets.length) return { ok: false, error: "找不到指定机器人" };
    const key = `p:${uin}`;
    const mins = Number(minutes ?? 0);
    const muteUntil = mins > 0 ? Date.now() + Math.min(mins, 30 * 24 * 60) * 60_000 : 0;
    for (const b of targets) {
      b.store?.set?.(key, { muteUntil });
      if (muteUntil > 0) b.lanes?.abort?.(key);
    }
    return { ok: true, uin, botId: botId || "all", muteUntil };
  }

  resetProactive({ uin: uinRaw, botId = "" } = {}) {
    const uin = normalizeUin(uinRaw);
    if (!uin) return { ok: false, error: "QQ 号格式无效" };
    const targets = this.#targetBots(botId);
    if (!targets.length) return { ok: false, error: "找不到指定机器人" };
    const key = `p:${uin}`;
    const touchedFiles = new Set();

    for (const b of targets) {
      b.store?.set?.(key, { proactivePauseUntil: 0 });
      const proPlug = (b.plugins ?? []).find((p) => p?.name === "proactive");
      try { proPlug?.hooks?.resetCooldown?.(key); } catch {}
      const dataDir = b?.config?.paths?.dataDir;
      if (dataDir) {
        const sf = join(dataDir, "proactive", "state.json");
        const st = readJsonSafe(sf, {});
        const cur = st[key] && typeof st[key] === "object" ? st[key] : {};
        st[key] = { ...cur, lastSentAt: 0, passStreak: 0, unanswered: 0, agFired: 0 };
        try { writeJsonAtomic(sf, st); } catch {}
      }
      const famFile = proactiveFamilyFileOf(b);
      if (!botId && !touchedFiles.has(famFile)) {
        touchedFiles.add(famFile);
        const fam = readJsonSafe(famFile, {});
        let changed = false;
        if (fam.paused?.[key]) { delete fam.paused[key]; changed = true; }
        if (fam[key]) { delete fam[key]; changed = true; }
        if (changed) { try { writeJsonAtomic(famFile, fam); } catch {} }
      }
    }

    const rule = this.state.users[uin];
    if (rule) {
      if (botId) {
        if (rule.bots?.[botId]?.proactive === false) {
          rule.bots[botId].proactive = null;
          if (!cleanBotOverride(rule.bots[botId])) delete rule.bots[botId];
        }
      } else if (rule.proactive === false) {
        rule.proactive = null;
      }
      this.#pruneUser(uin);
      this.#save();
    }
    return { ok: true, uin, botId: botId || "all" };
  }

  resetSession({ uin: uinRaw, botId = "" } = {}) {
    const uin = normalizeUin(uinRaw);
    if (!uin) return { ok: false, error: "QQ 号格式无效" };
    const targets = this.#targetBots(botId);
    if (!targets.length) return { ok: false, error: "找不到指定机器人" };
    const key = `p:${uin}`;
    for (const b of targets) {
      b.lanes?.abort?.(key);
      b.store?.resetEngineSession?.(key);
    }
    return { ok: true, uin, botId: botId || "all" };
  }

  async handleAction(body = {}) {
    const action = String(body.action ?? "").trim();
    if (action === "set_stranger_default") return this.setStrangerDefault(body.strangerDefault);
    if (action === "add_user" || action === "set_user") return this.updateUser(body);
    if (action === "remove_rule") return this.removeRule(body.uin);
    if (action === "mute") return this.muteUser(body);
    if (action === "reset_proactive") return this.resetProactive(body);
    if (action === "reset_session") return this.resetSession(body);
    return { ok: false, error: "unknown private control action" };
  }
}
