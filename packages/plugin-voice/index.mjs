import { createAsr } from "./src/asr/index.mjs";
import { createTts, stripTags, tagHint } from "./src/tts/index.mjs";

export { createTts, createAsr, stripTags, tagHint };

/**
 * Optional Voice plugin (TTS replies + offline SenseVoice ASR).
 */
export default {
  id: "voice",
  name: "Voice (TTS & ASR)",
  version: "0.1.0",
  description: "QQ 语音条合成（Qwen / Breeze TTS）与离线 SenseVoice 语音识别",

  async setupBot({ bot, config = {}, log, options = {} } = {}) {
    const voiceCfg = { ...(config.voice ?? {}), ...(options.voice ?? {}) };
    const asrCfg = { ...(config.asr ?? {}), ...(options.asr ?? {}) };
    const tts = createTts(voiceCfg, config.paths ?? {}, log);
    const asr = asrCfg.enabled !== false ? createAsr(asrCfg, config.paths ?? {}, log) : null;

    const handleVoiceCmd = async (arg, { key, reply, isOwner }) => {
      if (!isOwner) return false;
      const a = String(arg ?? "").trim().toLowerCase();
      if (!a || a === "status" || a === "状态") {
        const entry = bot.store.syncModes(key);
        const mode = bot.store.voiceMode(entry, voiceCfg.mode ?? "off");
        const dialect = bot.store.dialectFor(entry);
        return reply(`当前语音模式：${mode}｜方言：${dialect}｜TTS 提供方：${voiceCfg.provider || "local"}`);
      }
      if (["on", "off", "auto", "开", "关", "自动"].includes(a)) {
        const mapped = a === "开" ? "on" : a === "关" ? "off" : a === "自动" ? "auto" : a;
        bot.store.set(key, { voice: mapped, voiceUntil: null });
        return reply(`已将本会话语音模式设为：${mapped}`);
      }
      return reply("用法：/voice <on|off|auto|status>");
    };

    const handleDialectCmd = async (arg, { key, reply, isOwner }) => {
      if (!isOwner) return false;
      const a = String(arg ?? "").trim().toLowerCase();
      if (a === "sh" || a === "上海话") {
        bot.store.set(key, { dialect: "sh" });
        return reply("已切换方言提示：上海话（sh）");
      }
      if (a === "zh" || a === "普通话") {
        bot.store.set(key, { dialect: "zh" });
        return reply("已切换回普通话（zh）");
      }
      return reply("用法：/dialect <zh|sh>");
    };

    return {
      provideTts() {
        return tts;
      },

      provideAsr() {
        return asr;
      },

      async collectPromptContributions(composeCtx) {
        const key = composeCtx.key || "";
        const entry = bot.store?.syncModes?.(key) ?? {};
        const mode = bot.store?.voiceMode?.(entry, voiceCfg.mode ?? "off") ?? "off";
        if (mode === "off") return null;
        return {
          hints: [tagHint(voiceCfg)],
        };
      },

      commands: {
        voice: handleVoiceCmd,
        语音: handleVoiceCmd,
        dialect: handleDialectCmd,
        方言: handleDialectCmd,
      },

      helpLines(isOwner) {
        if (!isOwner) return [];
        const p = config.policy?.commandPrefix || "/";
        return [
          `${p}voice <on|off|auto|status> — 开关 QQ 语音条回复`,
          `${p}dialect <zh|sh> — 切换语音方言`,
        ];
      },
    };
  },
};
