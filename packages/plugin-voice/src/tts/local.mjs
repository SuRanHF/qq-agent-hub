import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const SAMPLE_RATE = 24000;

/**
 * Client for the Breeze TTS 2 streaming API (`python -m breeze_infer.api`),
 * which answers with raw mono 24 kHz s16le PCM.
 */
export class BreezeTtsLocal {
  constructor(cfg, paths, log) {
    this.cfg = cfg;
    this.dir = join(paths.dataDir, "voice");
    this.log = log;
    mkdirSync(this.dir, { recursive: true });
  }

  async synthesize(text) {
    if (!text || !text.trim()) throw new Error("empty text");
    const clipped = [...text.trim()].slice(0, this.cfg.maxChars).join("");
    const form = new FormData();
    form.set("text", clipped);
    if (this.cfg.instruction) form.set("instruction", this.cfg.instruction);
    form.set("cfg_scale", String(this.cfg.cfgScale ?? 4));
    form.set("seed", String(Math.floor(Math.random() * 100000)));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs ?? 300000);
    const started = Date.now();
    let pcm;
    try {
      const res = await fetch(`${this.cfg.apiUrl.replace(/\/$/, "")}/v1/audio/speech`, {
        method: "POST",
        body: form,
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`tts http ${res.status}: ${(await res.text()).slice(0, 200)}`);
      pcm = Buffer.from(await res.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
    const seconds = pcm.length / 2 / SAMPLE_RATE;
    this.log.info(`tts ${clipped.length} chars -> ${seconds.toFixed(2)}s audio in ${Date.now() - started}ms`);

    const id = randomUUID();
    const pcmPath = join(this.dir, `${id}.pcm`);
    writeFileSync(pcmPath, pcm);
    const outPath = join(this.dir, `${id}.${this.cfg.format === "wav" ? "wav" : "mp3"}`);
    await this.toAudio(pcmPath, outPath, seconds);
    try {
      unlinkSync(pcmPath);
    } catch {
      /* keep going */
    }
    return { file: outPath, seconds, bytes: statSync(outPath).size };
  }

  toAudio(pcmPath, outPath, seconds) {
    const wav = this.cfg.format === "wav";
    const args = wav
      ? ["-y", "-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1", "-i", pcmPath, "-t", String(seconds + 0.5), outPath]
      : [
          "-y",
          "-f",
          "s16le",
          "-ar",
          String(SAMPLE_RATE),
          "-ac",
          "1",
          "-i",
          pcmPath,
          "-codec:a",
          "libmp3lame",
          "-q:a",
          "4",
          "-t",
          String(seconds + 0.5),
          outPath,
        ];
    return new Promise((resolve, reject) => {
      const child = spawn(this.cfg.ffmpeg ?? "ffmpeg", args, { windowsHide: true });
      let err = "";
      child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve(outPath);
        else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-300)}`));
      });
    });
  }
}