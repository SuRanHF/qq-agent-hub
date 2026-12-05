import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findDesktopClaudeExe } from "./dsh/claude.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEFAULT_MODEL = "claude-haiku-4-5";
const MAX_BYTES = 5 * 1024 * 1024;

export function mediaType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return "image/gif";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function fetchImage(url, { timeoutMs = 10_000, referer } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { "user-agent": "Mozilla/5.0", ...(referer ? { referer } : {}) } });
    if (!res.ok) throw new Error("download " + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error("image too large");
    return buf;
  } finally {
    clearTimeout(t);
  }
}

export async function askImageOpenAI(buf, question, { baseUrl, apiKey, model, timeoutMs = 45_000 } = {}) {
  const type = mediaType(buf);
  if (!type) throw new Error("not an image");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(String(baseUrl).replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      signal: ctl.signal,
      headers: { "content-type": "application/json", authorization: "Bearer " + apiKey },
      body: JSON.stringify({
        model,
        max_tokens: 400,
        messages: [{
          role: "user",
          content: [
            { type: "image_url", image_url: { url: "data:" + type + ";base64," + buf.toString("base64") } },
            { type: "text", text: question },
          ],
        }],
      }),
    });
    if (!res.ok) throw new Error("vision http " + res.status + " " + (await res.text()).slice(0, 120));
    const j = await res.json();
    return String(j?.choices?.[0]?.message?.content ?? "").trim();
  } finally {
    clearTimeout(timer);
  }
}

export function askImage(buf, question, { model = DEFAULT_MODEL, timeoutMs = 45_000, cwd } = {}) {
  const exe = findDesktopClaudeExe() || "claude";
  const type = mediaType(buf);
  if (!type) return Promise.reject(new Error("not an image"));
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--model", model, "--tools", "", "--setting-sources", "local", "--strict-mcp-config",
    "--system-prompt", "你是图片描述器。只输出被要求的内容本身，不寒暄、不解释。"];
  const line = JSON.stringify({ type: "user", message: { role: "user", content: [
    { type: "image", source: { type: "base64", media_type: type, data: buf.toString("base64") } },
    { type: "text", text: question },
  ] } }) + "\n";
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: cwd ?? tmpdir(),
      env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      windowsHide: true,
      shell: exe === "claude" && process.platform === "win32",
    });
    let out = "";
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} reject(new Error("caption timeout")); }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.resume();
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", () => {
      clearTimeout(timer);
      for (const l of out.split(/\r?\n/)) {
        try {
          const j = JSON.parse(l);
          if (j.type === "result") return j.is_error ? reject(new Error(String(j.result).slice(0, 120))) : resolve(String(j.result ?? "").trim());
        } catch {}
      }
      reject(new Error("no result"));
    });
    child.stdin.end(line);
  });
}

export function openAiVisionFromConfig(vision) {
  const v = vision ?? {};
  const key = v.apiKey || (v.apiKeyEnv && process.env[v.apiKeyEnv]) || "";
  return v.provider === "openai" && v.baseUrl && key
    ? { baseUrl: v.baseUrl, apiKey: key, model: v.visionModel ?? v.model ?? "gpt-4o-mini" }
    : null;
}

export async function askVision(buf, question, { vision, model = DEFAULT_MODEL, timeoutMs = 45_000, cwd } = {}) {
  const oai = openAiVisionFromConfig(vision);
  if (oai) return askImageOpenAI(buf, question, { ...oai, timeoutMs });
  return askImage(buf, question, { model: vision?.model ?? model, timeoutMs, cwd });
}

/** Shared image captioner with disk cache and deduplicated inflight lock across hub bots. */
export class ImageCaptioner {
  constructor({ config = {}, log, steal, resolveImageUrl } = {}) {
    const v = config.behavior?.vision ?? {};
    this.enabled = v.enabled !== false;
    this.model = v.model ?? DEFAULT_MODEL;
    this.oai = openAiVisionFromConfig(v);
    this.maxPerMessage = v.maxPerMessage ?? 2;
    this.dir = v.dir ?? join(tmpdir(), "qq-agent-hub-captions");
    this.log = log ?? { info() {}, warn() {} };
    this.steal = typeof steal === "function" ? steal : null;
    this.resolveImageUrl = typeof resolveImageUrl === "function" ? resolveImageUrl : null;
  }

