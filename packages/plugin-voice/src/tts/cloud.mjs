import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Breeze Cloud TTS (https://api.breeze.blue/v1/text-to-speech/{voice_id}).
 * Returns finished audio (mp3 by default), so no ffmpeg step is needed.
 *
 * The service occasionally answers 404 "Voice not found" on a perfectly valid
 * voice; measured 11/12 success with a single retry, so retry is mandatory.
 */
export class BreezeTtsCloud {
  constructor(cfg, paths, log) {
    this.cfg = cfg;
    this.cloud = cfg.cloud ?? {};
    this.dir = join(paths.dataDir, "voice");
    this.log = log;
    mkdirSync(this.dir, { recursive: true });
    this.baseUrl = (this.cloud.baseUrl ?? "https://api.breeze.blue").replace(/\/$/, "");
    this.voiceId = this.cloud.voiceId;
    if (!this.voiceId) throw new Error("voice.cloud.voiceId is required");
  }

  async synthesize(text) {
    if (!text || !text.trim()) throw new Error("empty text");
    const clipped = [...text.trim()].slice(0, this.cfg.maxChars ?? 200).join("");
    const body = {
      text: clipped,
      ...(this.cloud.modelId ? { model_id: this.cloud.modelId } : {}),
      ...(this.cloud.languageCode ? { language_code: this.cloud.languageCode } : {}),
      ...(this.cfg.instruction ? { instructions: this.cfg.instruction } : {}),
      ...(this.cfg.cfgScale > 0
        ? { voice_settings: { guidance_scale: Math.min(10, Math.max(1, this.cfg.cfgScale)) } }
        : {}),
    };
    const attempts = Math.max(1, this.cloud.retries ?? 4);
    let lastError = null;
    const started = Date.now();
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs ?? 120000);
        let res;
        try {
          res = await fetch(
            `${this.baseUrl}/v1/text-to-speech/${encodeURIComponent(this.voiceId)}?output_format=${this.cloud.format ?? "mp3"}&delivery=sync` +
              (this.cloud.voiceType ? `&voice_type=${this.cloud.voiceType}` : ""),
            {
              method: "POST",
              headers: { "content-type": "application/json", "xi-api-key": this.cloud.apiKey },
              body: JSON.stringify(body),
              signal: controller.signal,
            },
          );
        } finally {
          clearTimeout(timer);
        }
        if (res.ok) {
          const audio = Buffer.from(await res.arrayBuffer());
          if (audio.length < 512) throw new Error(`short audio (${audio.length} bytes)`);
          const file = join(this.dir, `${randomUUID()}.${this.cloud.format ?? "mp3"}`);
          writeFileSync(file, audio);
          this.log.info(`tts(cloud) ${clipped.length} chars -> ${(audio.length / 1024).toFixed(0)} KB in ${Date.now() - started}ms`);
          return { file, bytes: audio.length, seconds: null };
        }
        const detail = (await res.text()).slice(0, 200);
        lastError = new Error(`tts http ${res.status}: ${detail}`);
        this.log.warn(`tts(cloud) attempt ${attempt}/${attempts} failed: ${res.status}`);
        if (res.status !== 404 && res.status !== 429 && res.status < 500) {
          lastError.fatal = true;
          throw lastError;
        }
      } catch (err) {
        lastError = err;
        if (err?.fatal) throw err;
        this.log.warn(`tts(cloud) attempt ${attempt}/${attempts} error: ${String(err.message ?? err).slice(0, 120)}`);
      }
      if (attempt < attempts) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    throw lastError ?? new Error("tts failed");
  }
}
