import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { prepareSpeech } from "./speak-text.mjs";

/**
 * Alibaba Bailian (DashScope) Qwen-Audio-TTS.
 *
 * Two-step API: POST SpeechSynthesizer -> JSON with a temporary audio URL -> download it.
 * Dialects are selected with the natural-language `instruction` field ("请讲上海话。").
 * A cloned voice is bound to the model that created it, so keep model and voiceId paired.
 */
export class QwenTts {
  constructor(cfg, paths, log) {
    this.cfg = cfg;
    this.q = cfg.qwen ?? {};
    this.dir = join(paths.dataDir, "voice");
    this.log = log;
    mkdirSync(this.dir, { recursive: true });
    this.baseUrl = (this.q.baseUrl ?? "https://dashscope.aliyuncs.com/api/v1").replace(/\/$/, "");
    if (!this.q.apiKey) throw new Error("voice.qwen.apiKey is required");
    if (!this.q.voiceId) throw new Error("voice.qwen.voiceId is required");
  }

  buildInstruction(dialect) {
    const parts = [];
    if (this.q.instruction) parts.push(this.q.instruction);
    if (dialect === "sh") parts.push(this.q.dialectInstruction ?? "请讲上海话。");
    return parts.join("");
  }

  async synthesize(text, { dialect } = {}) {
    if (!text || !text.trim()) throw new Error("empty text");
    // 断句：规范化标点 + 在句子边界截断，避免半句话被念出来
    const clipped = prepareSpeech(text, this.cfg.maxChars ?? 200);
    if (!clipped) throw new Error("empty text after normalization");
    const input = {
      text: clipped,
      voice: this.q.voiceId,
      format: this.q.format ?? "mp3",
      sample_rate: this.q.sampleRate ?? 24000,
    };
    const instruction = this.buildInstruction(dialect);
    if (instruction) input.instruction = instruction;

    const body = { model: this.q.model ?? "qwen-audio-3.1-tts-plus", input };
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs ?? 120000);
    let payload;
    try {
      const res = await fetch(`${this.baseUrl}/services/audio/tts/SpeechSynthesizer`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.q.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      payload = await res.json().catch(() => null);
      if (!res.ok || !payload?.output?.audio?.url) {
        const msg = payload?.message ?? (await Promise.resolve(JSON.stringify(payload))).slice(0, 200);
        throw new Error(`qwen tts http ${res.status}: ${String(msg).slice(0, 200)}`);
      }
    } finally {
      clearTimeout(timer);
    }

    const audioRes = await fetch(payload.output.audio.url);
    if (!audioRes.ok) throw new Error(`qwen tts download failed: ${audioRes.status}`);
    const bytes = Buffer.from(await audioRes.arrayBuffer());
    if (bytes.length < 512) throw new Error(`qwen tts short audio (${bytes.length} bytes)`);

    const file = join(this.dir, `${randomUUID()}.${this.q.format ?? "mp3"}`);
    writeFileSync(file, bytes);
    // 去掉首尾静音：否则每条语音开头都有 0.3~1.1 秒空白，听起来像"断错了地方"
    await this.#trimSilence(file);
    this.log.info(
      `tts(qwen/${dialect ?? "zh"}) ${clipped.length} chars -> ${(bytes.length / 1024).toFixed(0)} KB in ${Date.now() - started}ms`,
    );
    return { file, bytes: bytes.length, seconds: null };
  }

  /** Trim leading/trailing silence in place; keep the original file if ffmpeg is unavailable. */
  #trimSilence(file) {
    return new Promise((resolve) => {
      const tmp = file + ".trim" + (file.endsWith(".mp3") ? ".mp3" : "");
      const args = [
        "-y", "-v", "error", "-i", file,
        "-af", "silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.12:start_threshold=-45dB,areverse",
        tmp,
      ];
      const child = spawn(this.cfg.ffmpeg ?? "ffmpeg", args, { windowsHide: true });
      child.on("error", () => resolve(false));
      child.on("close", (code) => {
        if (code !== 0) return resolve(false);
        try {
          renameSync(tmp, file);
          resolve(true);
        } catch {
          resolve(false);
        }
      });
    });
  }
}