  key(img) {
    const id = img.emoji_id || img.file || img.url || "";
    return createHash("sha1").update(String(id)).digest("hex").slice(0, 20);
  }

  async downloadImage(img) {
    let directError;
    if (img.url) {
      try { return await fetchImage(img.url); } catch (err) { directError = err; }
    }
    if (img.file && this.resolveImageUrl) {
      const refreshed = await this.resolveImageUrl(img.file);
      if (typeof refreshed === "string" && /^https?:\/\//i.test(refreshed) && refreshed !== img.url) {
        return fetchImage(refreshed);
      }
    }
    throw directError ?? new Error("image URL unavailable");
  }

  async caption(img, context = "", meta = {}) {
    if (!this.enabled || !img || !(img.url || (img.file && this.resolveImageUrl))) return null;
    const download = async () => {
      const buffer = await this.downloadImage(img);
      meta.capture?.(buffer);
      return buffer;
    };
    const cached = async (text) => {
      if (meta.capture) await download().catch(() => {});
      return text;
    };
    mkdirSync(this.dir, { recursive: true });
    const k = this.key(img);
    const done = join(this.dir, k + ".json");
    const pending = join(this.dir, k + ".pending");
    const read = () => {
      try {
        const { text } = JSON.parse(readFileSync(done, "utf8"));
        if (typeof text === "string" && text.trim()) return text;
      } catch {}
      return undefined;
    };
    const hit = read();
    if (hit !== undefined) return cached(hit);
    let mine = false;
    try {
      writeFileSync(pending, String(process.pid), { flag: "wx" });
      mine = true;
    } catch {
      try { if (Date.now() - statSync(pending).mtimeMs > 60_000) { rmSync(pending, { force: true }); return this.caption(img, context, meta); } } catch {}
    }
    if (!mine) {
      for (let i = 0; i < 80; i++) {
        await sleep(500);
        const r = read();
        if (r !== undefined) return cached(r);
        if (!existsSync(pending)) break;
      }
      return cached(read() ?? null);
    }
    let text = null;
    try {
      const buf = await download();
      const sticker = Number(img.sub_type) === 1 || !!img.emoji_id;
      const q = sticker
        ? `这是一个表情包${img.summary ? "（QQ 标注：" + img.summary + "）" : ""}。用一句中文说出它画的是什么、上面写了什么字、表达什么情绪（25 字内）。`
        : "用一句中文描述这张图（30 字内）：画面里是什么。如果是截图，说出关键文字；如果是梗图，说出配字和意思。";
      const qq = context ? q + "\n\n（发送时的群聊上下文，仅供参考）\n" + context : q;
      const raw = this.oai
        ? await askImageOpenAI(buf, qq, this.oai)
        : await askImage(buf, qq, { model: this.model });
      text = String(raw).replace(/\s+/g, " ").slice(0, 80);
      try {
        if (this.steal && text && !meta.noSteal) {
          const request = { img, caption: text, from: meta.from ?? "", groupId: meta.groupId ?? "" };
          if (Array.isArray(meta.deferSteal)) meta.deferSteal.push({ buf, meta: request });
          else await this.steal(buf, request);
        }
      } catch {}
    } catch (err) {
      this.log.warn("caption failed", String(err?.message ?? err).slice(0, 120));
    }
    if (text) {
      try { writeFileSync(done, JSON.stringify({ text, at: Date.now() }), "utf8"); } catch {}
    }
    try { rmSync(pending, { force: true }); } catch {}
    return text;
  }

  async describe(images, context = "", meta = {}) {
    const list = (images ?? []).slice(0, this.maxPerMessage);
    const parts = await Promise.all(list.map(async (img, index) => {
      const sticker = Number(img.sub_type) === 1 || !!img.emoji_id;
      const capture = meta.captureImage ? (buffer) => meta.captureImage(index, buffer) : undefined;
      const what = await this.caption(img, context, { ...meta, capture });
      const tag = sticker ? "表情包" : "图片";
      const fallback = sticker && img.summary ? img.summary.replace(/^\[|\]$/g, "") : "暂未识别";
      return `[${tag}：${what || fallback}]`;
    }));
    const extra = (images?.length ?? 0) - list.length;
    if (extra > 0) parts.push(`[另有 ${extra} 张图片未识别]`);
    return parts.join(" ");
  }
}
