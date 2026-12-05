import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeTag, TAG_ALIASES } from "./sticker-library.mjs";
import { askVision, fetchImage, mediaType } from "@qq-agent-hub/core/image-caption";

const MIN_STEAL_BYTES = 4 * 1024;
const MAX_STEAL_BYTES = 2 * 1024 * 1024;
const MAX_GENERAL_IMG_BYTES = Math.floor(1.5 * 1024 * 1024);
const STD_TAGS = Object.keys(TAG_ALIASES);

function parseInspectJson(rawText, hintSummary = "", isExplicitSticker = false) {
  const raw = String(rawText ?? "").trim();
  const tryObj = (s) => {
    try { return JSON.parse(s); } catch { return null; }
  };
  let obj = tryObj(raw);
  if (!obj) {
    const brace = raw.match(/\{[\s\S]*\}/);
    if (brace) obj = tryObj(brace[0]);
  }
  if (obj && typeof obj === "object") {
    if (obj.ok === false || obj.ok === "false") return { ok: false, tag: "", caption: "", words: [] };
    const caption = String(obj.caption ?? hintSummary ?? "").replace(/[\[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
    const words = Array.isArray(obj.words) ? obj.words.map((w) => String(w ?? "").trim()).filter(Boolean).slice(0, 6) : [];
    const tag = normalizeTag(obj.tag) || normalizeTag(caption) || normalizeTag(words.join(" ")) || (isExplicitSticker ? (normalizeTag(hintSummary) || "笑哭") : "");
    if (!tag) return { ok: false, tag: "", caption: "", words: [] };
    return { ok: true, tag, caption, words };
  }
  if (/不合适|截图|聊天记录|代码|广告|二维码|自拍|普通照片|风景/.test(raw)) {
    return { ok: false, tag: "", caption: "", words: [] };
  }
  const tag = normalizeTag(raw) || (isExplicitSticker ? (normalizeTag(hintSummary) || "") : "");
  if (!tag) return { ok: false, tag: "", caption: "", words: [] };
  const caption = raw.replace(/\s+/g, " ").trim().slice(0, 40);
  return { ok: true, tag, caption, words: [] };
}

function updateStolenIndex(lib, entry, cap) {
  try {
    const stolenRoot = join(lib.dir, "_stolen");
    mkdirSync(stolenRoot, { recursive: true });
    const indexFile = join(stolenRoot, "index.json");
    let items = [];
    try {
      if (existsSync(indexFile)) {
        const j = JSON.parse(readFileSync(indexFile, "utf8"));
        if (Array.isArray(j?.items)) items = j.items;
        else if (Array.isArray(j)) items = j;
      }
    } catch {}
    const existing = new Set();
    for (const d of readdirSync(stolenRoot, { withFileTypes: true }).filter((x) => x.isDirectory())) {
      for (const f of readdirSync(join(stolenRoot, d.name))) {
        if (/\.(gif|png|jpe?g|webp)$/i.test(f)) existing.add(f);
      }
    }
    const next = items.filter((x) => x && x.file && x.file !== entry.file && existing.has(x.file));
    next.unshift(entry);
    const limit = Math.max(200, Number(cap || 200) + 20);
    writeFileSync(indexFile, JSON.stringify({ updatedAt: Date.now(), items: next.slice(0, limit) }, null, 2) + "\n", "utf8");
    lib._stolenIdx = null;
  } catch {}
}

/**
 * 中枢共享偷图引擎：
 *   - 群聊/私聊旁观时后台静默看图，同一张图所有机器人共享 1 次视觉质检结果；
 *   - 严格剔除截图/照片/二维码/广告，只收真正好玩的表情包/梗图；
 *   - 精准归入 14 个标准情绪标签并生成 _stolen/index.json（画面+配字+梗词）方便反手斗图精准匹配。
 */
export class HubStickerStealer {
  constructor({ vision = {}, bots = [], getLibrary = null, askVisionFn = askVision, fetchImageFn = fetchImage, randomFn = Math.random, log = null } = {}) {
    this.vision = vision;
    this.bots = bots;
    this.getLibrary = getLibrary;
    this.askVisionFn = askVisionFn;
    this.fetchImageFn = fetchImageFn;
    this.randomFn = randomFn;
    this.log = log;
    this.inspectCache = new Map();
    this.inflight = new Map();
    this.seenEvents = new Set();
  }

  async inspectImage(buf, hintSummary = "", isExplicitSticker = false) {
    if (!buf || buf.length < MIN_STEAL_BYTES || buf.length > MAX_STEAL_BYTES) return { ok: false, tag: "", caption: "", words: [] };
    const sha = createHash("sha1").update(buf).digest("hex").slice(0, 16);
    if (this.inspectCache.has(sha)) return this.inspectCache.get(sha);
    if (this.inflight.has(sha)) return this.inflight.get(sha);

    const work = (async () => {
      const cleanHint = String(hintSummary ?? "").replace(/^\[|\]$/g, "").trim().slice(0, 30);
      const q = [
        "判断这张图适不适合作为 QQ 聊天表情包/梗图收藏，严格只输出一行 JSON（不要 markdown 代码块、不要多余解释）：",
        `{"ok":true或false,"tag":"从[${STD_TAGS.join(",")}]里选最贴切1个","caption":"15字内画面与图中配字","words":["2到4个核心梗词"]}`,
        "必须判 \"ok\":false 的情况：聊天记录截图、代码或终端截图、网页或软件界面截图、手机截图、日常实拍照片或自拍、二维码、带推广水印的广告图、模糊或纯黑纯白杂图。",
        "只有真正有趣、有情绪张力的表情包、动物萌宠梗图、熊猫头、二次元梗图、配字斗图才判 \"ok\":true。",
        cleanHint ? `（QQ 原始标注参考：${cleanHint}）` : "",
      ].filter(Boolean).join("\n");
      try {
        const raw = await this.askVisionFn(buf, q, { vision: this.vision, timeoutMs: 25_000 });
        const parsed = parseInspectJson(raw, cleanHint, isExplicitSticker);
        this.inspectCache.set(sha, parsed);
        if (this.inspectCache.size > 500) {
          const dropCount = 100;
          let n = 0;
          for (const k of this.inspectCache.keys()) {
            this.inspectCache.delete(k);
            if (++n >= dropCount) break;
          }
        }
        return parsed;
      } catch (err) {
        this.log?.warn?.("sticker inspect failed", String(err?.message ?? err).slice(0, 100));
        return { ok: false, tag: "", caption: "", words: [] };
      }
    })();

    this.inflight.set(sha, work);
    work.finally(() => this.inflight.delete(sha));
    return work;
  }

  saveStolenForBot(bot, buf, meta = {}) {
    try {
      const cfg = bot.cfg ?? bot.config ?? {};
      const sc = cfg.behavior?.stickers ?? {};
      if (sc.steal === false || (meta.groupId && cfg.policy?.groups?.[String(meta.groupId)]?.steal === false)) return false;
      if (!buf || buf.length < MIN_STEAL_BYTES || buf.length > MAX_STEAL_BYTES) return false;
      const prob = Number(sc.stealProb ?? 0.9);
      if (!meta.skipProb && this.randomFn() > prob) return false;

      const rawTag = String(meta.tag || "").trim();
      const tag = normalizeTag(rawTag) || normalizeTag(meta.caption) || rawTag.replace(/[\\/:*?"<>|\s]+/g, "").slice(0, 12);
      if (!tag) return false;

      const lib = typeof this.getLibrary === "function"
        ? this.getLibrary(bot)
        : (bot.stickerLibrary ?? bot.mediaDelivery?.stickers?.());
      if (!lib) return false;
      const hash = createHash("sha1").update(buf).digest("hex").slice(0, 12);
      if (lib.blacklist().has(hash)) return false;

      const stolenRoot = join(lib.dir, "_stolen");
      const dir = join(stolenRoot, tag);
      mkdirSync(dir, { recursive: true });
      const ext = (mediaType(buf) || "image/png").split("/")[1].replace("jpeg", "jpg");
      const fileName = `stolen-${hash}.${ext}`;
      const file = join(dir, fileName);
      const already = existsSync(file);

      if (!already) {
        const all = [];
        try {
          for (const d of readdirSync(stolenRoot, { withFileTypes: true }).filter((x) => x.isDirectory())) {
            for (const f of readdirSync(join(stolenRoot, d.name))) {
              if (/\.(gif|png|jpe?g|webp)$/i.test(f)) all.push(join(stolenRoot, d.name, f));
            }
          }
        } catch {}
        const cap = Number(sc.stealMax ?? 200);
        if (cap > 0 && all.length >= cap) {
          all.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
          for (let i = 0; i < all.length - cap + 1; i++) {
            try { rmSync(all[i], { force: true }); } catch {}
          }
        }
        writeFileSync(file, buf);
      }

      const caption = String(meta.caption ?? "").trim();
      const words = Array.isArray(meta.words) && meta.words.length
        ? meta.words
        : caption.split(/[\s,，、·|]+/).filter((w) => w.length >= 1).slice(0, 5);
      updateStolenIndex(lib, { file: fileName, tag, caption, words, at: Date.now() }, sc.stealMax ?? 200);
      return !already;
    } catch {
      return false;
    }
  }

  async stealForBot(bot, buf, meta = {}) {
    if (!bot || !buf || buf.length < MIN_STEAL_BYTES || buf.length > MAX_STEAL_BYTES) return false;
    if (meta.from && (String(meta.from) === String(bot.selfId) || bot.floor?.isBot?.(meta.from))) return false;
    const isExplicit = Number(meta.img?.sub_type) === 1 || Boolean(meta.img?.emoji_id);
    if (!isExplicit && buf.length > MAX_GENERAL_IMG_BYTES) return false;
    const inspected = await this.inspectImage(buf, meta.caption || meta.img?.summary || "", isExplicit);
    if (!inspected.ok) return false;
    return this.saveStolenForBot(bot, buf, {
      ...meta,
      tag: inspected.tag,
      caption: inspected.caption || meta.caption || "",
      words: inspected.words,
    });
  }

  async #downloadImage(bot, img) {
    let url = img?.url;
    if (!url && img?.file) {
      if (/^https?:/i.test(img.file)) url = img.file;
      else if (bot.hub?.visionInbox?.resolveImageUrl) url = await bot.hub.visionInbox.resolveImageUrl(bot.transport, img);
      else if (bot.transport?.sendAction) {
        try {
          const r = await bot.transport.sendAction("get_image", { file: img.file });
          url = r?.data?.url ?? r?.data?.file ?? "";
        } catch {}
      }
    }
    if (!url) return null;
    try { return await this.fetchImageFn(url, { timeoutMs: 12_000 }); } catch { return null; }
  }

  async observeIncoming({ bot, evt, parsed, kind, target }) {
    if (!bot || !parsed?.images?.length) return;
    const from = String(evt?.user_id ?? "");
    const gid = kind === "group" ? String(target?.group_id ?? evt?.group_id ?? "") : "";
    if (!from || from === String(bot.selfId) || bot.floor?.isBot?.(from)) return;
    if (this.bots.some((b) => String(b.selfId || "") === from)) return;

    const candidates = parsed.images.slice(0, 2);
    for (const img of candidates) {
      const isExplicit = Number(img.sub_type) === 1 || Boolean(img.emoji_id);
      if (!isExplicit && parsed.images.length > 2) continue;

      const dedupKey = `${gid || bot.id}:${evt?.message_id ?? ""}:${img.emoji_id || img.file || img.url || ""}`;
      if (this.seenEvents.has(dedupKey)) continue;
      this.seenEvents.add(dedupKey);
      if (this.seenEvents.size > 300) {
        const oldest = this.seenEvents.values().next().value;
        this.seenEvents.delete(oldest);
      }

      const buf = await this.#downloadImage(bot, img);
      if (!buf || buf.length < MIN_STEAL_BYTES) continue;
      if (buf.length > (isExplicit ? MAX_STEAL_BYTES : MAX_GENERAL_IMG_BYTES)) continue;

      const inspected = await this.inspectImage(buf, img.summary || "", isExplicit);
      if (!inspected.ok) continue;

      const receivers = kind === "group" && this.bots.length ? this.bots : [bot];
      for (const b of receivers) {
        if (!b?.transport?.connected && kind === "group" && this.bots.length > 1) continue;
        this.saveStolenForBot(b, buf, {
          from,
          groupId: gid,
          img,
          tag: inspected.tag,
          caption: inspected.caption,
          words: inspected.words,
        });
      }
    }
  }
}
