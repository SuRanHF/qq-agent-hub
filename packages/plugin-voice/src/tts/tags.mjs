/**
 * Each engine has its own inline tag vocabulary; never mix them in one request.
 * Breeze: Chinese tags inside square brackets.
 * Qwen (qwen-audio-3.1-tts-*): English tags inside square brackets.
 */
export const TAGS = {
  breeze: [
    "笑", "轻笑", "咯咯笑", "叹气", "惊呼", "耳语", "喊叫", "唱歌", "哼歌",
    "结巴", "停顿", "清嗓", "咳嗽", "吸鼻子", "咂嘴", "啧嘴", "打哈欠",
    "打喷嚏", "打嗝", "吞咽", "闷哼", "冷笑", "哼鼻子", "抽泣", "呜咽",
  ],
  qwen: [
    "sighing", "laughing", "giggles", "whispers", "sad", "angry", "excited",
    "curious", "tired", "bored", "sarcastic", "serious", "surprised",
    "crying", "gasp", "cough", "snorts", "clears throat", "mischievously",
    "empathetic", "panicked", "scornful", "shouting", "reluctantly",
    "very slowly", "very fast",
  ],
};

export function providerOf(voiceCfg) {
  const p = voiceCfg?.provider ?? "local";
  if (p === "qwen") return "qwen";
  return "breeze";
}

/** One-line contract injected into the prompt so the model writes matching tags. */
export function tagHint(voiceCfg, _opts = {}) {
  const p = providerOf(voiceCfg);
  if (p === "qwen") {
    return "【语音标记】发语音可偶带一个英文语气词（如 [laughing] [sighing]，十几条一两次，别放句首）；文字不写。";
  }
  return "【语音标记】发语音可偶带一个中文语气词（如 [笑] [叹气]），唱句用 [唱歌]；一条最多一个，文字不写。";
}

/** Strip every known tag (both vocabularies) - tags belong to the audio, not the bubble. */
export function stripTags(text) {
  const all = [...TAGS.breeze, ...TAGS.qwen].map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp("\\[(?:" + all.join("|") + ")\\]", "gi");
  return text.replace(re, "").replace(/[ \t]{2,}/g, " ").trim();
}
