import { OpenAiApiEngine } from "./openai-api-engine.mjs";
import { DshGuiEngine } from "./dsh-gui-engine.mjs";
import { CodexEngine } from "./codex-engine.mjs";
import { ClaudeEngine } from "./claude-engine.mjs";
import { GeminiEngine } from "./gemini-engine.mjs";

/** Engine factory supporting OpenAI-compatible HTTP API, Claude CLI, Codex CLI, Gemini/AGY CLI, and DSH GUI. */
export function createRunner(configOrEngine, log, extraCfg = null) {
  const full = (configOrEngine?.engine || configOrEngine?.dsh)
    ? { ...(extraCfg ?? {}), ...configOrEngine }
    : { engine: configOrEngine, dsh: configOrEngine, ...(extraCfg ?? {}) };
  const eng = full.engine ?? full.dsh ?? {};
  const kind = String(eng.kind ?? "openai-api").toLowerCase();
  if (kind === "openai" || kind === "openai-api" || kind === "openai-compatible") {
    return new OpenAiApiEngine(full, log);
  }
  if (kind === "codex" || kind === "codex-app-server") return new CodexEngine(full, log);
  if (kind === "claude") return new ClaudeEngine(full, log);
  if (kind === "gemini" || kind === "agy") return new GeminiEngine(full, log);
  return new DshGuiEngine(full, log);
}
