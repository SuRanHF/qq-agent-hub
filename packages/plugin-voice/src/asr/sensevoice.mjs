import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);

let cachedSherpa = null;
let loadAttempted = false;

export function loadSherpaOnnx() {
  if (loadAttempted) return cachedSherpa;
  loadAttempted = true;
  try {
    cachedSherpa = require("sherpa-onnx-node");
  } catch {
    cachedSherpa = null;
  }
  return cachedSherpa;
}

/**
 * SenseVoice offline speech recognizer backed by optional `sherpa-onnx-node`.
 */
export class SenseVoiceAsr {
  constructor({ modelDir, numThreads = 2, language = "auto", useItn = true, log = null } = {}) {
    this.modelDir = modelDir;
    this.numThreads = Number(numThreads || 2);
    this.language = language || "auto";
    this.useItn = Boolean(useItn);
    this.log = log;
    this.sherpa = null;
    this.rec = null;
  }

  isAvailable() {
    if (!this.modelDir || !existsSync(this.modelDir)) return false;
    return Boolean(loadSherpaOnnx());
  }

  #ensureRecognizer() {
    if (this.rec) return this.rec;
    const sherpa = loadSherpaOnnx();
    if (!sherpa) {
      throw new Error("Optional native module `sherpa-onnx-node` is not installed. Run npm install sherpa-onnx-node to enable offline ASR.");
    }
    const modelPath = join(this.modelDir, "model.int8.onnx");
    const model = existsSync(modelPath) ? modelPath : join(this.modelDir, "model.onnx");
    const tokens = join(this.modelDir, "tokens.txt");
    if (!existsSync(model) || !existsSync(tokens)) {
      throw new Error(`SenseVoice model files not found in ${this.modelDir} (need model.int8.onnx / model.onnx and tokens.txt).`);
    }
    this.sherpa = sherpa;
    this.rec = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        senseVoice: { model, language: this.language, useItn: this.useItn ? 1 : 0 },
        tokens,
        numThreads: this.numThreads,
        provider: "cpu",
      },
    });
    return this.rec;
  }

  transcribeWav(wavPath) {
    const rec = this.#ensureRecognizer();
    const wave = this.sherpa.readWave(wavPath);
    let samples = wave.samples;
    if (wave.sampleRate !== 16000 && this.sherpa.LinearResampler) {
      const resampler = new this.sherpa.LinearResampler(wave.sampleRate, 16000);
      samples = resampler.resample(wave.samples, true);
    }
    const stream = rec.createStream();
    stream.acceptWaveform({ sampleRate: 16000, samples });
    rec.decode(stream);
    const res = rec.getResult(stream);
    return { text: String(res?.text ?? "").trim() };
  }
}
