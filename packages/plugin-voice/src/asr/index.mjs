import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AsrCache } from "./cache.mjs";
import { loadSherpaOnnx, SenseVoiceAsr } from "./sensevoice.mjs";

const DEFAULT_MODEL_DIR = process.env.SENSEVOICE_MODEL_DIR
  || join(homedir(), ".qq-agent-hub", "models", "sensevoice-onnx");

function toWav16k(inputPath, outWav, ffmpegBin = "ffmpeg") {
  return new Promise((resolve, reject) => {
    const args = ["-y", "-v", "error", "-i", inputPath, "-ac", "1", "-ar", "16000", "-f", "wav", outWav];
    const ch = spawn(ffmpegBin, args, { windowsHide: true });
    let err = "";
    ch.stderr?.on("data", (d) => { err = (err + d).slice(-400); });
    ch.on("error", reject);
    ch.on("close", (code) => {
      if (code === 0 && existsSync(outWav)) resolve(outWav);
      else reject(new Error(err || `ffmpeg exited ${code}`));
    });
  });
}

/**
 * Create an ASR service provider (`{ transcribe(audioPath, { key }) }`) with shared hub cache.
 */
export function createAsr(asrCfg = {}, paths = {}, log = null) {
  const modelDir = asrCfg.modelDir || DEFAULT_MODEL_DIR;
  const cacheDir = paths.hubDataDir ? join(paths.hubDataDir, "asr-cache") : join(paths.dataDir || tmpdir(), "asr-cache");
  const cache = new AsrCache({ dir: cacheDir, ttlMs: asrCfg.cacheTtlMs ?? 3600_000 }, log);
  const engine = new SenseVoiceAsr({
    modelDir,
    numThreads: asrCfg.numThreads ?? 2,
    language: asrCfg.language ?? "auto",
    useItn: asrCfg.useItn !== false,
    log,
  });

  return {
    isAvailable: () => Boolean(loadSherpaOnnx() && existsSync(modelDir)),
    async transcribe(audioPath, { key = "" } = {}) {
      if (!audioPath || !existsSync(audioPath)) return { text: "" };
      const cacheKey = key || audioPath;
      const hit = cache.get(cacheKey);
      if (hit?.text) return hit;
      if (!loadSherpaOnnx()) {
        log?.warn?.("asr skipped: optional sherpa-onnx-node is not installed");
        return { text: "", unavailable: true };
      }
      if (!cache.acquire(cacheKey)) {
        await new Promise((r) => setTimeout(r, 350));
        return cache.get(cacheKey) ?? { text: "" };
      }
      let wavTmp = "";
      try {
        let targetWav = audioPath;
        if (!/\.wav$/i.test(audioPath)) {
          const dir = join(tmpdir(), "qq-agent-hub-asr");
          mkdirSync(dir, { recursive: true });
          wavTmp = join(dir, `${randomUUID()}.wav`);
          await toWav16k(audioPath, wavTmp, asrCfg.ffmpeg || "ffmpeg");
          targetWav = wavTmp;
        }
        const res = engine.transcribeWav(targetWav);
        if (res?.text) cache.set(cacheKey, res);
        return res;
      } catch (err) {
        log?.warn?.("asr transcribe failed:", String(err?.message ?? err).slice(0, 140));
        return { text: "" };
      } finally {
        cache.release(cacheKey);
        if (wavTmp) try { unlinkSync(wavTmp); } catch {}
      }
    },
  };
}
