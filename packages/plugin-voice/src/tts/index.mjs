import { QwenTts } from "./qwen.mjs";
import { BreezeTtsCloud } from "./cloud.mjs";
import { BreezeTtsLocal } from "./local.mjs";
import { stripTags, tagHint, TAGS, providerOf } from "./tags.mjs";

export { QwenTts, BreezeTtsCloud, BreezeTtsLocal, stripTags, tagHint, TAGS, providerOf };

/**
 * Create a unified TTS engine wrapper (`{ synthesize(text, opts), hint(), stripTags }`).
 */
export function createTts(voiceCfg = {}, paths = {}, log = null) {
  const cfg = voiceCfg ?? {};
  const provider = String(cfg.provider ?? "local").toLowerCase();
  if (cfg.mode === "off" && !cfg.enabled) {
    // Allow explicit lazy initialization on `/voice on`
  }

  let engine = null;
  const ensureEngine = () => {
    if (engine) return engine;
    if (provider === "qwen") {
      engine = new QwenTts(cfg, paths, log);
    } else if (provider === "cloud") {
      engine = new BreezeTtsCloud(cfg, paths, log);
    } else {
      if (!cfg.apiUrl) throw new Error("voice.apiUrl is required for local TTS");
      engine = new BreezeTtsLocal(cfg, paths, log);
    }
    return engine;
  };

  return {
    provider,
    hint: (opts) => tagHint(cfg, opts),
    stripTags,
    async synthesize(text, opts = {}) {
      const cleaned = stripTags(text);
      if (!cleaned) return null;
      const eng = ensureEngine();
      return eng.synthesize(cleaned, opts);
    },
  };
}
