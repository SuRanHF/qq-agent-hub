import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Hub unified group policy & cross-group relay coordinator.
 * Optionally collaborates with social plugin services (salon, ownerPresence, aiRadar) if loaded.
 */
export class HubGroupControl {
  constructor({ filePath, bots = [], sisterSalon = null, ownerPresence = null, aiRadar = null, persistPolicyGroupsFn = null, log = null } = {}) {
    this.file = String(filePath || "");
    this.bots = bots;
    this.sisterSalon = sisterSalon;
    this.ownerPresence = ownerPresence;
    this.aiRadar = aiRadar;
    this.persistPolicyGroupsFn = persistPolicyGroupsFn;
    this.log = log;
    this.data = { groups: {} };
    this.#load();
  }

  #load() {
    try {
      if (!this.file || !existsSync(this.file)) return;
      const parsed = JSON.parse(readFileSync(this.file, "utf8") || "{}");
      if (parsed && typeof parsed.groups === "object" && parsed.groups) {
        this.data = { groups: parsed.groups };
      }
    } catch (err) {
      this.log?.warn?.("groupControl load failed", String(err?.message ?? err).slice(0, 120));
    }
  }

  #save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const raw = JSON.stringify(this.data, null, 2) + "\n";
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, raw, "utf8");
      try { renameSync(tmp, this.file); } catch {
        writeFileSync(this.file, raw, "utf8");
        try { rmSync(tmp, { force: true }); } catch {}
      }
    } catch (err) {
      this.log?.warn?.("groupControl save failed", String(err?.message ?? err).slice(0, 120));
    }
  }

  isAiFriendlyGroup(gid) { return Boolean(this.data.groups?.[String(gid ?? "")]?.aiFriendly); }
  isDefaultRelayGroup(gid) { return Boolean(this.data.groups?.[String(gid ?? "")]?.defaultRelay); }
  getDefaultRelayGroups() {
    return Object.entries(this.data.groups ?? {}).filter(([, v]) => Boolean(v?.defaultRelay)).map(([gid]) => String(gid));
  }

  #readSalonPref(gid) {
    try {
      return this.sisterSalon?.db?.prepare?.("SELECT group_name, enabled FROM salon_group_prefs WHERE group_id = ?")?.get?.(String(gid)) ?? null;
    } catch { return null; }
  }

  getEffectiveMode(gid) {
    return this.#resolveGroupMode(String(gid ?? ""));
  }

  #resolveGroupMode(gid, botIds = []) {
    const scope = `g:${gid}`;
    const pool = botIds.length ? this.bots.filter((b) => botIds.includes(b.id)) : this.bots;
    const candidates = pool.length ? pool : this.bots;
    let freeCnt = 0, atCnt = 0, firstMode = "";
    for (const b of candidates) {
      const m = b.store?.get?.(scope)?.groupMode ?? b.config?.policy?.groups?.[gid]?.mode ?? b.config?.policy?.defaultGroupMode ?? "at";
      const norm = m === "free" ? "free" : "at";
      if (!firstMode) firstMode = norm;
      if (norm === "free") freeCnt += 1;
      else atCnt += 1;
    }
    if (!candidates.length) return "at";
    return (freeCnt > atCnt || (freeCnt === atCnt && firstMode === "free")) ? "free" : "at";
  }

  async listGroups({ refresh = false } = {}) {
    const topo = await (this.sisterSalon?.refreshTopology?.({ force: refresh })?.catch?.(() => null) ?? null);
    const map = new Map();

    const ensure = (gid) => {
      const id = String(gid ?? "").trim();
      if (!id) return null;
      if (!map.has(id)) {
        const pref = this.#readSalonPref(id);
        map.set(id, {
          groupId: id,
          groupName: this.sisterSalon?.groupNameMap?.get?.(id) || pref?.group_name || id,
          memberCount: 0,
          botIds: [],
          botNames: [],
          salonEnabled: pref ? Boolean(pref.enabled) : false,
        });
      }
      return map.get(id);
    };

    if (topo?.groups?.length) {
      for (const tg of topo.groups) {
        const cur = ensure(tg.groupId);
        if (!cur) continue;
        if (tg.groupName) cur.groupName = String(tg.groupName);
        cur.memberCount = Number(tg.memberCount || cur.memberCount || 0);
        cur.botIds = (tg.bots ?? []).map((x) => x.id).filter(Boolean);
        cur.botNames = [...(tg.botNames ?? [])];
        cur.salonEnabled = Boolean(tg.enabled);
      }
    } else {
      // Fallback: discover joined groups directly from online bot transports
      for (const b of this.bots) {
        if (!b.transport?.connected || !b.transport?.sendAction) continue;
        try {
          const res = await b.transport.sendAction("get_group_list", {});
          const list = Array.isArray(res?.data) ? res.data : [];
          for (const g of list) {
            const cur = ensure(g.group_id);
            if (!cur) continue;
            if (g.group_name) cur.groupName = String(g.group_name);
            cur.memberCount = Number(g.member_count || cur.memberCount || 0);
            if (!cur.botIds.includes(b.id)) cur.botIds.push(b.id);
            const dn = b.displayName || b.id;
            if (dn && !cur.botNames.includes(dn)) cur.botNames.push(dn);
          }
        } catch {}
      }
    }

    for (const b of this.bots) {
      const gMap = b.config?.policy?.groups ?? {};
      const allow = Array.isArray(b.config?.policy?.allowGroups) ? b.config.policy.allowGroups : [];
      const seen = new Set([...Object.keys(gMap), ...allow].map((x) => String(x ?? "").trim()).filter((x) => x && x !== "*"));
      for (const gid of seen) {
        const cur = ensure(gid);
        if (!cur) continue;
        if (!cur.botIds.includes(b.id)) cur.botIds.push(b.id);
        const dn = b.displayName || b.id;
        if (dn && !cur.botNames.includes(dn)) cur.botNames.push(dn);
      }
    }

    for (const gid of Object.keys(this.data.groups ?? {})) ensure(gid);

    const out = [];
    for (const cur of map.values()) {
      const cfg = this.data.groups?.[cur.groupId] ?? {};
      const mode = this.#resolveGroupMode(cur.groupId, cur.botIds);
      out.push({
        groupId: cur.groupId,
        groupName: cur.groupName || cur.groupId,
        memberCount: cur.memberCount,
        botIds: cur.botIds,
        botNames: cur.botNames,
        mode,
        aiFriendly: Boolean(cfg.aiFriendly),
        defaultRelay: Boolean(cfg.defaultRelay),
        salonEnabled: Boolean(cur.salonEnabled),
      });
    }

    return out.sort((a, b) => (
      (Number(b.mode === "free") - Number(a.mode === "free"))
      || (Number(b.aiFriendly) - Number(a.aiFriendly))
      || (Number(b.defaultRelay) - Number(a.defaultRelay))
      || ((a.memberCount || 9999) - (b.memberCount || 9999))
    ));
  }

  updateGroup({ groupId, mode, aiFriendly, defaultRelay, salonEnabled } = {}) {
    const gid = String(groupId ?? "").trim();
    if (!gid) return { ok: false, error: "missing groupId" };

    if (mode === "free" || mode === "at") {
      const scope = `g:${gid}`;
      for (const b of this.bots) {
        b.store?.set?.(scope, { groupMode: mode });
        b.config.policy = b.config.policy ?? {};
        b.config.policy.groups = b.config.policy.groups ?? {};
        b.config.policy.groups[gid] = { ...(b.config.policy.groups[gid] ?? {}), mode };
        if (Array.isArray(b.config.policy.allowGroups) && b.config.policy.allowGroups.length > 0) {
          const list = b.config.policy.allowGroups.map(String);
          if (!list.includes(gid)) b.config.policy.allowGroups.push(gid);
        }
        try { this.persistPolicyGroupsFn?.(b.config, this.log); } catch {}
      }
    }

    if (typeof aiFriendly === "boolean" || typeof defaultRelay === "boolean") {
      const prev = this.data.groups[gid] ?? {};
      this.data.groups[gid] = {
        aiFriendly: typeof aiFriendly === "boolean" ? aiFriendly : Boolean(prev.aiFriendly),
        defaultRelay: typeof defaultRelay === "boolean" ? defaultRelay : Boolean(prev.defaultRelay),
        updatedAt: Date.now(),
      };
      this.#save();
      if (aiFriendly === true) this.aiRadar?.resetGroupStreaks?.(gid);
    }

    if (typeof salonEnabled === "boolean") {
      this.sisterSalon?.setGroupEnabled?.(gid, salonEnabled);
    }
    return { ok: true, groupId: gid };
  }

  #resolveRelayStatus(ownerStatus, text) {
    if (this.ownerPresence?.resolveRelayStatus) {
      return this.ownerPresence.resolveRelayStatus(ownerStatus, text);
    }
    const explicit = String(ownerStatus ?? "").trim();
    if (explicit) return explicit;
    if (/(?:先别找|别找|别打扰|勿扰|有事)/.test(text)) return "dnd";
    return "";
  }

  async relayToGroups({ botId, text, targetGroups = [], allFreeGroups = false, ownerStatus = "" } = {}) {
    const bot = this.bots.find((b) => b.id === String(botId ?? "").trim());
    if (!bot || (bot.transport && bot.transport.connected === false)) return { ok: false, error: "bot offline" };
    const cleanText = String(text ?? "").trim().slice(0, 800);
    if (!cleanText) return { ok: false, error: "empty text" };

    const all = await this.listGroups();
    const botGroups = all.filter((g) => !g.botIds?.length || g.botIds.includes(bot.id));
    const pool = botGroups.length ? botGroups : all;
    const briefList = pool.map((g) => ({ groupId: g.groupId, groupName: g.groupName, mode: g.mode, defaultRelay: g.defaultRelay }));

    let targets = [];
    if (allFreeGroups === true) {
      targets = pool.filter((g) => g.mode === "free");
    } else if (Array.isArray(targetGroups) && targetGroups.length > 0) {
      const seen = new Set();
      for (const raw of targetGroups) {
        const kw = String(raw ?? "").trim();
        if (!kw) continue;
        const low = kw.toLowerCase();
        for (const g of pool) {
          if (seen.has(g.groupId)) continue;
          const gName = String(g.groupName || "").toLowerCase();
          if (g.groupId === kw || g.groupId.endsWith(kw) || (gName && gName.includes(low))) {
            seen.add(g.groupId);
            targets.push(g);
          }
        }
      }
      if (!targets.length) return { ok: false, error: "找不到匹配的群", availableGroups: briefList };
    } else {
      const defaults = pool.filter((g) => g.defaultRelay === true);
      if (defaults.length) targets = defaults;
      else {
        const frees = pool.filter((g) => g.mode === "free");
        if (frees.length === 1) targets = frees;
        else {
          return {
            ok: false,
            needClarify: true,
            error: "未设置默认传话群且存在多个可选群，请先确认要发到哪个群（或在控制台勾选默认传话群）",
            availableGroups: briefList,
          };
        }
      }
    }

    if (!targets.length) return { ok: false, error: "当前没有符合条件的群可以传话", availableGroups: briefList };

    const resolvedStatus = this.#resolveRelayStatus(ownerStatus, cleanText);
    const sent = [];
    for (const g of targets) {
      const res = await bot.sender?.sendText?.({ group_id: Number(g.groupId) }, "group", cleanText);
      const msgId = res?.data?.message_id ?? undefined;
      bot.hub?.director?.rememberMessage?.(g.groupId, { id: msgId, uin: bot.selfId, name: bot.displayName, text: cleanText });
      bot.floor?.remember?.(g.groupId, { id: msgId, uin: bot.selfId, nick: bot.displayName, to: [], text: cleanText });
      bot.hub?.groupHistory?.record?.({ gid: g.groupId, msgId, uin: bot.selfId, name: bot.displayName, text: cleanText, isBot: true });

      if (resolvedStatus) this.ownerPresence?.setForBot?.(bot.id, { status: resolvedStatus, source: "private" });
      for (const peer of this.bots) {
        if (peer.id === bot.id) continue;
        if (g.botIds?.length && !g.botIds.includes(peer.id)) continue;
        if (peer.transport && peer.transport.connected === false) continue;
        this.ownerPresence?.observeIncoming?.({
          botId: peer.id, kind: "group", groupId: g.groupId, isOwner: false, isSibling: true,
          speakerBotId: bot.id, speakerName: bot.displayName, text: cleanText,
        });
      }
      sent.push({ groupId: g.groupId, groupName: g.groupName });
    }
    return { ok: true, sent, text: cleanText, ...(resolvedStatus ? { statusUpdated: resolvedStatus } : {}) };
  }
}
