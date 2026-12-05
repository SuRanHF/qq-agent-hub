/** Core voice/delivery tag stripping helper (zero dependency on optional plugin-voice). */
const DEFAULT_KNOWN_TAGS = [
  "笑", "轻笑", "叹气", "耳语", "喊叫", "抽泣", "惊呼", "咳嗽", "清嗓", "哼鼻子",
  "大笑", "哈气", "喘息", "打哈欠", "吸气", "倒吸凉气", "笑声", "哼笑",
  "laughing", "giggles", "sighing", "whispers", "shouting", "crying", "gasp", "cough", "clears throat", "snorts",
  "唱歌", "哼歌",
];

const BUILTIN_TAG_RE = new RegExp(
  `\\[(?:${DEFAULT_KNOWN_TAGS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\]`,
  "gi",
);

export function stripVoiceTags(text) {
  return String(text ?? "")
    .replace(BUILTIN_TAG_RE, "")
    .replace(/\[(?:语音|文字)\]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export { stripVoiceTags as stripTags };
