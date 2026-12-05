/**
 * Group floor, addressing, and mute-inbox middleware (order: 30).
 * Coordinates 1..N sibling bots via GroupDirector and plugin floor hints via PluginManager.
 */
export function createGroupFloorMiddleware({ bot }) {
  return {
    id: "group-floor",
    order: 30,
    async fn(ctx, next) {
      const { evt, parsed, kind, key, perm } = ctx;
      if (kind !== "group") return next();

      const gid = String(evt.group_id ?? "");
      const rawText = String(parsed?.text ?? "").trim();
      const senderUin = String(evt.user_id ?? "");

      // Record in shared history & local recent ring
      bot.groupHistory?.recordIncomingEvent?.(evt, parsed, {
        floor: bot.floor,
        director: bot.groupDirector,
        selfId: bot.selfId,
        shield: bot.shield,
      });

      const addressing = bot.floor
        ? await bot.floor.addressing(gid, parsed, bot.selfId, senderUin, { groupHistory: bot.groupHistory })
        : {
            mentioned: parsed.mentioned,
            atAll: parsed.atAll,
            targets: new Set(),
            replyToUin: "",
            namesCalled: [],
          };
      ctx.addressing = addressing;

      const mentionedMe = Boolean(
        parsed.mentioned ||
        addressing.mentioned ||
        (bot.selfId && addressing.targets?.has?.(String(bot.selfId))) ||
        (bot.selfId && String(addressing.replyToUin) === String(bot.selfId))
      );
      ctx.mentionedMe = mentionedMe;

      // Muted in this group: buffer context silently unless owner issues unmute command earlier in pipeline
      if (bot.store?.isMuted?.(key) && !perm?.isOwner) {
        const who = parsed.senderName || senderUin;
        bot.store.appendMuteInbox(key, `[${who}] ${rawText}`, mentionedMe);
        return;
      }

      bot.groupDirector?.noteIncoming?.({ bot, evt, parsed, kind });
      await bot.pluginManager?.notifyGroupMessage?.(bot.id, { key, gid, evt, parsed, bot });

      const pluginHints = bot.pluginManager?.collectGroupFloorHints?.(bot.id, ctx) ?? {};
      if (pluginHints.handled) return;

      const grpPolicy = bot.config.policy?.groups?.[gid] ?? {};
      const storeMode = bot.store?.get?.(key)?.groupMode;
      const hubMode = bot.groupControl?.getEffectiveMode?.(gid);
      const mode = storeMode || grpPolicy.mode || hubMode || bot.config.policy?.defaultGroupMode || (bot.config.policy?.requireAtInGroup ? "at" : "free");

      // In `at` mode, only respond when explicitly mentioned/replied-to or forced by a plugin (e.g. active game)
      if (mode !== "free" && !mentionedMe && !addressing.atAll && !pluginHints.forceAllow) {
        return;
      }

      const coord = bot.groupDirector?.coordinate?.({ bot, evt, parsed, addressing, pluginHints }) ?? { allow: true };
      if (!coord.allow) return;

      ctx.directorNote = coord.directorNote || "";
      ctx.bystanderNote = coord.bystanderNote || "";
      ctx.replyToId = evt.message_id;
      ctx.quoteOk = Boolean(mentionedMe || evt.message_id);

      return next();
    },
  };
}
