const DEEP_TASK_RE = /(?:请?帮我|分析|排查|debug|报错|异常|架构|设计|方案|重构|实现|编写|脚本|算法|源码|为什么|区别|原理|总结|复盘|翻译|对比|评测)/i;
const CASUAL_SHORT_RE = /^(?:哈哈+|嗯+|哦+|好[啊呀吧哦]*|行[吧呀啊]*|草+|6+|收到|在吗|晚安|早安|睡觉|拜拜|ok|~+|!+|！+)$/i;

/**
 * Adaptive turn mode & effort router.
 * Selects effort depth (`low` | `medium` | `high`) and optional turn mode hints
 * without coupling directly to any optional plugin implementation.
 */
export function resolveAdaptiveTurnMode({
  text = "",
  hasImage = false,
  inActivity = false,
  pluginTurnMode = null,
  isGroup = false,
  mentioned = false,
} = {}) {
  if (pluginTurnMode && typeof pluginTurnMode === "object") {
    return {
      mode: pluginTurnMode.mode || "activity",
      effort: pluginTurnMode.effortOverride || "medium",
      modelOverride: pluginTurnMode.modelOverride || null,
      reason: "plugin",
    };
  }
  if (inActivity) {
    return { mode: "activity", effort: "low", modelOverride: null, reason: "activity" };
  }
  const clean = String(text ?? "").trim();
  if (DEEP_TASK_RE.test(clean) || clean.length >= 160) {
    return { mode: "task", effort: "high", modelOverride: null, reason: "complex" };
  }
  if (!hasImage && (clean.length <= 24 || CASUAL_SHORT_RE.test(clean)) && (!isGroup || !mentioned)) {
    return { mode: "casual", effort: "low", modelOverride: null, reason: "short_casual" };
  }
  return {
    mode: hasImage ? "vision" : "chat",
    effort: "medium",
    modelOverride: null,
    reason: "default",
  };
}
