import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { GROUP_POLICY } from "../shared/dsh/codex-group-policy.mjs";
import { readBotPersona } from "../shared/persona.mjs";

/**
 * Zero-dependency OpenAI-compatible HTTP Chat Completions engine.
 * Works out of the box with OpenAI, DeepSeek, OpenRouter, vLLM, Ollama, Qwen, etc.
 */
export class OpenAiApiEngine {
  constructor(fullConfig, log, fetchImpl = fetch) {
    this.full = fullConfig;
    this.cfg = fullConfig.engine ?? fullConfig.dsh ?? {};
    this.paths = fullConfig.paths ?? {};
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.sessionsDir = join(this.paths.dataDir || join(this.cfg.cwd || ".", "data"), "openai-sessions");
  }

  #resolveApiKey() {
    if (this.cfg.apiKey) return String(this.cfg.apiKey).trim();
    const envName = String(this.cfg.apiKeyEnv || "OPENAI_API_KEY").trim();
    return String(process.env[envName] || process.env.OPENAI_API_KEY || "").trim();
  }

  #resolveBaseUrl() {
    const raw = String(this.cfg.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").trim();
    return raw.replace(/\/+$/, "");
  }

  #sessionFile(scope) {
    const safe = String(scope || "default").replace(/[^\w.-]/g, "_");
    return join(this.sessionsDir, `${safe}.json`);
  }

  #loadHistory(scope, sessionId) {
    if (!sessionId) return [];
    const f = this.#sessionFile(scope);
    if (!existsSync(f)) return [];
    try {
      const data = JSON.parse(readFileSync(f, "utf8"));
      if (data?.sessionId === sessionId && Array.isArray(data.messages)) return data.messages;
    } catch {}
    return [];
  }

  #saveHistory(scope, sessionId, messages) {
    try {
      mkdirSync(this.sessionsDir, { recursive: true });
      const maxTurns = Math.max(2, Number(this.cfg.maxHistoryTurns ?? 20));
      const trimmed = messages.slice(-(maxTurns * 2));
      writeFileSync(this.#sessionFile(scope), JSON.stringify({ sessionId, updatedAt: Date.now(), messages: trimmed }, null, 2) + "\n", "utf8");
    } catch (err) {
      this.log?.warn?.("openai session save failed:", String(err?.message ?? err).slice(0, 120));
    }
  }

  #buildSystemPrompt(restricted) {
    const persona = readBotPersona(this.full);
    const base = persona || `你是 ${this.full?.displayName || "QQ 智能助手"}，请用自然、口语、简洁的方式聊天。`;
    return restricted ? `${base}\n\n${GROUP_POLICY}` : base;
  }

  #buildUserContent(prompt, visionFiles = [], images = []) {
    const rawImgs = (visionFiles?.length ? visionFiles : images) ?? [];
    if (!rawImgs.length) return String(prompt ?? "");
    const parts = [{ type: "text", text: String(prompt ?? "") }];
    for (const img of rawImgs) {
      if (img?.data && img?.mediaType) {
        parts.push({ type: "image_url", image_url: { url: `data:${img.mediaType};base64,${img.data}` } });
      } else if (img?.url) {
        parts.push({ type: "image_url", image_url: { url: String(img.url) } });
      }
    }
    return parts;
  }

  async run(opts = {}) {
    const benchmark = opts.benchmark === true;
    const prompt = String(opts.prompt ?? "");
    if (!prompt.trim()) {
      return { sessionId: benchmark ? undefined : opts.sessionId, finalText: "", exitCode: 1, timedOut: false, stderr: "empty prompt" };
    }
    const apiKey = this.#resolveApiKey();
    const baseUrl = this.#resolveBaseUrl();
    if (!apiKey && !/^https?:\/\/(?:127\.0\.0\.1|localhost)/i.test(baseUrl)) {
      const envName = this.cfg.apiKeyEnv || "OPENAI_API_KEY";
      const msg = `Missing API key for openai-api engine (set engine.apiKey or ${envName}).`;
      return { sessionId: benchmark ? undefined : opts.sessionId, finalText: benchmark ? "" : msg, exitCode: 1, timedOut: false, stderr: msg };
    }

    const restricted = benchmark || opts.grant?.preset === "none" || opts.tier !== "owner_full";
    const scope = String(opts.scope || "default");
    const sid = benchmark ? undefined : (opts.sessionId || randomUUID());
    const history = benchmark ? [] : this.#loadHistory(scope, opts.sessionId);
    const sysPrompt = this.#buildSystemPrompt(restricted);
    const userContent = this.#buildUserContent(prompt, opts.visionFiles, opts.images);

    const messages = [
      ...(sysPrompt ? [{ role: "system", content: sysPrompt }] : []),
      ...history,
      { role: "user", content: userContent },
    ];

    const model = String(opts.modelOverride || this.cfg.model || "gpt-4o-mini");
    const timeoutMs = Math.max(5_000, Number(opts.timeoutMs ?? this.cfg.timeoutMs ?? 120_000));
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    const combinedSignal = opts.signal ? AbortSignal.any([ctrl.signal, opts.signal]) : ctrl.signal;

    const body = {
      model,
      messages,
      ...(this.cfg.temperature !== undefined ? { temperature: Number(this.cfg.temperature) } : {}),
      ...(this.cfg.maxTokens !== undefined ? { max_tokens: Number(this.cfg.maxTokens) } : {}),
    };

    try {
      const headers = {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...(this.cfg.extraHeaders && typeof this.cfg.extraHeaders === "object" ? this.cfg.extraHeaders : {}),
      };
      const res = await this.fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: combinedSignal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        const msg = `HTTP ${res.status}: ${errText.slice(0, 180)}`;
        this.log?.warn?.("openai-api error:", msg);
        return { sessionId: sid, finalText: "", exitCode: 1, timedOut: false, stderr: msg };
      }
      const data = await res.json();
      const rawChoice = data?.choices?.[0]?.message?.content;
      const replyText = Array.isArray(rawChoice)
        ? rawChoice.map((c) => (typeof c === "string" ? c : c?.text ?? "")).join("").trim()
        : String(rawChoice ?? "").trim();

      if (!benchmark && replyText) {
        const nextHistory = [
          ...history,
          { role: "user", content: prompt },
          { role: "assistant", content: replyText },
        ];
        this.#saveHistory(scope, sid, nextHistory);
      }

      return {
        sessionId: sid,
        finalText: replyText,
        exitCode: 0,
        timedOut: false,
        stderr: "",
      };
    } catch (err) {
      const aborted = Boolean(opts.signal?.aborted);
      const errMsg = String(err?.message ?? err);
      if (!aborted) this.log?.warn?.("openai-api request failed:", errMsg.slice(0, 180));
      return {
        sessionId: sid,
        finalText: "",
        exitCode: 1,
        timedOut,
        stderr: errMsg,
        ...(aborted ? { reason: { kind: "aborted" } } : {}),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async stop() {}
}
