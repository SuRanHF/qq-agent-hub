/**
 * Dynamic 1..N bot group floor & turn director.
 * Routes group mentions, coordinates lead responders across sibling bots, and avoids dogpiling.
 */
export class GroupDirector {
  constructor({ bots = [], floor = null, ownerUin = "", groupControl = null, pluginManager = null, log } = {}) {
    this.bots = bots;
    this.floor = floor;
    this.ownerUin = String(ownerUin ?? "");
    this.groupControl = groupControl;
    this.pluginManager = pluginManager;
    this.log = log;
    this.lastActivity = new Map(); // groupId -> { lastBotId, lastAt, topic }
  }

  setBots(bots = []) {
    this.bots = bots;
  }

  noteIncoming({ bot, evt, parsed, kind } = {}) {
    if (kind !== "group" || !evt?.group_id) return;
    const gid = String(evt.group_id);
    const cur = this.lastActivity.get(gid) ?? {};
    this.lastActivity.set(gid, {
      ...cur,
      lastHumanAt: Date.now(),
      lastText: String(parsed?.text ?? "").slice(0, 120),
    });
  }

  noteBotReply({ bot, gid } = {}) {
    if (!gid || !bot) return;
    const cur = this.lastActivity.get(String(gid)) ?? {};
    this.lastActivity.set(String(gid), {
      ...cur,
      lastBotId: bot.id,
      lastBotAt: Date.now(),
    });
  }

  /**
   * Pick which bot has primary floor if the message explicitly names or matches topics,
   * or merge plugin floor hints (`plugin-gomoku`, `plugin-social`, etc.).
   */
  coordinate({ bot, evt, parsed, addressing, pluginHints = null } = {}) {
    const gid = String(evt?.group_id ?? "");
    const selfId = String(bot?.selfId ?? "");
    const hints = pluginHints ?? {};
    const notes = [...(hints.directorNotes ?? [])];
    const bystanderNotes = [...(hints.bystanderNotes ?? [])];

    // Respect plugin-assigned responder (e.g. active gomoku player or AI-radar co-host)
    if (hints.assignedBotUin && selfId && String(hints.assignedBotUin) !== selfId) {
      return {
        allow: Boolean(hints.forceAllow),
        lead: false,
        directorNote: notes.join("；"),
        bystanderNote: bystanderNotes.join("；") || "已有同伴负责本轮主导回复，非必要无需抢答。",
      };
    }

    // Topic affinity routing when multiple bots share the same group
    const text = String(parsed?.text ?? "");
    const mentions = addressing?.targets ? [...addressing.targets] : [];
    const explicitlyCalledMe = selfId && mentions.includes(selfId);
    if (!explicitlyCalledMe && mentions.length > 0) {
      const otherBot = this.bots.find((b) => b.selfId && String(b.selfId) !== selfId && mentions.includes(String(b.selfId)));
      if (otherBot) {
        return {
          allow: Boolean(hints.forceAllow),
          lead: false,
          directorNote: notes.join("；"),
          bystanderNote: `对方这轮点名找了「${otherBot.displayName || otherBot.id}」。`,
        };
      }
    }

    // Optional configurable keyword topic matching from each bot's `persona.topics`
    if (this.bots.length > 1 && text && !explicitlyCalledMe && !addressing?.atAll) {
      for (const peer of this.bots) {
        if (peer.id === bot.id) continue;
        const topics = Array.isArray(peer.config?.persona?.topics) ? peer.config.persona.topics : [];
        if (topics.some((kw) => kw && text.includes(String(kw)))) {
          notes.push(`该话题与「${peer.displayName || peer.id}」专长更贴近`);
          break;
        }
      }
    }

    return {
      allow: true,
      lead: true,
      directorNote: notes.filter(Boolean).join("；"),
      bystanderNote: bystanderNotes.filter(Boolean).join("；"),
      hasOtherActiveActivity: Boolean(hints.hasOtherActiveActivity),
      gid,
    };
  }
}
