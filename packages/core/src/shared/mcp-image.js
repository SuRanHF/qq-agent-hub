import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { searchWebImages } from "./image-search.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = path.resolve(HERE, "..");
const OUT_DIR = process.env.IMAGE_OUT_DIR || path.join(HOME, "data", "images");
const COMFY = (process.env.COMFY_URL || "http://127.0.0.1:8188").replace(/[/]+$/, "");
const NSFW = String(process.env.IMAGE_NSFW || "0") === "1";
const CKPT = process.env.IMAGE_CKPT || "NoobAI-XL-v1.1.safetensors";

const NSFW_WORDS = /(nsfw|nude|naked|裸|色情|涩图|做爱|性交|口交|露出|乳|porn|hentai|射精|自慰|内射|调教)/i;
const REFUSAL = "这个不行哦，换个正常的画面让我帮你搜或画吧。";

function log(...args) { console.error("[image]", ...args); }
async function ensureDir() { await fsp.mkdir(OUT_DIR, { recursive: true }); }
function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function comfyFetch(url, init) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30000);
  try { return await fetch(url, { ...(init || {}), signal: ctl.signal }); }
  finally { clearTimeout(t); }
}

function buildWorkflow({ prompt, negative, width, height, steps, cfg, seed, sampler }) {
  return {
    3: { class_type: "KSampler", inputs: { seed, steps, cfg, sampler_name: sampler, scheduler: "normal", denoise: 1, model: ["4", 0], positive: ["6", 0], negative: ["7", 0], latent_image: ["5", 0] } },
    4: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: CKPT } },
    5: { class_type: "EmptyLatentImage", inputs: { width, height, batch_size: 1 } },
    6: { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["4", 1] } },
    7: { class_type: "CLIPTextEncode", inputs: { text: negative, clip: ["4", 1] } },
    8: { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    9: { class_type: "SaveImage", inputs: { filename_prefix: "qq", images: ["8", 0] } },
  };
}

async function comfyGenerate(opts) {
  const wf = buildWorkflow(opts);
  const res = await comfyFetch(COMFY + "/prompt", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: wf, client_id: "qq-agent-hub" }),
  });
  if (!res.ok) throw new Error("ComfyUI 拒绝请求：" + res.status + " " + (await res.text()).slice(0, 200));
  const { prompt_id } = await res.json();
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1200));
    const h = await comfyFetch(COMFY + "/history/" + prompt_id);
    if (!h.ok) continue;
    const data = await h.json();
    const entry = data[prompt_id];
    if (!entry) continue;
    if (entry.status?.status_str === "error") throw new Error("ComfyUI 执行出错");
    for (const node of Object.values(entry.outputs || {})) {
      if (node.images?.length) return node.images[0];
    }
  }
  throw new Error("生图超时（4 分钟）");
}

async function downloadComfyImage(img) {
  const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || "", type: img.type || "output" });
  const res = await comfyFetch(COMFY + "/view?" + q.toString());
  if (!res.ok) throw new Error("取图失败：" + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  await ensureDir();
  const file = path.join(OUT_DIR, `gen-${stamp()}-${Math.floor(Math.random() * 900 + 100)}.png`);
  await fsp.writeFile(file, buf);
  return file;
}

async function downloadImage(url, tag, referer) {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0", ...(referer ? { referer } : {}) } });
  if (!res.ok) throw new Error("下载失败 " + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 2048) throw new Error("图片太小，可能不是图");
  await ensureDir();
  const file = path.join(OUT_DIR, `img-${tag}-${stamp()}-${Math.floor(Math.random() * 900 + 100)}.jpg`);
  await fsp.writeFile(file, buf);
  return file;
}

const server = new McpServer({ name: "image", version: "1.0.0" });

server.tool(
  "image_gen",
  "本地生图（ComfyUI / SDXL）。返回本地文件路径。",
  {
    prompt: z.string().min(2).max(1200),
    negative: z.string().max(600).optional(),
    width: z.number().int().min(256).max(1536).optional(),
    height: z.number().int().min(256).max(1536).optional(),
    steps: z.number().int().min(4).max(60).optional(),
    cfg: z.number().min(1).max(12).optional(),
    seed: z.number().int().min(0).max(1e9).optional(),
  },
  async ({ prompt, negative, width, height, steps, cfg, seed }) => {
    const text = String(prompt || "");
    if (!NSFW && NSFW_WORDS.test(text)) return { content: [{ type: "text", text: REFUSAL }], isError: false };
    try {
      const img = await comfyGenerate({
        prompt: text,
        negative: negative || "lowres, bad anatomy, bad hands, text, watermark, signature, jpeg artifacts",
        width: width || 832, height: height || 1216, steps: steps || 28, cfg: cfg ?? 5,
        seed: Number.isFinite(seed) ? seed : Math.floor(Math.random() * 1e9), sampler: "euler_ancestral",
      });
      const file = await downloadComfyImage(img);
      log("gen ok", file);
      return { content: [{ type: "text", text: JSON.stringify({ path: file, bytes: fs.statSync(file).size, nsfw: NSFW }) }] };
    } catch (err) {
      return { content: [{ type: "text", text: "生图失败：" + String(err?.message || err).slice(0, 160) }], isError: true };
    }
  },
);

server.tool(
  "image_search",
  "联网搜图（只找现成的图），返回本地图片路径。",
  { query: z.string().min(1).max(80), count: z.number().int().min(1).max(6).optional() },
  async ({ query, count }) => {
    const n = count || 3;
    const text = String(query || "");
    if (!NSFW && NSFW_WORDS.test(text)) return { content: [{ type: "text", text: REFUSAL }], isError: false };
    try {
      const hits = await searchWebImages(text, Math.max(n * 2, n), { includeObj: true });
      const out = [];
      for (const hit of hits) {
        try {
          const file = await downloadImage(hit.url, "search", hit.referer);
          out.push({ path: file, title: hit.title, source: hit.url });
          if (out.length >= n) break;
        } catch {}
      }
      if (!out.length) throw new Error("没搜到可用的图");
      return { content: [{ type: "text", text: JSON.stringify({ query: text, images: out }) }] };
    } catch (err) {
      return { content: [{ type: "text", text: "搜图失败：" + String(err?.message || err).slice(0, 160) }], isError: true };
    }
  },
);

server.tool(
  "image_probe",
  "自检生图/搜图链路状态。",
  {},
  async () => {
    const info = { nsfw: NSFW, comfy: COMFY, ckpt: CKPT, outDir: OUT_DIR, comfy_ok: false, ckpt_ok: false };
    try {
      const res = await comfyFetch(COMFY + "/system_stats");
      info.comfy_ok = res.ok;
      if (res.ok) info.comfy_version = (await res.json()).system?.comfyui_version;
    } catch (e) { info.comfy_error = String(e?.message || e).slice(0, 120); }
    try {
      const res = await comfyFetch(COMFY + "/object_info/CheckpointLoaderSimple");
      if (res.ok) {
        const names = (await res.json()).CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] || [];
        info.checkpoints = names;
        info.ckpt_ok = names.includes(CKPT);
      }
    } catch {}
    try { await ensureDir(); fs.writeFileSync(path.join(OUT_DIR, ".probe"), "ok"); info.out_ok = true; } catch { info.out_ok = false; }
    return { content: [{ type: "text", text: JSON.stringify(info) }] };
  },
);

await server.connect(new StdioServerTransport());
