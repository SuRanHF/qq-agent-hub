import {
  formatShortcutsHelp,
  parseExtCommand,
} from "../shared/commands-ext.mjs";
import { listModelsForEngine, parseModelCommand, resolveModel } from "../shared/model-switch.mjs";

/**
 * Dynamically formats `/help` and `/shortcuts` by combining core commands with plugin-contributed help lines.
 */
export function buildHelpText({ bot, isOwner = false } = {}) {
  const prefix = bot?.config?.policy?.commandPrefix || "/";
  const coreLines = [
    `${prefix}help — 显示可用指令列表`,
    `${prefix}status — 查看当前引擎与会话状态`,
    `${prefix}new — 清空当前对话上下文，开启新会话`,
    `${prefix}remember <内容> / ${prefix}memory / ${prefix}forget — 长期记忆管理`,
  ];

  const ownerLines = isOwner
    ? [
        `${prefix}model [模型名] — 查看或切换当前模型`,
        `${prefix}grant <none|media|full|status|clear> — 调整当前工具权限`,
        `${prefix}group <status|at|free|chime> — 调整群聊回复模式`,
        `${prefix}mute [时长] / ${prefix}unmute — 暂定静音与恢复发言`,
        `${prefix}recall [条数] — 撤回最近发出的消息`,
        `${prefix}mood [status|reset|+10|-10] — 查看或调整心情`,
        `${prefix}proactive <status|off|on> — 控制主动冒泡`,
        `${prefix}selftest — 运行能力自测`,
        `${prefix}shortcuts — 查看口语快捷指令`,
      ]
    : [];

  const pluginLines = bot?.pluginManager?.collectHelpLines?.(bot.id, isOwner) ?? [];
  const sections = ["📖 可用指令", ...coreLines];
  if (ownerLines.length) sections.push("", "🔧 管理员指令", ...ownerLines);
  if (pluginLines.length) sections.push("", "🧩 已启用插件指令", ...pluginLines);
  return sections.join("\n");
}

export function buildShortcutsText({ bot, kind = "private", isOwner = false } = {}) {
  const pluginLines = bot?.pluginManager?.collectShortcutLines?.(bot.id, { kind, isOwner }) ?? [];
  return formatShortcutsHelp({ privateSelfTest: kind === "private" && isOwner, pluginLines });
}

export function handleModelAndGrantCheck(cmd, arg, { bot, key, target, kind, isOwner }) {
  if (!isOwner) return null;
  const eng = bot.config.engine?.kind || bot.config.dsh?.kind || "openai-api";
  if (cmd === "model") {
    const sub = String(arg ?? "").trim();
    if (!sub || sub === "list" || sub === "status") {
      const cur = bot.store.currentOverride(key)?.model || bot.config.engine?.model || "-";
      const avail = listModelsForEngine(eng);
      return `当前模型：${cur}（引擎：${eng}）\n可选示例：${avail.slice(0, 6).join("、")}`;
    }
    if (/^(reset|clear|default|恢复|默认)$/i.test(sub)) {
      bot.store.set(key, { modelOverride: null });
      return "已恢复默认模型设置。";
    }
    const parsed = parseModelCommand(`/model ${sub}`, { engine: eng });
    const resolved = parsed?.model || resolveModel(sub, { engine: eng })?.model || sub;
    bot.store.applyModelOverride(key, { model: resolved, turns: parsed?.turns, minutes: parsed?.minutes, oneShot: parsed?.oneShot });
    return `已切换会话模型为：${resolved}`;
  }
  if (cmd === "grant") {
    const sub = String(arg ?? "").trim().toLowerCase();
    const scope = `${kind}:${kind === "group" ? target.group_id : target.user_id}`;
    if (!sub || sub === "status") {
      const cur = bot.grants.resolve(scope);
      return `当前作用域（${scope}）工具授权：${cur?.preset || "none"}`;
    }
    if (sub === "clear" || sub === "none" || sub === "off") {
      bot.grants.remove(scope);
      return `已收回 ${scope} 的临时工具授权。`;
    }
    if (["media", "full"].includes(sub)) {
      bot.grants.set(scope, sub);
      return `已将 ${scope} 工具授权设为：${sub}`;
    }
    return "用法：/grant <none|media|full|status|clear>";
  }
  return null;
}

export function maybeHandleExtAlias(raw, { isOwner }) {
  return parseExtCommand(raw, { isOwner });
}
