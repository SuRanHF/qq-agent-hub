import {
  BARE_MUTE_RE,
  handleDismissCommand,
  handleForgetCommand,
  handleGroupCommand,
  handleMemorySearch,
  handleMoodCommand,
  handleProactiveCommand,
  handleRollcallCommand,
  parseExtCommand,
} from "../shared/commands-ext.mjs";
import { BARE_UNMUTE_RE, handleMuteDispatch, parseDuration } from "../shared/mute-control.mjs";
import { buildHelpText, buildShortcutsText, handleModelAndGrantCheck } from "./commands-help.mjs";

const CMD_ALIASES = {
  帮助: "help",
  菜单: "help",
  状态: "status",
  重开: "new",
  新会话: "new",
  快捷语: "shortcuts",
  报到: "rollcall",
  散会: "dismiss",
  心情: "mood",
  记住: "remember",
  记忆: "memory",
  忘掉: "forget",
  主动: "proactive",
  模型: "model",
  授权: "grant",
  群: "group",
  闭嘴: "mute",
  静音: "mute",
  说话: "unmute",
  解除静音: "unmute",
  撤回: "recall",
  传话: "relay",
};

/**
 * Command dispatcher middleware (order: 40).
 * Executes built-in core commands first, then queries `pluginManager.resolveCommand` and natural-language plugin hooks.
 */
