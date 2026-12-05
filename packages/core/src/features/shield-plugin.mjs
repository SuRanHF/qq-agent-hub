import { isShieldCommand } from "../shared/shield.mjs";

/**
 * Shield & rate-limit middleware (order: 10).
 * Delegates plugin-specific bypasses (e.g. active game turns or friendly AI co-chat) to PluginManager.
 */
export function createShieldMiddleware({ bot }) {
  return {
    id: "shield",
    order: 10,
    async fn(ctx, next) {
      const { evt, parsed, target, kind, perm } = ctx;
      const rawText = String(parsed?.text ?? "").trim();

      if (perm?.isOwner && kind === "private" && bot.shield && isShieldCommand(rawText)) {
        const res = bot.shield.handleCommand(rawText, {
          evt,
          resolveTarget: (kw) => bot.groupHistory?.resolveName?.(evt.group_id, kw) || kw,
          resolveGroup: () => (evt.group_id ? String(evt.group_id) : ""),
        });
        if (res?.reply) {
          await bot.sender.sendText(target, kind, res.reply, { __ignoreShield: true });
          return;
        }
      }

      if (bot.shield && !perm?.isOwner) {
        const base = bot.shield.checkIncoming(evt);
        if (base?.blocked) {
          ctx.blocked = true;
          return;
        }
      }

      await bot.pluginManager?.notifyIncoming?.(bot.id, ctx);
      const pluginChecks = bot.pluginManager?.collectShieldChecks?.(bot.id, ctx) ?? {};
      if (pluginChecks.aiProfile) ctx.aiProfile = pluginChecks.aiProfile;

      if (bot.shield && !perm?.isOwner && kind === "group") {
        const obs = bot.shield.observe(evt, { text: rawText, receivedAt: ctx.receivedAt });
        if (obs?.blocked) {
          ctx.blocked = true;
          return;
        }
        if (obs?.softCooled && !pluginChecks.bypassSoftCool) {
          ctx.softCooled = true;
          return;
        }
      }

      return next();
    },
  };
}