export function createCommandsMiddleware({ bot }) {
  const buildCommandRouter = () => ({
    cfg: bot.config,
    config: bot.config,
    selfId: bot.selfId,
    floor: bot.floor,
    mood: bot.mood,
    grants: bot.grants,
    memDb: bot.memDb,
    digest: bot.digest,
    store: bot.store,
    lanes: bot.lanes,
    groupControl: bot.groupControl,
    bots: bot.hubBots,
    isOwner: (evt) => bot.perm.isOwner(evt),
    sendText: (target, kind, text, opts) => bot.sender.sendText(target, kind, text, opts),
  });

  async function dispatchCommand(cmd, arg, ctx) {
    const { target, kind, key, evt, perm } = ctx;
    const isOwner = Boolean(perm?.isOwner);
    const low = CMD_ALIASES[cmd] || cmd.toLowerCase();
    const reply = (text) => bot.sender.sendText(target, kind, text, { __ignoreShield: true });

    if (low === "help") {
      await reply(buildHelpText({ bot, isOwner }));
      return true;
    }
    if (low === "shortcuts") {
      if (!isOwner) return true;
      await reply(buildShortcutsText({ bot, kind, isOwner }));
      return true;
    }
    if (low === "status") {
      const eng = bot.config.engine?.kind || bot.config.dsh?.kind || "openai-api";
      const model = bot.store.currentOverride(key)?.model || bot.config.engine?.model || "-";
      const muted = bot.store.isMuted(key) ? "是" : "否";
      const loaded = bot.pluginManager?.listLoaded?.()?.map((p) => p.id).join(", ") || "无";
      await reply([
        `🤖 ${bot.displayName} (${bot.id})`,
        `· 连接：${bot.transport?.connected ? "在线" : "离线"} | 引擎：${eng} | 模型：${model}`,
        `· 静音中：${muted} | 活跃会话：${bot.store.all().length}`,
        `· 已启用插件：${loaded}`,
      ].join("\n"));
      return true;
    }
    if (low === "new" || low === "reset") {
      bot.store.resetEngineSession(key);
      await reply("已重置当前对话上下文。");
      return true;
    }

    const mgReply = handleModelAndGrantCheck(low, arg, { bot, key, target, kind, isOwner });
    if (mgReply !== null) {
      await reply(mgReply);
      return true;
    }

    const router = buildCommandRouter();
    if (low === "group" && isOwner) {
      await handleGroupCommand(router, arg, { target, kind, evt });
      return true;
    }
    if (low === "rollcall" && isOwner) {
      await handleRollcallCommand(router, { target, kind, key, evt });
      return true;
    }
    if (low === "dismiss" && isOwner) {
      await handleDismissCommand(router, { target, kind, key, evt });
      return true;
    }
    if (low === "mood" && isOwner) {
      await handleMoodCommand(router, arg, { target, kind, key, evt });
      return true;
    }
    if (low === "memory" && /^search\s+/i.test(arg)) {
      await handleMemorySearch(router, arg.replace(/^search\s+/i, "").trim(), { target, kind, key });
      return true;
    }
    if (low === "forget" && isOwner) {
      await handleForgetCommand(router, arg, { target, kind, key, evt });
      return true;
    }
    if (low === "proactive" && isOwner) {
      await handleProactiveCommand(router, arg, { target, kind, key, evt, parseDuration });
      return true;
    }
    if ((low === "mute" || low === "unmute") && isOwner) {
      const txt = low === "mute" ? `闭嘴 ${arg}`.trim() : "说话";
      await handleMuteDispatch(bot, ctx, txt);
      return true;
    }
    if (low === "recall" && isOwner) {
      const count = Math.max(1, Math.min(5, parseInt(String(arg || "1"), 10) || 1));
      const ids = bot.sender.takeRecentSent(key, count);
      for (const mid of ids) {
        try { await bot.transport.sendAction("delete_msg", { message_id: mid }); } catch {}
      }
      return true;
    }
    if (low === "relay" && isOwner && bot.groupControl) {
      const res = await bot.groupControl.relayToGroups({ botId: bot.id, text: arg });
      await reply(res.ok ? `已传话到 ${res.sent?.length ?? 1} 个群。` : `传话失败：${res.error || "未知错误"}`);
      return true;
    }

    // Plugin-provided slash commands (`gomoku`, `sing`, `voice`, `memewiki`, `stickers`, `social`, `proactive`, `memory`)
    const pluginHandled = await bot.pluginManager?.resolveCommand?.(bot.id, low, arg, {
      key,
      target,
      kind,
      evt,
      perm,
      isOwner,
      bot,
      reply,
      raw: `${bot.config.policy?.commandPrefix || "/"}${cmd} ${arg}`.trim(),
    });
    if (pluginHandled) return true;

    return false;
  }

  return {
    id: "commands",
    order: 40,
    async fn(ctx, next) {
      const { parsed, perm, target, kind } = ctx;
      const raw = String(parsed?.text ?? "").trim();
      const prefix = bot.config.policy?.commandPrefix || "/";

      // 1. Explicit `/cmd ...` prefix
      if (raw.startsWith(prefix)) {
        const body = raw.slice(prefix.length).trim();
        const m = body.match(/^([^\s]+)(?:\s+([\s\S]*))?$/);
        if (m) {
          const cmd = m[1];
          const arg = (m[2] ?? "").trim();
          const handled = await dispatchCommand(cmd, arg, ctx);
          if (handled) return;
          if (!perm?.isOwner && bot.pluginManager?.isKnownNonOwnerCommand?.(bot.id, raw, prefix)) {
            await bot.sender.sendText(target, kind, "该指令仅限管理员使用。", { __ignoreShield: true });
            return;
          }
        }
      }

      // 2. Owner bare mute/unmute & natural-language shortcuts
      if (perm?.isOwner) {
        if (BARE_MUTE_RE.test(raw) || BARE_UNMUTE_RE.test(raw)) {
          if (await handleMuteDispatch(bot, ctx, raw)) return;
        }
        const ext = parseExtCommand(raw, { isOwner: true });
        if (ext) {
          const handled = await dispatchCommand(ext.cmd, ext.arg, ctx);
          if (handled) return;
        }
        if (await bot.pluginManager?.handleNaturalCommand?.(bot.id, raw, ctx)) {
          return;
        }
      }

      return next();
    },
  };
}
